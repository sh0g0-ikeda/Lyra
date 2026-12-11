import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import {
  AGENT_MAX_SELF_REGENERATIONS, AGENT_MAX_UPLOAD_BYTES, agentSendMessageSchema, agentSettingsRequestSchema,
  agentUploadImageSchema, type AgentAdoptCandidate, type AgentArtifact, type AgentCapabilities, type AgentChat,
  type AgentMessage, type AgentMessageReceipt, type AgentMessagesResponse, type AgentProposal,
  type AgentProposalDecision, type AgentRun, type AgentScope, type AgentSendMessage, type AgentUndoConfirm,
  type AgentUndoPreview,
} from '../../../packages/api-contract/src/workAgent.js';
import { NotFoundError, ValidationError } from '../../domain/errors/index.js';
import { canonicalJson, isTerminalAgentRun } from '../../domain/agent/AgentPolicy.js';
import { PostgresAgentWorkRepository } from '../../repositories/AgentWorkRepository.js';
import { PostgresAgentArtifactRepository } from '../../repositories/AgentArtifactRepository.js';
import type { AgentApplicationPort, AgentSettingsRequest, AgentUploadRequest } from './AgentApplicationPort.js';
import type { AgentArtifactService, AgentArtifactView } from './AgentArtifactService.js';
import type { AgentActorScope, AgentChatRecord, AgentMessageRecord, AgentProposalRecord, AgentRepositoryPort, AgentStepRecord } from './AgentRepository.js';
import { AgentProposalService, parseStoredCommand } from './AgentProposalService.js';
import { AGENT_SETTINGS_CONTEXT_ORIGIN } from './AgentRunProcessor.js';
import { projectAgentChoiceCard, projectAgentChoiceCardDetails } from './AgentChoiceService.js';
import { orihimeDownloadCardSchema, type OrihimeChatResetRequest, type OrihimeDownloadCard, type OrihimeMessagesResponse } from '../../../packages/api-contract/src/orihime.js';
import { AgentChatResetService } from './AgentChatResetService.js';

export interface AgentHumanActionPort {
  adopt(scope: AgentActorScope, artifactId: string, input: AgentAdoptCandidate): Promise<AgentArtifactView>;
  previewUndo(scope: AgentActorScope, runId: string): Promise<AgentUndoPreview>;
  confirmUndo(scope: AgentActorScope, undoId: string, input: AgentUndoConfirm): Promise<{ runId: string }>;
}

export interface AgentApplicationDependencies {
  enabled: boolean;
  drainEnabled?: boolean;
  database: DatabaseClient & TransactionRunner;
  repository: AgentRepositoryPort;
  artifacts: AgentArtifactService;
  proposals: Pick<AgentProposalService, 'preflight'>;
  humanActions: AgentHumanActionPort;
}

/** Public DTO projection has no worker leases, quote tokens or persistence keys.
 * HTTP handlers remain thin; the durable worker performs all approved edits. */
export class AgentApplicationService implements AgentApplicationPort {
  public constructor(private readonly dependencies: AgentApplicationDependencies) {}

  public capabilities(): AgentCapabilities {
    return { enabled: this.dependencies.enabled, contract_version: 1,
      ...(this.dependencies.drainEnabled === true ? { drain_enabled: true } : {}),
      max_self_regenerations: AGENT_MAX_SELF_REGENERATIONS, max_upload_bytes: AGENT_MAX_UPLOAD_BYTES };
  }

  public async resolve(scope: AgentActorScope, target: AgentScope): Promise<AgentChat> {
    this.requireAvailable();
    return publicAgentChat(await this.dependencies.repository.resolveChat({ ...scope, scope: target,
      createIfMissing: this.dependencies.enabled }));
  }

  public async messages(scope: AgentActorScope, chatId: string, query: { limit: number; cursor: string | null }): Promise<AgentMessagesResponse> {
    const { choice_cards: _cards, downloads: _downloads, ...response } = await this.readMessages(scope, chatId, query, false);
    return response;
  }

