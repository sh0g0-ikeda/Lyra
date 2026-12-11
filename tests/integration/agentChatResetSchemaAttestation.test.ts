import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import {
  AGENT_CHAT_RESET_RUNTIME_MIGRATIONS,
  attestRuntimeSchema,
} from '../../src/lib/runtimeSchemaAttestation.js';
import { assertAttestedRuntimeCapabilities } from '../../src/lib/runtimeGuards.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.APP_ENV === 'test' && databaseUrl !== undefined
  ? describe
  : describe.skip;

describePostgres('agent chat reset runtime schema attestation PostgreSQL boundary', () => {
  let admin: Pool;
  const pools: Pool[] = [];
  const schemas: string[] = [];

  beforeAll(() => { admin = new Pool({ connectionString: databaseUrl }); });
  afterAll(async () => {
    for (const pool of pools) await pool.end();
    for (const schema of schemas) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }, 180_000);

  it('065の完全なcatalogだけを認定し、retired列・active index・receipt FKの改変を拒否する', async () => {
    const { database, pool } = await isolatedDatabase('exact');
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));

    const runtime = await attestRuntimeSchema(database);
    expect(runtime.capabilities.agentChatReset).toBe(true);
    expect(AGENT_CHAT_RESET_RUNTIME_MIGRATIONS.at(-1)).toBe('065_retire_agent_chats.sql');

    await pool.query('ALTER TABLE agent_chats ALTER COLUMN retired_at SET DEFAULT now()');
    await expect(attestRuntimeSchema(database)).rejects.toThrow('SCHEMA_UNSUPPORTED');
    await pool.query('ALTER TABLE agent_chats ALTER COLUMN retired_at DROP DEFAULT');
    await expect(attestRuntimeSchema(database)).resolves.toMatchObject({
      capabilities: { agentChatReset: true },
    });

    await pool.query('DROP INDEX agent_chats_active_scope_unique');
    await pool.query(`CREATE UNIQUE INDEX agent_chats_active_scope_unique
      ON agent_chats(work_id,chapter_id,episode_id) NULLS NOT DISTINCT
      WHERE retired_at IS NULL AND id IS NOT NULL`);
    await expect(attestRuntimeSchema(database)).rejects.toThrow('SCHEMA_UNSUPPORTED');
    await pool.query('DROP INDEX agent_chats_active_scope_unique');
    await pool.query(`CREATE UNIQUE INDEX agent_chats_active_scope_unique
      ON agent_chats(work_id,chapter_id,episode_id) NULLS NOT DISTINCT
      WHERE retired_at IS NULL`);
    await expect(attestRuntimeSchema(database)).resolves.toMatchObject({
      capabilities: { agentChatReset: true },
    });

    await pool.query('ALTER TABLE agent_chat_resets DROP CONSTRAINT agent_chat_resets_old_chat_id_fkey');
    await pool.query(`ALTER TABLE agent_chat_resets
      ADD CONSTRAINT agent_chat_resets_old_chat_id_fkey
      FOREIGN KEY(old_chat_id) REFERENCES agent_chats(id) ON DELETE RESTRICT`);
    await expect(attestRuntimeSchema(database)).rejects.toThrow('SCHEMA_UNSUPPORTED');
    await pool.query('ALTER TABLE agent_chat_resets DROP CONSTRAINT agent_chat_resets_old_chat_id_fkey');
    await pool.query(`ALTER TABLE agent_chat_resets
      ADD CONSTRAINT agent_chat_resets_old_chat_id_fkey
      FOREIGN KEY(old_chat_id) REFERENCES agent_chats(id) ON DELETE CASCADE`);
    await expect(attestRuntimeSchema(database)).resolves.toMatchObject({
      capabilities: { agentChatReset: true },
    });
  }, 180_000);

  it('064では非agent機能を維持し、agentのenabledとdrainを065不足として拒否する', async () => {
    const { database, pool } = await isolatedDatabase('pre65');
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    await pool.query('DROP TABLE agent_chat_resets');
    await pool.query('ALTER TABLE agent_chats DROP COLUMN retired_by_user_id, DROP COLUMN retired_at');
    await pool.query(`CREATE UNIQUE INDEX agent_chats_scope_unique
      ON agent_chats(work_id,chapter_id,episode_id) NULLS NOT DISTINCT`);
    await pool.query("DELETE FROM schema_migrations WHERE filename='065_retire_agent_chats.sql'");

    const runtime = await attestRuntimeSchema(database);
    expect(runtime.capabilities.agentChatReset).toBeUndefined();
    expect(() => assertAttestedRuntimeCapabilities(runtime, {})).not.toThrow();
    for (const config of [
      { WORK_CHAT_AGENT_ENABLED: true },
      { WORK_CHAT_AGENT_DRAIN_ENABLED: true },
      { ORIHIME_ENABLED: true },
      { ORIHIME_DRAIN_ENABLED: true },
    ]) {
      expect(() => assertAttestedRuntimeCapabilities(runtime, config)).toThrow('065');
    }
  }, 180_000);

  async function isolatedDatabase(label: string): Promise<{
    pool: Pool;
    database: DatabaseClient & TransactionRunner;
  }> {
    const schema = `reset_attest_${label}_${randomUUID().replaceAll('-', '')}`;
    schemas.push(schema);
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema},public`,
      max: 4,
    });
    pools.push(pool);
    return { pool, database: adapter(pool) };
  }
});

function adapter(pool: Pool): DatabaseClient & TransactionRunner {
  return {
    query: <T extends QueryResultRow>(sql: string, values?: readonly unknown[]) =>
      pool.query<T>(sql, values === undefined ? undefined : [...values]),
    transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const value = await work({
          query: <R extends QueryResultRow>(sql: string, values?: readonly unknown[]) =>
            connection.query<R>(sql, values === undefined ? undefined : [...values]),
        });
        await connection.query('COMMIT');
        return value;
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}
