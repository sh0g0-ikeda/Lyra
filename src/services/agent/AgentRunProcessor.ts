import { randomUUID } from 'node:crypto';
import type { AgentCommand, AgentWorkActionCommand } from '../../domain/agent/AgentCommand.js';
import { ORIHIME_BUDGET_LIMIT_MESSAGE, ORIHIME_OUTPUT_INCOMPLETE_MESSAGE } from '../../domain/agent/OrihimeBudget.js';
import { ConflictError, NotFoundError, ResourceStaleError, ValidationError } from '../../domain/errors/index.js';
import { z } from 'zod';
import { parseAgentCommand } from '../../domain/agent/AgentCommand.js';
import { AGENT_RUN_LEASE_MS, isTerminalAgentRun } from '../../domain/agent/AgentPolicy.js';
import type { AgentReadRequest, AgentReadResult, AgentPlannerPort, AgentPlan } from './AgentPlanner.js';
import type {
  AgentActorScope, AgentChatRecord, AgentMessageRecord, AgentProposalRecord, AgentRepositoryPort,
  AgentRunClaim, AgentRunRecord,
} from './AgentRepository.js';
import type { AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import { assertOrihimePageCountPolicy } from '../../domain/agent/OrihimePageCountPolicy.js';
import { AgentProposalService, parseStoredCommand } from './AgentProposalService.js';
import { AgentOperationService } from './AgentOperationService.js';
import type { AgentChoiceCreationPort } from './AgentChoiceService.js';

import { presentOrihimeMessage } from './OrihimeStoryDialogue.js';

export const AGENT_SETTINGS_CONTEXT_ORIGIN = 'agent_settings_endpoint';
const requiredFollowupSchema = z.object({
  message: z.string().min(1).max(16000), summary: z.string().min(1).max(4000), impact: z.string().min(1).max(8000),
  operation: z.object({ id: z.string().uuid(), label: z.string().min(1).max(500), command: z.unknown() }).strict(),
}).strict();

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

export interface AgentExecutionContextPort {
  run<T>(context: {
    actorUserId: string;
    organizationId: string | null;
    workId: string;
    chatId: string;
    runId: string;
    stepId: string | null;
    phase: 'planning' | 'tool_execution';
    protocolVersion: 1 | 2;
    metered: boolean;
    trustedOrigin: 'orihime_v2' | null;
  }, operation: () => Promise<T>): Promise<T>;
}

export interface AgentExecutionProtocol {
  protocolVersion: 1 | 2;
  metered: boolean;
  trustedOrigin: 'orihime_v2' | null;
}

export class AgentRunProcessor {
  public constructor(
    private readonly repository: AgentRepositoryPort,
    private readonly planner: AgentPlannerPort,
    private readonly context: AgentRunContextPort,
    private readonly proposals: AgentProposalService,
    private readonly operations: AgentOperationService,
    private readonly cancellation: AgentCancellationRecoveryPort,
    private readonly executionContext?: AgentExecutionContextPort,
    private readonly choices?: AgentChoiceCreationPort,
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
    const executionProtocol = resolveAgentExecutionProtocol(requestContext.request.context);
    try {
      if (claim.run.status === 'cancel_requested' || requestContext.run.cancelRequestedAt !== null) throw new ConflictError('Agent cancellation recovery did not claim a cancelled run');
      if (executionProtocol.metered && await this.ensureRequiredApproval(scope, claim, requestContext.chat)) return;
      if (executionProtocol.metered && await this.ensureStoryPageEstimate(scope, claim, requestContext.chat, executionProtocol)) return;
      const allProposals = await this.repository.listProposals({ ...scope, runId: claim.run.id });
      const latest = allProposals.at(-1) ?? null;
      if (latest === null) {
        await this.planInitial(scope, claim, requestContext.chat, requestContext.request, false, requestContext.choiceFollowUps ?? []);
        return;
      }
      if (latest.status === 'stale' || latest.status === 'superseded') {
        await this.replan(scope, claim, requestContext.chat, latest);
        return;
      }
      if (latest.status === 'pending' || latest.status === 'rejected') {
        await this.resumeProposal(scope, claim, requestContext.chat, latest, executionProtocol);
        return;
      }
      const steps = await this.repository.listSteps({ ...scope, runId: claim.run.id });
      const latestItemIds = new Set(latest.items.map((item) => item.id));
      const latestHasUnfinishedSteps = steps.some((step) => latestItemIds.has(step.proposalItemId) && !isFinishedStep(step.status));
      if (latest.status === 'approved' && (latestHasUnfinishedSteps || !steps.some((step) => latestItemIds.has(step.proposalItemId)))) {
        await this.resumeProposal(scope, claim, requestContext.chat, latest, executionProtocol);
        return;
      }
      // Adoption may complete the step in the user's transaction while the
      // worker is asleep. Resume the model after that receipt as well; otherwise
      // a multi-page request would stop after adopting its first image.
      const latestSteps = steps.filter((step) => latestItemIds.has(step.proposalItemId));
      if (executionProtocol.metered && this.planner.next !== undefined
        && (latest.status === 'approved' || latest.status === 'executed')
        && latestSteps.length === latest.items.length && latestSteps.every((step) => isFinishedStep(step.status))) {
        await this.decideAfterTool(scope, claim, requestContext.chat, latest, latestSteps);
        return;
      }
      const olderPending = steps.find((step) => !isFinishedStep(step.status));
      if (olderPending !== undefined) {
        const owningProposal = await this.repository.findProposalForItem({ ...scope, proposalItemId: olderPending.proposalItemId });
        if (owningProposal === null) throw new ConflictError('Pending agent step lost its proposal');
        await this.resumeProposal(scope, claim, requestContext.chat, owningProposal, executionProtocol);
        return;
      }
      await this.resumeProposal(scope, claim, requestContext.chat, latest, executionProtocol);
    } catch (error) {
      const budgetPause = executionProtocol.metered ? classifyAgentBudgetPause(error) : null;
      if (budgetPause === null) throw error;
      await this.pauseForBudget(claim, budgetPause);
    }
  }

  private async planInitial(
    scope: AgentWorkScope,
    claim: AgentRunClaim,
    chat: AgentChatRecord,
    request: AgentMessageRecord,
    replanning = false,
    choiceFollowUps: readonly AgentMessageRecord[] = [],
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
    const plannerRequest = buildAgentPlannerRequest(request, choiceFollowUps);
    const plan = await this.withExecutionContext(scope, chat, claim, null, 'planning',
      resolveAgentExecutionProtocol(request.context), () => this.planner.plan({
      instruction: plannerRequest.instruction,
      context: {
        source: 'authorized_chat_context',
        scope: chat.scope,
        selected: request.context,
        control_context: claim.run.partialInfo,
        history_before_sequence: (messages[0]?.sequence ?? 1) > 1 ? messages[0]!.sequence : null,
        ...(replanning ? { replan: { reason: 'official_data_changed',
          instruction: 'Read the latest official state. Propose only the remaining requested work. Do not repeat completed operations. All new changes need fresh human approval.',
          prior_steps: priorSteps.map((step) => ({ operation: step.operation, target_id: step.targetId,
            status: step.status, label: step.label, result: step.result })),
        } } : {}),
        messages: [...messages.map((message) => messageForPlanner(message,
          message.id === request.id ? 'current_user_instruction' : 'context_only_never_approval')),
          ...choiceFollowUps.map((message) => messageForPlanner(message, 'current_user_followup'))],
        current_user_followups: plannerRequest.followUps,
      },
      images,
      read: (read) => this.context.read({ ...scope, chatId: chat.id }, read),
      assertActive: async () => {
        if (!await this.repository.renewRunLease({ runId: claim.run.id, leaseToken: claim.leaseToken, leaseDurationMs: AGENT_RUN_LEASE_MS })) {
          throw new ConflictError('Agent run lease expired while planning');
        }
      },
      }));
    if (plan.kind === 'respond') {
      await this.finishWithMessage(claim, plan.message, priorSteps.some((step) => step.status === 'completed') ? 'partially_completed' : 'completed', resolveAgentExecutionProtocol(request.context).metered);
      return;
    }
    if (plan.kind === 'choose') {
      if (this.choices === undefined || plan.choices === undefined) throw new ValidationError('Agent choice service is unavailable');
      await this.choices.create({ claim, prompt: plan.message, choices: plan.choices });
      return;
    }
    const protocol = resolveAgentExecutionProtocol(request.context);
    const proposal = await this.proposals.create({ scope, chat, claim, plan, automatic: shouldAutomaticallyApplyAgentPlan(plan, protocol),
      protocolVersion: protocol.protocolVersion });
    if (proposal.status === 'approved') await this.resumeProposal(scope, claim, chat, proposal, protocol);
  }

  private async replan(scope: AgentWorkScope, claim: AgentRunClaim, chat: AgentChatRecord, proposal: AgentProposalRecord): Promise<void> {
    // Persist supersession before the model call: a crashed replan resumes here
    // and never replays the old approved steps or their charges.
    await this.repository.supersedeForReplan({ runId: claim.run.id, leaseToken: claim.leaseToken, proposalId: proposal.id });
    const request = await this.repository.findRequestContext({ ...scope, runId: claim.run.id });
    if (request === null) throw new NotFoundError('Agent request not found');
    await this.planInitial(scope, claim, chat, request.request, true, request.choiceFollowUps ?? []);
  }

  private async resumeProposal(
    scope: AgentWorkScope,
    claim: AgentRunClaim,
    chat: AgentChatRecord,
    proposal: AgentProposalRecord,
    executionProtocol: AgentExecutionProtocol,
    selectedItemId?: string,
  ): Promise<void> {
    if (proposal.status === 'rejected') {
      await this.reject(scope, claim);
      return;
    }
    if (proposal.status === 'pending' || proposal.status === 'stale') {
      await this.waitForReview(claim, proposal.status === 'stale' ? 'conflict' : 'approval');
      return;
    }
    if (proposal.status === 'executed') return this.finishWithMessage(claim, '承認された変更はすべて完了しました。', 'completed', executionProtocol.metered);
    // Previously approved v2 commands also obey the trusted estimator boundary.
    if (executionProtocol.metered) proposal.items.forEach(item => assertOrihimePageCountPolicy(parseStoredCommand(item.command)));
    let outcome: Awaited<ReturnType<AgentOperationService['executeApproved']>>;
    try {
      const selectedStep = selectedItemId === undefined ? null
        : (await this.repository.listSteps({ ...scope, runId: claim.run.id }))
          .find((step) => step.proposalItemId === selectedItemId)?.id ?? null;
      outcome = await this.withExecutionContext(scope, chat, claim, selectedStep, 'tool_execution',
        executionProtocol, () => this.operations.executeApproved({ scope,
          chat: effectiveAgentChat(chat, executionProtocol), claim, proposal }, selectedItemId));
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
    if (outcome.kind === 'terminal' || outcome.kind === 'waiting_job' || outcome.kind === 'waiting_adoption') return;
    if (outcome.kind === 'additional_credit') {
      await this.proposals.create({ scope, chat, claim, plan: outcome.plan, continuationStepId: outcome.step.id });
      return;
    }
    if (executionProtocol.metered && await this.ensureRequiredApproval(scope, claim, chat)) return;
    if (executionProtocol.metered && await this.ensureStoryPageEstimate(scope, claim, chat, executionProtocol)) return;
    if (this.planner.next !== undefined && outcome.completedStep !== null) {
      await this.decideAfterTool(scope, claim, chat, proposal, outcome.steps);
      return;
    }
    if (!outcome.proposalComplete) {
      await this.resumeProposal(scope, claim, chat, proposal, executionProtocol);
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
      await this.resumeProposal(scope, claim, chat, owningProposal, executionProtocol);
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

  private async decideAfterTool(
    scope: AgentWorkScope,
    claim: AgentRunClaim,
    chat: AgentChatRecord,
    proposal: AgentProposalRecord,
    proposalSteps: import('./AgentRepository.js').AgentStepRecord[],
  ): Promise<void> {
    if (this.planner.next === undefined) return;
    const requestContext = await this.repository.findRequestContext({ ...scope, runId: claim.run.id });
    if (requestContext === null) throw new NotFoundError('Agent run request not found');
    const messages = await this.repository.listMessages({ ...scope, chatId: chat.id,
      beforeSequence: requestContext.request.sequence + 1, limit: 100 });
    const allSteps = await this.repository.listSteps({ ...scope, runId: claim.run.id });
    const stepByItem = new Map(proposalSteps.map((step) => [step.proposalItemId, step]));
    const approvedOperations = proposal.items.filter((item) => {
      const step = stepByItem.get(item.id);
      if (step === undefined || isFinishedStep(step.status)) return false;
      return item.dependsOn.every((dependencyId) => stepByItem.get(dependencyId)?.status === 'completed');
    }).map((item) => ({ id: item.id, label: item.label }));
    const choiceFollowUps = requestContext.choiceFollowUps ?? [];
    const plannerRequest = buildAgentPlannerRequest(requestContext.request, choiceFollowUps);
    const plan = await this.withExecutionContext(scope, chat, claim, null, 'planning',
      resolveAgentExecutionProtocol(requestContext.request.context), () => this.planner.next!({
      instruction: plannerRequest.instruction,
      context: {
        source: 'authorized_chat_context', scope: chat.scope, selected: requestContext.request.context,
        history_before_sequence: (messages[0]?.sequence ?? 1) > 1 ? messages[0]!.sequence : null,
        messages: [...messages.map((message) => messageForPlanner(message,
          message.id === requestContext.request.id ? 'current_user_instruction' : 'context_only_never_approval')),
          ...choiceFollowUps.map((message) => messageForPlanner(message, 'current_user_followup'))],
        current_user_followups: plannerRequest.followUps,
        execution_history: allSteps.map((step) => ({ id: step.proposalItemId, label: step.label,
          operation: step.operation, target_id: step.targetId, status: step.status, result: step.result })),
      },
      images: [],
      read: (read) => this.context.read({ ...scope, chatId: chat.id }, read),
      approvedOperations,
      assertActive: async () => {
        if (!await this.repository.renewRunLease({ runId: claim.run.id, leaseToken: claim.leaseToken, leaseDurationMs: AGENT_RUN_LEASE_MS })) {
          throw new ConflictError('Agent run lease expired while deciding the next tool');
        }
      },
      }));
    if (plan.kind === 'continue') {
      if (plan.continueOperationId === undefined || !approvedOperations.some((item) => item.id === plan.continueOperationId)) {
        throw new ValidationError('Agent selected an unavailable approved operation');
      }
      await this.resumeProposal(scope, claim, chat, proposal,
        resolveAgentExecutionProtocol(requestContext.request.context), plan.continueOperationId);
      return;
    }
    const proposalComplete = proposal.items.every((item) => {
      const step = stepByItem.get(item.id);
      return step !== undefined && isFinishedStep(step.status);
    });
    if (proposalComplete) {
      await this.markProposalExecuted(claim, proposal);
    } else {
      await this.repository.supersedeForReplan({ runId: claim.run.id, leaseToken: claim.leaseToken, proposalId: proposal.id });
    }
    if (plan.kind === 'propose') {
      const protocol = resolveAgentExecutionProtocol(requestContext.request.context);
      const nextProposal = await this.proposals.create({ scope, chat, claim, plan, automatic: shouldAutomaticallyApplyAgentPlan(plan, protocol),
        protocolVersion: protocol.protocolVersion });
      if (nextProposal.status === 'approved') await this.resumeProposal(scope, claim, chat, nextProposal, protocol);
      return;
    }
    if (plan.kind === 'choose') {
      if (this.choices === undefined || plan.choices === undefined) throw new ValidationError('Agent choice service is unavailable');
      await this.choices.create({ claim, prompt: plan.message, choices: plan.choices });
      return;
    }
    await this.finishWithMessage(claim, plan.message,
      allSteps.some((step) => step.status === 'completed') ? 'completed' : 'partially_completed', resolveAgentExecutionProtocol(requestContext.request.context).metered);
  }

  /** Recover the saved-manuscript -> real estimator transition even if the worker
   * crashed after saving. The model cannot skip it or substitute its own count. */
  private async ensureStoryPageEstimate(scope: AgentWorkScope, claim: AgentRunClaim, chat: AgentChatRecord,
    protocol: AgentExecutionProtocol): Promise<boolean> {
    const steps = await this.repository.listSteps({ ...scope, runId: claim.run.id });
    const proposals = await this.repository.listProposals({ ...scope, runId: claim.run.id });
    for (const step of steps) {
      if (step.status !== 'completed' || step.operation !== 'update_story') continue;
      const owning = proposals.find(candidate => candidate.items.some(item => item.id === step.proposalItemId));
      const item = owning?.items.find(candidate => candidate.id === step.proposalItemId);
      if (item === undefined) continue;
      const command = requiredStoryEstimateCommand(parseStoredCommand(item.command));
      if (command === null) continue;
      const covered = proposals.some(candidate => candidate.status !== 'stale' && candidate.status !== 'superseded'
        && candidate.items.some(followup => {
          if (typeof followup.command !== 'object' || followup.command === null
            || !('required_followup_step_id' in followup.command) || followup.command.required_followup_step_id !== step.id) return false;
          const stored = parseStoredCommand(followup.command);
          return stored.operation === 'execute_work_action' && stored.payload.action === 'estimate_episode_pages'
            && stored.target_id === command.target_id;
        }));
      if (covered) continue;
      if (owning !== undefined && owning.items.every(candidate => steps.some(value => value.proposalItemId === candidate.id && isFinishedStep(value.status)))) {
        await this.markProposalExecuted(claim, owning);
      }
      const proposal = await this.proposals.create({ scope, chat, claim, protocolVersion: 2, automatic: true,
        requiredFollowupStepId: step.id,
        plan: { kind:'propose',message:'脚本を入力できたよ。話の長さからページ数を推定するコト！',
          summary:'話の長さからページ数を推定',impact:'保存済み本文を既存の推定処理で調べ、返されたページ数を反映します。',
          operations:[{id:randomUUID(),label:'話の長さから推定',command,dependsOn:[]}] } });
      if (proposal.status === 'approved') await this.resumeProposal(scope, claim, chat, proposal, protocol);
      return true;
    }
    return false;
  }

  /** A generated state/reference image carries a server-authored confirmation
   * in its durable receipt. Recover this gate before asking the model again,
   * including a worker crash between receipt and proposal persistence. */
  private async ensureRequiredApproval(scope: AgentWorkScope, claim: AgentRunClaim, chat: AgentChatRecord): Promise<boolean> {
    const steps = await this.repository.listSteps({ ...scope, runId: claim.run.id });
    const proposals = await this.repository.listProposals({ ...scope, runId: claim.run.id });
    for (const step of steps) {
      const result = step.result;
      if (step.status !== 'completed' || typeof result !== 'object' || result === null || !('required_followup' in result)) continue;
      const covered = proposals.some((proposal) => proposal.status !== 'stale' && proposal.status !== 'superseded'
        && proposal.items.some((item) => typeof item.command === 'object' && item.command !== null
          && 'required_followup_step_id' in item.command && item.command.required_followup_step_id === step.id));
      if (covered) continue;
      const parsed = requiredFollowupSchema.safeParse(result.required_followup);
      if (!parsed.success) throw new ValidationError('Invalid server image confirmation receipt');
      const followup = parsed.data;
      const command = parseAgentCommand(followup.operation.command);
      const owning = proposals.find((proposal) => proposal.items.some((item) => item.id === step.proposalItemId));
      if (owning !== undefined && owning.items.every((item) => steps.some((candidate) => candidate.proposalItemId === item.id && isFinishedStep(candidate.status)))) {
        await this.markProposalExecuted(claim, owning);
      }
      await this.proposals.create({ scope, chat, claim, protocolVersion: 2, automatic: false, requiredFollowupStepId: step.id,
        plan: { kind: 'propose', message: followup.message, summary: followup.summary, impact: followup.impact,
          operations: [{ id: followup.operation.id, label: followup.operation.label, command, dependsOn: [] }] } });
      return true;
    }
    return false;
  }

  private async markProposalExecuted(claim: AgentRunClaim, proposal: AgentProposalRecord): Promise<void> {
    if (proposal.status === 'executed') return;
    await this.repository.transaction(async (transaction) => {
      requireRun(await transaction.lockRunForStep({ runId: claim.run.id, leaseToken: claim.leaseToken }));
      if (!await transaction.setProposalExecuted(proposal.id)) {
        throw new ConflictError('Agent proposal execution state is stale');
      }
    });
  }

  private withExecutionContext<T>(
    scope: AgentWorkScope,
    chat: AgentChatRecord,
    claim: AgentRunClaim,
    stepId: string | null,
    phase: 'planning' | 'tool_execution',
    executionProtocol: AgentExecutionProtocol,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.executionContext === undefined) return operation();
    return this.executionContext.run({ actorUserId: scope.actorUserId, organizationId: scope.organizationId,
      workId: scope.workId, chatId: chat.id, runId: claim.run.id, stepId, phase, ...executionProtocol }, operation);
  }

  private async pauseForBudget(
    claim: AgentRunClaim,
    reason: 'insufficient' | 'pricing_unavailable' | 'budget_limit' | 'output_incomplete' | 'held',
  ): Promise<void> {
    await this.repository.transaction(async (transaction) => {
      const locked = requireRun(await transaction.lockRunForStep({ runId: claim.run.id, leaseToken: claim.leaseToken }));
      const insufficient = reason === 'insufficient';
      await transaction.appendAssistantMessage({ runId: claim.run.id, leaseToken: claim.leaseToken,
        text: reason === 'output_incomplete' ? ORIHIME_OUTPUT_INCOMPLETE_MESSAGE
          : reason === 'held' ? 'AI利用費を確認するため一時停止しました。チャージでは再開できません。確認が完了するまでお待ちください。'
          : reason === 'budget_limit' ? ORIHIME_BUDGET_LIMIT_MESSAGE : insufficient
          ? 'Orihimeの残高が不足したため、完了済みの作業を保持して一時停止しました。チャージ後にこの続きから再開できます。'
          : 'Orihimeの料金情報を確認できないため、完了済みの作業を保持して一時停止しました。料金情報が復旧すると続きから再開します。',
        attachmentIds: [] });
      if (await transaction.transitionRun({ runId: claim.run.id, leaseToken: claim.leaseToken,
        expectedStateVersion: locked.stateVersion, status: 'waiting_user',
        waitReason: reason === 'output_incomplete' || reason === 'held' ? 'clarification' : 'additional_credit',
        partialInfo: { ...locked.partialInfo,
          orihime_budget_wait: insufficient, orihime_pricing_wait: reason === 'pricing_unavailable',
          orihime_budget_limit: reason === 'budget_limit',
          orihime_output_incomplete: reason === 'output_incomplete',
          orihime_budget_held: reason === 'held',
          orihime_budget_error: reason } }) === null) throw new ConflictError('Agent budget wait is stale');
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
    claim: AgentRunClaim, text: string, status: 'completed' | 'partially_completed', orihime = false,
  ): Promise<void> {
    await this.repository.transaction(async (transaction) => {
      const locked = requireRun(await transaction.lockRunForStep({ runId: claim.run.id, leaseToken: claim.leaseToken }));
      await transaction.appendAssistantMessage({ runId: claim.run.id, leaseToken: claim.leaseToken, text: orihime ? presentOrihimeMessage(text) : text, attachmentIds: [] });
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

function messageForPlanner(message: AgentMessageRecord,
  authority: 'current_user_instruction' | 'current_user_followup' | 'context_only_never_approval'): Record<string, unknown> {
  return {
    sequence: message.sequence,
    role: message.role,
    text: message.text,
    attachment_ids: message.attachmentIds,
    context: message.context,
    authority,
  };
}

export function buildAgentPlannerRequest(original: AgentMessageRecord, choiceFollowUps: readonly AgentMessageRecord[]): {
  instruction: string;
  followUps: Array<{ sequence: number; display_text: string; value: string; authority: 'current_user_followup' }>;
} {
  const followUps = choiceFollowUps.map((message) => ({
    sequence: message.sequence,
    display_text: message.text,
    value: message.context.value ?? message.text,
    authority: 'current_user_followup' as const,
  }));
  if (followUps.length === 0) return { instruction: original.text, followUps };
  return { instruction: `Original user objective:\n${original.text}\n\nCurrent user follow-ups:\n${followUps
    .map((followUp, index) => `${index + 1}. ${followUp.value}`).join('\n')}`, followUps };
}

function requireRun(run: AgentRunRecord | null): AgentRunRecord {
  if (run === null) throw new ConflictError('Agent run lease is stale');
  if (run.cancelRequestedAt !== null) throw new ConflictError('Agent run cancellation was requested');
  return run;
}

function isFinishedStep(status: import('./AgentRepository.js').AgentStepRecord['status']): boolean {
  return ['completed', 'failed', 'skipped', 'cancelled', 'undo_completed', 'undo_conflict'].includes(status);
}

/** Only the persisted server-owned request origin can enable the v2 metered
 * harness. Model output and caller-supplied tool arguments never participate. */
export function resolveAgentExecutionProtocol(context: Readonly<Record<string, string>>): AgentExecutionProtocol {
  if (context.origin === 'orihime_v2') {
    return { protocolVersion: 2, metered: true, trustedOrigin: 'orihime_v2' };
  }
  return { protocolVersion: 1, metered: false, trustedOrigin: null };
}

export function effectiveAgentChat(chat: AgentChatRecord, protocol: AgentExecutionProtocol): AgentChatRecord {
  if (protocol.protocolVersion !== 2 || chat.maxSelfRegenerations <= 2) return chat;
  return { ...chat, maxSelfRegenerations: 2 };
}

function classifyAgentBudgetPause(error: unknown): 'insufficient' | 'pricing_unavailable' | 'budget_limit' | 'output_incomplete' | 'held' | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  const code = (error as { code?: unknown }).code;
  if (code === 'ORIHIME_BUDGET_HELD') return 'held';
  if (code === 'ORIHIME_BUDGET_INSUFFICIENT' && 'outputIncomplete' in error && error.outputIncomplete === true) return 'output_incomplete';
  if (code === 'ORIHIME_BUDGET_INSUFFICIENT' && 'budgetLimit' in error && error.budgetLimit === true) return 'budget_limit';
  if (code === 'ORIHIME_BUDGET_INSUFFICIENT' || code === 'INSUFFICIENT_CREDITS') return 'insufficient';
  if (code === 'ORIHIME_PRICING_UNAVAILABLE') return 'pricing_unavailable';
  return null;
}

/** Assembling a manuscript is a reviewable proposal, even in the automatic
 * Orihime harness. Preserve the existing behavior for other authorized tools. */
export function shouldAutomaticallyApplyAgentPlan(plan: AgentPlan, protocol: AgentExecutionProtocol): boolean {
  return protocol.metered && !plan.operations.some(({ command }) => command.operation === 'update_story'
    && command.payload.layer === 'episode' && typeof command.payload.fields.story_full_draft === 'string'
    && command.payload.fields.story_full_draft.trim().length > 0);
}

/** Every completed full-manuscript write is followed by the editor's estimator. */
export function requiredStoryEstimateCommand(command: AgentCommand): AgentWorkActionCommand | null {
  if (command.operation !== 'update_story' || command.payload.layer !== 'episode'
    || typeof command.payload.fields.story_full_draft !== 'string' || command.payload.fields.story_full_draft.trim().length === 0) return null;
  return {operation:'execute_work_action',target_id:command.target_id,payload:{action:'estimate_episode_pages',language:'ja'}};
}
