import type { AgentCommand, AgentWorkActionCommand } from '../../src/domain/agent/AgentCommand.js';
import { OpenAIClient } from '../../src/infrastructure/openai/OpenAIClient.js';
import { withOpenAIMetering } from '../../src/infrastructure/openai/OpenAIMetering.js';
import { canonicalHash } from '../../src/domain/agent/AgentPolicy.js';
import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow, type QueryResult } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { PostgresOrihimeBudgetRepository } from '../../src/repositories/OrihimeBudgetRepository.js';
import { PostgresOrihimeStepProviderResultRepository } from '../../src/repositories/OrihimeStepProviderResultRepository.js';
import { OrihimeBudgetService } from '../../src/services/agent/OrihimeBudgetService.js';
import { OrihimeExecutionContext } from '../../src/infrastructure/agent/OrihimeExecutionContext.js';
import { OrihimeStepOpenAIMeter } from '../../src/infrastructure/openai/OrihimeStepOpenAIMeter.js';
import { currentOpenAIMetering } from '../../src/infrastructure/openai/OpenAIMetering.js';
import { AgentOperationService } from '../../src/services/agent/AgentOperationService.js';
import { AgentCreativeToolService } from '../../src/services/agent/AgentCreativeToolService.js';
import { AgentProposalService } from '../../src/services/agent/AgentProposalService.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { CharacterAutofillService } from '../../src/services/story/CharacterAutofillService.js';
import type { StoryAiClientPort } from '../../src/services/story/StoryAiClientPort.js';
import { PostgresStoryRepository } from '../../src/repositories/StoryRepository.js';
import { PostgresCharacterAutofillRepository } from '../../src/repositories/CharacterAutofillRepository.js';
import { fingerprintOrihimeBudgetSchema, ORIHIME_BUDGET_SCHEMA_FINGERPRINT } from '../../src/lib/orihimeBudgetSchemaDescriptor.js';
import { readRuntimeSchemaCatalog } from '../../src/lib/runtimeSchemaAttestation.js';

const url = process.env.DATABASE_URL;
const suite = process.env.APP_ENV === 'test' && url && new URL(url).hostname === '127.0.0.1' && new URL(url).pathname === '/lyra_test' ? describe : describe.skip;
const now = new Date('2026-12-10T00:00:00Z');
const pricing = { fxMicroJpyPerUsd: 150000000n, surchargeBasisPoints: 0, verifiedAt: new Date('2026-12-01'), validUntil: new Date('2027-12-31'), version: 'test' };
const request = { model: 'gpt-6.1-terra', service_tier: 'default', max_output_tokens: 100, input: 'saved story' };
const response = { body: { usage: { input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } }, status: 'completed', output_text: '{}' }, requestId: 'req-1' };

