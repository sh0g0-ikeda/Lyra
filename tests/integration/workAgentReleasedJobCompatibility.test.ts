import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { errorHandler } from '../../src/middleware/errorHandler.js';
import {
  PostgresGenerationJobRepository,
} from '../../src/repositories/GenerationJobRepository.js';
import {
  enqueueTerminalGenerationJobNotificationAfterRegistryLock,
  lockMobilePushTokenRegistryForTerminalSettlement,
} from '../../src/repositories/PushNotificationOutboxRepository.js';
import { createJobRoutes } from '../../src/routes/jobs.js';
import { JobService } from '../../src/services/job/JobService.js';
import type { AppEnv } from '../../src/types/app.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

/**
 * Design contract: migrations 059-061 are additive, but agent-only image jobs
 * must not enter the released v1 job surface or its terminal push channel.
 * Ordinary generation remains listable, readable, cancellable and notifiable.
 */
const databaseUrl = process.env.DATABASE_URL;
const postgresTestTarget = (() => {
  if (process.env.APP_ENV !== 'test' || databaseUrl === undefined) return false;
  try {
    const url = new URL(databaseUrl);
    const localPort = ['15432', '15433', '15435', '15436', '55468'].includes(url.port);
    const ciPort = process.env.CI === 'true'
      && process.env.GITHUB_ACTIONS === 'true'
      && ['5432', '5433'].includes(url.port);
    return ['127.0.0.1', 'localhost', '::1'].includes(url.hostname)
      && url.pathname === '/lyra_test'
      && url.search === ''
      && url.hash === ''
      && (localPort || ciPort);
  } catch {
    return false;
  }
})();
const suite = postgresTestTarget ? describe : describe.skip;

