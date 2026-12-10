/**
 * Mobile work-chat transport.  The API client owns authentication/retry; this
 * sidecar owns only the additive /api/agent paths and their bounded contract.
 * A missing capability is intentionally non-fatal so released editor flows stay
 * usable against an older backend (Unified Spec v4, Work chat agent contract).
 */
import { z, type ZodType } from 'zod';

export type AgentRequestTransport = <T>(path: string, schema: ZodType<T>, init?: { method?: string; body?: unknown }) => Promise<T>;
export type AgentScope = { type: 'work' | 'chapter' | 'episode'; id: string };
export type AgentContext = { entity_id?: string; page_id?: string; panel_id?: string };
export type AgentImagePurpose = 'character' | 'appearance' | 'composition' | 'style';

const id = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const scopeSchema = z.object({ type: z.enum(['work', 'chapter', 'episode']), id }).strict();
const capabilitiesSchema = z.object({ enabled: z.boolean(), drain_enabled: z.boolean().optional(), contract_version: z.union([z.literal(2), z.literal(1)]), max_self_regenerations: z.number().int().min(0).max(5), max_upload_bytes: z.number().int().positive().max(5 * 1024 * 1024) }).strict();
const artifactSchema = z.object({ id, chat_id: id, run_id: id.nullable(), kind: z.enum(['reference', 'candidate']), status: z.enum(['available', 'candidate', 'adopted', 'discarded']), purpose: z.enum(['character', 'appearance', 'composition', 'style', 'result']), mime_type: z.enum(['image/jpeg', 'image/png', 'image/webp']), size_bytes: z.number().int().nonnegative(), image_url: z.string().nullable(), thumbnail_url: z.string().nullable(), revision: z.number().int().positive(), target_type: z.enum(['entity', 'page']).nullable(), target_id: id.nullable(), target_revision: z.string().nullable(), source_artifact_ids: z.array(id), regeneration_count: z.number().int().nonnegative(), review: z.object({ passed: z.boolean(), issues: z.array(z.string()) }).nullable(), created_at: timestamp, retained_until: timestamp.nullable() }).strict();
const proposalSchema = z.object({ id, run_id: id, version: z.number().int().positive(), digest: z.string().regex(/^[a-f0-9]{64}$/u), status: z.enum(['pending', 'approved', 'rejected', 'stale', 'superseded', 'executed']), summary: z.string(), impact: z.string(), outside_scope: z.boolean(), amount_credits: z.number().nonnegative(), changes: z.array(z.object({ id, operation: z.string(), label: z.string(), target_type: z.string(), target_id: id, base_revision: z.string(), before_summary: z.string(), after_summary: z.string(), amount_credits: z.number().nonnegative(), depends_on: z.array(id), change_details: z.string().max(196608).optional() }).strict()), created_at: timestamp, expires_at: timestamp }).strict();
const runSchema = z.object({ id, chat_id: id, request_message_id: id, status: z.enum(['queued', 'running', 'waiting_user', 'waiting_job', 'cancel_requested', 'completed', 'partially_completed', 'failed', 'cancelled']), wait_reason: z.enum(['clarification', 'approval', 'additional_credit', 'image_adoption', 'conflict']).nullable(), state_version: z.number().int().positive(), created_at: timestamp, updated_at: timestamp, proposal: proposalSchema.nullable(), steps: z.array(z.object({ id, ordinal: z.number().int(), label: z.string(), operation: z.string(), status: z.string(), job_id: id.nullable(), error: z.string().nullable() }).strict()), candidates: z.array(artifactSchema), error: z.string().nullable(), can_undo: z.boolean() }).strict();
const chatSchema = z.object({ id, work_id: id, scope: scopeSchema, created_at: timestamp, updated_at: timestamp, max_self_regenerations: z.number().int().min(0).max(5) }).strict();
const messageSchema = z.object({ id, chat_id: id, sequence: z.number().int().positive(), role: z.enum(['user', 'assistant', 'system']), text: z.string(), run_id: id.nullable(), attachment_ids: z.array(id), created_at: timestamp }).strict();
const choiceCardSchema = z.object({ id, run_id: id, version: z.number().int().positive(), digest: z.string().regex(/^[a-f0-9]{64}$/u), prompt: z.string().max(4000), options: z.array(z.object({ id, label: z.string().min(1).max(200), description: z.string().max(500).optional() }).strict()).min(2).max(6), expires_at: timestamp }).strict();
const downloadCardSchema = z.object({ id, run_id: id, job_id: id, filename: z.string().min(1).max(512), format: z.enum(['pdf', 'zip']) }).strict();
const messagesSchema = z.object({ chat: chatSchema, messages: z.array(messageSchema), runs: z.array(runSchema), artifacts: z.array(artifactSchema), next_cursor: z.string().nullable(), choice_cards: z.array(choiceCardSchema).max(100).default([]), downloads: z.array(downloadCardSchema).max(100).optional() }).strict();
const receiptSchema = z.object({ message: messageSchema, run: runSchema }).strict();
const undoSchema = z.object({ undo_id: id, run_id: id, digest: z.string().regex(/^[a-f0-9]{64}$/u), expires_at: timestamp, changes: z.array(z.object({ change_id: id, label: z.string(), status: z.enum(['safe', 'conflict', 'already_undone']), reason: z.string().nullable() }).strict()) }).strict();

export type AgentCapabilities = z.infer<typeof capabilitiesSchema>;
export type AgentChatData = z.infer<typeof chatSchema>;
export type AgentMessages = z.infer<typeof messagesSchema>;
export type AgentUndoPreview = z.infer<typeof undoSchema>;
export type AgentRun = z.infer<typeof runSchema>;
export type AgentArtifact = z.infer<typeof artifactSchema>;
export type AgentChoiceCard = z.infer<typeof choiceCardSchema>;
export type AgentDownloadCard = z.infer<typeof downloadCardSchema>;
export type AgentMessageInput = { client_request_id: string; text: string; attachment_ids: string[]; context?: AgentContext };

