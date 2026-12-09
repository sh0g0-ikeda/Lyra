import { snapshotRevision } from '../../repositories/AgentWorkRepository.js';
import type { DatabaseClient } from '../../lib/db.js';
import type { AgentActionCommand, AgentCommand } from '../../domain/agent/AgentCommand.js';
import { ConflictError, ResourceStaleError, ValidationError } from '../../domain/errors/index.js';
import { canonicalHash } from '../../domain/agent/AgentPolicy.js';
import type { AgentPlan } from './AgentPlanner.js';
import type {
  AgentChangeItemInput, AgentChatRecord, AgentProposalItemRecord,
  AgentProposalRecord, AgentRepositoryPort, AgentRunClaim, AgentStepJobRecord, AgentStepRecord,
} from './AgentRepository.js';
import type { AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import {
  AgentMutationService, type AgentMutationReceipt, type PreparedAgentMutation,
} from './AgentMutationService.js';
import {
  readCommandSnapshot, parseStoredCommand, readApprovedGenerationBase, readApprovedGenerationTerms, readGenerationContinuation,
  type AgentApprovedGenerationTerms, type AgentGenerationBaseRevision,
} from './AgentProposalService.js';

export interface AgentGenerationExecutionContext {
  scope: AgentWorkScope;
  chat: AgentChatRecord;
  claim: AgentRunClaim;
  step: AgentStepRecord;
  item: AgentProposalItemRecord;
  command: Extract<AgentCommand, { operation: 'generate_page' | 'generate_reference' }>;
  dependencySteps: AgentStepRecord[];
  continuationSteps: AgentStepRecord[];
  approvedAmountCredits: number;
  approvedGenerationTerms: AgentApprovedGenerationTerms | null;
  expectedRevision: string;
  approvedGenerationBase: AgentGenerationBaseRevision;
  jobs: AgentStepJobRecord[];
}

export type AgentGenerationExecutionResult =
  | { kind: 'completed'; afterRevision: string; result: Record<string, unknown>; changes?: AgentChangeItemInput[] }
  | { kind: 'waiting_job'; jobId: string; attemptNumber: number; purpose: 'initial' | 'self_regeneration' | 'technical_retry'; result: Record<string, unknown> }
  | { kind: 'waiting_adoption'; artifactId: string; afterRevision: string; result: Record<string, unknown> }
  | { kind: 'additional_credit'; plan: AgentPlan };

export interface AgentGenerationExecutionPort {
  execute(context: AgentGenerationExecutionContext): Promise<AgentGenerationExecutionResult>;
}

export interface AgentOperationExecutionContext {
  scope: AgentWorkScope;
  chat: AgentChatRecord;
  claim: AgentRunClaim;
  proposal: AgentProposalRecord;
}

export interface AgentActionExecutionContext extends AgentOperationExecutionContext {
  step: AgentStepRecord;
  item: AgentProposalItemRecord;
  command: AgentActionCommand;
  expectedRevision: string;
  jobs: AgentStepJobRecord[];
}

export type AgentCompletedAction = { kind: 'completed'; afterRevision: string; result: Record<string, unknown>; changes?: AgentChangeItemInput[] };
export type AgentActionExecutionResult =
  | { kind: 'prepared'; payload: unknown; apply(client: DatabaseClient): Promise<AgentCompletedAction> }
  | { kind: 'completed'; afterRevision: string; result: Record<string, unknown>; changes?: AgentChangeItemInput[] }
  | { kind: 'waiting_job'; jobId: string; jobKind?: 'generation' | 'episode_export'; result: Record<string, unknown>; durablyLinked?: boolean };

export interface AgentActionExecutionPort {
  canResumePreparation?(context: AgentActionExecutionContext): Promise<boolean>;
  restorePrepared?(context: AgentActionExecutionContext, payload: unknown): Extract<AgentActionExecutionResult, { kind: 'prepared' }>;
  execute(context: AgentActionExecutionContext): Promise<AgentActionExecutionResult>;
}

export type AgentOperationExecutionResult =
  | { kind: 'completed'; steps: AgentStepRecord[]; completedStep: AgentStepRecord | null; proposalComplete: boolean }
  | { kind: 'terminal' }
  | { kind: 'waiting_job'; step: AgentStepRecord }
  | { kind: 'waiting_adoption'; step: AgentStepRecord; artifactId: string }
  | { kind: 'additional_credit'; step: AgentStepRecord; plan: AgentPlan };

export class AgentOperationService {
  public constructor(
    private readonly repository: AgentRepositoryPort,
    private readonly mutation: AgentMutationService,
    private readonly generation: AgentGenerationExecutionPort,
    private readonly actions?: AgentActionExecutionPort,
  ) {}

  public async executeApproved(input: AgentOperationExecutionContext, selectedItemId?: string): Promise<AgentOperationExecutionResult> {
    if (input.proposal.status !== 'approved' && input.proposal.status !== 'executed') {
      throw new ConflictError('Only an approved proposal can execute');
    }
    let steps = await this.ensureSteps(input);
    const itemById = new Map(input.proposal.items.map((item) => [item.id, item]));
    const candidates = steps.filter((step) => step.status !== 'completed');
    const step = selectedItemId === undefined
      ? candidates[0]
      : candidates.find((candidate) => candidate.proposalItemId === selectedItemId);
    if (step === undefined) return { kind: 'completed', steps, completedStep: null, proposalComplete: true };
      const item = itemById.get(step.proposalItemId);
      if (item === undefined) throw new ConflictError('Agent step lost its approved proposal item');
      const dependencies = item.dependsOn.map((id) => steps.find((candidate) => candidate.proposalItemId === id));
      if (dependencies.some((dependency) => dependency === undefined)) throw new ConflictError('Agent step dependency is missing');
      if (dependencies.some((dependency) => dependency!.status !== 'completed')) {
        throw new ConflictError('Agent step dependency has not completed');
      }
      const command = parseStoredCommand(item.command);
      const expectedRevision = expectedRevisionFor(item, input.proposal.items, dependencies as AgentStepRecord[]);
      if (command.operation === 'generate_page' || command.operation === 'generate_reference') {
        const result = await this.executeGeneration(input, step, item, command, dependencies as AgentStepRecord[],expectedRevision);
        if (result.kind !== 'completed') return result;
      } else if (command.operation === 'autofill_episode_characters'
        || command.operation === 'generate_episode_page_skeleton'
        || command.operation === 'autofill_episode_pages_from_story'
        || command.operation === 'autofill_page_from_scenes'
        || command.operation === 'execute_work_action') {
        const result = await this.executeAction(input, step, item, command, expectedRevision);
        if (result.kind !== 'completed') return result;
      } else if (command.operation === 'update_settings') {
        await this.executeSettings(input, step, item, command, expectedRevision);
      } else {
        const prepared = await this.mutation.prepare(command);
        await this.executeMutation(input, step, item, command, expectedRevision, prepared);
      }
    const proposalItemIds = new Set(input.proposal.items.map((candidate) => candidate.id));
    steps = (await this.repository.listSteps({ ...input.scope, runId: input.claim.run.id }))
      .filter((candidate) => proposalItemIds.has(candidate.proposalItemId));
    const completedStep = steps.find((candidate) => candidate.id === step.id) ?? null;
    return { kind: 'completed', steps, completedStep,
      proposalComplete: steps.every((candidate) => isFinishedStep(candidate.status)) };
  }

  private async executeAction(
    input: AgentOperationExecutionContext,
    step: AgentStepRecord,
    item: AgentProposalItemRecord,
    command: AgentActionCommand,
    expectedRevision: string,
  ): Promise<AgentOperationExecutionResult> {
    if (this.actions === undefined) throw new ValidationError('Agent action executor is unavailable');
    const jobs = (await this.repository.listStepJobs({ ...input.scope, runId: input.claim.run.id }))
      .filter((job) => job.stepId === step.id);
    const context = { ...input, step, item, command, expectedRevision, jobs };
    const atomicAutofill = command.operation === 'autofill_episode_characters'
      || command.operation === 'autofill_page_from_scenes'
      || (command.operation === 'execute_work_action' && [
        'suggest_episode_characters', 'estimate_episode_pages', 'improve_episode_draft', 'consult_story',
      ].includes(command.payload.action));
    const binding = canonicalHash({ command, expectedRevision, scope: input.scope, stepId: step.id });
    // Persist the dispatch fence before AI, then the serializable preparation before
    // content writes. A crash during dispatch stays uncertain, never auto-repeats AI.
    const previous = atomicAutofill ? await this.repository.transaction(async (transaction, client) => {
      requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
      const current = await transaction.findStepForUpdate(step.id);
      if (current === null || current.runId !== input.claim.run.id) throw new ConflictError('Agent step is stale');
      if (current.status === 'completed') return { completed: true as const };
      const unfinished = unfinishedPreparation(current.result);
      const canRetry = unfinished !== null
        && (unfinished.paused || unfinished.leaseToken !== input.claim.leaseToken)
        && await this.actions?.canResumePreparation?.(context) === true;
      const stored = readPreparation(current.result, binding, canRetry);
      if (stored !== null) return stored;
      if (snapshotRevision(await readCommandSnapshot(client, input.scope, command, this.mutation)) !== expectedRevision) throw new ResourceStaleError();
      if (await transaction.setStepState({ stepId: step.id, leaseToken: input.claim.leaseToken, status: 'running',
        result: { preparation: 'dispatching', binding, leaseToken: input.claim.leaseToken } }) === null) throw new ConflictError('Agent preparation lease is stale');
      return null;
    }) : null;
    if (previous !== null && 'completed' in previous) return { kind: 'completed', steps: [], completedStep: null, proposalComplete: false };
    let outcome: AgentActionExecutionResult | undefined;
    try {
      outcome = previous === null ? await this.actions.execute(context)
        : this.actions.restorePrepared?.(context, previous.payload);
    } catch (error: unknown) {
      // Only a durable provider inventory can prove there is no unknown dispatch.
      // Known response/released/no-reservation paths may resume after refill.
      if (atomicAutofill && await this.actions.canResumePreparation?.(context) === true) {
        await this.repository.transaction(async (transaction) => {
          requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
          const current = await transaction.findStepForUpdate(step.id);
          if (current === null || current.runId !== input.claim.run.id || current.status === 'completed') throw new ConflictError('Agent preparation step is stale');
          if (await transaction.setStepState({ stepId: step.id, leaseToken: input.claim.leaseToken, status: 'running',
            result: { preparation: 'paused', binding, leaseToken: input.claim.leaseToken } }) === null) throw new ConflictError('Agent preparation lease is stale');
        });
      }
      throw error;
    }
    if (outcome === undefined) throw new ValidationError('Prepared action restoration is unavailable');
    if (outcome.kind === 'prepared') {
      if (atomicAutofill && previous === null) await this.repository.transaction(async (transaction) => {
        requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
        if (await transaction.setStepState({ stepId: step.id, leaseToken: input.claim.leaseToken, status: 'running',
          result: { preparation: 'ready', binding, payload: outcome.payload, payloadHash: canonicalHash(outcome.payload) } }) === null) throw new ConflictError('Agent preparation lease is stale');
      });
      const terminal = await this.repository.transaction(async (transaction, client) => {
        requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
        const current = await transaction.findStepForUpdate(step.id);
        if (current?.status === 'completed') return false;
        if (current === null || current.runId !== input.claim.run.id) throw new ConflictError('Agent step is stale');
        if (atomicAutofill && readPreparation(current.result, binding) === null) throw new ConflictError('Prepared action is missing');
        if (atomicAutofill && snapshotRevision(await readCommandSnapshot(client, input.scope, command, this.mutation)) !== expectedRevision) throw new ResourceStaleError();
        const applied = await outcome.apply(client);
        if (command.operation === 'execute_work_action' && command.payload.action === 'delete_work') {
          if (transaction.completeApprovedWorkDeletion === undefined) {
            throw new ConflictError('Approved work deletion terminal receipt is unavailable');
          }
          await transaction.completeApprovedWorkDeletion({
            runId: input.claim.run.id,
            stepId: step.id,
            proposalId: input.proposal.id,
            actorUserId: input.scope.actorUserId,
            organizationId: input.scope.organizationId,
            workId: input.scope.workId,
            deletionId: requireWorkDeletionId(applied.result),
            leaseToken: input.claim.leaseToken,
            idempotencyKey: step.idempotencyKey,
            beforeRevision: expectedRevision,
            afterRevision: applied.afterRevision,
            result: applied.result,
            assistantMessage: '作品の削除要求を受け付けました。',
          });
          return true;
        }
        await transaction.completeStepWithReceipt({ stepId: step.id, leaseToken: input.claim.leaseToken,
          idempotencyKey: step.idempotencyKey, beforeRevision: expectedRevision, afterRevision: applied.afterRevision,
          result: applied.result, changes: applied.changes ?? [] });
        return false;
      });
      if (terminal) return { kind: 'terminal' };
      return { kind: 'completed', steps: [], completedStep: null, proposalComplete: false };
    }
    if (outcome.kind === 'waiting_job') {
      if (outcome.durablyLinked === true) return { kind: 'waiting_job', step };
      await this.repository.transaction(async (transaction, client) => {
        requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
        if (outcome.jobKind === 'episode_export') {
          if (command.operation !== 'execute_work_action' || command.payload.action !== 'export_episode'
            || outcome.result.workflow !== 'export_episode' || outcome.result.job_id !== outcome.jobId) {
            throw new ValidationError('Export wait does not match the approved command');
          }
          const exportJob = await client.query(`SELECT id FROM episode_export_jobs
            WHERE id=$1::uuid AND user_id=$2::uuid AND organization_id IS NOT DISTINCT FROM $3::uuid
              AND episode_id=$4::uuid AND idempotency_key=$5 FOR SHARE`,
          [outcome.jobId, input.scope.actorUserId, input.scope.organizationId, command.target_id, step.id]);
          if (exportJob.rowCount !== 1) throw new ConflictError('Export job does not belong to this step');
        } else {
          await transaction.linkGenerationJob({ stepId: step.id, jobId: outcome.jobId, attemptNumber: 0, purpose: 'initial' });
        }
        if (await transaction.setStepState({ stepId: step.id, leaseToken: input.claim.leaseToken,
          status: 'waiting_job', result: outcome.result }) === null) throw new ConflictError('Agent action step lease is stale');
        const locked = requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
        if (await transaction.transitionRun({ runId: locked.id, leaseToken: input.claim.leaseToken,
          expectedStateVersion: locked.stateVersion, status: 'waiting_job', waitReason: null,
          partialInfo: { waiting_step_id: step.id, job_id: outcome.jobId } }) === null) throw new ConflictError('Agent run transition is stale');
      });
      return { kind: 'waiting_job', step };
    }
    await this.repository.transaction(async (transaction) => {
      requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
      await transaction.completeStepWithReceipt({ stepId: step.id, leaseToken: input.claim.leaseToken,
        idempotencyKey: step.idempotencyKey, beforeRevision: item.baseRevision, afterRevision: outcome.afterRevision,
        result: outcome.result, changes: outcome.changes ?? [] });
    });
    const steps = await this.repository.listSteps({ ...input.scope, runId: input.claim.run.id });
    const current = steps.find((candidate) => candidate.id === step.id) ?? null;
    return { kind: 'completed', steps, completedStep: current,
      proposalComplete: input.proposal.items.every((proposalItem) => steps.some((candidate) => candidate.proposalItemId === proposalItem.id && isFinishedStep(candidate.status))) };
  }

  private async ensureSteps(input: AgentOperationExecutionContext): Promise<AgentStepRecord[]> {
    const proposalItemIds = new Set(input.proposal.items.map((item) => item.id));
    const allSteps = await this.repository.listSteps({ ...input.scope, runId: input.claim.run.id });
    const existing = allSteps.filter((step) => proposalItemIds.has(step.proposalItemId));
    if (existing.length > 0) {
      if (existing.length !== input.proposal.items.length) throw new ConflictError('Agent proposal steps are incomplete');
      return existing;
    }
    const ordinalOffset = allSteps.reduce((last,step) => Math.max(last,step.ordinal+1),0);
    return this.repository.transaction((transaction) => transaction.appendSteps(
      input.claim.run.id,
      input.claim.leaseToken,
      input.proposal.items.map((item) => ({
        id: item.id,
        proposalItemId: item.id,
        ordinal: ordinalOffset + item.ordinal,
        label: item.label,
        operation: item.operation,
        targetType: item.targetType,
        targetId: item.targetId,
        idempotencyKey: item.id,
      })),
    ));
  }

  private async executeMutation(
    input: AgentOperationExecutionContext,
    step: AgentStepRecord,
    item: AgentProposalItemRecord,
    command: Exclude<AgentCommand, { operation: 'generate_page' | 'generate_reference' | 'update_settings' }>,
    expectedRevision: string,
    prepared: PreparedAgentMutation,
  ): Promise<void> {
    await this.repository.transaction(async (transaction, client) => {
      requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
      const receipt = await this.mutation.execute(client, input.scope, command, expectedRevision, prepared);
      await transaction.completeStepWithReceipt({
        stepId: step.id,
        leaseToken: input.claim.leaseToken,
        idempotencyKey: step.idempotencyKey,
        beforeRevision: receipt.beforeRevision,
        afterRevision: receipt.afterRevision,
        result: receipt.result,
        changes: [changeFromReceipt(step, item, receipt)],
      });
    });
  }

  private async executeSettings(
    input: AgentOperationExecutionContext,
    step: AgentStepRecord,
    item: AgentProposalItemRecord,
    command: Extract<AgentCommand, { operation: 'update_settings' }>,
    expectedRevision: string,
  ): Promise<void> {
    const expectedVersion = parseSettingsRevision(expectedRevision);
    await this.repository.transaction(async (transaction) => {
      requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
      const updated = await transaction.applyChatSettings({
        runId: input.claim.run.id,
        leaseToken: input.claim.leaseToken,
        chatId: input.chat.id,
        expectedVersion,
        maxSelfRegenerations: command.payload.max_self_regenerations,
      });
      if (updated === null) throw new ResourceStaleError();
      const afterRevision = `settings:${updated.settingsVersion}`;
      const beforeSnapshot = { max_self_regenerations: input.chat.maxSelfRegenerations, settings_version: expectedVersion };
      const afterSnapshot = { max_self_regenerations: updated.maxSelfRegenerations, settings_version: updated.settingsVersion };
      await transaction.completeStepWithReceipt({
        stepId: step.id,
        leaseToken: input.claim.leaseToken,
        idempotencyKey: step.idempotencyKey,
        beforeRevision: expectedRevision,
        afterRevision,
        result: { chat_id: input.chat.id, max_self_regenerations: updated.maxSelfRegenerations },
        changes: [{
          id: step.id,
          label: item.label,
          resourceType: 'chat',
          resourceId: input.chat.id,
          ordinal: 0,
          beforeRevision: expectedRevision,
          afterRevision,
          beforeFingerprint: canonicalHash(beforeSnapshot),
          afterFingerprint: canonicalHash(afterSnapshot),
          beforeSnapshot,
          afterSnapshot,
          inverseCommand: { operation: 'update_settings', target_id: input.chat.id, payload: { max_self_regenerations: input.chat.maxSelfRegenerations } },
          dependsOn: item.dependsOn,
        }],
      });
    });
  }

  private async executeGeneration(
    input: AgentOperationExecutionContext,
    step: AgentStepRecord,
    item: AgentProposalItemRecord,
    command: Extract<AgentCommand, { operation: 'generate_page' | 'generate_reference' }>,
    dependencySteps: AgentStepRecord[],
    expectedRevision: string,
  ): Promise<AgentOperationExecutionResult> {
    const jobs = (await this.repository.listStepJobs({ ...input.scope, runId: input.claim.run.id }))
      .filter((job) => job.stepId === step.id);
    const continuationSteps = await this.readContinuations(input,item);
    const outcome = await this.generation.execute({
      scope: input.scope, chat: input.chat, claim: input.claim, step, item, command,
      dependencySteps, continuationSteps, approvedAmountCredits: item.amountCredits, expectedRevision,
      approvedGenerationBase:readApprovedGenerationBase(item.command),
      approvedGenerationTerms:readApprovedGenerationTerms(item.command),jobs,
    });
    if (outcome.kind === 'additional_credit') return { kind: 'additional_credit', step, plan: outcome.plan };
    if (outcome.kind === 'waiting_job') {
      await this.repository.transaction(async (transaction) => {
        requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
        await transaction.linkGenerationJob({ stepId: step.id, jobId: outcome.jobId, attemptNumber: outcome.attemptNumber, purpose: outcome.purpose });
        const waiting = await transaction.setStepState({ stepId: step.id, leaseToken: input.claim.leaseToken, status: 'waiting_job', result: outcome.result });
        if (waiting === null) throw new ConflictError('Agent generation step lease is stale');
        const locked = requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
        if (await transaction.transitionRun({ runId: locked.id, leaseToken: input.claim.leaseToken,
          expectedStateVersion: locked.stateVersion, status: 'waiting_job', waitReason: null,
          partialInfo: { waiting_step_id: step.id, job_id: outcome.jobId } }) === null) throw new ConflictError('Agent run transition is stale');
      });
      return { kind: 'waiting_job', step };
    }
    await this.repository.transaction(async (transaction) => {
      requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
      await transaction.completeStepWithReceipt({
        stepId: step.id, leaseToken: input.claim.leaseToken, idempotencyKey: step.idempotencyKey,
        beforeRevision: item.baseRevision, afterRevision: outcome.afterRevision,
        result: outcome.result, changes: outcome.kind === 'completed' ? outcome.changes ?? [] : [],
      });
      // A fresh approval creates a new paid attempt, but fulfills the original
      // logical operation. Dependent steps read the final candidate receipt;
      // a restart must never launch the old attempt again.
      for (const ancestor of continuationSteps) {
        await transaction.completeStepWithReceipt({
          stepId:ancestor.id,leaseToken:input.claim.leaseToken,idempotencyKey:ancestor.idempotencyKey,
          beforeRevision:ancestor.beforeRevision,afterRevision:outcome.afterRevision,
          result:{...outcome.result,fulfilled_by_step_id:step.id},changes:[],
        });
      }
      if (outcome.kind === 'waiting_adoption') {
        const locked = requireActiveRun(await transaction.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken }));
        if (await transaction.transitionRun({ runId: locked.id, leaseToken: input.claim.leaseToken,
          expectedStateVersion: locked.stateVersion, status: 'waiting_user', waitReason: 'image_adoption',
          partialInfo: { waiting_step_id: step.id, artifact_id: outcome.artifactId } }) === null) throw new ConflictError('Agent run transition is stale');
      }
    });
    if (outcome.kind === 'waiting_adoption') return { kind: 'waiting_adoption', step, artifactId: outcome.artifactId };
    const allSteps = await this.repository.listSteps({ ...input.scope, runId: input.claim.run.id });
    const itemIds = new Set(input.proposal.items.map((proposalItem) => proposalItem.id));
    const steps = allSteps.filter((candidate) => itemIds.has(candidate.proposalItemId));
    return { kind: 'completed', steps,
      completedStep: steps.find((candidate) => candidate.id === step.id) ?? null,
      proposalComplete: steps.every((candidate) => isFinishedStep(candidate.status)) };
  }

  private async readContinuations(input: AgentOperationExecutionContext, item: AgentProposalItemRecord): Promise<AgentStepRecord[]> {
    const steps = await this.repository.listSteps({...input.scope,runId:input.claim.run.id});
    const ancestors: AgentStepRecord[] = [];
    const seen = new Set<string>();
    let next = readGenerationContinuation(item.command);
    while (next !== null) {
      if (seen.has(next) || seen.size >= 32) throw new ConflictError('Generation continuation chain is invalid');
      seen.add(next);
      const step = steps.find((candidate) => candidate.id === next);
      if (step === undefined || step.operation !== item.operation || step.status === 'completed') throw new ConflictError('Generation continuation is unavailable');
      ancestors.push(step);
      const proposal = await this.repository.findProposalForItem({...input.scope,proposalItemId:step.proposalItemId});
      const previous = proposal?.items.find((candidate) => candidate.id === step.proposalItemId);
      if (previous === undefined || proposal?.status !== 'approved') throw new ConflictError('Generation continuation approval is unavailable');
      next = readGenerationContinuation(previous.command);
    }
    return ancestors;
  }
}

