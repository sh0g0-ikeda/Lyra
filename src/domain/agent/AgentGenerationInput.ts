import { z } from 'zod';
import { ValidationError } from '../errors/index.js';
import { PAGE_GENERATION_INPUT_IMAGE_LIMITS } from '../constants/generation.js';
import type { GenerationQuoteSnapshot } from '../types/generationQuote.js';
import { STORED_RASTER_IMAGE_MAX_BYTES } from '../generation/RasterImageInput.js';

/** Created from authorized immutable artifacts and the approved command. Never
 * accepted by a public generation endpoint or interpreted as tool instructions. */
export const agentGenerationInputSchema = z.object({
  version: z.literal(1), instructions: z.string().max(4000),
  references: z.array(z.object({
    artifact_id: z.string().uuid(), purpose: z.enum(['character','appearance','composition','style','result']),
    s3_key: z.string().min(1).max(1024), mime_type: z.enum(['image/png','image/jpeg','image/webp']),
    size_bytes: z.number().int().min(1).max(STORED_RASTER_IMAGE_MAX_BYTES),
    subject_entity_id: z.string().uuid().nullable(),
    image_model: z.string().nullable(), provider_model_id: z.string().nullable(), provider: z.string().nullable(),
  }).strict()).max(PAGE_GENERATION_INPUT_IMAGE_LIMITS.MAX_ENTITY_REFERENCE_IMAGES),
}).strict();
export type AgentGenerationInput = z.infer<typeof agentGenerationInputSchema>;
export interface AgentGenerationInputRequest { instructions: string; sourceArtifactIds: string[] }
export function countAgentGenerationReferences(snapshot: GenerationQuoteSnapshot, input: AgentGenerationInput): number {
  if (snapshot.kind !== 'page') return input.references.length;
  const subjects = new Set(input.references.flatMap((reference) => reference.subject_entity_id === null ? [] : [reference.subject_entity_id]));
  const keys = new Set(input.references.map((reference) => reference.s3_key));
  const official = (snapshot.prompt.inputSnapshot.references ?? []).filter((reference) => !subjects.has(reference.entityId) && !keys.has(reference.s3Key));
  return official.length + input.references.length;
}
export function parseAgentGenerationInput(value: unknown): AgentGenerationInput {
  const parsed = agentGenerationInputSchema.safeParse(value);
  if (!parsed.success || new Set(parsed.data.references.map((image) => image.artifact_id)).size !== parsed.data.references.length) {
    throw new ValidationError('Invalid agent generation image inputs');
  }
  return parsed.data;
}
