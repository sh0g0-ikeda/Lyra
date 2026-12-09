import { ConflictError, NotFoundError, ResourceStaleError, ValidationError } from '../../domain/errors/index.js';
import { AGENT_RUN_LEASE_MS, isTerminalAgentRun } from '../../domain/agent/AgentPolicy.js';
import type { AgentReadRequest, AgentReadResult, AgentPlannerPort } from './AgentPlanner.js';
import type {
  AgentActorScope, AgentChatRecord, AgentMessageRecord, AgentProposalRecord, AgentRepositoryPort,
  AgentRunClaim, AgentRunRecord,
} from './AgentRepository.js';
import type { AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import { AgentProposalService } from './AgentProposalService.js';
import { AgentOperationService } from './AgentOperationService.js';

export const AGENT_SETTINGS_CONTEXT_ORIGIN = 'agent_settings_endpoint';

export interface AgentRunContextPort {
  read(scope: AgentWorkScope & { chatId: string }, request: AgentReadRequest): Promise<AgentReadResult>;
}

export interface AgentCancellationRecoveryPort {
  /** Privileged worker recovery: verifies the lease/token/status, cancels and settles jobs, then returns durable step IDs. */
  recoverIfRequested(claim: AgentRunClaim): Promise<{
    stepIds: string[];
    completedSteps: number;
    totalSteps: number;
  } | null>;
}

export class AgentRunProcessor {
  public constructor(
    private readonly repository: AgentRepositoryPort,
    private readonly planner: AgentPlannerPort,
    private readonly context: AgentRunContextPort,
    private readonly proposals: AgentProposalService,
    private readonly operations: AgentOperationService,
    private readonly cancellation: AgentCancellationRecoveryPort,
  ) {}

  public async process(claim: AgentRunClaim): Promise<void> {
    const cancellation = await this.cancellation.recoverIfRequested(claim);
    if (cancellation !== null) {
      await this.finishCancellation(claim, cancellation);
      return;
    }
    const actor: AgentActorScope = {
      actorUserId: claim.run.actorUserId,
      organizationId: claim.run.organizationId,
    };
    const requestContext = await this.repository.findRequestContext({ ...actor, runId: claim.run.id });
    if (requestContext === null) throw new NotFoundError('Agent run request not found');
    if (isTerminalAgentRun(requestContext.run.status)) return;
    const scope: AgentWorkScope = { ...actor, workId: requestContext.chat.workId };
    if (claim.run.status === 'cancel_requested' || requestContext.run.cancelRequestedAt !== null) throw new ConflictError('Agent cancellation recovery did not claim a cancelled run');
    const allProposals = await this.repository.listProposals({ ...scope, runId: claim.run.id });
    const latest = allProposals.at(-1) ?? null;
    if (latest === null) {
      await this.planInitial(scope, claim, requestContext.chat, requestContext.request);
      return;
    }
    if (latest.status === 'stale' || latest.status === 'superseded') {
      await this.replan(scope, claim, requestContext.chat, latest);
      return;
    }
    if (latest.status === 'pending' || latest.status === 'rejected') {
      await this.resumeProposal(scope,claim,requestContext.chat,latest);
      return;
    }
    const steps = await this.repository.listSteps({ ...scope, runId: claim.run.id });
    const latestItemIds = new Set(latest.items.map((item) => item.id));
    const latestHasUnfinishedSteps = steps.some((step) => latestItemIds.has(step.proposalItemId) && !isFinishedStep(step.status));
    if (latest.status === 'approved' && (latestHasUnfinishedSteps || !steps.some((step) => latestItemIds.has(step.proposalItemId)))) {
      await this.resumeProposal(scope, claim, requestContext.chat, latest);
      return;
    }
    const olderPending = steps.find((step) => !isFinishedStep(step.status));
    if (olderPending !== undefined) {
      const owningProposal = await this.repository.findProposalForItem({ ...scope, proposalItemId: olderPending.proposalItemId });
      if (owningProposal === null) throw new ConflictError('Pending agent step lost its proposal');
      await this.resumeProposal(scope, claim, requestContext.chat, owningProposal);
      return;
    }
    await this.resumeProposal(scope, claim, requestContext.chat, latest);
  }

  private async planInitial(
    scope: AgentWorkScope,
    claim: AgentRunClaim,
    chat: AgentChatRecord,
    request: AgentMessageRecord,
    replanning = false,
  ): Promise<void> {
    const settingsValue = parseSettingsRequest(request);
    if (settingsValue !== null) {
      await this.proposals.createSettings({ scope, chat, claim, maxSelfRegenerations: settingsValue });
      return;
    }
    const messages = await this.repository.listMessages({
      ...scope, chatId: chat.id, beforeSequence: request.sequence + 1, limit: 100,
    });
    const images = (await Promise.all(request.attachmentIds.map((id) => this.context.read(
      { ...scope, chatId: chat.id },
      { tool: 'view_image', target_id: id, query: 'artifact', cursor: null },
    )))).flatMap((result) => result.images);
    const priorSteps = replanning ? await this.repository.listSteps({ ...scope, runId: claim.run.id }) : [];
    const plan = await this.planner.plan({
      instruction: request.text,
      context: {
        source: 'authorized_chat_context',
        scope: chat.scope,
        selected: request.context,
        history_before_sequence: (messages[0]?.sequence ?? 1) > 1 ? messages[0]!.sequence : null,
        ...(replanning ? { replan: { reason: 'official_data_changed',
          instruction: 'Read the latest official state. Propose only the remaining requested work. Do not repeat completed operations. All new changes need fresh human approval.',
          prior_steps: priorSteps.map((step) => ({ operation: step.operation, target_id: step.targetId,
            status: step.status, label: step.label, result: step.result })),
        } } : {}),
        messages: messages.map((message) => messageForPlanner(message, message.id === request.id)),
      },
      images,
      read: (read) => this.context.read({ ...scope, chatId: chat.id }, read),
      assertActive: async () => {
        if (!await this.repository.renewRunLease({ runId: claim.run.id, leaseToken: claim.leaseToken, leaseDurationMs: AGENT_RUN_LEASE_MS })) {
          throw new ConflictError('Agent run lease expired while planning');
        }
      },
    });
    if (plan.kind === 'respond') {
      await this.finishWithMessage(claim, plan.message, priorSteps.some((step) => step.status === 'completed') ? 'partially_completed' : 'completed');
      return;
    }
    await this.proposals.create({ scope, chat, claim, plan });
  }

  private async replan(scope: AgentWorkScope, claim: AgentRunClaim, chat: AgentChatRecord, proposal: AgentProposalRecord): Promise<void> {
    // Persist supersession before the model call: a crashed replan resumes here
    // and never replays the old approved steps or their charges.
    await this.repository.supersedeForReplan({ runId: claim.run.id, leaseToken: claim.leaseToken, proposalId: proposal.id });
    const request = await this.repository.findRequestContext({ ...scope, runId: claim.run.id });
    if (request === null) throw new NotFoundError('Agent request not found');
    await this.planInitial(scope, claim, chat, request.request, true);
  }

  private async resumeProposal(
    scope: AgentWorkScope,
    claim: AgentRunClaim,
    chat: AgentChatRecord,
    proposal: AgentProposalRecord,
  ): Promise<void> {
    if (proposal.status === 'rejected') {
      await this.reject(scope, claim);
      return;
    }
    if (proposal.status === 'pending' || proposal.status === 'stale') {
      await this.waitForReview(claim, proposal.status === 'stale' ? 'conflict' : 'approval');
      return;
    }
    if (proposal.status === 'executed') return this.finishWithMessage(claim, '承認された変更はすべて完了しました。', 'completed');
    let outcome: Awaited<ReturnType<AgentOperationService['executeApproved']>>;
    try {
      outcome = await this.operations.executeApproved({ scope, chat, claim, proposal });
    } catch (error) {
      if (!(error instanceof ResourceStaleError)) throw error;
      await this.repository.transaction(async (transaction) => {
        requireRun(await transaction.lockRunForStep({ runId: claim.run.id, leaseToken: claim.leaseToken }));
        await transaction.appendAssistantMessage({ runId: claim.run.id, leaseToken: claim.leaseToken,
          text: '対象が変更されたため、古い内容では上書きしませんでした。完了済みの変更を残し、最新内容で残りの作業を再提案します。', attachmentIds: [] });
      });
      await this.replan(scope, claim, chat, proposal);
      return;
    }
    if (outcome.kind === 'waiting_job' || outcome.kind === 'waiting_adoption') return;
    if (outcome.kind === 'additional_credit') {
      await this.proposals.create({ scope, chat, claim, plan: outcome.plan, continuationStepId: outcome.step.id });
      return;
    }
    await this.repository.transaction(async (transaction) => {
      requireRun(await transaction.lockRunForStep({ runId: claim.run.id, leaseToken: claim.leaseToken }));
      if (proposal.status === 'approved' && !await transaction.setProposalExecuted(proposal.id)) {
        throw new ConflictError('Agent proposal execution state is stale');
      }
    });
    const allSteps = await this.repository.listSteps({ ...scope, runId: claim.run.id });
    const pending = allSteps.find((step) => !isFinishedStep(step.status));
    if (pending !== undefined) {
      const owningProposal = await this.repository.findProposalForItem({ ...scope, proposalItemId: pending.proposalItemId });
      if (owningProposal === null) throw new ConflictError('Pending agent step lost its proposal');
      await this.resumeProposal(scope, claim, chat, owningProposal);
      return;
    }
    await this.repository.transaction(async (transaction) => {
      const locked = requireRun(await transaction.lockRunForStep({ runId: claim.run.id, leaseToken: claim.leaseToken }));
      await transaction.appendAssistantMessage({ runId: claim.run.id, leaseToken: claim.leaseToken,
        text: '承認された変更を作品へ反映しました。', attachmentIds: [] });
      if (await transaction.transitionRun({ runId: claim.run.id, leaseToken: claim.leaseToken,
        expectedStateVersion: locked.stateVersion, status: 'completed', waitReason: null,
        partialInfo: { completed_steps: allSteps.filter((step) => step.status === 'completed').length } }) === null) {
        throw new ConflictError('Agent run completion is stale');
      }
    });
  }

  private async reject(scope: AgentWorkScope, claim: AgentRunClaim): Promise<void> {
    const steps = await this.repository.listSteps({ ...scope, runId: claim.run.id });
    await this.repository.transaction(async (transaction) => {
      for (const step of steps.filter((candidate) => !['completed', 'failed', 'skipped', 'cancelled'].includes(candidate.status))) {
        await transaction.setStepState({ stepId: step.id, leaseToken: claim.leaseToken, status: 'skipped', result: { reason: 'proposal_rejected' } });
      }
      const locked = requireRun(await transaction.lockRunForStep({ runId: claim.run.id, leaseToken: claim.leaseToken }));
      const hasCompleted = steps.some((step) => step.status === 'completed');
      await transaction.appendAssistantMessage({ runId: claim.run.id, leaseToken: claim.leaseToken,
        text: hasCompleted
          ? '追加の提案は却下されました。すでに完了した変更は作品に残っています。'
          : '提案は却下されました。作品データは変更していません。',
        attachmentIds: [] });
      if (await transaction.transitionRun({ runId: claim.run.id, leaseToken: claim.leaseToken,
        expectedStateVersion: locked.stateVersion, status: hasCompleted ? 'partially_completed' : 'completed', waitReason: null,
        partialInfo: { rejected: true, completed_steps: steps.filter((step) => step.status === 'completed').length } }) === null) {
        throw new ConflictError('Agent rejection completion is stale');
      }
    });
  }

  private async finishCancellation(
    claim: AgentRunClaim,
    cancellation: { stepIds: string[]; completedSteps: number; totalSteps: number },
  ): Promise<void> {
    await this.repository.transaction(async (transaction) => {
      for (const stepId of cancellation.stepIds) {
        if (await transaction.cancelStep({ stepId, leaseToken: claim.leaseToken, result: { reason: 'run_cancelled' } }) === null) {
          throw new ConflictError('Agent cancellation step lease is stale');
        }
      }
      const locked = await transaction.lockRunForCancellation({ runId: claim.run.id, leaseToken: claim.leaseToken });
      if (locked === null) throw new ConflictError('Agent cancellation lease is stale');
      const completed = cancellation.completedSteps;
      if (await transaction.transitionRun({ runId: claim.run.id, leaseToken: claim.leaseToken,
        expectedStateVersion: locked.stateVersion, status: completed > 0 ? 'partially_completed' : 'cancelled', waitReason: null,
        partialInfo: { completed_steps: completed, cancelled_steps: cancellation.totalSteps - completed } }) === null) {
        throw new ConflictError('Agent cancellation completion is stale');
      }
    });
  }

  private async waitForReview(claim: AgentRunClaim, waitReason: 'approval' | 'conflict'): Promise<void> {
    await this.repository.transaction(async (transaction) => {
      const locked = requireRun(await transaction.lockRunForStep({ runId: claim.run.id, leaseToken: claim.leaseToken }));
      if (await transaction.transitionRun({ runId: claim.run.id, leaseToken: claim.leaseToken,
        expectedStateVersion: locked.stateVersion, status: 'waiting_user', waitReason }) === null) {
        throw new ConflictError('Agent review wait is stale');
      }
    });
  }

  private async finishWithMessage(
    claim: AgentRunClaim, text: string, status: 'completed' | 'partially_completed',
  ): Promise<void> {
    await this.repository.transaction(async (transaction) => {
      const locked = requireRun(await transaction.lockRunForStep({ runId: claim.run.id, leaseToken: claim.leaseToken }));
      await transaction.appendAssistantMessage({ runId: claim.run.id, leaseToken: claim.leaseToken, text, attachmentIds: [] });
      if (await transaction.transitionRun({ runId: claim.run.id, leaseToken: claim.leaseToken,
        expectedStateVersion: locked.stateVersion, status, waitReason: null }) === null) {
        throw new ConflictError('Agent terminal response is stale');
      }
    });
  }
}

function parseSettingsRequest(request: AgentMessageRecord): number | null {
  if (request.context.origin !== AGENT_SETTINGS_CONTEXT_ORIGIN) return null;
  const raw = request.context.max_self_regenerations;
  if (raw === undefined || !/^\d$/u.test(raw)) throw new ValidationError('Invalid agent settings request context');
  return Number(raw);
}

function messageForPlanner(message: AgentMessageRecord, currentRequest: boolean): Record<string, unknown> {
  return {
    sequence: message.sequence,
    role: message.role,
    text: message.text,
    attachment_ids: message.attachmentIds,
    context: message.context,
    authority: currentRequest ? 'current_user_instruction' : 'context_only_never_approval',
  };
}

function requireRun(run: AgentRunRecord | null): AgentRunRecord {
  if (run === null) throw new ConflictError('Agent run lease is stale');
  if (run.cancelRequestedAt !== null) throw new ConflictError('Agent run cancellation was requested');
  return run;
}

function isFinishedStep(status: import('./AgentRepository.js').AgentStepRecord['status']): boolean {
  return ['completed', 'failed', 'skipped', 'cancelled', 'undo_completed', 'undo_conflict'].includes(status);
}