function expectedRevisionFor(
  item: AgentProposalItemRecord,
  items: AgentProposalItemRecord[],
  dependencies: AgentStepRecord[],
): string {
  const itemById = new Map(items.map((candidate) => [candidate.id, candidate]));
  const chained = dependencies
    .filter((step) => itemById.get(step.proposalItemId)?.baseRevision === item.baseRevision && step.afterRevision !== null)
    .sort((left, right) => left.ordinal - right.ordinal)
    .at(-1);
  return chained?.afterRevision ?? item.baseRevision;
}

function changeFromReceipt(
  step: AgentStepRecord, item: AgentProposalItemRecord, receipt: AgentMutationReceipt,
): AgentChangeItemInput {
  return {
    id: step.id,
    label: item.label,
    resourceType: item.targetType,
    resourceId: receipt.after.id,
    ordinal: 0,
    beforeRevision: receipt.beforeRevision,
    afterRevision: receipt.afterRevision,
    beforeFingerprint: receipt.beforeFingerprint,
    afterFingerprint: receipt.afterFingerprint,
    beforeSnapshot: receipt.before,
    afterSnapshot: receipt.after,
    inverseCommand: { operation: 'restore_snapshot', resource_id: receipt.after.id },
    dependsOn: item.dependsOn,
  };
}

