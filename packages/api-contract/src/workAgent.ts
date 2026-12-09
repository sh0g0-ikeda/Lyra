import { z } from 'zod';

// Additive v1 protocol. Never extend the historical Mobile job/response enums.
export const AGENT_MAX_SELF_REGENERATIONS = 5;
export const AGENT_DEFAULT_SELF_REGENERATIONS = 2;
export const AGENT_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const AGENT_MAX_MESSAGE_LENGTH = 8000;
export const AGENT_MAX_ATTACHMENTS = 4;
const id = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
export const agentScopeSchema = z.object({ type: z.enum(['work', 'chapter', 'episode']), id }).strict();
export const agentCapabilitiesSchema = z.object({
  enabled: z.boolean(), contract_version: z.literal(1),
  drain_enabled: z.boolean().optional(),
  max_self_regenerations: z.number().int().min(0).max(AGENT_MAX_SELF_REGENERATIONS),
  max_upload_bytes: z.number().int().positive().max(AGENT_MAX_UPLOAD_BYTES),
}).strict();
export const agentResolveChatSchema = z.object({ scope: agentScopeSchema }).strict();
export const agentContextSchema = z.object({
  entity_id: id.optional(), page_id: id.optional(), panel_id: id.optional(),
}).strict();
export const agentSendMessageSchema = z.object({
  client_request_id: id, text: z.string().max(AGENT_MAX_MESSAGE_LENGTH),
  attachment_ids: z.array(id).max(AGENT_MAX_ATTACHMENTS), context: agentContextSchema.optional(),
}).strict().refine((value) => value.text.trim().length > 0 || value.attachment_ids.length > 0, 'A message or image is required')
  .refine((value) => new Set(value.attachment_ids).size === value.attachment_ids.length, 'Duplicate attachment');
