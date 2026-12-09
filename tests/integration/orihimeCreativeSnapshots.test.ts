import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentWorkRepository, snapshotRevision } from '../../src/repositories/AgentWorkRepository.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;
pgDescribe('Orihimeの制作操作用revision', () => {
  const schema = `orihime_snapshots_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool;
  beforeAll(async () => {
    admin = new Pool({ connectionString: url }); await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 4 });
    const database = { query: pool.query.bind(pool), transaction: async <T>(callback: (client: import('../../src/lib/db.js').DatabaseClient) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try { await client.query('BEGIN'); const result = await callback(client); await client.query('COMMIT'); return result; }
      catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    } };
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
  }, 120000);
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); } });

  it('scene・state・兄弟順序が変わると新操作のrevisionだけ変わり旧snapshotは不変になる', async () => {
    const actorUserId = randomUUID(), workId = randomUUID(), chapterId = randomUUID(), episodeId = randomUUID(), entityId = randomUUID(), sceneId = randomUUID(), stateId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [actorUserId, `${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Snapshots')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
    await pool.query("INSERT INTO entities(id,work_id,user_id,name) VALUES($1,$2,$3,'A')", [entityId, workId, actorUserId]);
    await pool.query('INSERT INTO scenes(id,episode_id,"order") VALUES($1,$2,1)', [sceneId, episodeId]);
    await pool.query('INSERT INTO entity_states(id,entity_id,scene_id) VALUES($1,$2,$3)', [stateId, entityId, sceneId]);
    const scope = { actorUserId, organizationId: null, workId };
    const repository = new PostgresAgentWorkRepository(pool);
    const oldEpisode = snapshotRevision(await repository.snapshot(scope, 'episode', episodeId));
    const episode = snapshotRevision(await repository.snapshot(scope, 'episode', episodeId, false, true));
    await pool.query("UPDATE scenes SET location='学校' WHERE id=$1", [sceneId]);
    expect(snapshotRevision(await repository.snapshot(scope, 'episode', episodeId, false, true))).not.toBe(episode);
    expect(snapshotRevision(await repository.snapshot(scope, 'episode', episodeId))).toBe(oldEpisode);
    const entity = snapshotRevision(await repository.snapshot(scope, 'entity', entityId, false, true));
    await pool.query("UPDATE entity_states SET hair_note='赤い髪' WHERE id=$1", [stateId]);
    expect(snapshotRevision(await repository.snapshot(scope, 'entity', entityId, false, true))).not.toBe(entity);
    const chapter = snapshotRevision(await repository.snapshot(scope, 'chapter', chapterId, false, true));
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,2)', [randomUUID(), chapterId]);
    expect(snapshotRevision(await repository.snapshot(scope, 'chapter', chapterId, false, true))).not.toBe(chapter);
  });
});