suite('work-agent schemaにおける配布済みMobileのjob互換性', () => {
  let admin: Pool;
  let pool: Pool;
  let database: TestDatabase;
  let schema: string;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl, max: 2 });
    schema = `agent_released_jobs_${process.pid}_${Date.now()}`;
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({
      connectionString: databaseUrl,
      max: 6,
      options: `-c search_path=${schema},public`,
    });
    database = new TestDatabase(pool);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database, {
      migrationLockPollMs: 1,
      migrationLockMaxAttempts: 20,
    }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin !== undefined) {
      if (schema !== undefined) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });

  it('配布済みv1の履歴はagent専用候補jobを返さない', async () => {
    const fixture = await seedFixture();
    const ordinaryJobId = await insertPageJob(fixture, 'none', '2026-12-09T00:00:00Z');
    await pool.query("UPDATE generation_jobs SET status='completed',completed_at=NOW() WHERE id=$1", [ordinaryJobId]);
    const candidateMarkerJobId = await insertPageJob(fixture, 'candidate', '2026-12-09T00:01:00Z');
    await pool.query("UPDATE generation_jobs SET status='completed',completed_at=NOW() WHERE id=$1", [candidateMarkerJobId]);
    const inputMarkerJobId = await insertPageJob(fixture, 'input', '2026-12-09T00:02:00Z');
    await pool.query("UPDATE generation_jobs SET status='processing',started_at=NOW() WHERE id=$1", [inputMarkerJobId]);
    const app = releasedJobApi(fixture.userId);

    const response = await app.request('/api/jobs?limit=1');
    expect(response.status).toBe(200);
    const body = await response.json() as { jobs: Array<{ id: string }> };
    expect(body.jobs.map((job) => job.id)).toEqual([ordinaryJobId]);
  });

  it('配布済みv1の詳細と取消はagent専用候補jobを操作できない', async () => {
    const fixture = await seedFixture();
    const agentJobId = await insertPageJob(fixture, 'both', '2026-12-09T00:03:00Z');
    const app = releasedJobApi(fixture.userId);

    const detailStatus = (await app.request(`/api/jobs/${agentJobId}`)).status;
    const cancelStatus = (await app.request(`/api/jobs/${agentJobId}/cancel`, { method: 'POST' })).status;
    const hideStatus = (await app.request(`/api/jobs/${agentJobId}`, { method: 'DELETE' })).status;
    const persistedStatus = (await pool.query('SELECT status FROM generation_jobs WHERE id=$1', [agentJobId])).rows[0]?.status;
    expect({ detailStatus, cancelStatus, hideStatus, persistedStatus }).toEqual({
      detailStatus: 404,
      cancelStatus: 404,
      hideStatus: 404,
      persistedStatus: 'queued',
    });
  });

  it('agent専用jobの完了はagent機能を持たない配布済みtokenへ通知しない', async () => {
    const fixture = await seedFixture();
    const agentJobId = await insertPageJob(fixture, 'both', '2026-12-09T00:04:00Z');
    await pool.query("UPDATE generation_jobs SET status='completed',completed_at=NOW() WHERE id=$1", [agentJobId]);

    await database.transaction(async (client) => {
      await lockMobilePushTokenRegistryForTerminalSettlement(client);
      const job = (await client.query<TerminalJobRow>('SELECT * FROM generation_jobs WHERE id=$1 FOR UPDATE', [agentJobId])).rows[0]!;
      await enqueueTerminalGenerationJobNotificationAfterRegistryLock(client, job, 'completed');
    });

    const deliveries = await pool.query(
      `SELECT delivery.id FROM mobile_push_notification_deliveries delivery
       JOIN mobile_push_notification_outbox outbox ON outbox.id=delivery.outbox_id
       WHERE outbox.generation_job_id=$1 AND delivery.push_token_id=$2`,
      [agentJobId, fixture.pushTokenId],
    );
    expect(deliveries.rowCount).toBe(0);
  });

  it('migration 059-061後も通常生成は表示・取消・通知できる', async () => {
    const fixture = await seedFixture();
    const jobId = await insertPageJob(fixture, 'none', '2026-12-09T00:05:00Z');
    const app = releasedJobApi(fixture.userId);

    const detail = await app.request(`/api/jobs/${jobId}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ id: jobId, job_type: 'page_generate', status: 'queued' });
    const cancelled = await app.request(`/api/jobs/${jobId}/cancel`, { method: 'POST' });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ id: jobId, status: 'canceled' });

    const terminalJobId = await insertPageJob(fixture, 'none', '2026-12-09T00:06:00Z');
    await pool.query("UPDATE generation_jobs SET status='completed',completed_at=NOW() WHERE id=$1", [terminalJobId]);
    await database.transaction(async (client) => {
      await lockMobilePushTokenRegistryForTerminalSettlement(client);
      const job = (await client.query<TerminalJobRow>('SELECT * FROM generation_jobs WHERE id=$1 FOR UPDATE', [terminalJobId])).rows[0]!;
      await enqueueTerminalGenerationJobNotificationAfterRegistryLock(client, job, 'completed');
    });
    expect((await pool.query(
      `SELECT delivery.id FROM mobile_push_notification_deliveries delivery
       JOIN mobile_push_notification_outbox outbox ON outbox.id=delivery.outbox_id
       WHERE outbox.generation_job_id=$1 AND delivery.push_token_id=$2`,
      [terminalJobId, fixture.pushTokenId],
    )).rowCount).toBe(1);
  });

  // AUDIT-05: retained agent receipts must not poison or starve an ordinary
  // maintenance batch, including a historically malformed/missing marker.
  it('期限切れagent jobをLIMIT前に保持し通常jobの削除を継続する', async () => {
    const fixture = await seedFixture();
    const ordinaryId = await insertPageJob(fixture, 'none', '2026-12-09T00:00:00Z');
    await pool.query("UPDATE generation_jobs SET status='failed',expires_at=NOW()-INTERVAL '1 day' WHERE id=$1", [ordinaryId]);
    const markedId = await insertPageJob(fixture, 'input', '2026-12-09T00:00:00Z');
    await pool.query("UPDATE generation_jobs SET status='failed',params=jsonb_set(params,'{agent_generation_input}','null'),expires_at=NOW()-INTERVAL '3 days' WHERE id=$1", [markedId]);
    const linkedId = await insertPageJob(fixture, 'none', '2026-12-09T00:00:00Z');
    await pool.query("UPDATE generation_jobs SET status='failed',expires_at=NOW()-INTERVAL '2 days' WHERE id=$1", [linkedId]);
    const chatId=randomUUID(), messageId=randomUUID(), runId=randomUUID(), proposalId=randomUUID(), itemId=randomUUID(), stepId=randomUUID();
    await pool.query("INSERT INTO agent_chats(id,work_id,scope_type,created_by_user_id) VALUES($1,$2,'work',$3)", [chatId,fixture.workId,fixture.userId]);
    await pool.query("INSERT INTO agent_chat_messages(id,chat_id,sequence,role,actor_user_id,text,client_request_id,request_hash) VALUES($1,$2,1,'user',$3,'generate',$4,$5)",[messageId,chatId,fixture.userId,randomUUID(),'a'.repeat(64)]);
    await pool.query("INSERT INTO agent_runs(id,chat_id,request_message_id,actor_user_id,status) VALUES($1,$2,$3,$4,'running')",[runId,chatId,messageId,fixture.userId]);
    await pool.query("INSERT INTO agent_proposals(id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at) VALUES($1,$2,1,$3,'approved','generate','',false,0,NOW()+INTERVAL '1 hour')",[proposalId,runId,'b'.repeat(64)]);
    await pool.query("INSERT INTO agent_proposal_items(id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,before_summary,after_summary,amount_credits,command) VALUES($1,$2,0,'generate_page','page',$3,'r1','generate','','',0,'{}')",[itemId,proposalId,fixture.pageId]);
    await pool.query("INSERT INTO agent_run_steps(id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,idempotency_key,status) VALUES($1,$2,$3,0,'generate','generate_page','page',$4,$5,'waiting_job')",[stepId,runId,itemId,fixture.pageId,randomUUID()]);
    await pool.query("INSERT INTO agent_step_generation_jobs(step_id,job_id,attempt_number,purpose) VALUES($1,$2,0,'initial')",[stepId,linkedId]);
    const repository = new PostgresGenerationJobRepository(database, 'canonical', { agentSchemaAvailable: true });
    expect((await repository.pruneExpiredTerminalJobs({ dryRun:true,maxDeletes:1 })).candidateIds).toEqual([ordinaryId]);
    expect(await repository.pruneExpiredTerminalJobs({ dryRun:false,maxDeletes:1 })).toMatchObject({deletedCount:1,candidateIds:[ordinaryId]});
    expect((await pool.query('SELECT id FROM generation_jobs WHERE id=ANY($1::uuid[])',[ [markedId,linkedId] ])).rowCount).toBe(2);
  });

  async function seedFixture(): Promise<Fixture> {
    const userId = randomUUID();
    const workId = randomUUID();
    const chapterId = randomUUID();
    const episodeId = randomUUID();
    const pageId = randomUUID();
    const pushTokenId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1,$2,$3)', [
      userId,
      `released-${userId}`,
      `${userId}@example.invalid`,
    ]);
    await pool.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,30)', [userId]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Released compatibility')", [workId, userId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
    await pool.query("INSERT INTO pages(id,episode_id,page_number,status) VALUES($1,$2,1,'generating')", [pageId, episodeId]);
    await pool.query(
      `INSERT INTO mobile_push_tokens(
        id,user_id,installation_id,platform,locale,token_hash,token_ciphertext,encryption_key_id
      ) VALUES($1,$2,$3,'android','ja',$4,$5,'test-v1')`,
      [pushTokenId, userId, randomUUID(), pushTokenId.replaceAll('-', '').repeat(2), `v1.${'b'.repeat(16)}.${'c'.repeat(40)}.${'d'.repeat(22)}`],
    );
    return { userId, workId, episodeId, pageId, pushTokenId };
  }

  async function insertPageJob(
    fixture: Fixture,
    agentMarker: 'none' | 'candidate' | 'input' | 'both',
    createdAt: string,
  ): Promise<string> {
    const id = randomUUID();
    const params = {
      page_id: fixture.pageId,
      request_kind: 'regenerate',
      generation_mode: 'standard',
      previous_page_status: 'editing',
      previous_generation_mode: null,
      ...(agentMarker === 'candidate' || agentMarker === 'both' ? {
        agent_candidate: agentMarker === 'candidate' ? null : {
          artifact_id: randomUUID(), chat_id: randomUUID(), run_id: randomUUID(), step_id: randomUUID(),
          work_id: fixture.workId, target_type: 'page', target_id: fixture.pageId,
          target_revision: 'released-compatibility-r1', source_artifact_ids: [], regeneration_count: 0,
        },
      } : {}),
      ...(agentMarker === 'input' || agentMarker === 'both' ? {
        agent_generation_input: agentMarker === 'input'
          ? 'malformed marker still isolates the job'
          : { version: 1, instructions: 'candidate only', references: [] },
      } : {}),
    };
    await pool.query(
      `INSERT INTO generation_jobs(
        id,user_id,job_type,status,generation_mode,credit_cost,params,created_at
      ) VALUES($1,$2,'page_generate','queued','standard',0,$3::jsonb,$4::timestamptz)`,
      [id, fixture.userId, JSON.stringify(params), createdAt],
    );
    return id;
  }

  function releasedJobApi(userId: string): Hono<AppEnv> {
    const repository = new PostgresGenerationJobRepository(database);
    const service = new JobService(repository, undefined, undefined, undefined, undefined, true, true);
    const app = new Hono<AppEnv>();
    app.onError(errorHandler);
    app.route('/api', createJobRoutes({
      authMiddleware: async (c, next) => {
        c.set('user', { id:userId, supabaseId:userId, email:`${userId}@example.invalid`, displayName:null, planCode:'free' });
        await next();
      },
      rateLimitMiddleware: async (_c, next) => next(),
      jobService: service,
      episodeStoryAutofillService: {
        enqueueEpisodeStoryAutofill: async () => { throw new Error('Not used'); },
        retryEpisodeStoryAutofill: async () => { throw new Error('Not used'); },
      },
    }));
    return app;
  }
});

interface Fixture {
  userId: string;
  workId: string;
  episodeId: string;
  pageId: string;
  pushTokenId: string;
}

interface TerminalJobRow extends QueryResultRow {
  id: string;
  user_id: string;
  organization_id: string | null;
  status: 'completed';
  cancel_requested_at: Date | null;
  cancelled_at: Date | null;
  retry_count: number;
}

class TestDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}
  public query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<Row>> {
    return this.pool.query<Row>(text, values === undefined ? undefined : [...values]);
  }
  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work({
        query: <Row extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) =>
          client.query<Row>(text, values === undefined ? undefined : [...values]),
      });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