suite('同期autofillのprovider応答と補充後再開', () => {
  const schema = 'orihime_step_' + randomUUID().replaceAll('-', '');
  let admin: Pool; let pool: Pool; let database: DatabaseClient & TransactionRunner;
  let repository: PostgresAgentRepository; let budget: OrihimeBudgetService; let store: PostgresOrihimeStepProviderResultRepository;
  beforeAll(async () => {
    admin = new Pool({ connectionString: url }); await admin.query('CREATE SCHEMA ' + schema);
    pool = new Pool({ connectionString: url, options: '-c search_path=' + schema + ',public', max: 8 });
    database = { query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> => pool.query<R>(text, values ? [...values] : undefined),
      transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try { await client.query('BEGIN'); const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> => client.query<R>(text, values ? [...values] : undefined) }); await client.query('COMMIT'); return result; }
        catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      } };
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    repository = new PostgresAgentRepository(database); store = new PostgresOrihimeStepProviderResultRepository(database);
    budget = new OrihimeBudgetService(new PostgresOrihimeBudgetRepository(database, () => now), {
      verifiedRevenueFloorMicroJpyPerCredit: 10000000n, marginBasisPoints: 3000, initialPromoCredits: 5,
      verifiedAt: pricing.verifiedAt, validUntil: pricing.validUntil, pricingVersion: 'test',
    }, () => now);
  }, 120000);
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); } });

  async function fixture(provider: () => Promise<void> = async () => {}, command?: AgentCommand) {
    const actorUserId = randomUUID(); const workId = randomUUID(); const chapterId = randomUUID(); const episodeId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [actorUserId, actorUserId + '@example.invalid']);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'test')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
    const scope = { actorUserId, organizationId: null, workId };
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'work', id: workId } });
    await repository.enqueueUserMessage({ ...scope, chatId: chat.id, clientRequestId: randomUUID(), text: '登場人物を入力', attachmentIds: [], context: { origin: 'orihime_v2' } });
    const claim = (await repository.claimNextRun({workerId:'step-replay-test',leaseDurationMs:300000}))!;
    const run = claim.run;
    const mutation = new AgentMutationService();
    const proposals = new AgentProposalService(repository, database, mutation, { quote: async () => ({ amountCredits: 0 }) },
      { isOutsideScope: async () => false }, { read: async () => null });
    const proposal = await proposals.create({ scope, chat, claim, automatic: true, protocolVersion: 2,
      plan: { kind: 'propose', message: '入力します', summary: '登場人物の入力', impact: '現在の話', operations: [{ id: randomUUID(), label: '登場人物の入力', dependsOn: [],
        command: command === undefined ? { operation: 'autofill_episode_characters', target_id: episodeId, payload: { include_appearance_review: false } } : { ...command, target_id: episodeId } }] } });
    const characterAutofill = new CharacterAutofillService(new PostgresStoryRepository(database, database), {} as StoryAiClientPort,
      new PostgresCharacterAutofillRepository(database), async () => { await provider(); return { candidates: [{name:'追加人物',entityType:'character',freeDescription:null,structuredFields:{},changes:[]}],unresolved:[] }; });
    const actions = new AgentCreativeToolService({ characterAutofill, page: { autofillFromScenes: vi.fn(), prepareAutofillFromScenes: vi.fn(), applyPreparedAutofillFromScenes: vi.fn() },
      pageSkeleton: { enqueueEpisodePageSkeleton: vi.fn() }, storyAutofill: {enqueueEpisodeStoryAutofill:vi.fn(),retryEpisodeStoryAutofill:vi.fn()},
      revisions: { read: async () => 'after', readEpisodeVersion: async () => 1 }, jobs:{read:vi.fn()},admission:{persist:vi.fn()},existingActions:{supports:()=>false,execute:vi.fn()},
      characterSetup:{verify:vi.fn(async()=>1)} });
    const operation = new AgentOperationService(repository, mutation, {execute:vi.fn()}, actions);
    const execution = new OrihimeExecutionContext(budget, pricing, store);
    const input = { scope, chat, claim, proposal };
    const executionContext = { ...scope, chatId: chat.id, runId: run.id, stepId: proposal.items[0]!.id,
      phase: 'tool_execution' as const, protocolVersion: 2 as const, metered: true, trustedOrigin: 'orihime_v2' as const };
    await budget.ensure(scope); await budget.updateAutoCharge(scope, false, randomUUID());
    return { scope, input, operation, execution, executionContext,
      cacheScope: { ...scope, runId: run.id, stepId: proposal.items[0]!.id, leaseToken: claim.leaseToken },
      execute: () => execution.run(executionContext, () => operation.executeApproved(input)) };
  }

  it.each([
    {action:'suggest_episode_characters'},
    {action:'estimate_episode_pages',language:'ja'},
    {action:'improve_episode_draft',instruction:'台詞を整える',language:'ja',include_production_notes:false},
    {action:'consult_story',layer:'episode',instruction:'場面を相談する',language:'ja'},
  ] satisfies AgentWorkActionCommand['payload'][])('同期Story操作 $action は実際の実行scopeだけで再開できる', async payload => {
    const f=await fixture(undefined,{operation:'execute_work_action',target_id:randomUUID(),payload});
    await repository.transaction(transaction=>transaction.appendSteps(f.input.claim.run.id,f.input.claim.leaseToken,
      f.input.proposal.items.map(item=>({id:item.id,proposalItemId:item.id,ordinal:item.ordinal,label:item.label,operation:item.operation,targetType:item.targetType,targetId:item.targetId,idempotencyKey:item.id}))));
    await expect(store.canResume(f.cacheScope)).resolves.toBe(true);
    await expect(store.canResume({...f.cacheScope,actorUserId:randomUUID()})).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(store.canResume({...f.cacheScope,organizationId:randomUUID()})).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(store.canResume({...f.cacheScope,runId:randomUUID()})).rejects.toMatchObject({code:'NOT_FOUND'});
  });

  it('通常の編集操作はStory用provider再開の許可対象にならない',async()=>{
    const f=await fixture(undefined,{operation:'update_story',target_id:randomUUID(),payload:{layer:'episode',fields:{title:'変更'}}});
    await repository.transaction(transaction=>transaction.appendSteps(f.input.claim.run.id,f.input.claim.leaseToken,
      f.input.proposal.items.map(item=>({id:item.id,proposalItemId:item.id,ordinal:item.ordinal,label:item.label,operation:item.operation,targetType:item.targetType,targetId:item.targetId,idempotencyKey:item.id}))));
    await expect(store.canResume(f.cacheScope)).rejects.toMatchObject({code:'NOT_FOUND'});
  });
  it('追加catalogのfingerprintがmigrationと一致する', async () => {
    expect(fingerprintOrihimeBudgetSchema(await readRuntimeSchemaCatalog(database, { includeFunctionBodies: true, includeLegacyAttributes: true }))).toBe(ORIHIME_BUDGET_SCHEMA_FINGERPRINT);
  });

  it('途中で予算不足になっても補充後は保存済応答を無料再利用して完了する', async () => {
    let dispatched = 0;
    const provider = async (): Promise<void> => {
      const meter = currentOpenAIMetering()!;
      for (const maxOutput of [100, 60000]) {
        const callId = randomUUID(); const input = { ...request, max_output_tokens: maxOutput };
        if (await meter.replay?.({callId,request:input})) continue;
        const reservation = await meter.reserve({callId,attempt:1,request:input,countInputTokens:async()=>100});
        dispatched += 1; await meter.settle(reservation, response);
      }
    };
    const f = await fixture(provider);
    await expect(f.execute()).rejects.toMatchObject({code:'ORIHIME_BUDGET_INSUFFICIENT'});
    expect(dispatched).toBe(1);
    expect((await repository.listSteps({...f.scope,runId:f.input.claim.run.id}))[0]?.result).toMatchObject({preparation:'paused'});
    await pool.query('INSERT INTO credit_balances(user_id,monthly_credits,purchased_credits) VALUES($1,0,10)', [f.scope.actorUserId]);
    await pool.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,description)
      VALUES($1,'signup_bonus',10,0,10,0,10,'test replenishment provenance')`, [f.scope.actorUserId]);
    await budget.charge(f.scope, { credits: 10, idempotencyKey: randomUUID(), reason: 'manual' });
    await f.execute(); await f.execute();
    expect(dispatched).toBe(2);
    expect((await pool.query('SELECT id FROM entities WHERE work_id=$1', [f.scope.workId])).rows).toHaveLength(1);
    expect((await pool.query('SELECT reservation_id FROM orihime_step_provider_results WHERE step_id=$1', [f.cacheScope.stepId])).rows).toHaveLength(2);
    expect((await pool.query('SELECT id FROM orihime_budget_reservations WHERE run_id=$1', [f.cacheScope.runId])).rows).toHaveLength(2);
    expect((await pool.query('SELECT purchased_credits FROM credit_balances WHERE user_id=$1', [f.scope.actorUserId])).rows[0].purchased_credits).toBe(0);
  });

  async function readyStep() {
    const f = await fixture();
    await repository.transaction((transaction) => transaction.appendSteps(f.input.claim.run.id,f.input.claim.leaseToken,
      f.input.proposal.items.map((item) => ({id:item.id,proposalItemId:item.id,ordinal:item.ordinal,label:item.label,operation:item.operation,targetType:item.targetType,targetId:item.targetId,idempotencyKey:item.id}))));
    await pool.query("UPDATE agent_run_steps SET status='running',result=$2::jsonb WHERE id=$1", [f.cacheScope.stepId, JSON.stringify({preparation:'dispatching',leaseToken:f.cacheScope.leaseToken})]);
    return f;
  }

  it.each(['completed','incomplete'] as const)('縮小予約の%s応答は元request hashで保存し期限切れ後も再課金しない',async(status)=>{
    const f=await readyStep();const logical={model:'gpt-6.1-terra',input:'短い相談と通常編集',max_output_tokens:24000};
    const payload={status,...(status==='incomplete'?{incomplete_details:{reason:'max_output_tokens'}}:{output_text:'完了'}),
      usage:{input_tokens:50000,output_tokens:500,input_tokens_details:{cached_tokens:0,cache_write_tokens:0}}};
    const fetchFn=vi.fn<typeof fetch>(async(url)=>new Response(JSON.stringify(String(url).endsWith('/input_tokens')?{input_tokens:50000}:payload),{headers:{'Content-Type':'application/json'}}));
    const provider=new OpenAIClient({apiKey:'test-only',baseUrl:'https://example.invalid',timeoutMs:1000,fetchFn});
    const call=(meter:OrihimeStepOpenAIMeter)=>withOpenAIMetering(meter,()=>provider.postJson('/responses',logical,{minimumOutputTokens:4096}));
    const first=call(new OrihimeStepOpenAIMeter(budget,f.cacheScope,pricing,store));
    if(status==='completed')await expect(first).resolves.toMatchObject({body:payload});
    else await expect(first).rejects.toMatchObject({outputIncomplete:true});
    const sent=JSON.parse(String(fetchFn.mock.calls[1]?.[1]?.body));expect(sent.max_output_tokens).toBeLessThan(24000);expect(sent.max_output_tokens).toBeGreaterThanOrEqual(4096);
    const row=(await pool.query('SELECT rate_metadata FROM orihime_budget_reservations WHERE run_id=$1',[f.cacheScope.runId])).rows[0];
    expect(row.rate_metadata).toMatchObject({requested_max_output_tokens:24000,effective_max_output_tokens:sent.max_output_tokens});
    expect((await pool.query('SELECT request_hash FROM orihime_step_provider_results WHERE step_id=$1',[f.cacheScope.stepId])).rows[0].request_hash)
      .toBe(canonicalHash({...logical,service_tier:'default'}));
    const replay=call(new OrihimeStepOpenAIMeter(budget,f.cacheScope,{...pricing,validUntil:new Date('2026-12-02')},store));
    if(status==='completed')await expect(replay).resolves.toMatchObject({body:payload});
    else await expect(replay).rejects.toMatchObject({outputIncomplete:true});
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect((await pool.query('SELECT id FROM orihime_budget_reservations WHERE run_id=$1',[f.cacheScope.runId])).rows).toHaveLength(1);
    if(status==='incomplete') {
      await pool.query(`UPDATE agent_runs SET status='waiting_user',wait_reason='clarification',
        processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,
        partial_info='{"orihime_output_incomplete":true,"orihime_budget_wait":false,"orihime_budget_limit":false,"orihime_budget_error":"output_incomplete"}'::jsonb
        WHERE id=$1`,[f.cacheScope.runId]);
      await pool.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,3)',[f.scope.actorUserId]);
      await pool.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,description)
        VALUES($1,'signup_bonus',3,0,3,0,3,'incomplete charge provenance')`,[f.scope.actorUserId]);
      const charge={credits:1,idempotencyKey:randomUUID(),reason:'manual' as const};
      await budget.charge(f.scope,charge);await budget.charge(f.scope,charge);
      await expect(repository.listOrihimeBudgetWaits({...f.scope,limit:100,includeBudgetLimit:true})).resolves.toEqual([]);
      await expect(repository.resumeOrihimeBudgetWaits({...f.scope,runIds:[f.cacheScope.runId],includeBudgetLimit:true})).resolves.toEqual([]);
      expect((await repository.findRun({...f.scope,runId:f.cacheScope.runId}))?.status).toBe('waiting_user');
      expect((await pool.query('SELECT purchased_credits FROM credit_balances WHERE user_id=$1',[f.scope.actorUserId])).rows[0].purchased_credits).toBe(2);
      expect((await pool.query('SELECT status FROM orihime_budget_reservations WHERE run_id=$1',[f.cacheScope.runId])).rows).toEqual([{status:'settled'}]);
      expect(fetchFn).toHaveBeenCalledTimes(2);
    }
  });

  it('料金復旧後の新leaseでも過去snapshotで精算済みの応答を再課金せず再利用する',async()=>{
    const f=await readyStep();const meter=new OrihimeStepOpenAIMeter(budget,f.cacheScope,pricing,store);
    await meter.replay({callId:'before-update',request});
    const reservation=await meter.reserve({callId:'before-update',attempt:1,request,countInputTokens:async()=>100});
    await meter.settle(reservation,response);
    const before=(await pool.query('SELECT actual_cost_micro_jpy,rate_metadata FROM orihime_budget_reservations WHERE id=$1',[reservation.id])).rows[0];
    await pool.query(`UPDATE agent_runs SET status='waiting_user',wait_reason='additional_credit',
      processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,
      partial_info='{"orihime_pricing_wait":true,"orihime_budget_error":"pricing_unavailable"}'::jsonb WHERE id=$1`,[f.cacheScope.runId]);
    await expect(repository.resumeOrihimePricingWaits({limit:100,pricingVersion:'updated'})).resolves.toBe(1);
    const claim=(await repository.claimNextRun({workerId:'pricing-recovery',leaseDurationMs:300000}))!;
    expect(claim.run.id).toBe(f.cacheScope.runId);
    const scope={...f.cacheScope,leaseToken:claim.leaseToken};
    await pool.query("UPDATE agent_run_steps SET result=$2::jsonb WHERE id=$1",[scope.stepId,JSON.stringify({preparation:'dispatching',leaseToken:claim.leaseToken})]);
    const replay=new OrihimeStepOpenAIMeter(budget,scope,{...pricing,version:'updated',fxMicroJpyPerUsd:180000000n},store);
    await expect(replay.replay({callId:'after-update',request})).resolves.toEqual(response);
    expect((await pool.query('SELECT actual_cost_micro_jpy,rate_metadata FROM orihime_budget_reservations WHERE run_id=$1',[scope.runId])).rows).toEqual([before]);
  });

  it('応答保存済で精算に失敗しても再開時に同じ応答を精算し直す', async () => {
    const f = await readyStep();
    const failingBudget = { reserve: budget.reserve.bind(budget), settle: vi.fn().mockRejectedValue(new Error('settlement unavailable')), hold:budget.hold.bind(budget),release:budget.release.bind(budget) };
    const first = new OrihimeStepOpenAIMeter(failingBudget,f.cacheScope,pricing,store);
    await first.replay({callId:'one',request});
    const reservation = await first.reserve({callId:'one',attempt:1,request,countInputTokens:async()=>100});
    await expect(first.settle(reservation,response)).rejects.toMatchObject({code:'ORIHIME_BUDGET_HELD'});
    expect(await store.canResume(f.cacheScope)).toBe(true);
    const resumed = new OrihimeStepOpenAIMeter(budget,f.cacheScope,pricing,store);
    expect(await resumed.replay({callId:'two',request})).toEqual(response);
    expect((await pool.query('SELECT status FROM orihime_budget_reservations WHERE id=$1',[reservation.id])).rows[0].status).toBe('settled');
  });

  it('process死亡で応答不明の予約は別requestでも新規dispatchを許さない', async () => {
    const f = await readyStep(); const meter = new OrihimeStepOpenAIMeter(budget,f.cacheScope,pricing,store);
    await meter.replay({callId:'one',request}); await meter.reserve({callId:'one',attempt:1,request,countInputTokens:async()=>100});
    expect(await store.canResume(f.cacheScope)).toBe(false);
    const resumed = new OrihimeStepOpenAIMeter(budget,f.cacheScope,pricing,store);
    await expect(resumed.replay({callId:'two',request:{...request,input:'changed'}})).rejects.toMatchObject({code:'ORIHIME_BUDGET_HELD'});
  });

  it('新claim後の旧leaseでは予算予約もproviderdispatchも許可しない', async () => {
    const f = await readyStep(); const old = new OrihimeStepOpenAIMeter(budget,f.cacheScope,pricing,store);
    await old.replay({callId:'old',request});
    const leaseToken = randomUUID();
    await database.transaction(async (client) => {
      await client.query('UPDATE agent_runs SET processing_token=$2 WHERE id=$1',[f.cacheScope.runId,leaseToken]);
      await client.query('UPDATE agent_run_steps SET result=$2::jsonb WHERE id=$1',[f.cacheScope.stepId,JSON.stringify({preparation:'dispatching',leaseToken})]);
    });
    await expect(old.reserve({callId:'old',attempt:1,request,countInputTokens:async()=>100})).rejects.toThrow('lease is stale');
    const current = new OrihimeStepOpenAIMeter(budget,{...f.cacheScope,leaseToken},pricing,store);
    await current.replay({callId:'new',request});
    await current.reserve({callId:'new',attempt:1,request,countInputTokens:async()=>100});
    expect((await pool.query('SELECT id FROM orihime_budget_reservations WHERE run_id=$1',[f.cacheScope.runId])).rows).toHaveLength(1);
  });

  it('予約後にleaseが失われても取得済みprovider応答と費用を永続化する', async () => {
    const f = await readyStep(); const meter = new OrihimeStepOpenAIMeter(budget,f.cacheScope,pricing,store);
    await meter.replay({callId:'old',request});
    const reservation = await meter.reserve({callId:'old',attempt:1,request,countInputTokens:async()=>100});
    await pool.query('UPDATE agent_runs SET processing_token=$2 WHERE id=$1',[f.cacheScope.runId,randomUUID()]);
    await meter.settle(reservation,response);
    expect((await pool.query('SELECT status FROM orihime_budget_reservations WHERE id=$1',[reservation.id])).rows[0].status).toBe('settled');
    expect((await pool.query('SELECT reservation_id FROM orihime_step_provider_results WHERE step_id=$1',[f.cacheScope.stepId])).rows).toHaveLength(1);
  });

  it('既知拒否でreleasedになった予約は新しいattemptで再開する', async () => {
    const f = await readyStep(); const meter = new OrihimeStepOpenAIMeter(budget,f.cacheScope,pricing,store);
    await meter.replay({callId:'one',request}); const reservation = await meter.reserve({callId:'one',attempt:1,request,countInputTokens:async()=>100});
    await meter.release(reservation,{status:429}); expect(await store.canResume(f.cacheScope)).toBe(true);
    const resumed = new OrihimeStepOpenAIMeter(budget,f.cacheScope,pricing,store);
    expect(await resumed.replay({callId:'two',request})).toBeNull();
    await resumed.reserve({callId:'two',attempt:1,request,countInputTokens:async()=>100});
    expect((await pool.query('SELECT attempt FROM orihime_budget_reservations WHERE run_id=$1 ORDER BY attempt',[f.cacheScope.runId])).rows).toEqual([{attempt:1},{attempt:2}]);
    await expect(store.canResume({...f.cacheScope,actorUserId:randomUUID()})).rejects.toMatchObject({code:'NOT_FOUND'});
  });
});
