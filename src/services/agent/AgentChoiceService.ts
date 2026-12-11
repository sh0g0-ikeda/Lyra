import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { canonicalHash, canonicalJson } from '../../domain/agent/AgentPolicy.js';
import { ValidationError } from '../../domain/errors/index.js';
import type { AgentActorScope, AgentMessageRecord, AgentRunClaim, AgentRunRecord } from './AgentRepository.js';

const id = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const choiceOptionSchema = z.object({
  id,
  label: z.string().min(1).max(200),
  description: z.string().max(500).optional(),
  value: z.string().min(1).max(2000),
}).strict();
const storedChoiceCardSchema = z.object({
  id,
  run_id: id,
  version: z.number().int().positive(),
  digest,
  prompt: z.string().min(1).max(4000),
  options: z.array(choiceOptionSchema).min(2).max(6),
  expires_at: timestamp,
}).strict();

export const agentChoiceCardSchema = storedChoiceCardSchema.transform((card) => ({
  id: card.id,
  run_id: card.run_id,
  version: card.version,
  digest: card.digest,
  prompt: card.prompt,
  options: card.options.map(({ value: _value, ...option }) => option),
  expires_at: card.expires_at,
}));
export type AgentChoiceCard = z.output<typeof agentChoiceCardSchema>;
export type AgentChoiceCardDetails = AgentChoiceCard & {
  message_id: string;
  answered: boolean;
  selected_option_id?: string;
};

const storedChoiceDecisionSchema = z.object({
  option_id: id.optional(),
  reply_text: z.string().min(1).max(2000).optional(),
  value: z.string().min(1).max(2000),
  version: z.number().int().positive(),
  digest,
  idempotency_key: id,
}).strict().refine((decision) => (decision.option_id === undefined) !== (decision.reply_text === undefined));

export type AgentChoiceDecisionInput = {
  choiceId: string;
  expectedVersion: number;
  digest: string;
  idempotencyKey: string;
} & ({ optionId: string; replyText?: never } | { replyText: string; optionId?: never });

export interface AgentChoiceControlPort {
  decide(scope: AgentActorScope, input: AgentChoiceDecisionInput): Promise<{ run: AgentRunRecord; replayed: boolean }>;
}

export interface AgentChoiceRepositoryPort {
  createChoiceCard(input: {
    claim: AgentRunClaim;
    prompt: string;
    serializedCard: string;
  }): Promise<AgentMessageRecord>;
  decideChoice(input: AgentActorScope & AgentChoiceDecisionInput): Promise<{ run: AgentRunRecord; replayed: boolean }>;
}

export interface AgentChoiceCreationPort {
  create(input: {
    claim: AgentRunClaim;
    prompt: string;
    choices: Array<{ label: string; description?: string; value: string }>;
  }): Promise<{ message: AgentMessageRecord; card: AgentChoiceCard }>;
}

const CHOICE_TTL_MS = 30 * 60 * 1000;

/** Server assigns IDs and signs the hidden option values. Model output is only
 * untrusted choice copy until this boundary validates and persists the card. */
export class AgentChoiceService implements AgentChoiceControlPort, AgentChoiceCreationPort {
  public constructor(private readonly repository: AgentChoiceRepositoryPort, private readonly now: () => Date = () => new Date()) {}

  public async create(input: Parameters<AgentChoiceCreationPort['create']>[0]): ReturnType<AgentChoiceCreationPort['create']> {
    const unsigned = {
      id: randomUUID(),
      run_id: input.claim.run.id,
      version: input.claim.run.stateVersion,
      prompt: input.prompt,
      options: input.choices.map((choice) => ({ id: randomUUID(), ...choice })),
      expires_at: new Date(this.now().getTime() + CHOICE_TTL_MS).toISOString(),
    };
    const parsed = storedChoiceCardSchema.omit({ digest: true }).safeParse(unsigned);
    if (!parsed.success) throw new ValidationError('Agent choices are invalid');
    const stored = { ...parsed.data, digest: canonicalHash(parsed.data) };
    const serializedCard = canonicalJson(stored);
    if (serializedCard.length > 60_000) throw new ValidationError('Agent choices are too large');
    const message = await this.repository.createChoiceCard({ claim: input.claim, prompt: stored.prompt, serializedCard });
    return { message, card: projectAgentChoiceCard({ choice_card: serializedCard })! };
  }

  public decide(scope: AgentActorScope, input: AgentChoiceDecisionInput): Promise<{ run: AgentRunRecord; replayed: boolean }> {
    return this.repository.decideChoice({ ...scope, ...input });
  }
}

/** Parent v2 presentation calls this pure helper; legacy message DTO remains
 * unchanged and never receives hidden option values. */
export function projectAgentChoiceCard(context: unknown): AgentChoiceCard | null {
  if (typeof context !== 'object' || context === null || Array.isArray(context)) return null;
  const raw = (context as Record<string, unknown>).choice_card;
  if (typeof raw !== 'string') return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  const parsed = agentChoiceCardSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The negotiated v2 view anchors one public card to its assistant message.
 * Stored command values and free-text replies deliberately never cross this boundary. */
export function projectAgentChoiceCardDetails(message: Pick<AgentMessageRecord, 'id' | 'context'>): AgentChoiceCardDetails | null {
  const card = projectAgentChoiceCard(message.context);
  if (card === null) return null;
  const rawContext = typeof message.context === 'object' && message.context !== null && !Array.isArray(message.context)
    ? message.context as Record<string, unknown> : null;
  const rawDecision = rawContext?.choice_decision;
  if (typeof rawDecision !== 'string') return { ...card, message_id: message.id, answered: false };
  let candidate: unknown;
  try { candidate = JSON.parse(rawDecision); } catch { return { ...card, message_id: message.id, answered: false }; }
  const decision = storedChoiceDecisionSchema.safeParse(candidate);
  if (!decision.success) return { ...card, message_id: message.id, answered: false };
  if (decision.data.option_id === undefined) return { ...card, message_id: message.id, answered: true };
  if (!card.options.some((option) => option.id === decision.data.option_id)) {
    return { ...card, message_id: message.id, answered: false };
  }
  return { ...card, message_id: message.id, answered: true, selected_option_id: decision.data.option_id };
}

export function parseStoredAgentChoiceCard(serialized: string): z.infer<typeof storedChoiceCardSchema> {
  let value: unknown;
  try { value = JSON.parse(serialized); } catch { throw new ValidationError('Agent choice card is invalid'); }
  const parsed = storedChoiceCardSchema.safeParse(value);
  if (!parsed.success) throw new ValidationError('Agent choice card is invalid');
  const { digest: storedDigest, ...unsigned } = parsed.data;
  if (canonicalHash(unsigned) !== storedDigest) throw new ValidationError('Agent choice card digest is invalid');
  return parsed.data;
}
