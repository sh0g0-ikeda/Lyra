import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { GenerationJob } from '../../src/domain/types/job.js';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresOrihimeCreativeJobRepository } from '../../src/repositories/OrihimeCreativeJobRepository.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.APP_ENV === 'test' && databaseUrl !== undefined
  && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(databaseUrl).hostname)
  && new URL(databaseUrl).pathname === '/lyra_test';
const suite = enabled ? describe : describe.skip;

suite('Orihime creative child job execution repository', () => {
  const schema = `orihime_creative_${randomUUID().replaceAll('-', '')}`;
  let admin: Pool;
  let pool: Pool;
  let database: DatabaseClient & TransactionRunner;
  let repository: PostgresOrihimeCreativeJobRepository;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: databaseUrl, max: 4,
      options: `-c search_path=${schema},public -c statement_timeout=30000` });
    database = testDatabase(pool);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    repository = new PostgresOrihimeCreativeJobRepository(database);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin !== undefined) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await database.query('DELETE FROM agent_chats');
    await database.query('DELETE FROM generation_jobs');
    await database.query('DELETE FROM users');
  });

  it('精算済み不完全応答は非課金確認待ちとなり手動chargeでも子jobを再dispatchしない',async()=>{
    const fixture=await seedLinkedJob('orihime_v2');const context=(await repository.findContext(fixture.job))!;
    await expect(repository.pauseForBudget(fixture.job,context,'output_incomplete')).resolves.toBe(true);
    const run=(await database.query('SELECT status,wait_reason,partial_info FROM agent_runs WHERE id=$1',[fixture.runId])).rows[0];
    expect(run).toMatchObject({status:'waiting_user',wait_reason:'clarification',partial_info:{
      orihime_budget_wait:false,orihime_budget_limit:false,orihime_output_incomplete:true,orihime_budget_error:'output_incomplete'}});
    const agents=new PostgresAgentRepository(database);const scope={actorUserId:fixture.job.userId,organizationId:null};
    await expect(agents.listOrihimeBudgetWaits({...scope,limit:100,includeBudgetLimit:true})).resolves.toEqual([]);
    await expect(agents.resumeOrihimeBudgetWaits({...scope,runIds:[fixture.runId],includeBudgetLimit:true})).resolves.toEqual([]);
    await expect(agents.listMissingCreativeDispatches(100)).resolves.toEqual([]);
    const waiting=(await repository.findContext(fixture.job))!;
    expect(waiting).toMatchObject({budgetWaiting:false,outputIncomplete:true});
    await database.query("UPDATE generation_jobs SET status='processing' WHERE id=$1",[fixture.job.id]);
    await expect(repository.defer(fixture.job,waiting)).resolves.toBe(true);
    const messages=await database.query("SELECT text FROM agent_chat_messages WHERE run_id=$1 AND role='assistant'",[fixture.runId]);
    expect(messages.rows).toHaveLength(1);expect(messages.rows[0].text).toContain('一度停止して対象を小さくした新しい依頼');
  });

  it.each(['pricing_unavailable','held'] as const)('%sはchargeで再開せず専用待機を保持し再配信を止める',async(reason)=>{
    const fixture=await seedLinkedJob('orihime_v2');const context=(await repository.findContext(fixture.job))!;
    await repository.pauseForBudget(fixture.job,context,reason);
    const run=(await database.query('SELECT wait_reason,partial_info FROM agent_runs WHERE id=$1',[fixture.runId])).rows[0];
    expect(run).toMatchObject({wait_reason:reason==='held'?'clarification':'additional_credit',partial_info:{
      orihime_budget_wait:false,orihime_budget_limit:false,orihime_pricing_wait:reason==='pricing_unavailable',
      orihime_budget_held:reason==='held',orihime_budget_error:reason}});
    const agents=new PostgresAgentRepository(database);const scope={actorUserId:fixture.job.userId,organizationId:null};
    await expect(agents.listOrihimeBudgetWaits({...scope,limit:100,includeBudgetLimit:true})).resolves.toEqual([]);
    await expect(agents.resumeOrihimeBudgetWaits({...scope,runIds:[fixture.runId],includeBudgetLimit:true})).resolves.toEqual([]);
    // Older async code incorrectly set budget_wait for these reasons; never treat that as consent to charge/restart.
    await database.query(`UPDATE agent_runs SET partial_info=partial_info||'{"orihime_budget_wait":true}'::jsonb WHERE id=$1`,[fixture.runId]);
    await expect(agents.listOrihimeBudgetWaits({...scope,limit:100,includeBudgetLimit:true})).resolves.toEqual([]);
    await expect(agents.resumeOrihimeBudgetWaits({...scope,runIds:[fixture.runId],includeBudgetLimit:true})).resolves.toEqual([]);
    await database.query("UPDATE generation_jobs SET status='processing' WHERE id=$1",[fixture.job.id]);
    await expect(repository.defer(fixture.job,(await repository.findContext(fixture.job))!)).resolves.toBe(true);
    expect(await agents.resumeOrihimePricingWaits({limit:100,pricingVersion:'fresh-v2'})).toBe(reason==='pricing_unavailable'?1:0);
  });

  it('利用費上限停止は自動補充再開から分離し子job再配信でもproviderを呼ばない',async()=>{
    const fixture=await seedLinkedJob('orihime_v2');const context=(await repository.findContext(fixture.job))!;
    await expect(repository.pauseForBudget(fixture.job,context,'budget_limit')).resolves.toBe(true);
    const row=(await database.query('SELECT partial_info FROM agent_runs WHERE id=$1',[fixture.runId])).rows[0];
    expect(row.partial_info).toMatchObject({orihime_budget_wait:false,orihime_budget_limit:true,orihime_budget_error:'budget_limit'});
    const messages=await database.query("SELECT text,context FROM agent_chat_messages WHERE run_id=$1 AND role='assistant'",[fixture.runId]);
    expect(messages.rows).toHaveLength(1);expect(messages.rows[0].text).toContain('この残高では必要なAI利用費を確保できない');
    expect(messages.rows[0].context).toMatchObject({job_id:fixture.job.id,reason:'budget_limit'});
    const waiting=(await repository.findContext(fixture.job))!;expect(waiting.budgetWaiting).toBe(true);
    await database.query("UPDATE generation_jobs SET status='processing' WHERE id=$1",[fixture.job.id]);
    await expect(repository.pauseForBudget(fixture.job,waiting,'budget_limit')).resolves.toBe(true);
    expect((await database.query("SELECT id FROM agent_chat_messages WHERE run_id=$1 AND role='assistant'",[fixture.runId])).rows).toHaveLength(1);
  });

  it('予算不足を親run待機と子job queuedへ原子的に移し既存結果を保持する', async () => {
    const fixture = await seedLinkedJob('orihime_v2');
    const context = await repository.findContext(fixture.job);
    expect(context).toMatchObject({ runId: fixture.runId, runStatus: 'waiting_job', budgetWaiting: false });

    await expect(repository.pauseForBudget(fixture.job, context!, 'insufficient')).resolves.toBe(true);
    expect((await database.query("SELECT text FROM agent_chat_messages WHERE run_id=$1 AND role='assistant'",[fixture.runId])).rows)
      .toEqual([{text:'Orihimeの残量が足りないため一時停止しました。チャージすると再開できます。'}]);
    const run = (await database.query<{ status: string; wait_reason: string; partial_info: Record<string, unknown> }>(
      'SELECT status,wait_reason,partial_info FROM agent_runs WHERE id=$1', [fixture.runId],
    )).rows[0];
    const child = (await database.query<{ status: string; result: Record<string, unknown>; credit_cost: number; sqs_message_id: string | null }>(
      'SELECT status,result,credit_cost,sqs_message_id FROM generation_jobs WHERE id=$1', [fixture.job.id],
    )).rows[0];
    expect(run).toMatchObject({ status: 'waiting_user', wait_reason: 'additional_credit',
      partial_info: { completed_steps: 1, orihime_budget_wait: true, orihime_budget_error: 'insufficient' } });
    expect(child).toMatchObject({ status: 'queued', result: { reservation_marker: 'keep' },
      credit_cost: 0, sqs_message_id: null });
    await expect(database.query(`INSERT INTO generation_jobs(
      id,user_id,job_type,status,credit_cost,params
    ) VALUES($1,$2,'episode_story_autofill','queued',0,$3::jsonb)`,
    [randomUUID(), fixture.job.userId, JSON.stringify(fixture.job.params)]))
      .rejects.toMatchObject({ code: '23505' });
  });

  it('チャージ待ち中の再claimはprovider前に子jobだけをqueuedへ戻す', async () => {
    const fixture = await seedLinkedJob('orihime_v2');
    await database.query(`UPDATE agent_runs SET status='waiting_user',wait_reason='additional_credit',
      partial_info=partial_info||'{"orihime_budget_wait":true}'::jsonb WHERE id=$1`, [fixture.runId]);
    const context = await repository.findContext(fixture.job);

    await expect(repository.defer(fixture.job, context!)).resolves.toBe(true);
    expect((await database.query<{ status: string }>(
      'SELECT status FROM generation_jobs WHERE id=$1', [fixture.job.id],
    )).rows[0]?.status).toBe('queued');
  });

  it('通常editor由来は対象外にしscope不一致のv2リンクは実行しない', async () => {
    const editor = await seedLinkedJob('editor');
    await expect(repository.findContext(editor.job)).resolves.toBeNull();

    const v2 = await seedLinkedJob('orihime_v2');
    const foreignUserId = randomUUID();
    await database.query('INSERT INTO users(id,supabase_id,email) VALUES($1,$2,$3)',
      [foreignUserId, foreignUserId, `${foreignUserId}@example.invalid`]);
    await database.query('UPDATE generation_jobs SET user_id=$2 WHERE id=$1', [v2.job.id, foreignUserId]);
    await expect(repository.findContext(v2.job)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('cancel要求と競合したpauseは親runだけを待機へ変更しない', async () => {
    const fixture = await seedLinkedJob('orihime_v2');
    const context = await repository.findContext(fixture.job);
    await database.query('UPDATE generation_jobs SET cancel_requested_at=NOW(),cancel_requested_by=$2 WHERE id=$1',
      [fixture.job.id, fixture.job.userId]);

    await expect(repository.pauseForBudget(fixture.job, context!, 'held')).resolves.toBe(false);
    expect((await database.query<{ status: string }>(
      'SELECT status FROM agent_runs WHERE id=$1', [fixture.runId],
    )).rows[0]?.status).toBe('waiting_job');
  });

  async function seedLinkedJob(origin: string): Promise<{ runId: string; job: GenerationJob }> {
    const userId = randomUUID(); const workId = randomUUID(); const chatId = randomUUID();
    const messageId = randomUUID(); const runId = randomUUID(); const proposalId = randomUUID();
    const itemId = randomUUID(); const stepId = randomUUID(); const jobId = randomUUID();
    await database.query('INSERT INTO users(id,supabase_id,email) VALUES($1,$2,$3)',
      [userId, userId, `${userId}@example.invalid`]);
    await database.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Orihime creative')", [workId, userId]);
    await database.query("INSERT INTO agent_chats(id,work_id,scope_type,created_by_user_id) VALUES($1,$2,'work',$3)",
      [chatId, workId, userId]);
    await database.query(`INSERT INTO agent_chat_messages(
      id,chat_id,sequence,role,actor_user_id,text,client_request_id,request_hash,context
    ) VALUES($1,$2,1,'user',$3,'creative',$4,$5,$6::jsonb)`,
    [messageId, chatId, userId, randomUUID(), 'a'.repeat(64), JSON.stringify({ origin })]);
    await database.query('UPDATE agent_chats SET latest_sequence=1 WHERE id=$1',[chatId]);
    await database.query(`INSERT INTO agent_runs(
      id,chat_id,request_message_id,actor_user_id,status,partial_info
    ) VALUES($1,$2,$3,$4,'waiting_job','{"completed_steps":1}'::jsonb)`, [runId, chatId, messageId, userId]);
    await database.query(`INSERT INTO agent_proposals(
      id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at
    ) VALUES($1,$2,1,$3,'approved','creative','','false',0,NOW()+INTERVAL '1 hour')`,
    [proposalId, runId, 'b'.repeat(64)]);
    await database.query(`INSERT INTO agent_proposal_items(
      id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,before_summary,after_summary,amount_credits,command
    ) VALUES($1,$2,0,'update_settings','chat',$3,'1','creative','','',0,'{}'::jsonb)`, [itemId, proposalId, chatId]);
    await database.query(`INSERT INTO agent_run_steps(
      id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,idempotency_key,status
    ) VALUES($1,$2,$3,0,'creative','update_settings','chat',$4,$5,'waiting_job')`,
    [stepId, runId, itemId, chatId, randomUUID()]);
    await database.query(`INSERT INTO generation_jobs(
      id,user_id,job_type,status,credit_cost,params,result,started_at,sqs_message_id
    ) VALUES($1,$2,'episode_story_autofill','processing',0,$3::jsonb,$4::jsonb,NOW(),'message')`,
    [jobId, userId, JSON.stringify({ episode_id: randomUUID() }), JSON.stringify({ reservation_marker: 'keep' })]);
    await database.query("INSERT INTO agent_step_generation_jobs(step_id,job_id,attempt_number,purpose) VALUES($1,$2,0,'initial')",
      [stepId, jobId]);
    return { runId, job: { id: jobId, userId, organizationId: null, jobType: 'episode_story_autofill',
      status: 'processing', generationMode: null, creditCost: 0,
      params: { episode_id: (await database.query<{ episode_id: string }>(
        "SELECT params->>'episode_id' AS episode_id FROM generation_jobs WHERE id=$1", [jobId],
      )).rows[0]!.episode_id }, result: { reservation_marker: 'keep' },
      sqsMessageId: 'message', openaiRequestId: null, errorMessage: null, retryCount: 0,
      createdAt: new Date(), startedAt: new Date(), completedAt: null, expiresAt: null,
      cancelRequestedAt: null, cancelRequestedBy: null, cancelledAt: null, commitStartedAt: null } };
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
        const result = await work({ query: async <Row extends QueryResultRow = QueryResultRow>(
          text: string, values?: readonly unknown[],
        ) => client.query<Row>(text, values === undefined ? undefined : [...values]) });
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
