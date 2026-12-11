import type {
  AgentProposalChange,
  AgentProposalDecision,
  AgentRunStatus,
  AgentScope,
  AgentWaitReason,
} from '../../../packages/api-contract/src/workAgent.js';
import type { DatabaseClient } from '../../lib/db.js';
import type { AgentChoiceDecisionInput } from './AgentChoiceService.js';

export type AgentOperation = AgentProposalChange['operation'];

export interface AgentActorScope {
  actorUserId: string;
  organizationId: string | null;
}

export interface AgentChatRecord {
  id: string;
  workId: string;
  scope: AgentScope;
  maxSelfRegenerations: number;
  settingsVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AgentMessageRecord {
  id: string;
  chatId: string;
  sequence: number;
  role: 'user' | 'assistant' | 'system';
  actorUserId: string | null;
  runId: string | null;
  text: string;
  attachmentIds: string[];
  context: Record<string, string>;
  createdAt: Date;
}

export interface AgentRunRecord {
  id: string;
  chatId: string;
  requestMessageId: string;
  actorUserId: string;
  organizationId: string | null;
  status: AgentRunStatus;
  waitReason: AgentWaitReason;
  stateVersion: number;
  processingToken: string | null;
  leaseExpiresAt: Date | null;
  cancelRequestedAt: Date | null;
  cancelRequestedBy: string | null;
  partialInfo: Record<string, unknown>;
  errorCode: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface AgentMessageReceipt {
  message: AgentMessageRecord;
  run: AgentRunRecord;
  replayed: boolean;
}

export interface AgentRunClaim {
  run: AgentRunRecord;
  leaseToken: string;
  reclaimed: boolean;
}

export interface AgentWorkerFailureResult {
  outcome: 'retry_scheduled' | 'terminal_failed' | 'stale';
  attemptCount: number;
  run: AgentRunRecord | null;
}

export interface AgentProposalItemRecord {
  id: string;
  proposalId: string;
  ordinal: number;
  operation: AgentOperation;
  targetType: 'work' | 'chapter' | 'episode' | 'entity' | 'page' | 'panel' | 'chat';
  targetId: string;
  baseRevision: string;
  label: string;
  beforeSummary: string;
  afterSummary: string;
  amountCredits: number;
  dependsOn: string[];
  command: unknown;
}

export interface AgentProposalRecord {
  id: string;
  runId: string;
  version: number;
  digest: string;
  status: 'pending' | 'approved' | 'rejected' | 'stale' | 'superseded' | 'executed';
  summary: string;
  impact: string;
  outsideScope: boolean;
  amountCredits: number;
  createdAt: Date;
  expiresAt: Date;
  items: AgentProposalItemRecord[];
}

export interface AgentStepRecord {
  id: string;
  runId: string;
  proposalItemId: string;
  ordinal: number;
  label: string;
  operation: AgentOperation;
  targetType: AgentProposalItemRecord['targetType'];
  targetId: string;
  idempotencyKey: string;
  status: 'pending' | 'running' | 'waiting_job' | 'completed' | 'failed' | 'skipped' | 'cancelled' | 'undo_completed' | 'undo_conflict';
  beforeRevision: string | null;
  afterRevision: string | null;
  result: unknown;
  errorCode: string | null;
}

export interface AgentChangeItemInput {
  id: string;
  label: string;
  resourceType: AgentProposalItemRecord['targetType'];
  resourceId: string;
  ordinal: number;
  beforeRevision: string | null;
  afterRevision: string;
  beforeFingerprint: string | null;
  afterFingerprint: string;
  beforeSnapshot: unknown;
  afterSnapshot: unknown;
  inverseCommand: unknown;
  dependsOn: string[];
}

export interface AgentChangeItemRecord extends AgentChangeItemInput {
  stepId: string;
  undoStatus: 'available' | 'undone' | 'conflict';
  undoReason: string | null;
}

export interface AgentUndoPreviewRecord {
  id: string;
  runId: string;
  actorUserId: string;
  digest: string;
  status: 'pending' | 'confirmed' | 'expired' | 'cancelled';
  selectedChangeIds: string[];
  metadata: unknown;
  expiresAt: Date;
  createdAt: Date;
  confirmedAt: Date | null;
}

export interface AgentTransitionInput {
  runId: string;
  leaseToken: string;
  expectedStateVersion: number;
  status: AgentRunStatus;
  waitReason: AgentWaitReason;
  partialInfo?: Record<string, unknown>;
  errorCode?: string | null;
}

export interface AgentApprovedWorkDeletionCompletionInput {
  runId: string;
  stepId: string;
  proposalId: string;
  actorUserId: string;
  organizationId: string | null;
  workId: string;
  deletionId: string;
  leaseToken: string;
  idempotencyKey: string;
  beforeRevision: string;
  afterRevision: string;
  result: Record<string, unknown>;
  assistantMessage: string;
}

export interface AgentStepJobRecord {
  jobKind?: 'generation' | 'episode_export';
  stepId: string;
  jobId: string;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  attemptNumber: number;
  purpose: 'initial' | 'self_regeneration' | 'technical_retry';
}

export interface AgentCreativeDispatchRecord {
  jobId: string;
  jobType: 'episode_page_skeleton' | 'episode_story_autofill';
  actorUserId: string;
  organizationId: string | null;
  episodeId: string;
  language: 'ja' | 'en';
  protocolVersion: 1 | 2;
}

export interface AgentRepositoryTransactionPort {
  transitionRun(input: AgentTransitionInput): Promise<AgentRunRecord | null>;
  lockRunForStep(input: { runId: string; leaseToken: string }): Promise<AgentRunRecord | null>;
  lockRunForCancellation(input: { runId: string; leaseToken: string }): Promise<AgentRunRecord | null>;
  cancelStep(input: { stepId: string; leaseToken: string; result?: unknown }): Promise<AgentStepRecord | null>;
  appendAssistantMessage(input: {
    runId: string;
    leaseToken: string;
    text: string;
    attachmentIds: string[];
    context?: Record<string, string>;
  }): Promise<AgentMessageRecord>;
  appendSteps(runId: string, leaseToken: string, steps: Array<{
    id: string;
    proposalItemId: string;
    ordinal: number;
    label: string;
    operation: AgentOperation;
    targetType: AgentProposalItemRecord['targetType'];
    targetId: string;
    idempotencyKey: string;
  }>): Promise<AgentStepRecord[]>;
  findStepForUpdate(stepId: string): Promise<AgentStepRecord | null>;
  completeStepWithReceipt(input: {
    stepId: string;
    leaseToken: string;
    idempotencyKey: string;
    beforeRevision: string | null;
    afterRevision: string;
    result: unknown;
    changes: AgentChangeItemInput[];
  }): Promise<{ step: AgentStepRecord; changes: AgentChangeItemRecord[]; replayed: boolean }>;
  /** Terminal-only escape hatch after the ordinary deletion service has fenced
   * the work in this same transaction. The implementation must re-bind the
   * explicit approved delete_work decision; it must not relax normal access. */
  completeApprovedWorkDeletion?(input: AgentApprovedWorkDeletionCompletionInput): Promise<{
    step: AgentStepRecord;
    run: AgentRunRecord;
  }>;
  linkGenerationJob(input: {
    stepId: string;
    jobId: string;
    attemptNumber: number;
    purpose: 'initial' | 'self_regeneration' | 'technical_retry';
  }): Promise<void>;
  setStepState(input: {
    stepId: string;
    leaseToken: string;
    status: 'running' | 'waiting_job' | 'failed' | 'skipped' | 'cancelled' | 'undo_conflict';
    errorCode?: string | null;
    result?: unknown;
  }): Promise<AgentStepRecord | null>;
  setProposalExecuted(proposalId: string): Promise<boolean>;
  applyChatSettings(input: {
    runId: string;
    leaseToken: string;
    chatId: string;
    expectedVersion: number;
    maxSelfRegenerations: number;
  }): Promise<AgentChatRecord | null>;
  markChangesUndone(input: {
    undoId: string;
    changeIds: string[];
    status: 'undone' | 'conflict';
    reason?: string | null;
  }): Promise<number>;
  confirmUndoMetadata(input: {
    actorUserId: string;
    organizationId: string | null;
    undoId: string;
    digest: string;
    selectedChangeIds: string[];
    idempotencyKey: string;
  }): Promise<{ preview: AgentUndoPreviewRecord; replayed: boolean }>;
}

export function toAgentProposalDigestPayload(input: {
  version: number;
  summary: string;
  impact: string;
  outsideScope: boolean;
  amountCredits: number;
  expiresAt: Date;
  items: Array<Omit<AgentProposalItemRecord, 'proposalId'>>;
}): Record<string, unknown> {
  return {
    version: input.version,
    summary: input.summary,
    impact: input.impact,
    outside_scope: input.outsideScope,
    amount_credits: input.amountCredits,
    expires_at: input.expiresAt.toISOString(),
    items: input.items.map((item) => ({
      id: item.id,
      ordinal: item.ordinal,
      operation: item.operation,
      target_type: item.targetType,
      target_id: item.targetId,
      base_revision: item.baseRevision,
      label: item.label,
      before_summary: item.beforeSummary,
      after_summary: item.afterSummary,
      amount_credits: item.amountCredits,
      depends_on: item.dependsOn,
      command: item.command,
    })),
  };
}

export interface AgentRepositoryPort {
  transaction<T>(work: (repository: AgentRepositoryTransactionPort, client: DatabaseClient) => Promise<T>): Promise<T>;
  resolveChat(input: AgentActorScope & { scope: AgentScope; createIfMissing?: boolean }): Promise<AgentChatRecord>;
  resetEpisodeChat(input: AgentActorScope & { chatId: string; idempotencyKey: string }): Promise<AgentChatRecord>;
  findChat(input: AgentActorScope & { chatId: string }): Promise<AgentChatRecord | null>;
  findRun(input: AgentActorScope & { runId: string }): Promise<AgentRunRecord | null>;
  findRequestContext(input: AgentActorScope & { runId: string }): Promise<{
    chat: AgentChatRecord;
    run: AgentRunRecord;
    request: AgentMessageRecord;
    choiceFollowUps?: AgentMessageRecord[];
  } | null>;
  listMessages(input: AgentActorScope & {
    chatId: string;
    beforeSequence?: number;
    limit: number;
  }): Promise<AgentMessageRecord[]>;
  listRuns(input: AgentActorScope & { chatId: string; limit: number }): Promise<AgentRunRecord[]>;
  findLatestProposal(input: AgentActorScope & { runId: string }): Promise<AgentProposalRecord | null>;
  findProposal(input: AgentActorScope & { proposalId: string }): Promise<AgentProposalRecord | null>;
  listProposals(input: AgentActorScope & { runId: string }): Promise<AgentProposalRecord[]>;
  findProposalForItem(input: AgentActorScope & { proposalItemId: string }): Promise<AgentProposalRecord | null>;
  listStepJobs(input: AgentActorScope & { runId: string }): Promise<AgentStepJobRecord[]>;
  listSteps(input: AgentActorScope & { runId: string }): Promise<AgentStepRecord[]>;
  listChanges(input: AgentActorScope & { runId: string }): Promise<AgentChangeItemRecord[]>;
  readUndoPreview(input: AgentActorScope & { undoId: string }): Promise<AgentUndoPreviewRecord | null>;
  enqueueUserMessage(
    input: AgentActorScope & {
      chatId: string;
      clientRequestId: string;
      text: string;
      attachmentIds: string[];
      context?: Record<string, string>;
      rejectWhileBusy?: boolean;
      budgetPolicyVersion?: 1 | 2;
    },
    authorizeAttachments?: (client: DatabaseClient, attachmentIds: readonly string[]) => Promise<void>,
  ): Promise<AgentMessageReceipt>;
  claimNextRun(input: { workerId: string; leaseDurationMs: number }): Promise<AgentRunClaim | null>;
  settleUnauthorizedWaitingRuns(limit: number): Promise<number>;
  resumeOrihimePricingWaits(input: { limit: number; pricingVersion: string }): Promise<number>;
  wakeCompletedJobRuns(limit: number): Promise<number>;
  listMissingCreativeDispatches(limit: number): Promise<AgentCreativeDispatchRecord[]>;
  wakeAdoptionRun(input: AgentActorScope & { runId: string }): Promise<boolean>;
  listOrihimeBudgetWaits(input: AgentActorScope & { limit: number; includeBudgetLimit?: boolean }): Promise<string[]>;
  resumeOrihimeBudgetWaits(input: AgentActorScope & { runIds: string[]; includeBudgetLimit?: boolean }): Promise<string[]>;
  supersedeForReplan(input: { runId: string; leaseToken: string; proposalId: string }): Promise<void>;
  renewRunLease(input: { runId: string; leaseToken: string; leaseDurationMs: number }): Promise<boolean>;
  settleWorkerFailure(input: {
    runId: string; leaseToken: string; errorCode: string; retryable: boolean;
    maxAttempts: number; nextAttemptAt: Date;
  }): Promise<AgentWorkerFailureResult>;
  deferCancellationRecovery(input: {
    runId: string; leaseToken: string; errorCode: string; nextAttemptAt: Date;
  }): Promise<boolean>;
  transitionRun(input: {
    runId: string;
    leaseToken: string;
    expectedStateVersion: number;
    status: AgentRunStatus;
    waitReason: AgentWaitReason;
    partialInfo?: Record<string, unknown>;
    errorCode?: string | null;
  }): Promise<AgentRunRecord | null>;
  requestCancellation(input: AgentActorScope & {
    runId: string;
    idempotencyKey: string;
  }): Promise<{ run: AgentRunRecord; replayed: boolean } | null>;
  createProposal(input: {
    runId: string;
    leaseToken: string;
    version: number;
    digest: string;
    summary: string;
    impact: string;
    outsideScope: boolean;
    amountCredits: number;
    message?: string;
    expiresAt: Date;
    items: Array<Omit<AgentProposalItemRecord, 'proposalId'>>;
    automaticallyApproved?: boolean;
  }): Promise<AgentProposalRecord>;
  decideProposal(
    input: AgentActorScope & {
      proposalId: string;
      decision: AgentProposalDecision['decision'];
      expectedVersion: number;
      proposalDigest: string;
      idempotencyKey: string;
    },
    preflight: (client: DatabaseClient, proposal: AgentProposalRecord) => Promise<'valid' | 'stale'>,
  ): Promise<{ proposal: AgentProposalRecord; replayed: boolean }>;
  createChoiceCard(input: {
    claim: AgentRunClaim;
    prompt: string;
    serializedCard: string;
  }): Promise<AgentMessageRecord>;
  decideChoice(input: AgentActorScope & AgentChoiceDecisionInput): Promise<{ run: AgentRunRecord; replayed: boolean }>;
  createUndoPreviewMetadata(input: AgentActorScope & {
    id: string;
    runId: string;
    digest: string;
    expiresAt: Date;
    metadata: unknown;
  }): Promise<AgentUndoPreviewRecord>;
}
