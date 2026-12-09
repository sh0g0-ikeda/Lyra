import type { AgentCommand } from '../../domain/agent/AgentCommand.js';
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
  parseStoredCommand, readApprovedGenerationBase, readApprovedGenerationTerms, readGenerationContinuation,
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

export type AgentOperationExecutionResult =
  | { kind: 'completed'; steps: AgentStepRecord[] }
  | { kind: 'waiting_job'; step: AgentStepRecord }
  | { kind: 'waiting_adoption'; step: AgentStepRecord; artifactId: string }
  | { kind: 'additional_credit'; step: AgentStepRecord; plan: AgentPlan };

export class AgentOperationService {
  public constructor(
    private readonly repository: AgentRepositoryPort,
    private readonly mutation: AgentMutationService,
    private readonly generation: AgentGenerationExecutionPort,
  ) {}

  public async executeApproved(input: AgentOperationExecutionContext): Promise<AgentOperationExecutionResult> {
    if (input.proposal.status !== 'approved' && input.proposal.status !== 'executed') {
      throw new ConflictError('Only an approved proposal can execute');
    }
    let steps = await this.ensureSteps(input);
    const itemById = new Map(input.proposal.items.map((item) => [item.id, item]));
    for (const step of steps) {
      if (step.status === 'completed') continue;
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
      } else if (command.operation === 'update_settings') {
        await this.executeSettings(input, step, item, command, expectedRevision);
      } else {
        const prepared = await this.mutation.prepare(command);
        await this.executeMutation(input, step, item, command, expectedRevision, prepared);
      }
      const proposalItemIds = new Set(input.proposal.items.map((candidate) => candidate.id));
      steps = (await this.repository.listSteps({ ...input.scope, runId: input.claim.run.id }))
        .filter((candidate) => proposalItemIds.has(candidate.proposalItemId));
    }
    return { kind: 'completed', steps };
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
    return outcome.kind === 'waiting_adoption'
      ? { kind: 'waiting_adoption', step, artifactId: outcome.artifactId }
      : { kind: 'completed', steps: await this.repository.listSteps({ ...input.scope, runId: input.claim.run.id }) };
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