export const agentProposalDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']), expected_version: z.number().int().positive(),
  proposal_digest: digest, idempotency_key: id,
}).strict();
export const agentIdempotentRequestSchema = z.object({ idempotency_key: id }).strict();
export const agentSettingsRequestSchema = z.object({
  client_request_id: id, max_self_regenerations: z.number().int().min(0).max(AGENT_MAX_SELF_REGENERATIONS),
}).strict();
export const agentAdoptCandidateSchema = z.object({
  expected_candidate_revision: z.number().int().positive(),
  expected_target_revision: z.string().min(1).max(256), idempotency_key: id,
}).strict();
export const agentUndoConfirmSchema = z.object({
  digest, selected_change_ids: z.array(id).min(1).max(4096), idempotency_key: id,
}).strict().refine((value) => new Set(value.selected_change_ids).size === value.selected_change_ids.length, 'Duplicate change');
export const agentImagePurposeSchema = z.enum(['character', 'appearance', 'composition', 'style', 'result']);
export const agentUploadImageSchema = z.object({
  client_request_id: id, data_url: z.string().min(1).max(7_000_000),
  purpose: agentImagePurposeSchema.exclude(['result']),
}).strict();
export const agentRunStatusSchema = z.enum([
  'queued', 'running', 'waiting_user', 'waiting_job', 'cancel_requested',
  'completed', 'partially_completed', 'failed', 'cancelled',
]);
export const agentWaitReasonSchema = z.enum(['clarification', 'approval', 'additional_credit', 'image_adoption', 'conflict']).nullable();
export const agentOperationSchema = z.enum([
  'update_entity', 'create_entity', 'update_story', 'update_panel', 'update_page',
  'update_layout', 'page_structure', 'panel_structure', 'generate_page', 'generate_reference', 'update_settings',
]);
export const agentProposalChangeSchema = z.object({
  id, operation: agentOperationSchema, label: z.string().min(1).max(500),
  target_type: z.enum(['work', 'chapter', 'episode', 'entity', 'page', 'panel', 'chat']), target_id: id,
  base_revision: z.string().min(1).max(256), before_summary: z.string().max(4000), after_summary: z.string().max(4000),
  amount_credits: z.number().nonnegative(), depends_on: z.array(id).max(512),
  change_details: z.string().max(196608).optional(),
}).strict();
export const agentProposalSchema = z.object({
  id, run_id: id, version: z.number().int().positive(), digest,
  status: z.enum(['pending', 'approved', 'rejected', 'stale', 'superseded', 'executed']),
  summary: z.string().min(1).max(4000), impact: z.string().max(8000),
  outside_scope: z.boolean(), amount_credits: z.number().nonnegative(),
  changes: z.array(agentProposalChangeSchema).min(1).max(512), created_at: timestamp, expires_at: timestamp,
}).strict();
export const agentArtifactSchema = z.object({
  id, chat_id: id, run_id: id.nullable(), kind: z.enum(['reference', 'candidate']),
  status: z.enum(['available', 'candidate', 'adopted', 'discarded']), purpose: agentImagePurposeSchema,
  mime_type: z.enum(['image/jpeg', 'image/png', 'image/webp']), size_bytes: z.number().int().nonnegative(),
  image_url: z.string().max(4096).nullable(), thumbnail_url: z.string().max(4096).nullable(),
  revision: z.number().int().positive(), target_type: z.enum(['entity', 'page']).nullable(),
  target_id: id.nullable(), target_revision: z.string().max(256).nullable(),
  source_artifact_ids: z.array(id).max(32), regeneration_count: z.number().int().nonnegative(),
  review: z.object({ passed: z.boolean(), issues: z.array(z.string().max(1000)).max(20) }).strict().nullable(),
  created_at: timestamp, retained_until: timestamp.nullable(),
}).strict();
export const agentChatSchema = z.object({
  id, work_id: id, scope: agentScopeSchema, created_at: timestamp, updated_at: timestamp,
  max_self_regenerations: z.number().int().min(0).max(AGENT_MAX_SELF_REGENERATIONS),
}).strict();
export const agentMessageSchema = z.object({
  id, chat_id: id, sequence: z.number().int().positive(), role: z.enum(['user', 'assistant', 'system']),
  text: z.string().max(16000), run_id: id.nullable(), attachment_ids: z.array(id).max(512), created_at: timestamp,
}).strict();
export const agentStepSchema = z.object({
  id, ordinal: z.number().int().nonnegative(), label: z.string().max(500), operation: agentOperationSchema,
  status: z.enum(['pending', 'running', 'waiting_job', 'completed', 'failed', 'skipped', 'cancelled', 'undo_completed', 'undo_conflict']),
  job_id: id.nullable(), error: z.string().max(1000).nullable(),
}).strict();
export const agentRunSchema = z.object({
  id, chat_id: id, request_message_id: id, status: agentRunStatusSchema, wait_reason: agentWaitReasonSchema,
  state_version: z.number().int().positive(), created_at: timestamp, updated_at: timestamp,
  proposal: agentProposalSchema.nullable(), steps: z.array(agentStepSchema).max(4096),
  candidates: z.array(agentArtifactSchema).max(4096), error: z.string().max(1000).nullable(), can_undo: z.boolean(),
}).strict();
export const agentMessagesResponseSchema = z.object({
  chat: agentChatSchema, messages: z.array(agentMessageSchema).max(100),
  runs: z.array(agentRunSchema).max(100), artifacts: z.array(agentArtifactSchema).max(400),
  next_cursor: z.string().max(256).nullable(),
}).strict();
export const agentMessageReceiptSchema = z.object({ message: agentMessageSchema, run: agentRunSchema }).strict();
export const agentUndoPreviewSchema = z.object({
  undo_id: id, run_id: id, digest, expires_at: timestamp,
  changes: z.array(z.object({
    change_id: id, label: z.string().max(500), status: z.enum(['safe', 'conflict', 'already_undone']),
    reason: z.string().max(1000).nullable(),
  }).strict()).max(4096),
}).strict();

export type AgentScope = z.infer<typeof agentScopeSchema>;
export type AgentCapabilities = z.infer<typeof agentCapabilitiesSchema>;
export type AgentChat = z.infer<typeof agentChatSchema>;
export type AgentContext = z.infer<typeof agentContextSchema>;
export type AgentMessage = z.infer<typeof agentMessageSchema>;
export type AgentSendMessage = z.infer<typeof agentSendMessageSchema>;
export type AgentProposal = z.infer<typeof agentProposalSchema>;
export type AgentProposalChange = z.infer<typeof agentProposalChangeSchema>;
export type AgentProposalDecision = z.infer<typeof agentProposalDecisionSchema>;
export type AgentRun = z.infer<typeof agentRunSchema>;
export type AgentRunStatus = z.infer<typeof agentRunStatusSchema>;
export type AgentWaitReason = z.infer<typeof agentWaitReasonSchema>;
export type AgentStep = z.infer<typeof agentStepSchema>;
export type AgentArtifact = z.infer<typeof agentArtifactSchema>;
export type AgentImagePurpose = z.infer<typeof agentImagePurposeSchema>;
export type AgentMessagesResponse = z.infer<typeof agentMessagesResponseSchema>;
export type AgentMessageReceipt = z.infer<typeof agentMessageReceiptSchema>;
export type AgentAdoptCandidate = z.infer<typeof agentAdoptCandidateSchema>;
export type AgentUndoPreview = z.infer<typeof agentUndoPreviewSchema>;
export type AgentUndoConfirm = z.infer<typeof agentUndoConfirmSchema>;
