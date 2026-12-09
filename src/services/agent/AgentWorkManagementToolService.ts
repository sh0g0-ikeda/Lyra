import type { DatabaseClient } from '../../lib/db.js';
import type { AgentWorkActionCommand } from '../../domain/agent/AgentCommand.js';
import { ConflictError, NotFoundError, ResourceStaleError, ValidationError } from '../../domain/errors/index.js';
import type {
  GenerationBatchAcceptRequestBody,
  GenerationBatchCancelResponse,
  GenerationBatchQuoteRequestBody,
  GenerationBatchResponse,
  GenerationBatchResumeRequestBody,
} from '../../domain/types/generationBatch.js';
import type { AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import type { WorkDeletionServicePort } from '../work/WorkDeletionService.js';
import type {
  AgentActionExecutionContext,
  AgentActionExecutionResult,
  AgentCompletedAction,
} from './AgentOperationService.js';
import type { AgentCreativeRevisionPort, AgentWorkActionHandlerPort } from './AgentCreativeToolService.js';

export type AgentWorkManagementAction = Extract<AgentWorkActionCommand['payload']['action'],
  | 'quote_generation_batch'
  | 'accept_generation_batch'
  | 'resume_generation_batch'
  | 'cancel_generation_batch'
  | 'get_generation_batch_status'
  | 'delete_work'
  | 'list_work_deletions'
  | 'get_work_deletion_status'>;

export interface AgentGenerationBatchManagementPort {
  issue(userId: string, body: GenerationBatchQuoteRequestBody, organizationId?: string | null): Promise<GenerationBatchResponse>;
  accept(userId: string, batchId: string, body: GenerationBatchAcceptRequestBody,
    organizationId?: string | null): Promise<GenerationBatchResponse>;
  resume(userId: string, batchId: string, body: GenerationBatchResumeRequestBody,
    organizationId?: string | null): Promise<GenerationBatchResponse>;
  get(userId: string, batchId: string, organizationId?: string | null): Promise<GenerationBatchResponse>;
  cancel(userId: string, batchId: string, organizationId?: string | null): Promise<GenerationBatchCancelResponse>;
}

export interface AgentWorkManagementBoundServices {
  /** Mirrors the existing editor authorization before entering a destructive or
   * paid service. The bound services still enforce their own resource scope. */
  authorizeWrite(scope: AgentWorkScope): Promise<void>;
  authorizeGenerate(scope: AgentWorkScope): Promise<void>;
  batches: AgentGenerationBatchManagementPort;
  batchRequestKeys: {
    /** Reads the server-owned key of an already accepted batch. Never expose it
     * to the planner or accept it from a model-authored command. */
    read(userId: string, batchId: string, organizationId?: string | null): Promise<string>;
  };
  deletions: WorkDeletionServicePort;
  jobs: {
    cancelJob(userId: string, jobId: string, organizationId?: string | null): Promise<unknown>;
  };
}

export interface AgentWorkManagementServiceFactoryPort {
  /** All returned services must use this exact client. Their nested transaction
   * runners must use bindTransaction semantics so the step receipt is atomic. */
  bind(client: DatabaseClient): AgentWorkManagementBoundServices;
}

export interface AgentWorkManagementToolDependencies {
  bind: AgentWorkManagementServiceFactoryPort['bind'];
  pricingBatches: Pick<AgentGenerationBatchManagementPort, 'get'>;
  revisions: Pick<AgentCreativeRevisionPort, 'read'>;
}

const SUPPORTED_ACTIONS: ReadonlySet<AgentWorkManagementAction> = new Set([
  'quote_generation_batch', 'accept_generation_batch', 'resume_generation_batch',
  'cancel_generation_batch', 'get_generation_batch_status', 'delete_work',
  'list_work_deletions', 'get_work_deletion_status',
]);

/** Transaction-bound adapter for existing production management workflows.
 * The model can select only a typed action; billing and deletion idempotency
 * remain owned by the existing services. */
export class AgentWorkManagementToolService implements AgentWorkActionHandlerPort {
  public constructor(private readonly dependencies: AgentWorkManagementToolDependencies) {}

  public supports(action: AgentWorkActionCommand['payload']['action']): boolean {
    return SUPPORTED_ACTIONS.has(action as AgentWorkManagementAction);
  }

  /** Proposal pricing reads the immutable server quote. Execution rechecks the
   * same amount before an accept/resume can enter its receipt transaction. */
  public async quoteForApproval(
    scope: AgentWorkScope,
    command: AgentWorkActionCommand,
  ): Promise<{ amountCredits: number }> {
    const payload = command.payload;
    if (payload.action !== 'accept_generation_batch' && payload.action !== 'resume_generation_batch') {
      return { amountCredits: 0 };
    }
    const batch = await this.dependencies.pricingBatches.get(
      scope.actorUserId, payload.batch_id, scope.organizationId,
    );
    assertBatchScope(batch, scope);
    if (payload.action === 'accept_generation_batch') {
      if (batch.status !== 'quoted') throw new ConflictError('Generation batch is no longer awaiting acceptance');
      if (Date.parse(batch.expires_at) <= Date.now()) throw new ConflictError('Generation batch quote expired');
      return { amountCredits: batch.maximum_credits };
    }
    if (batch.status !== 'paused') throw new ConflictError('Generation batch is not paused');
    return { amountCredits: pendingCredits(batch) };
  }

  public async execute(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
  ): Promise<AgentActionExecutionResult> {
    if (!this.supports(context.command.payload.action)) {
      throw new ValidationError(`Agent work management action is unavailable: ${context.command.payload.action}`);
    }
    return {
      kind: 'prepared',
      payload: null,
      apply: (client) => this.apply(client, context),
    };
  }

  private async apply(
    client: DatabaseClient,
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
  ): Promise<AgentCompletedAction> {
    const services = this.dependencies.bind(client);
    const action = context.command.payload.action;
    const deletionRead = action === 'list_work_deletions' || action === 'get_work_deletion_status';
    if (isGenerationBatchAction(action)) await services.authorizeGenerate(context.scope);
    else if (!deletionRead) await services.authorizeWrite(context.scope);
    if (!deletionRead) {
      const currentRevision = await this.dependencies.revisions.read(context.scope, context.command, client);
      if (currentRevision !== context.expectedRevision) throw new ResourceStaleError();
    }
    const result = await dispatchManagementAction(services, context);
    // Starting permanent deletion deliberately makes the work unreadable. The
    // receipt retains the last approved visible revision and the deletion ID.
    const afterRevision = action === 'delete_work' || deletionRead
      ? context.expectedRevision
      : await this.dependencies.revisions.read(context.scope, context.command, client);
    return { kind: 'completed', afterRevision, result };
  }
}

function isGenerationBatchAction(action: AgentWorkActionCommand['payload']['action']): boolean {
  return action === 'quote_generation_batch' || action === 'accept_generation_batch'
    || action === 'resume_generation_batch' || action === 'cancel_generation_batch'
    || action === 'get_generation_batch_status';
}

async function dispatchManagementAction(
  services: AgentWorkManagementBoundServices,
  context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
): Promise<Record<string, unknown>> {
  const { actorUserId, organizationId, workId } = context.scope;
  const payload = context.command.payload;
  switch (payload.action) {
    case 'quote_generation_batch': {
      const batch = await services.batches.issue(actorUserId, {
        work_id: workId,
        kind: payload.input.kind,
        ...(payload.input.episode_id === undefined ? {} : { episode_id: payload.input.episode_id }),
        selection: payload.input.selection,
        render_style: payload.input.render_style,
      }, organizationId);
      assertBatchScope(batch, context.scope);
      return batchReceipt(payload.action, batch);
    }
    case 'accept_generation_batch': {
      const quoted = await services.batches.get(actorUserId, payload.batch_id, organizationId);
      assertBatchScope(quoted, context.scope);
      if (quoted.status !== 'quoted') throw new ConflictError('Generation batch is no longer awaiting acceptance');
      if (Date.parse(quoted.expires_at) <= Date.now()) throw new ConflictError('Generation batch quote expired');
      assertApprovedAmount(context, quoted.maximum_credits);
      const accepted = await services.batches.accept(actorUserId, payload.batch_id,
        { request_key: context.step.idempotencyKey, auto_confirm: true }, organizationId);
      assertBatchScope(accepted, context.scope);
      return batchReceipt(payload.action, accepted);
    }
    case 'resume_generation_batch': {
      const paused = await services.batches.get(actorUserId, payload.batch_id, organizationId);
      assertBatchScope(paused, context.scope);
      if (paused.status !== 'paused') throw new ConflictError('Generation batch is not paused');
      assertApprovedAmount(context, pendingCredits(paused));
      const requestKey = await services.batchRequestKeys.read(actorUserId, payload.batch_id, organizationId);
      const resumed = await services.batches.resume(actorUserId, payload.batch_id,
        { request_key: requestKey }, organizationId);
      assertBatchScope(resumed, context.scope);
      return batchReceipt(payload.action, resumed);
    }
    case 'cancel_generation_batch': {
      let cancelled = await services.batches.cancel(actorUserId, payload.batch_id, organizationId);
      assertBatchScope(cancelled.batch, context.scope);
      for (const jobId of cancelled.active_job_ids) {
        await services.jobs.cancelJob(actorUserId, jobId, organizationId);
      }
      if (cancelled.active_job_ids.length > 0) {
        cancelled = await services.batches.cancel(actorUserId, payload.batch_id, organizationId);
        assertBatchScope(cancelled.batch, context.scope);
      }
      return batchReceipt(payload.action, cancelled.batch);
    }
    case 'get_generation_batch_status': {
      const batch = await services.batches.get(actorUserId, payload.batch_id, organizationId);
      assertBatchScope(batch, context.scope);
      return batchReceipt(payload.action, batch);
    }
    case 'delete_work': {
      const deletion = await services.deletions.requestDeletion(actorUserId, workId, organizationId);
      if (deletion.work_id !== workId) throw new ConflictError('Work deletion receipt does not match the approved work');
      return { action: payload.action, ...deletion };
    }
    case 'list_work_deletions': {
      const deletions = await services.deletions.listDeletions(actorUserId, organizationId);
      return { action: payload.action, deletions: deletions.deletions.filter((deletion) => deletion.work_id === workId) };
    }
    case 'get_work_deletion_status': {
      const deletion = await services.deletions.getDeletion(actorUserId, payload.deletion_id, organizationId);
      if (deletion.work_id !== workId) throw new NotFoundError('Work deletion not found');
      return { action: payload.action, ...deletion };
    }
    default:
      throw new ValidationError('Agent work management action is unavailable');
  }
}

function assertBatchScope(batch: GenerationBatchResponse, scope: AgentWorkScope): void {
  if (batch.work_id !== scope.workId) throw new NotFoundError('Generation batch not found');
}

function assertApprovedAmount(context: AgentActionExecutionContext, amountCredits: number): void {
  if (context.item.amountCredits !== amountCredits) {
    throw new ConflictError('Generation batch price changed; request fresh approval');
  }
}

function pendingCredits(batch: GenerationBatchResponse): number {
  return batch.items
    .filter((item) => item.status === 'pending')
    .reduce((sum, item) => sum + item.amount_credits, 0);
}

function batchReceipt(action: AgentWorkManagementAction, batch: GenerationBatchResponse): Record<string, unknown> {
  return {
    action,
    batch_id: batch.batch_id,
    work_id: batch.work_id,
    episode_id: batch.episode_id,
    kind: batch.kind,
    status: batch.status,
    maximum_credits: batch.maximum_credits,
    expires_at: batch.expires_at,
    progress: batch.progress,
    blockers: batch.blockers,
    items: batch.items.map((item) => ({ target_id: item.target_id, entity_id: item.entity_id, kind: item.kind,
      label: item.label, status: item.status, job_id: item.job_id, operation: item.operation,
      amount_credits: item.amount_credits, render_style: item.render_style })),
  };
}