function parseSettingsRevision(revision: string): number {
  const match = /^settings:(\d+)$/u.exec(revision);
  if (match === null) throw new ValidationError('Invalid agent settings revision');
  return Number(match[1]);
}

function requireActiveRun<T extends { cancelRequestedAt: Date | null }>(run: T | null): T {
  if (run === null) throw new ConflictError('Agent run lease is stale');
  if (run.cancelRequestedAt !== null) throw new ConflictError('Agent run cancellation was requested');
  return run;
}

function isFinishedStep(status: AgentStepRecord['status']): boolean {
  return ['completed', 'failed', 'skipped', 'cancelled', 'undo_completed', 'undo_conflict'].includes(status);
}

function readPreparation(value: unknown, binding: string, allowUnfinished = false): { payload: unknown } | null {
  if (typeof value !== 'object' || value === null || !('preparation' in value)) return null;
  if (!('binding' in value) || value.binding !== binding) throw new ResourceStaleError();
  if (allowUnfinished && (value.preparation === 'dispatching' || value.preparation === 'paused')) return null;
  if (value.preparation !== 'ready') throw new ConflictError('Autofill provider outcome is uncertain; reconciliation is required before retry');
  if (!('payload' in value) || !('payloadHash' in value) || canonicalHash(value.payload) !== value.payloadHash) throw new ValidationError('Prepared action payload is invalid');
  return { payload: value.payload };
}

function unfinishedPreparation(value: unknown): { paused: boolean; leaseToken: string | null } | null {
  if (typeof value !== 'object' || value === null || !('preparation' in value)
    || (value.preparation !== 'paused' && value.preparation !== 'dispatching')) return null;
  return { paused: value.preparation === 'paused', leaseToken: 'leaseToken' in value && typeof value.leaseToken === 'string' ? value.leaseToken : null };
}

function requireWorkDeletionId(result: Record<string, unknown>): string {
  const deletionId = result.deletion_id;
  if (typeof deletionId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(deletionId)) {
    throw new ValidationError('Work deletion receipt is invalid');
  }
  return deletionId;
}