const withOrganization = (path: string, organizationId: string | null): string => organizationId === null ? path : `${path}?organization_id=${encodeURIComponent(organizationId)}`;
const requireUuid = (value: string): string => id.parse(value);

export class AgentApi {
  public constructor(private readonly request: AgentRequestTransport, private readonly organizationId: string | null) {}
  public async getCapabilities(): Promise<AgentCapabilities | null> { try { return await this.request('/api/agent/v2/capabilities', capabilitiesSchema); } catch (error) { if (typeof error === 'object' && error !== null && Reflect.get(error, 'status') === 404) return null; throw error; } }
  public resolveChat(scope: AgentScope): Promise<{ chat: AgentChatData }> { return this.request(withOrganization('/api/agent/v2/chats/resolve', this.organizationId), z.object({ chat: chatSchema }).strict(), { method: 'PUT', body: { scope: scopeSchema.parse(scope) } }); }
  public getMessages(chatId: string, cursor?: string | null): Promise<AgentMessages> { const params = new URLSearchParams(); params.set('limit', '100'); if (cursor !== null && cursor !== undefined) params.set('cursor', cursor); if (this.organizationId !== null) params.set('organization_id', this.organizationId); return this.request(`/api/agent/v2/chats/${encodeURIComponent(requireUuid(chatId))}/messages?${params.toString()}`, messagesSchema); }
  public sendMessage(chatId: string, input: AgentMessageInput): Promise<z.infer<typeof receiptSchema>> { const body = z.object({ client_request_id: id, text: z.string().max(8000), attachment_ids: z.array(id).max(4), context: z.object({ entity_id: id.optional(), page_id: id.optional(), panel_id: id.optional() }).strict().optional() }).strict().refine((v) => v.text.trim().length > 0 || v.attachment_ids.length > 0).parse(input); return this.request(withOrganization(`/api/agent/v2/chats/${encodeURIComponent(requireUuid(chatId))}/messages`, this.organizationId), receiptSchema, { method: 'POST', body }); }
  public choice(cardId: string, body: { option_id: string; expected_version: number; choice_digest: string; idempotency_key: string }): Promise<{ run: AgentRun }> { const parsed = z.object({ option_id: id, expected_version: z.number().int().positive(), choice_digest: z.string().regex(/^[a-f0-9]{64}$/u), idempotency_key: id }).strict().parse(body); return this.request(withOrganization(`/api/agent/v2/choices/${encodeURIComponent(requireUuid(cardId))}/decision`, this.organizationId), z.object({ run: runSchema }).strict(), { method: 'POST', body: parsed }); }
  public decision(proposalId: string, body: { decision: 'approve' | 'reject'; expected_version: number; proposal_digest: string; idempotency_key: string }): Promise<{ run: AgentRun }> { return this.request(withOrganization(`/api/agent/proposals/${encodeURIComponent(requireUuid(proposalId))}/decision`, this.organizationId), z.object({ run: runSchema }).strict(), { method: 'POST', body }); }
  public cancel(runId: string, idempotencyKey: string): Promise<{ run: AgentRun }> { return this.request(withOrganization(`/api/agent/runs/${encodeURIComponent(requireUuid(runId))}/cancel`, this.organizationId), z.object({ run: runSchema }).strict(), { method: 'POST', body: { idempotency_key: requireUuid(idempotencyKey) } }); }
  public adopt(candidateId: string, body: { expected_candidate_revision: number; expected_target_revision: string; idempotency_key: string }): Promise<{ artifact: AgentArtifact }> { return this.request(withOrganization(`/api/agent/candidates/${encodeURIComponent(requireUuid(candidateId))}/adopt`, this.organizationId), z.object({ artifact: artifactSchema }).strict(), { method: 'POST', body }); }
  public undoPreview(runId: string, idempotencyKey: string): Promise<z.infer<typeof undoSchema>> { return this.request(withOrganization(`/api/agent/runs/${encodeURIComponent(requireUuid(runId))}/undo-preview`, this.organizationId), undoSchema, { method: 'POST', body: { idempotency_key: requireUuid(idempotencyKey) } }); }
  public undoConfirm(undoId: string, body: { digest: string; selected_change_ids: string[]; idempotency_key: string }): Promise<{ run: AgentRun }> { return this.request(withOrganization(`/api/agent/undos/${encodeURIComponent(requireUuid(undoId))}/confirm`, this.organizationId), z.object({ run: runSchema }).strict(), { method: 'POST', body }); }
  public uploadImage(chatId: string, body: { client_request_id: string; data_url: string; purpose: AgentImagePurpose }): Promise<{ artifact: AgentArtifact }> { const parsed = z.object({ client_request_id: id, data_url: z.string().min(1).max(7_000_000), purpose: z.enum(['character', 'appearance', 'composition', 'style']) }).strict().parse(body); return this.request(withOrganization(`/api/agent/chats/${encodeURIComponent(requireUuid(chatId))}/attachments`, this.organizationId), z.object({ artifact: artifactSchema }).strict(), { method: 'POST', body: parsed }); }
  public settings(chatId: string, body: { client_request_id: string; max_self_regenerations: number }): Promise<z.infer<typeof receiptSchema>> { return this.request(withOrganization(`/api/agent/chats/${encodeURIComponent(requireUuid(chatId))}/settings`, this.organizationId), receiptSchema, { method: 'POST', body: z.object({ client_request_id: id, max_self_regenerations: z.number().int().min(0).max(5) }).strict().parse(body) }); }
}
