import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { env } from '../../src/lib/env.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { createWorkChatAgentRuntime } from '../../src/infrastructure/agent/WorkChatAgentRuntime.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

// AUDIT-03: admission and drain are independent. Existing approved work keeps
// its authorization, review and cancellation boundaries while new requests stop.
const url = process.env.DATABASE_URL;
const suite = process.env.APP_ENV === 'test' && url ? describe : describe.skip;
suite('受付停止中の既存chat処理', () => {
  let admin: Pool; let pool: Pool; let database: DatabaseClient & TransactionRunner;
  const schema = `agent_drain_${process.pid}_${Date.now()}`;
  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 6 });
    database = {
      query: <T extends QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<T>> => pool.query<T>(sql, values ? [...values] : undefined),
      transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try { await client.query('BEGIN'); const result = await work({ query: <R extends QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> => client.query<R>(sql, values ? [...values] : undefined) }); await client.query('COMMIT'); return result; }
        catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      },
    };
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
  }, 120_000);
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); } });

  it('新規依頼とchat作成を拒否し、既存依頼の確認・承認・完了・undo・取消を継続する', async () => {
    const userId = randomUUID(), workId = randomUUID(), otherWorkId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [userId, `${userId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$3,'元の作品'),($2,$3,'未開始')", [workId, otherWorkId, userId]);
    const scope = { actorUserId: userId, organizationId: null };
    const config = { ...env, WORK_CHAT_AGENT_ENABLED: true, WORK_CHAT_AGENT_DRAIN_ENABLED: true,
      GENERATION_ENABLED: true, PAGE_GENERATION_ENABLED: true, ENTITY_GENERATION_ENABLED: true,
      GENERATION_QUOTES_ENABLED: true, GENERATION_JOB_CANCELLATION_ENABLED: true, OPENAI_IMAGE_SUNBURST_ENABLED: true,
      OPENAI_API_KEY: 'test-only-no-provider', S3_BUCKET_IMAGES: 'test-private', LOCAL_IMAGE_FALLBACK_ENABLED: false,
      IMAGE_DELIVERY_MODE: 's3_presigned' as const,
      SQS_QUEUE_URL_GENERATION: 'https://sqs.ap-northeast-1.amazonaws.com/123/old',
      WORK_CHAT_AGENT_QUEUE_URL: 'https://sqs.ap-northeast-1.amazonaws.com/123/agent' };
    const overrides = {
      planner: { plan: async () => ({ kind: 'propose' as const, message: '作品名を変えます', summary: '作品名変更', impact: '作品', operations: [{
        id: randomUUID(), label: '作品名を変更', dependsOn: [], command: { operation: 'update_story' as const, target_id: workId,
          payload: { layer: 'work' as const, fields: { title: '変更した作品' } } },
      }] }), review: async () => ({ passed: true, issues: [], correction: '' }) },
      images: { store: async () => { throw new Error('No upload expected'); }, signedUrl: async () => 'https://example.invalid/image' },
      queue: { enqueueJob: async () => { throw new Error('No generation expected'); } },
    };
    const active = createWorkChatAgentRuntime(config, database, 'canonical', overrides)!;
    const chat = await active.application.resolve(scope, { type: 'work', id: workId });
    const first = await active.application.send(scope, chat.id, { client_request_id: randomUUID(), text: '作品名を変更', attachment_ids: [] });
    const second = await active.application.send(scope, chat.id, { client_request_id: randomUUID(), text: '次の依頼', attachment_ids: [] });
    const planning = await active.repository.claimNextRun({ workerId: 'drain-test', leaseDurationMs: 60_000 });
    expect(planning?.run.id).toBe(first.run.id);
    await active.processor.process(planning!);
    const drain = createWorkChatAgentRuntime({ ...config, WORK_CHAT_AGENT_ENABLED: false }, database, 'canonical', overrides)!;
    expect(drain.application.capabilities()).toMatchObject({ enabled: false, drain_enabled: true });
    expect((await drain.application.resolve(scope, { type: 'work', id: workId })).id).toBe(chat.id);
    await expect(drain.application.resolve(scope, { type: 'work', id: otherWorkId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await pool.query('SELECT count(*)::int AS n FROM agent_chats WHERE work_id=$1', [otherWorkId])).rows[0].n).toBe(0);
    await expect(drain.application.send(scope, chat.id, { client_request_id: randomUUID(), text: '新規', attachment_ids: [] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(drain.application.settings(scope, chat.id, { client_request_id: randomUUID(), max_self_regenerations: 0 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(drain.application.upload(scope, chat.id, { client_request_id: randomUUID(), purpose: 'style', data_url: 'data:image/png;base64,AAAA' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await drain.application.messages(scope, chat.id, { limit: 100, cursor: null })).runs).toHaveLength(2);
    const proposed = await drain.application.getRun(scope, first.run.id);
    await drain.application.decide(scope, proposed.proposal!.id, { decision: 'approve', expected_version: proposed.proposal!.version,
      proposal_digest: proposed.proposal!.digest, idempotency_key: randomUUID() });
    const execution = await drain.repository.claimNextRun({ workerId: 'drain-test', leaseDurationMs: 60_000 });
    await drain.processor.process(execution!);
    expect((await drain.application.getRun(scope, first.run.id)).status).toBe('completed');
    expect((await pool.query('SELECT title FROM works WHERE id=$1', [workId])).rows[0].title).toBe('変更した作品');
    const preview = await drain.application.previewUndo(scope, first.run.id);
    await drain.application.confirmUndo(scope, preview.undo_id, { digest: preview.digest,
      selected_change_ids: preview.changes.map(item => item.change_id), idempotency_key: randomUUID() });
    expect((await pool.query('SELECT title FROM works WHERE id=$1', [workId])).rows[0].title).toBe('元の作品');
    await drain.application.cancel(scope, second.run.id, randomUUID());
    const cancellation = await drain.repository.claimNextRun({ workerId: 'drain-test', leaseDurationMs: 60_000 });
    if (cancellation) await drain.processor.process(cancellation);
    expect((await drain.application.getRun(scope, second.run.id)).status).toBe('cancelled');
  }, 60_000);
});