  public async episodeMessages(scope: AgentActorScope, chatId: string, query: { limit: number; cursor: string | null }): Promise<AgentMessagesResponse> {
    const { choice_cards: _cards, downloads: _downloads, ...response } = await this.readMessages(scope, chatId, query, true);
    return response;
  }

  public async episodeMessagesWithChoiceCards(scope: AgentActorScope, chatId: string, query: { limit: number; cursor: string | null; choiceDetails?: boolean }): Promise<OrihimeMessagesResponse> {
    return this.readMessages(scope, chatId, query, true, query.choiceDetails === true);
  }

  private async readMessages(scope: AgentActorScope, chatId: string, query: { limit: number; cursor: string | null }, orihime: boolean, choiceDetails = false): Promise<OrihimeMessagesResponse> {
    const chat = await this.requireChat(scope, chatId);
    if (orihime && chat.scope.type !== 'episode') throw new ValidationError('Orihime requires the current episode');
    if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) throw new ValidationError('Invalid message page size');
    const beforeSequence = query.cursor === null ? undefined : parseMessageCursor(query.cursor);
    // Up to twenty recent runs remain visible while browsing old messages;
    // eighty historical request runs keep the response's total within 100.
    const limit = Math.min(query.limit, 80);
    const records = await this.dependencies.repository.listMessages({ ...scope, chatId, beforeSequence, limit: limit + 1 });
    const hasMore = records.length > limit;
    const messages = hasMore ? records.slice(1) : records;
    const recentRuns = await this.dependencies.repository.listRuns({ ...scope, chatId, limit: 20 });
    const runIds = [...new Set([...messages.flatMap((message) => message.runId === null ? [] : [message.runId]), ...recentRuns.map((run) => run.id)])];
    const runs: AgentRun[] = [];
    const downloads: OrihimeDownloadCard[] = [];
    for (const runId of runIds) runs.push(await this.getRun(scope, runId, orihime ? downloads : undefined));
    // A user can attach at most four references per message. Candidate images
    // are included in run records and are not downloaded twice in this array.
    const referenceIds = [...new Set(messages.flatMap((message) => message.attachmentIds))].slice(0, 400);
    const artifacts = referenceIds.length === 0 ? [] : await this.dependencies.artifacts.listByIds({ ...scope, workId: chat.workId }, referenceIds);
    return { chat: publicAgentChat(chat), messages: messages.map(publicAgentMessage), runs,
      ...(orihime ? { downloads: downloads.slice(-100) } : {}),
      choice_cards: orihime ? messages.flatMap((message) => {
        const card = choiceDetails ? projectAgentChoiceCardDetails(message) : projectAgentChoiceCard(message.context);
        return card === null ? [] : [card];
      }) : [],
      artifacts: artifacts.map(publicAgentArtifact), next_cursor: hasMore ? String(messages[0]!.sequence) : null };
  }

  public async send(scope: AgentActorScope, chatId: string, untrustedInput: AgentSendMessage): Promise<AgentMessageReceipt> {
    return this.enqueueMessage(scope, chatId, untrustedInput, false);
  }

  public async sendOrihime(scope: AgentActorScope, chatId: string, untrustedInput: AgentSendMessage, budgetPolicyVersion: 1 | 2 = 1): Promise<AgentMessageReceipt> {
    return this.enqueueMessage(scope, chatId, untrustedInput, true, budgetPolicyVersion);
  }

  public async resetEpisodeChat(scope: AgentActorScope, chatId: string, input: OrihimeChatResetRequest): Promise<AgentChat> {
    this.requireAvailable();
    return publicAgentChat(await new AgentChatResetService(this.dependencies.repository).reset(scope, chatId, input));
  }

  private async enqueueMessage(scope: AgentActorScope, chatId: string, untrustedInput: AgentSendMessage, orihime: boolean, budgetPolicyVersion: 1 | 2 = 1): Promise<AgentMessageReceipt> {
    this.requireAdmission();
    const input = parse(agentSendMessageSchema, untrustedInput);
    const chat = await this.requireChat(scope, chatId);
    if (orihime && chat.scope.type !== 'episode') throw new ValidationError('Orihime requires the current episode');
    const workScope = { ...scope, workId: chat.workId };
    const works = new PostgresAgentWorkRepository(this.dependencies.database);
    if (input.context?.entity_id !== undefined) await works.snapshot(workScope, 'entity', input.context.entity_id);
    if (input.context?.page_id !== undefined) await works.snapshot(workScope, 'page', input.context.page_id);
    if (input.context?.panel_id !== undefined) {
      const pageId = await works.panelPageId(workScope, input.context.panel_id);
      if (input.context.page_id !== undefined && pageId !== input.context.page_id) throw new ValidationError('Selected panel does not belong to the selected page');
    }
    const receipt = await this.dependencies.repository.enqueueUserMessage({ ...scope, chatId,
      clientRequestId: input.client_request_id, text: input.text, attachmentIds: input.attachment_ids,
      context: orihime ? { ...input.context, origin: 'orihime_v2' } : input.context,
      ...(orihime ? { rejectWhileBusy: true, budgetPolicyVersion } : {}) },
    async (client, attachmentIds) => {
      const found = await new PostgresAgentArtifactRepository(this.dependencies.database).listByIds(workScope, [...attachmentIds], client);
      if (found.length !== attachmentIds.length || found.some((artifact) => artifact.status === 'discarded' || artifact.s3Key === null)) {
        throw new NotFoundError('A message image is unavailable in this work');
      }
    });
    return { message: publicAgentMessage(receipt.message), run: await this.getRun(scope, receipt.run.id) };
  }

  public async getRun(scope: AgentActorScope, runId: string, downloads?: OrihimeDownloadCard[]): Promise<AgentRun> {
    this.requireAvailable();
    const context = await this.dependencies.repository.findRequestContext({ ...scope, runId });
    if (context === null) throw new NotFoundError('Agent run not found');
    const [proposal, steps, jobs, changes, artifacts] = await Promise.all([
      this.dependencies.repository.findLatestProposal({ ...scope, runId }),
      this.dependencies.repository.listSteps({ ...scope, runId }),
      this.dependencies.repository.listStepJobs({ ...scope, runId }),
      this.dependencies.repository.listChanges({ ...scope, runId }),
      this.dependencies.artifacts.listByRun({ ...scope, chatId: context.chat.id, workId: context.chat.workId }, runId),
    ]);
    const run = context.run;
    downloads?.push(...publicOrihimeDownloads(runId, steps));
    return { id: run.id, chat_id: run.chatId, request_message_id: run.requestMessageId, status: run.status,
      wait_reason: run.waitReason, state_version: run.stateVersion, created_at: run.createdAt.toISOString(),
      updated_at: run.updatedAt.toISOString(), proposal: proposal === null ? null : publicAgentProposal(proposal),
      steps: steps.map((step) => ({ id: step.id, ordinal: step.ordinal, label: step.label, operation: step.operation,
        status: step.status, job_id: jobs.filter((job) => job.stepId === step.id).at(-1)?.jobId ?? null,
        error: publicAgentError(step.errorCode) })), candidates: artifacts.map(publicAgentArtifact),
      error: publicAgentError(run.errorCode), can_undo: isTerminalAgentRun(run.status) && changes.some((change) => change.undoStatus === 'available') };
  }

  public async decide(scope: AgentActorScope, proposalId: string, input: AgentProposalDecision): Promise<AgentRun> {
    this.requireAvailable();
    const proposal = await this.dependencies.repository.findProposal({ ...scope, proposalId });
    if (proposal === null) throw new NotFoundError('Agent proposal not found');
    const context = await this.dependencies.repository.findRequestContext({ ...scope, runId: proposal.runId });
    if (context === null) throw new NotFoundError('Agent run not found');
    await this.dependencies.repository.decideProposal({ ...scope, proposalId, decision: input.decision,
      expectedVersion: input.expected_version, proposalDigest: input.proposal_digest, idempotencyKey: input.idempotency_key },
    (client, current) => this.dependencies.proposals.preflight(client, { ...scope, workId: context.chat.workId }, current));
    return this.getRun(scope, proposal.runId);
  }

  public async cancel(scope: AgentActorScope, runId: string, idempotencyKey: string): Promise<AgentRun> {
    this.requireAvailable();
    const result = await this.dependencies.repository.requestCancellation({ ...scope, runId, idempotencyKey });
    if (result === null) throw new NotFoundError('Agent run not found');
    return this.getRun(scope, runId);
  }

  public async upload(scope: AgentActorScope, chatId: string, untrustedInput: AgentUploadRequest): Promise<AgentArtifact> {
    this.requireAdmission();
    const input = parse(agentUploadImageSchema, untrustedInput);
    const chat = await this.requireChat(scope, chatId);
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/u.exec(input.data_url);
    if (match === null || match[2]!.length % 4 !== 0) throw new ValidationError('Invalid image data URL');
    const data = Buffer.from(match[2]!, 'base64');
    if (data.toString('base64') !== match[2]) throw new ValidationError('Invalid image encoding');
    const mimeType = match[1];
    if (mimeType !== 'image/png' && mimeType !== 'image/jpeg' && mimeType !== 'image/webp') throw new ValidationError('Unsupported image type');
    const artifactScope = { ...scope, chatId, workId: chat.workId };
    const saved = await this.dependencies.artifacts.upload(artifactScope, { clientRequestId: input.client_request_id,
      data, mimeType, purpose: input.purpose });
    return publicAgentArtifact(await this.dependencies.artifacts.get(artifactScope, saved.id));
  }

  public async settings(scope: AgentActorScope, chatId: string, untrustedInput: AgentSettingsRequest): Promise<AgentMessageReceipt> {
    this.requireAdmission();
    const input = parse(agentSettingsRequestSchema, untrustedInput);
    await this.requireChat(scope, chatId);
    const receipt = await this.dependencies.repository.enqueueUserMessage({ ...scope, chatId,
      clientRequestId: input.client_request_id, text: `自己再生成の上限を画像1枚あたり${input.max_self_regenerations}回に変更してください。`,
      attachmentIds: [], context: { origin: AGENT_SETTINGS_CONTEXT_ORIGIN, max_self_regenerations: String(input.max_self_regenerations) } });
    return { message: publicAgentMessage(receipt.message), run: await this.getRun(scope, receipt.run.id) };
  }

  public async adopt(scope: AgentActorScope, artifactId: string, input: AgentAdoptCandidate): Promise<AgentArtifact> {
    this.requireAvailable();
    return publicAgentArtifact(await this.dependencies.humanActions.adopt(scope, artifactId, input));
  }
  public async previewUndo(scope: AgentActorScope, runId: string): Promise<AgentUndoPreview> {
    this.requireAvailable();
    return this.dependencies.humanActions.previewUndo(scope, runId);
  }
  public async confirmUndo(scope: AgentActorScope, undoId: string, input: AgentUndoConfirm): Promise<AgentRun> {
    this.requireAvailable();
    const result = await this.dependencies.humanActions.confirmUndo(scope, undoId, input);
    return this.getRun(scope, result.runId);
  }
  private async requireChat(scope: AgentActorScope, chatId: string): Promise<AgentChatRecord> {
    this.requireAvailable();
    const chat = await this.dependencies.repository.findChat({ ...scope, chatId });
    if (chat === null) throw new NotFoundError('Agent chat not found');
    return chat;
  }
  private requireAvailable(): void {
    if (!this.dependencies.enabled && !this.dependencies.drainEnabled) throw new NotFoundError('Agent feature is unavailable');
  }
  private requireAdmission(): void {
    if (!this.dependencies.enabled) throw new NotFoundError('New agent requests are unavailable');
  }
}

