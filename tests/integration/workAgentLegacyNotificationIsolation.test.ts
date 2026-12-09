import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import {
  PostgresPushNotificationOutboxRepository,
  enqueueTerminalGenerationJobNotificationAfterRegistryLock,
  lockMobilePushTokenRegistryForTerminalSettlement,
  type TerminalGenerationJobNotificationSnapshot,
} from '../../src/repositories/PushNotificationOutboxRepository.js';
import { PostgresPushNotificationDeliveryRepository } from '../../src/repositories/PushNotificationDeliveryRepository.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

// Released clients only understand official generation results. Persisted agent
// lane keys must fence settlement/recovery and pre-existing ordinary deliveries;
// the separate capability-gated agent notification channel owns those events.
const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;
type JobType = 'page_generate' | 'entity_generate';
type TerminalStatus = 'completed' | 'failed';
const markers: ReadonlyArray<Readonly<Record<string, unknown>>> = [
  { agent_candidate: { artifact_id: 'candidate-only' } },
  { agent_candidate: null },
  { agent_generation_input: {} },
];

pgDescribe('チャット候補生成と旧版の通常通知の分離', () => {
  const schema = `agent_legacy_notify_${process.pid}_${Date.now()}`;
  let admin: Pool;
  let pool: Pool;
  let database: DatabaseClient & TransactionRunner;
  let outbox: PostgresPushNotificationOutboxRepository;
  let delivery: PostgresPushNotificationDeliveryRepository;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 6 });
    database = {
      query: <T extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]) => pool.query<T>(sql, values ? [...values] : undefined),
      transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]) => client.query<R>(sql, values ? [...values] : undefined) });
          await client.query('COMMIT');
          return result;
        } catch (error) { await client.query('ROLLBACK'); throw error; }
        finally { client.release(); }
      },
    };
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    outbox = new PostgresPushNotificationOutboxRepository(database);
    delivery = new PostgresPushNotificationDeliveryRepository(database, database);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
  });

  afterEach(async () => {
    await pool.query("UPDATE mobile_push_notification_deliveries SET status='canceled',locked_at=NULL,lease_token=NULL WHERE status IN ('pending','processing')");
  });

  async function fixture(jobType: JobType, status: TerminalStatus, marker: Readonly<Record<string, unknown>>): Promise<{ jobId: string; userId: string; tokenId: string }> {
    const userId = randomUUID(), workId = randomUUID(), chapterId = randomUUID(), episodeId = randomUUID();
    const pageId = randomUUID(), entityId = randomUUID(), jobId = randomUUID(), tokenId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [userId, `${userId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'通知分離')", [workId, userId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
    await pool.query("INSERT INTO pages(id,episode_id,page_number,status) VALUES($1,$2,1,'editing')", [pageId, episodeId]);
    await pool.query("INSERT INTO entities(id,user_id,work_id,name,entity_type) VALUES($1,$2,$3,'主人公','character')", [entityId, userId, workId]);
    await pool.query(`INSERT INTO generation_jobs(id,user_id,job_type,status,generation_mode,credit_cost,params)
      VALUES($1,$2,$3,$4,'standard',0,$5::jsonb)`, [jobId, userId, jobType, status,
      JSON.stringify({ ...(jobType === 'page_generate' ? { page_id: pageId } : { entity_id: entityId, entity_type: 'character' }), ...marker })]);
    await pool.query(`INSERT INTO mobile_push_tokens(id,user_id,installation_id,platform,locale,token_hash,token_ciphertext,encryption_key_id)
      VALUES($1,$2,$3,'android','ja',$4,$5,'test-v1')`, [tokenId, userId, randomUUID(), tokenId.replaceAll('-', '').repeat(2),
      `v1.${'b'.repeat(16)}.${'c'.repeat(40)}.${'d'.repeat(22)}`]);
    return { jobId, userId, tokenId };
  }

  async function existingDelivery(f: { jobId: string; userId: string; tokenId: string }, status: TerminalStatus): Promise<string> {
    const outboxId = randomUUID(), deliveryId = randomUUID();
    await pool.query(`INSERT INTO mobile_push_notification_outbox(id,generation_job_id,user_id,terminal_status,generation_retry_count)
      VALUES($1,$2,$3,$4,0)`, [outboxId, f.jobId, f.userId, status]);
    await pool.query('INSERT INTO mobile_push_notification_deliveries(id,outbox_id,push_token_id) VALUES($1,$2,$3)', [deliveryId, outboxId, f.tokenId]);
    return deliveryId;
  }

  for (const jobType of ['page_generate', 'entity_generate'] as const) {
    for (const status of ['completed', 'failed'] as const) {
      it(`${jobType}候補が${status}の場合に通常の通知確定・回復がoutboxを作らない`, async () => {
        for (const marker of markers) {
          const f = await fixture(jobType, status, marker);
          await expect(outbox.enqueueForTerminalJob(f.jobId)).resolves.toBeNull();
          await database.transaction(async client => {
            await lockMobilePushTokenRegistryForTerminalSettlement(client);
            const row = (await client.query<QueryResultRow & TerminalGenerationJobNotificationSnapshot>('SELECT * FROM generation_jobs WHERE id=$1 FOR UPDATE', [f.jobId])).rows[0]!;
            // The settlement API does not require a params field in its snapshot;
            // it must inspect the persisted lane even for older callers.
            const { id, user_id, organization_id, cancel_requested_at, cancelled_at, retry_count } = row;
            await expect(enqueueTerminalGenerationJobNotificationAfterRegistryLock(client,
              { id, user_id, organization_id, cancel_requested_at, cancelled_at, retry_count }, status)).resolves.toBeNull();
          });
          expect((await pool.query('SELECT count(*)::int AS n FROM mobile_push_notification_outbox WHERE generation_job_id=$1', [f.jobId])).rows[0].n).toBe(0);
        }
      });

      it(`通常の${jobType}が${status}の場合に旧端末へ重複なしで通知できる`, async () => {
        const f = await fixture(jobType, status, {});
        expect(await outbox.enqueueForTerminalJob(f.jobId)).toMatchObject({ created: true, deliveryCount: 1 });
        expect(await outbox.enqueueForTerminalJob(f.jobId)).toMatchObject({ created: false, deliveryCount: 0 });
        const claimed = await delivery.claimPending(10);
        expect(claimed).toHaveLength(1);
        expect(claimed[0]!.navigation).toMatchObject({ job_id: f.jobId });
        expect(await delivery.isDeliveryCurrent(claimed[0]!.deliveryId, claimed[0]!.leaseToken)).toBe(true);
        expect(await delivery.markSent(claimed[0]!.deliveryId, claimed[0]!.leaseToken)).toBe(true);
      });
    }
  }

  it('既に通常通知キューへ入っていた候補の場合にclaimせず無効化する', async () => {
    for (const marker of markers) {
      const f = await fixture('page_generate', 'completed', marker);
      const deliveryId = await existingDelivery(f, 'completed');
      expect(await delivery.claimPending(10)).toEqual([]);
      expect((await pool.query('SELECT status FROM mobile_push_notification_deliveries WHERE id=$1', [deliveryId])).rows[0].status).toBe('dead');
      // A recovery retry must not resurrect or return this ordinary outbox.
      await expect(outbox.enqueueForTerminalJob(f.jobId)).resolves.toBeNull();
    }
  });

  it('旧処理がclaim済みの候補通知の場合に送信直前の再確認で停止する', async () => {
    const f = await fixture('entity_generate', 'completed', { agent_candidate: null });
    const deliveryId = await existingDelivery(f, 'completed');
    const lease = randomUUID();
    await pool.query("UPDATE mobile_push_notification_deliveries SET status='processing',locked_at=NOW(),lease_token=$2,attempt_count=1,updated_at=NOW() WHERE id=$1", [deliveryId, lease]);
    expect(await delivery.isDeliveryCurrent(deliveryId, lease)).toBe(false);
    expect(await delivery.markSent(deliveryId, lease)).toBe(false);
  });
});
