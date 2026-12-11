import { z } from 'zod';
import { agentChatSchema, agentMessagesResponseSchema } from './workAgent.js';

const id = z.string().uuid();
const finiteNumber = z.number().finite();
const timestamp = z.string().datetime({ offset: true });
const digest = z.string().regex(/^[a-f0-9]{64}$/u);

export const orihimeBalanceSchema = z.object({
  balance_percent: finiteNumber.min(0).max(100),
  carry_percent: finiteNumber.min(0),
  auto_charge_enabled: z.boolean(),
  available_lyra_credits: z.number().int().nonnegative(),
  credits_per_full_charge: z.literal(10),
  percent_per_credit: z.literal(10),
  can_manage_settings: z.boolean(),
  can_charge: z.boolean(),
}).strict();

export const orihimeBalanceResponseSchema = z.object({ balance: orihimeBalanceSchema }).strict();
/** Explicit opt-in keeps APK 120's strict 10/10 wallet response unchanged. */
export const orihimeBalanceV2Schema = orihimeBalanceSchema.extend({
  credits_per_full_charge: z.literal(100),
  percent_per_credit: z.literal(1),
});
export const orihimeBalanceV2ResponseSchema = z.object({ balance: orihimeBalanceV2Schema }).strict();
export const orihimeSettingsRequestSchema = z.object({ auto_charge_enabled: z.boolean(), idempotency_key: id }).strict();
export const orihimeChargeRequestSchema = z.object({ credits: z.number().int().min(1).max(10), idempotency_key: id }).strict();
export const orihimeChargeV2RequestSchema = orihimeChargeRequestSchema.extend({ credits: z.number().int().min(1).max(100) });
export const orihimeCapabilitiesSchema = z.object({
  enabled: z.boolean(),
  drain_enabled: z.boolean().optional(),
  contract_version: z.literal(2),
  max_self_regenerations: z.literal(2),
  max_upload_bytes: z.number().int().positive().max(5 * 1024 * 1024),
}).strict();
export const orihimeChoiceCardSchema = z.object({
  id, run_id: id, version: z.number().int().positive(), digest,
  prompt: z.string().max(4000),
  options: z.array(z.object({ id, label: z.string().min(1).max(200), description: z.string().max(500).optional() }).strict()).min(2).max(6),
  expires_at: timestamp,
  /** Opt-in only: omitted for released APK card compatibility. */
  message_id: id.optional(),
  answered: z.boolean().optional(),
  selected_option_id: id.optional(),
}).strict();
export const orihimeChoiceDecisionSchema = z.object({ option_id: id, expected_version: z.number().int().positive(), choice_digest: digest, idempotency_key: id }).strict();
export const orihimeChoiceReplySchema = z.object({ text: z.string().min(1).max(2000).refine(value => value.trim().length > 0),
  expected_version: z.number().int().positive(), choice_digest: digest, idempotency_key: id }).strict();
export const orihimeChatResetRequestSchema = z.object({ confirm: z.literal(true), idempotency_key: id }).strict();
export const orihimeChatResetResponseSchema = z.object({ chat: agentChatSchema }).strict();
export const orihimeDownloadCardSchema = z.object({ id, run_id: id, job_id: id,
  filename: z.string().min(1).max(512), format: z.enum(['pdf', 'zip']) }).strict();
export const orihimeMessagesResponseSchema = agentMessagesResponseSchema.extend({
  choice_cards: z.array(orihimeChoiceCardSchema).max(100), downloads: z.array(orihimeDownloadCardSchema).max(100).optional(),
}).strict();

export type OrihimeBalance = z.infer<typeof orihimeBalanceSchema> | z.infer<typeof orihimeBalanceV2Schema>;
export type OrihimeSettingsRequest = z.infer<typeof orihimeSettingsRequestSchema>;
export type OrihimeChargeRequest = z.infer<typeof orihimeChargeRequestSchema>;
export type OrihimeChoiceCard = z.infer<typeof orihimeChoiceCardSchema>;
export type OrihimeChoiceDecision = z.infer<typeof orihimeChoiceDecisionSchema>;
export type OrihimeChoiceReply = z.infer<typeof orihimeChoiceReplySchema>;
export type OrihimeChatResetRequest = z.infer<typeof orihimeChatResetRequestSchema>;
export type OrihimeMessagesResponse = z.infer<typeof orihimeMessagesResponseSchema>;
export type OrihimeDownloadCard = z.infer<typeof orihimeDownloadCardSchema>;
