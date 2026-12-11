import { createHash } from 'node:crypto';
import type { RuntimeSchemaCatalog } from './runtimeSchemaAttestation.js';

export const AGENT_CHAT_RESET_MIGRATION = '065_retire_agent_chats.sql';
export const AGENT_CHAT_RESET_RELATION = 'agent_chat_resets';

// This portable fingerprint deliberately excludes PostgreSQL 18 native NOT NULL
// (`contype = n`) rows. Column nullability carries the same invariant on PG16–18.
export const AGENT_CHAT_RESET_SCHEMA_FINGERPRINT =
  'cbc66683eb2ca9bf6ab860a272c94edd47faa3cb719331d7624f90835e99fbda';

export const PRE_AGENT_CHAT_SCOPE_INDEX: RuntimeSchemaCatalog['indexes'][number] = {
  relation: 'agent_chats',
  name: 'agent_chats_scope_unique',
  unique: true,
  valid: true,
  definitionSha256: '183af62dd7f55ebbec1e9c807a7366c38e4c0520d5247f5a7199f3fa7c784801',
};

const AGENT_CHAT_RESET_COLUMNS = new Set(['retired_at', 'retired_by_user_id']);
const AGENT_CHAT_RESET_CONSTRAINTS = new Set(['agent_chats_retired_by_user_id_fkey']);
const AGENT_CHAT_RESET_INDEXES = new Set([
  'agent_chats_active_scope_unique',
  'agent_chats_retired_audit',
]);

export function ownsAgentChatResetRelation(name: string): boolean {
  return name === AGENT_CHAT_RESET_RELATION;
}

export function ownsAgentChatResetColumn(row: { relation: string; name: string }): boolean {
  return row.relation === AGENT_CHAT_RESET_RELATION
    || (row.relation === 'agent_chats' && AGENT_CHAT_RESET_COLUMNS.has(row.name));
}

export function ownsAgentChatResetConstraint(row: { relation: string; name: string }): boolean {
  return row.relation === AGENT_CHAT_RESET_RELATION
    || (row.relation === 'agent_chats' && AGENT_CHAT_RESET_CONSTRAINTS.has(row.name));
}

export function ownsAgentChatResetIndex(row: { relation: string; name: string }): boolean {
  return row.relation === AGENT_CHAT_RESET_RELATION
    || (row.relation === 'agent_chats' && AGENT_CHAT_RESET_INDEXES.has(row.name));
}

export function ownsAgentChatResetTrigger(row: { relation: string }): boolean {
  return row.relation === AGENT_CHAT_RESET_RELATION;
}

export function fingerprintAgentChatResetSchema(catalog: RuntimeSchemaCatalog): string {
  const signatures = (rows: readonly object[]): string[] => rows
    .map((row) => JSON.stringify(Object.entries(row).sort(([left], [right]) => left.localeCompare(right))))
    .sort();
  const fingerprintInput = {
    relations: signatures(catalog.relations.filter((row) => ownsAgentChatResetRelation(row.name))),
    columns: signatures(catalog.columns.filter(ownsAgentChatResetColumn)),
    constraints: signatures(catalog.constraints.filter((row) => ownsAgentChatResetConstraint(row) && row.type !== 'n')),
    indexes: signatures(catalog.indexes.filter(ownsAgentChatResetIndex)),
    triggers: signatures(catalog.triggers.filter(ownsAgentChatResetTrigger)),
  };
  return createHash('sha256').update(JSON.stringify(fingerprintInput)).digest('hex');
}
