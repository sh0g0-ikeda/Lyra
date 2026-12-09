import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OrihimeBudgetHeldError } from '../../src/domain/agent/OrihimeBudget.js';
import { OrihimeJobOpenAIMeter } from '../../src/infrastructure/openai/OrihimeJobOpenAIMeter.js';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresOrihimeBudgetRepository } from '../../src/repositories/OrihimeBudgetRepository.js';
import {
  PostgresOrihimeJobProviderResultRepository,
  type OrihimeJobProviderScope,
} from '../../src/repositories/OrihimeJobProviderResultRepository.js';
import { OrihimeBudgetService } from '../../src/services/agent/OrihimeBudgetService.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.APP_ENV === 'test' && databaseUrl !== undefined
  && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(databaseUrl).hostname)
  && new URL(databaseUrl).pathname === '/lyra_test';
const suite = enabled ? describe : describe.skip;
const now = new Date('2026-12-10T00:00:00.000Z');
const request = { model: 'gpt-6.1-terra', service_tier: 'default', max_output_tokens: 100, input: 'story' };
const response = { body: { model: 'gpt-6.1-terra', service_tier: 'default', usage: {
  input_tokens: 100, output_tokens: 10,
  input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0,
    cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 0 } },
} }, requestId: 'req-job-result' };
const pricing = { fxMicroJpyPerUsd: 150_000_000n, surchargeBasisPoints: 0,
  verifiedAt: now, validUntil: new Date('2026-12-11T00:00:00.000Z'), version: 'job-result-v1' };

