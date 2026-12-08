import { describe, expect, it } from 'vitest';
import type { QueryResultRow } from 'pg';
import type { DatabaseClient } from '../../../src/lib/db.js';
import { PostgresAgentHumanActionRepository } from '../../../src/repositories/AgentHumanActionRepository.js';

describe('PostgresAgentHumanActionRepository lock order', () => {
  it('undoはchat/workの認可lock後にrunとchangeをlockする', async () => {
    const queries: string[] = [];
    const client: DatabaseClient = { query: async <T extends QueryResultRow>(sql: string) => {
      queries.push(sql);
      const rows = sql.startsWith('SELECT chat_id FROM agent_runs') ? [{ chat_id: id(2) }]
        : sql.includes('SELECT work.id AS work_id') ? [{ work_id: id(3) }]
          : sql.startsWith('SELECT id FROM agent_runs') ? [{ id: id(1) }]
            : [];
      return { rows: rows as unknown as T[], rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    } };
    await new PostgresAgentHumanActionRepository().lockUndoContext(client,
      { actorUserId: id(4), organizationId: null }, id(1));
    expect(queries.findIndex((sql) => sql.includes('FOR UPDATE OF chats,work')))
      .toBeLessThan(queries.findIndex((sql) => sql.includes('agent_runs') && sql.includes('FOR UPDATE')));
    expect(queries.findIndex((sql) => sql.includes('agent_runs') && sql.includes('FOR UPDATE')))
      .toBeLessThan(queries.findIndex((sql) => sql.includes('FOR UPDATE OF changes')));
  });
});

function id(value: number): string { return `10000000-0000-4000-8000-${String(value).padStart(12, '0')}`; }
