import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations, runProduction44Expansion } from '../../src/lib/migrations.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { PostgresAgentWorkRepository, snapshotFingerprint, snapshotRevision } from '../../src/repositories/AgentWorkRepository.js';
import { parseAgentCommand } from '../../src/domain/agent/AgentCommand.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;
const profile = 'production44_expanded_pg18_v1';

pgDescribe('作品チャットagentのproduction44 expanded永続化', () => {
  const schema = `agent_p44_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool; let database: TestDatabase;
  beforeAll(async () => {
    admin = new Pool({ connectionString: url }); await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 5 });
    database = new TestDatabase(pool);
    await withPostgresTestMigrationLock(admin, async () => {
      await runPendingMigrations(database, { migrationsDir: join(process.cwd(), 'tests/fixtures/production44-pg18') });
      await runProduction44Expansion(pool);
    });
  }, 120000);
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); } });

  async function fixture() {
    const actorUserId = randomUUID(); const workId = randomUUID(); const chapterId = randomUUID();
    const episodeId = randomUUID(); const entityId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [actorUserId, `${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'expanded agent')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query("INSERT INTO episodes(id,chapter_id,\"order\",title) VALUES($1,$2,1,'元の話')", [episodeId, chapterId]);
    await pool.query("INSERT INTO entities(id,user_id,work_id,name,entity_type,structured_fields) VALUES($1,$2,$3,'主人公','character',$4::jsonb)",
      [entityId, actorUserId, workId, JSON.stringify({ hair: { color: 'black', length: 'short' }, distinguishing_features: '眼鏡' })]);
    return { actorUserId, organizationId: null, workId, episodeId, entityId };
  }

  it('profile固有の物語とキャラ設定を更新し、未提供fieldを拒否してundoする', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database);
    const service = new AgentMutationService(undefined, profile);
    const storyBefore = await work.snapshot(f, 'episode', f.episodeId);
    const storyMutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'update_story', target_id: f.episodeId, payload: {
        layer: 'episode', fields: { title: '新しい話' },
      } }), snapshotRevision(storyBefore)));
    expect((await pool.query('SELECT title FROM episodes WHERE id=$1', [f.episodeId])).rows[0].title).toBe('新しい話');
    await database.transaction((client) => service.undo(client, f, storyMutation));
    const storyRestored = await work.snapshot(f, 'episode', f.episodeId);
    expect(snapshotFingerprint(storyRestored)).toBe(snapshotFingerprint(storyBefore));
    await expect(service.snapshot(database, f, parseAgentCommand({ operation: 'update_story', target_id: f.episodeId, payload: {
      layer: 'episode', fields: { production_notes_enabled: true, production_notes: ['未提供'] },
    } }))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const entityBefore = await work.snapshot(f, 'entity', f.entityId);
    const entityMutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'update_entity', target_id: f.entityId, payload: { structured_fields: { hair: { color: 'red' } } } }),
      snapshotRevision(entityBefore)));
    expect((await pool.query('SELECT structured_fields FROM entities WHERE id=$1', [f.entityId])).rows[0].structured_fields)
      .toMatchObject({ hair: { color: 'red', length: 'short' }, distinguishing_features: '眼鏡' });
    await database.transaction((client) => service.undo(client, f, entityMutation));
    expect(snapshotFingerprint(await work.snapshot(f, 'entity', f.entityId))).toBe(snapshotFingerprint(entityBefore));
  });
});

class TestDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}
  public query<T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<T>> { return this.pool.query<T>(text, values ? [...values] : undefined); }
  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> => client.query<R>(text, values ? [...values] : undefined) }); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
}
