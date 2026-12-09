import { createHash } from 'node:crypto';
import { ValidationError } from '../errors/index.js';
import { AGENT_MAX_SELF_REGENERATIONS, type AgentRunStatus } from '../../../packages/api-contract/src/workAgent.js';

export const AGENT_MAX_JSON_BYTES = 2_000_000;
export const AGENT_MAX_READS_PER_TURN = 12;
export const AGENT_MAX_CONTEXT_CHARS = 96_000;
export const AGENT_MAX_CHAT_HISTORY_CHARS = 32_000;
export const AGENT_RUN_LEASE_MS = 180_000;
export const AGENT_PROPOSAL_TTL_MS = 30 * 60 * 1000;
export const AGENT_MAX_OPERATIONS = 512;
export const AGENT_MAX_MODEL_OUTPUT_TOKENS = 24_000;
export const ORIHIME_MIN_MODEL_OUTPUT_TOKENS = 4_096;

/** The human approval hashes the same bounded value that the executor consumes. */
export function canonicalHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function canonicalJson(value: unknown): string {
  const seen = new WeakSet<object>();
  function normalize(input: unknown, depth: number): unknown {
    if (depth > 40) throw new ValidationError('Agent data is too deeply nested');
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (typeof input !== 'object') throw new ValidationError('Agent data must be valid JSON');
    if (input instanceof Date) return input.toISOString();
    if (seen.has(input)) throw new ValidationError('Agent data contains a cycle');
    seen.add(input);
    let result: unknown;
    if (Array.isArray(input)) {
      result = input.map((entry) => normalize(entry, depth + 1));
    } else {
      const record = input as Record<string, unknown>;
      result = Object.fromEntries(Object.keys(record).sort().map((key) => [key, normalize(record[key], depth + 1)]));
    }
    seen.delete(input);
    return result;
  }
  const result = JSON.stringify(normalize(value, 0));
  if (Buffer.byteLength(result, 'utf8') > AGENT_MAX_JSON_BYTES) throw new ValidationError('Agent data exceeds its size limit');
  return result;
}

export function requireRegenerationApproval(input: {
  completedRegenerations: number; maxRegenerations: number; approved: boolean;
}): 'allowed' | 'approval_required' | 'limit_reached' {
  if (!Number.isInteger(input.maxRegenerations) || input.maxRegenerations < 0 || input.maxRegenerations > AGENT_MAX_SELF_REGENERATIONS
    || !Number.isInteger(input.completedRegenerations) || input.completedRegenerations < 0) {
    throw new ValidationError('Invalid self-regeneration limit');
  }
  if (input.completedRegenerations >= input.maxRegenerations) return 'limit_reached';
  return input.approved ? 'allowed' : 'approval_required';
}

export function validateCommandDependencies(items: Array<{ id: string; dependsOn: string[] }>): void {
  if (items.length > AGENT_MAX_OPERATIONS) throw new ValidationError('Too many proposed operations');
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id) || item.dependsOn.some((id) => !seen.has(id))) {
      throw new ValidationError('Agent operations must have unique IDs and earlier dependencies');
    }
    seen.add(item.id);
  }
}

export function isTerminalAgentRun(status: AgentRunStatus): boolean {
  return ['completed', 'partially_completed', 'failed', 'cancelled'].includes(status);
}
export const AGENT_MAX_CONTEXT_IMAGES = 16;
export const AGENT_MAX_REVIEW_REFERENCES = 32;