suite('Orihime async provider result replay', () => {
  const schema = `orihime_job_result_${randomUUID().replaceAll('-', '')}`;
  let admin: Pool;
  let pool: Pool;
  let database: DatabaseClient & TransactionRunner;
  let budget: OrihimeBudgetService;
  let store: PostgresOrihimeJobProviderResultRepository;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: databaseUrl, max: 8,
      options: `-c search_path=${schema},public -c statement_timeout=30000` });
    database = testDatabase(pool);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    budget = new OrihimeBudgetService(new PostgresOrihimeBudgetRepository(database, () => now), {
      verifiedRevenueFloorMicroJpyPerCredit: 10_000_000n,
      marginBasisPoints: 3_000,
      initialPromoCredits: 5,
      verifiedAt: now,
      validUntil: new Date('2026-12-11T00:00:00.000Z'),
      pricingVersion: 'job-result-v1',
    }, () => now);
    store = new PostgresOrihimeJobProviderResultRepository(database);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin !== undefined) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await database.query('DELETE FROM orihime_budget_accounts');
    await database.query('DELETE FROM agent_chats');
    await database.query('DELETE FROM generation_jobs');
    await database.query('DELETE FROM credit_balances');
    await database.query('DELETE FROM users');
  });

  it('保存後のsettle失敗を同じresponseで再開し追加reservationを作らない', async () => {
    const scope = await seedJobScope();
    await budget.ensure(scope);
    let failSettlement = true;
    const flakyBudget = {
      reserve: budget.reserve.bind(budget),
      settle: async (...args: Parameters<OrihimeBudgetService['settle']>) => {
        if (failSettlement) throw new Error('temporary settlement failure');
        return budget.settle(...args);
      },
      hold: budget.hold.bind(budget),
      release: budget.release.bind(budget),
    };
    const first = new OrihimeJobOpenAIMeter(flakyBudget, scope, pricing, store, () => now);
    expect(await first.replay({ callId: 'volatile-first', request })).toBeNull();
    const reservation = await first.reserve({ callId: 'volatile-first', attempt: 1, request,
      countInputTokens: async () => 100 });
    await expect(first.settle(reservation, response)).rejects.toBeInstanceOf(OrihimeBudgetHeldError);
    await budget.hold(scope, reservation.id, { reason: 'settlement', requestId: response.requestId });
    expect((await database.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM orihime_job_provider_results',
    )).rows[0]?.count).toBe('1');

    failSettlement = false;
    const replay = new OrihimeJobOpenAIMeter(flakyBudget, scope, pricing, store, () => now);
    await expect(replay.replay({ callId: 'volatile-replay', request })).resolves.toEqual(response);
    expect((await database.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM orihime_budget_reservations',
    )).rows[0]?.count).toBe('1');
    expect((await database.query<{ status: string }>(
      'SELECT status FROM orihime_budget_reservations WHERE id=$1', [reservation.id],
    )).rows[0]?.status).toBe('settled');
  });

  it('responseなしのheld reservationは再開時のfresh provider reservationを禁止する', async () => {
    const scope = await seedJobScope();
    await budget.ensure(scope);
    const first = new OrihimeJobOpenAIMeter(budget, scope, pricing, store, () => now);
    await first.replay({ callId: 'volatile-first', request });
    const reservation = await first.reserve({ callId: 'volatile-first', attempt: 1, request,
      countInputTokens: async () => 100 });
    await expect(first.hold(reservation, { reason: 'transport', requestId: null }))
      .rejects.toBeInstanceOf(OrihimeBudgetHeldError);

    const replay = new OrihimeJobOpenAIMeter(budget, scope, pricing, store, () => now);
    await expect(replay.replay({ callId: 'volatile-replay', request }))
      .rejects.toBeInstanceOf(OrihimeBudgetHeldError);
    expect((await database.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM orihime_budget_reservations',
    )).rows[0]?.count).toBe('1');
  });

  it('同じrequest hashの意図的な複数callをoccurrence別に保存する', async () => {
    const scope = await seedJobScope();
    await budget.ensure(scope);
    const meter = new OrihimeJobOpenAIMeter(budget, scope, pricing, store, () => now);
    for (const callId of ['volatile-1', 'volatile-2']) {
      expect(await meter.replay({ callId, request })).toBeNull();
      const reservation = await meter.reserve({ callId, attempt: 1, request, countInputTokens: async () => 100 });
      await meter.settle(reservation, response);
    }
    expect((await database.query<{ occurrence: number }>(
      'SELECT occurrence FROM orihime_job_provider_results ORDER BY occurrence',
    )).rows.map((row) => row.occurrence)).toEqual([1, 2]);
  });

  it('foreign actor/jobを拒否しjob削除時にresponseをcascade削除する', async () => {
    const scope = await seedJobScope();
    await budget.ensure(scope);
    const meter = new OrihimeJobOpenAIMeter(budget, scope, pricing, store, () => now);
    await meter.replay({ callId: 'volatile', request });
    const reservation = await meter.reserve({ callId: 'volatile', attempt: 1, request,
      countInputTokens: async () => 100 });
    await meter.settle(reservation, response);

    await expect(store.find({ ...scope, actorUserId: randomUUID() }, {
      requestHash: 'a'.repeat(64), occurrence: 1, callId: 'foreign',
    })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(store.find({ ...scope, organizationId: randomUUID() }, {
      requestHash: 'a'.repeat(64), occurrence: 1, callId: 'foreign-org',
    })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await database.query('DELETE FROM agent_step_generation_jobs WHERE job_id=$1', [scope.jobId]);
    await database.query('DELETE FROM generation_jobs WHERE id=$1', [scope.jobId]);
    expect((await database.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM orihime_job_provider_results',
    )).rows[0]?.count).toBe('0');
  });

  async function seedJobScope(): Promise<OrihimeJobProviderScope> {
    const actorUserId = randomUUID();
    const workId = randomUUID();
    const chatId = randomUUID();
    const messageId = randomUUID();
    const runId = randomUUID();
    const proposalId = randomUUID();
    const itemId = randomUUID();
    const stepId = randomUUID();
    const jobId = randomUUID();
    await database.query('INSERT INTO users(id,supabase_id,email) VALUES($1,$2,$3)',
      [actorUserId, actorUserId, `${actorUserId}@example.invalid`]);
    await database.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Orihime replay')", [workId, actorUserId]);
    await database.query("INSERT INTO agent_chats(id,work_id,scope_type,created_by_user_id) VALUES($1,$2,'work',$3)",
      [chatId, workId, actorUserId]);
    await database.query(`INSERT INTO agent_chat_messages(
      id,chat_id,sequence,role,actor_user_id,text,client_request_id,request_hash,context
    ) VALUES($1,$2,1,'user',$3,'replay',$4,$5,$6::jsonb)`,
    [messageId, chatId, actorUserId, randomUUID(), 'a'.repeat(64), JSON.stringify({ origin: 'orihime_v2' })]);
    await database.query(`INSERT INTO agent_runs(
      id,chat_id,request_message_id,actor_user_id,status
    ) VALUES($1,$2,$3,$4,'waiting_job')`, [runId, chatId, messageId, actorUserId]);
    await database.query(`INSERT INTO agent_proposals(
      id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at
    ) VALUES($1,$2,1,$3,'approved','replay','','false',0,NOW()+INTERVAL '1 hour')`,
    [proposalId, runId, 'b'.repeat(64)]);
    await database.query(`INSERT INTO agent_proposal_items(
      id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,before_summary,after_summary,amount_credits,command
    ) VALUES($1,$2,0,'update_settings','chat',$3,'1','replay','','',0,'{}'::jsonb)`, [itemId, proposalId, chatId]);
    await database.query(`INSERT INTO agent_run_steps(
      id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,idempotency_key,status
    ) VALUES($1,$2,$3,0,'replay','update_settings','chat',$4,$5,'waiting_job')`,
    [stepId, runId, itemId, chatId, randomUUID()]);
    await database.query(`INSERT INTO generation_jobs(
      id,user_id,job_type,status,credit_cost,params,started_at
    ) VALUES($1,$2,'episode_story_autofill','processing',0,$3::jsonb,NOW())`,
    [jobId, actorUserId, JSON.stringify({ episode_id: randomUUID() })]);
    await database.query("INSERT INTO agent_step_generation_jobs(step_id,job_id,attempt_number,purpose) VALUES($1,$2,0,'initial')",
      [stepId, jobId]);
    return { actorUserId, organizationId: null, runId, jobId };
  }
});

function testDatabase(pool: Pool): DatabaseClient & TransactionRunner {
  return {
    query: async <Row extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) =>
      pool.query<Row>(text, values === undefined ? undefined : [...values]),
    transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({
          query: async <Row extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) =>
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
    },
  };
}