export function publicAgentChat(chat: AgentChatRecord): AgentChat {
  return { id: chat.id, work_id: chat.workId, scope: chat.scope, max_self_regenerations: chat.maxSelfRegenerations,
    created_at: chat.createdAt.toISOString(), updated_at: chat.updatedAt.toISOString() };
}
export function publicAgentMessage(message: AgentMessageRecord): AgentMessage {
  return { id: message.id, chat_id: message.chatId, sequence: message.sequence, role: message.role, text: message.text,
    run_id: message.runId, attachment_ids: message.attachmentIds, created_at: message.createdAt.toISOString() };
}
export function publicOrihimeDownloads(runId: string, steps: readonly AgentStepRecord[]): OrihimeDownloadCard[] {
  return steps.flatMap((step) => {
    const result = asRecord(step.result);
    if (step.status !== 'completed' || result.workflow !== 'export_episode' || result.status !== 'completed') return [];
    const parsed = orihimeDownloadCardSchema.safeParse({ id: step.id, run_id: runId, job_id: result.job_id,
      filename: result.filename, format: result.format });
    return parsed.success ? [parsed.data] : [];
  });
}
export function publicAgentArtifact(artifact: AgentArtifactView): AgentArtifact {
  return { id: artifact.id, chat_id: artifact.chatId, run_id: artifact.runId, kind: artifact.kind, status: artifact.status,
    purpose: artifact.purpose, mime_type: artifact.mimeType, size_bytes: artifact.sizeBytes, image_url: artifact.imageUrl,
    thumbnail_url: artifact.thumbnailUrl, revision: artifact.revision, target_type: artifact.targetType,
    target_id: artifact.targetId, target_revision: artifact.targetRevision, source_artifact_ids: artifact.sourceArtifactIds,
    regeneration_count: artifact.regenerationCount, review: artifact.review, created_at: artifact.createdAt.toISOString(),
    retained_until: artifact.retainedUntil?.toISOString() ?? null };
}
export function publicAgentProposal(proposal: AgentProposalRecord): AgentProposal {
  return { id: proposal.id, run_id: proposal.runId, version: proposal.version, digest: proposal.digest, status: proposal.status,
    summary: proposal.summary, impact: proposal.impact, outside_scope: proposal.outsideScope, amount_credits: proposal.amountCredits,
    changes: proposal.items.map((item) => {
      const envelope = asRecord(item.command);
      const command = parseStoredCommand(item.command);
      // The review shows the manuscript; its internal grounding proof stays in the signed journal.
      const displayPayload = Object.fromEntries(Object.entries(command.payload).filter(([key]) => key !== 'story_setup'));
      const afterSummary = Object.hasOwn(command.payload, 'story_setup')
        ? canonicalJson({ label: item.label, changes: displayPayload }).slice(0, 4000) : item.afterSummary;
      return { id: item.id, operation: item.operation, label: item.label, target_type: item.targetType,
        target_id: item.targetId, base_revision: item.baseRevision, before_summary: item.beforeSummary,
        after_summary: afterSummary, amount_credits: item.amountCredits, depends_on: item.dependsOn,
        change_details: canonicalJson({ '変更前': envelope.before_values ?? null, '変更内容': displayPayload }) };
    }), created_at: proposal.createdAt.toISOString(), expires_at: proposal.expiresAt.toISOString() };
}
function asRecord(value: unknown): Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function parseMessageCursor(value: string): number {
  if (!/^\d{1,10}$/u.test(value) || Number(value) < 1 || Number(value) > 2147483647) throw new ValidationError('Invalid message cursor');
  return Number(value);
}
function parse<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ValidationError('Invalid agent request');
  return parsed.data;
}
function publicAgentError(code: string | null): string | null {
  if (code === null) return null;
  if (code === 'RESOURCE_STALE' || code === 'PAGE_STALE' || code === 'CONFLICT') return '対象が変更されました。最新の内容を確認してください。';
  if (code === 'INSUFFICIENT_CREDITS') return 'クレジットが不足しています。';
  return '処理を完了できませんでした。完了済みの変更と未実行の内容を確認してください。';
}
