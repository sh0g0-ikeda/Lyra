import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { canonicalHash } from '../../src/domain/agent/AgentPolicy.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { toAgentProposalDigestPayload, type AgentProposalItemRecord } from '../../src/services/agent/AgentRepository.js';
import { AgentChoiceService } from '../../src/services/agent/AgentChoiceService.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.APP_ENV === 'test' && databaseUrl !== undefined
  && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(databaseUrl).hostname)
  && new URL(databaseUrl).pathname === '/lyra_test';
const suite = enabled ? describe : describe.skip;

suite('work chat agent durable repository', () => {
  const schema = `work_agent_${randomUUID().replaceAll('-', '')}`;
  let admin: Pool;
  let pool: Pool;
  let database: DatabaseClient & TransactionRunner;
  let repository: PostgresAgentRepository;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({
      connectionString: databaseUrl,
      max: 8,
      options: `-c search_path=${schema},public -c statement_timeout=30000`,
    });
    database = testDatabase(pool);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    repository = new PostgresAgentRepository(database);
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
  });

  it('新料金の依頼は料金バージョンを固定し同じ冪等キーで旧料金へ変更できない', async () => {
    const fixture = await seedPersonal();
    const scope = { actorUserId: fixture.userId, organizationId: null };
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: fixture.episodeId } });
    const input = { ...scope, chatId: chat.id, clientRequestId: randomUUID(), text: '相談したい', attachmentIds: [],
      context: { origin: 'orihime_v2' }, rejectWhileBusy: true, budgetPolicyVersion: 2 as const };
    const receipt = await repository.enqueueUserMessage(input);
    const row = (await database.query(`SELECT to_jsonb(r)->>'orihime_budget_policy_version' AS version FROM agent_runs r WHERE id=$1`, [receipt.run.id])).rows[0];
    expect(row.version).toBe('2');
    await expect(repository.enqueueUserMessage(input)).resolves.toMatchObject({ replayed: true, run: { id: receipt.run.id } });
    await expect(repository.enqueueUserMessage({ ...input, budgetPolicyVersion: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('候補外の自由文回答でも同じ相談を再開し二重回答や別利用者の回答を拒否する', async () => {
    const fixture = await seedPersonal();
    const scope = { actorUserId: fixture.userId, organizationId: null };
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: fixture.episodeId } });
    const request = await repository.enqueueUserMessage({ ...scope, chatId: chat.id, clientRequestId: randomUUID(),
      text: 'ストーリーを広げたい', attachmentIds: [], context: { origin: 'orihime_v2' }, rejectWhileBusy: true });
    const claim = await repository.claimNextRun({ workerId: 'free-text-choice-test', leaseDurationMs: 30_000 });
    const choices = new AgentChoiceService(repository);
    const created = await choices.create({ claim: claim!, prompt: 'どんな方向にしますか？', choices: [
      { label: '冒険', value: '冒険を広げたい' }, { label: '日常', value: '日常を深めたい' },
    ] });
    const reply = { choiceId: created.card.id, replyText: 'どちらでもなく、二人の対立から考えたい',
      expectedVersion: created.card.version, digest: created.card.digest, idempotencyKey: randomUUID() };
    const result = await choices.decide(scope, reply);
    expect(result.run).toMatchObject({ id: request.run.id, status: 'queued', partialInfo: { choice_decision: { value: reply.replyText } } });
    const unrelatedSequence = await database.query<{ latest_sequence: number }>(
      'UPDATE agent_chats SET latest_sequence=latest_sequence+1 WHERE id=$1 RETURNING latest_sequence', [chat.id]);
    await database.query(`INSERT INTO agent_chat_messages(chat_id,sequence,role,actor_user_id,text,attachment_ids,context,client_request_id,request_hash)
      VALUES($1,$2,'user',$3,'別runの未来の話題','{}'::uuid[],$4::jsonb,$5::uuid,$6)`,
    [chat.id, unrelatedSequence.rows[0]!.latest_sequence, fixture.userId,
      JSON.stringify({ origin: 'orihime_choice', choice_id: randomUUID(), value: '混入してはいけない' }), randomUUID(), 'f'.repeat(64)]);
    const resumed = await repository.findRequestContext({ ...scope, runId: request.run.id });
    expect(resumed?.choiceFollowUps).toEqual([expect.objectContaining({ text: reply.replyText,
      context: expect.objectContaining({ origin: 'orihime_choice', reply_text: reply.replyText, value: reply.replyText }) })]);
    await expect(choices.decide(scope, reply)).resolves.toMatchObject({ replayed: true });
    await expect(choices.decide(scope, { ...reply, replyText: '別の回答' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(choices.decide({ ...scope, actorUserId: randomUUID() }, reply)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const messages = await repository.listMessages({ ...scope, chatId: chat.id, limit: 10 });
    expect(messages.filter(message => message.text === reply.replyText)).toHaveLength(1);
  });

  it('同じscopeの同時resolveを1 chatへ収束し階層ごとに分離する', async () => {
    const fixture = await seedPersonal();
    const input = { actorUserId: fixture.userId, organizationId: null, scope: { type: 'work' as const, id: fixture.workId } };
    const chats = await Promise.all(Array.from({ length: 8 }, () => repository.resolveChat(input)));
    expect(new Set(chats.map((chat) => chat.id))).toHaveProperty('size', 1);

    const chapter = await repository.resolveChat({
      actorUserId: fixture.userId,
      organizationId: null,
      scope: { type: 'chapter', id: fixture.chapterId },
    });
    const episode = await repository.resolveChat({
      actorUserId: fixture.userId,
      organizationId: null,
      scope: { type: 'episode', id: fixture.episodeId },
    });
    expect(new Set([chats[0]!.id, chapter.id, episode.id])).toHaveProperty('size', 3);

    const count = await database.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM agent_chats WHERE work_id=$1', [fixture.workId]);
    expect(count.rows[0]?.count).toBe('3');
  });

  it('drain中のresolveは既存chatだけを返し、未作成scopeに新規chatを作らない', async () => {
    const fixture=await seedPersonal();
    await expect(repository.resolveChat({actorUserId:fixture.userId,organizationId:null,
      scope:{type:'work',id:fixture.workId},createIfMissing:false})).rejects.toMatchObject({code:'NOT_FOUND'});
    expect((await database.query<{count:string}>('SELECT COUNT(*)::text AS count FROM agent_chats WHERE work_id=$1',[fixture.workId])).rows[0]?.count).toBe('0');
    const created=await repository.resolveChat({actorUserId:fixture.userId,organizationId:null,scope:{type:'work',id:fixture.workId}});
    await expect(repository.resolveChat({actorUserId:fixture.userId,organizationId:null,
      scope:{type:'work',id:fixture.workId},createIfMissing:false})).resolves.toMatchObject({id:created.id});
    await expect(repository.resolveChat({actorUserId:fixture.userId,organizationId:null,
      scope:{type:'chapter',id:fixture.chapterId},createIfMissing:false})).rejects.toMatchObject({code:'NOT_FOUND'});
    expect((await database.query<{count:string}>('SELECT COUNT(*)::text AS count FROM agent_chats WHERE work_id=$1',[fixture.workId])).rows[0]?.count).toBe('1');
  });

  it('personal/org scope・編集role・削除guardを毎回検証する', async () => {
    const personal = await seedPersonal();
    const other = await seedUser();
    await expect(repository.resolveChat({ actorUserId: other, organizationId: null, scope: { type: 'work', id: personal.workId } }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });

    const organization = await seedOrganization();
    const orgChat = await repository.resolveChat({
      actorUserId: organization.editorId,
      organizationId: organization.organizationId,
      scope: { type: 'work', id: organization.workId },
    });
    await expect(repository.resolveChat({
      actorUserId: organization.viewerId,
      organizationId: organization.organizationId,
      scope: { type: 'work', id: organization.workId },
    })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await database.query('DELETE FROM organization_members WHERE organization_id=$1 AND user_id=$2', [organization.organizationId, organization.editorId]);
    await expect(repository.findChat({ actorUserId: organization.editorId, organizationId: organization.organizationId, chatId: orgChat.id }))
      .resolves.toBeNull();

    const personalChat = await repository.resolveChat({ actorUserId: personal.userId, organizationId: null, scope: { type: 'work', id: personal.workId } });
    await database.query('UPDATE works SET deletion_started_at=NOW() WHERE id=$1', [personal.workId]);
    await expect(repository.findChat({ actorUserId: personal.userId, organizationId: null, chatId: personalChat.id })).resolves.toBeNull();
  });

  it('message再送を同じreceiptにし同chat FIFO・別chat並列を保つ', async () => {
    const fixture = await seedPersonal();
    const second = await seedPersonal();
    const chat = await repository.resolveChat({ actorUserId: fixture.userId, organizationId: null, scope: { type: 'work', id: fixture.workId } });
    const otherChat = await repository.resolveChat({ actorUserId: second.userId, organizationId: null, scope: { type: 'work', id: second.workId } });
    const attachmentId = randomUUID();
    const authorize = vi.fn(async () => undefined);
    const request = {
      actorUserId: fixture.userId, organizationId: null, chatId: chat.id,
      clientRequestId: randomUUID(), text: 'first', attachmentIds: [attachmentId],
    };
    const first = await repository.enqueueUserMessage(request, authorize);
    const replay = await repository.enqueueUserMessage(request, authorize);
    expect(replay.replayed).toBe(true);
    expect(replay.run.id).toBe(first.run.id);
    expect(authorize).toHaveBeenCalledTimes(1);
    await expect(repository.enqueueUserMessage({ ...request, text: 'different' }, authorize))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    const next = await repository.enqueueUserMessage({ ...request, clientRequestId: randomUUID(), text: 'second', attachmentIds: [] });
    const parallel = await repository.enqueueUserMessage({
      actorUserId: second.userId, organizationId: null, chatId: otherChat.id,
      clientRequestId: randomUUID(), text: 'parallel', attachmentIds: [],
    });

    const claim1 = await repository.claimNextRun({ workerId: 'worker-1', leaseDurationMs: 30_000 });
    const claim2 = await repository.claimNextRun({ workerId: 'worker-2', leaseDurationMs: 30_000 });
    expect(claim1?.run.id).toBe(first.run.id);
    expect(claim2?.run.id).toBe(parallel.run.id);
    expect(claim2?.run.id).not.toBe(next.run.id);

    const completed = await repository.transitionRun({
      runId: claim1!.run.id, leaseToken: claim1!.leaseToken,
      expectedStateVersion: claim1!.run.stateVersion, status: 'completed', waitReason: null,
    });
    expect(completed?.status).toBe('completed');
    const claim3 = await repository.claimNextRun({ workerId: 'worker-3', leaseDurationMs: 30_000 });
    expect(claim3?.run.id).toBe(next.run.id);
  });

  it('Orihime v2実行中は新規指示を拒否し、同じidempotency再送だけを許可する', async () => {
    const fixture = await seedPersonal();
    const chat = await repository.resolveChat({ actorUserId: fixture.userId, organizationId: null,
      scope: { type: 'episode', id: fixture.episodeId } });
    const request = { actorUserId: fixture.userId, organizationId: null, chatId: chat.id,
      clientRequestId: randomUUID(), text: '漫画を作って', attachmentIds: [], context: { origin: 'orihime_v2' }, rejectWhileBusy: true };
    const first = await repository.enqueueUserMessage(request);
    await expect(repository.enqueueUserMessage(request)).resolves.toMatchObject({ replayed: true, run: { id: first.run.id } });
    await expect(repository.enqueueUserMessage({ ...request, clientRequestId: randomUUID(), text: '別の指示', rejectWhileBusy: false }))
      .rejects.toMatchObject({ code: 'CONFLICT' });

    const claimed = await repository.claimNextRun({ workerId: 'orihime-busy-test', leaseDurationMs: 30_000 });
    await repository.transitionRun({ runId: claimed!.run.id, leaseToken: claimed!.leaseToken,
      expectedStateVersion: claimed!.run.stateVersion, status: 'completed', waitReason: null });
    const legacy = await repository.enqueueUserMessage({ ...request, clientRequestId: randomUUID(), text: '旧chatの指示',
      context: {}, rejectWhileBusy: false });
    await expect(repository.enqueueUserMessage({ ...request, clientRequestId: randomUUID(), text: 'v2の新指示', rejectWhileBusy: true }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(legacy.replayed).toBe(false);
  });

  it('手動チャージ後は指定された残高待ちrunだけを再開する', async () => {
    const fixture = await seedPersonal();
    const chat = await repository.resolveChat({ actorUserId: fixture.userId, organizationId: null,
      scope: { type: 'episode', id: fixture.episodeId } });
    const first = await repository.enqueueUserMessage({ actorUserId: fixture.userId, organizationId: null,
      chatId: chat.id, clientRequestId: randomUUID(), text: '続けて', attachmentIds: [], context: { origin: 'orihime_v2' } });
    await pool.query(`UPDATE agent_runs SET status='waiting_user',wait_reason='additional_credit',
      partial_info='{"orihime_budget_wait":true,"completed_steps":1}'::jsonb WHERE id=$1`, [first.run.id]);
    const other = await seedPersonal();
    const otherChat = await repository.resolveChat({ actorUserId: other.userId, organizationId: null,
      scope: { type: 'episode', id: other.episodeId } });
    const ordinary = await repository.enqueueUserMessage({ actorUserId: other.userId, organizationId: null,
      chatId: otherChat.id, clientRequestId: randomUUID(), text: '画像を生成', attachmentIds: [] });
    await pool.query(`UPDATE agent_runs SET status='waiting_user',wait_reason='additional_credit',
      partial_info='{}'::jsonb WHERE id=$1`, [ordinary.run.id]);

    await expect(repository.listOrihimeBudgetWaits({ actorUserId: fixture.userId, organizationId: null, limit: 10 }))
      .resolves.toEqual([first.run.id]);
    await expect(repository.resumeOrihimeBudgetWaits({ actorUserId: fixture.userId, organizationId: null,
      runIds: [first.run.id] })).resolves.toEqual([first.run.id]);
    expect((await repository.findRun({ actorUserId: fixture.userId, organizationId: null, runId: first.run.id }))?.partialInfo)
      .toEqual({ completed_steps: 1 });
    expect((await repository.findRun({ actorUserId: other.userId, organizationId: null, runId: ordinary.run.id }))?.status)
      .toBe('waiting_user');
  });

  it('上限不足は手動追加chargeだけで再開し旧chatや別理由は再開しない', async () => {
    for (const scenario of [
      { origin: 'orihime_v2', reason: 'budget_limit', resumes: true },
      { origin: 'legacy', reason: 'budget_limit', resumes: false },
      { origin: 'orihime_v2', reason: 'pricing_unavailable', resumes: false },
    ]) {
      const fixture = await seedPersonal();
      const scope = { actorUserId: fixture.userId, organizationId: null };
      const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: fixture.episodeId } });
      const receipt = await repository.enqueueUserMessage({ ...scope, chatId: chat.id,
        clientRequestId: randomUUID(), text: '続けて', attachmentIds: [], context: { origin: scenario.origin } });
      await pool.query(`UPDATE agent_runs SET status='waiting_user',wait_reason='additional_credit',
        partial_info=$2::jsonb WHERE id=$1`, [receipt.run.id, JSON.stringify({ orihime_budget_wait: false,
        orihime_budget_limit: true, orihime_budget_error: scenario.reason, completed_steps: 1 })]);
      await expect(repository.listOrihimeBudgetWaits({ ...scope, limit: 10 })).resolves.toEqual([]);
      await expect(repository.resumeOrihimeBudgetWaits({ ...scope, runIds: [receipt.run.id] })).resolves.toEqual([]);
      const expected = scenario.resumes ? [receipt.run.id] : [];
      await expect(repository.listOrihimeBudgetWaits({ ...scope, limit: 10, includeBudgetLimit: true })).resolves.toEqual(expected);
      await expect(repository.resumeOrihimeBudgetWaits({ ...scope, runIds: [receipt.run.id], includeBudgetLimit: true })).resolves.toEqual(expected);
      if (scenario.resumes) expect((await repository.findRun({ ...scope, runId: receipt.run.id }))?.partialInfo).toEqual({ completed_steps: 1 });
    }
  });

  it('料金復旧はv2の認可済み料金待ちだけをboundedかつ同version一度だけ再開する',async()=>{
    const fixtures: Array<{runId:string;userId:string;workId:string;expected:boolean}>=[];
    for(const kind of ['valid','legacy','held','incomplete','cancel','deleted','reserved','held_reservation'] as const){
      const f=await seedPersonal();const scope={actorUserId:f.userId,organizationId:null};
      const chat=await repository.resolveChat({...scope,scope:{type:'work',id:f.workId}});
      const receipt=await repository.enqueueUserMessage({...scope,chatId:chat.id,clientRequestId:randomUUID(),text:'価格復旧',attachmentIds:[],
        context:{origin:kind==='legacy'?'legacy':'orihime_v2'}});
      await database.query(`UPDATE agent_runs SET status='waiting_user',wait_reason='additional_credit',partial_info=$2::jsonb WHERE id=$1`,
        [receipt.run.id,JSON.stringify({orihime_pricing_wait:true,orihime_budget_error:'pricing_unavailable',
          orihime_budget_held:kind==='held',orihime_output_incomplete:kind==='incomplete',completed_steps:1})]);
      if(kind==='cancel')await database.query('UPDATE agent_runs SET cancel_requested_at=NOW(),cancel_requested_by=$2,cancel_idempotency_key=$3 WHERE id=$1',[receipt.run.id,f.userId,randomUUID()]);
      if(kind==='deleted')await database.query('UPDATE works SET deletion_started_at=NOW() WHERE id=$1',[f.workId]);
      if(kind==='reserved' || kind==='held_reservation'){
        const account=(await database.query('INSERT INTO orihime_budget_accounts(user_id) VALUES($1) RETURNING id',[f.userId])).rows[0];
        await database.query(`INSERT INTO orihime_budget_reservations(account_id,run_id,call_id,attempt,maximum_cost_micro_jpy,model,rate_metadata,status,hold_reason)
          VALUES($1,$2,'unknown-provider',1,100,'gpt-6.1-terra','{}'::jsonb,$3,$4)`,
          [account.id,receipt.run.id,kind==='reserved'?'reserved':'held',kind==='reserved'?null:'transport']);
      }
      fixtures.push({runId:receipt.run.id,userId:f.userId,workId:f.workId,expected:kind==='valid'});
    }
    const org=await seedOrganization();const scope={actorUserId:org.editorId,organizationId:org.organizationId};
    const chat=await repository.resolveChat({...scope,scope:{type:'work',id:org.workId}});
    const revoked=await repository.enqueueUserMessage({...scope,chatId:chat.id,clientRequestId:randomUUID(),text:'料金',attachmentIds:[],context:{origin:'orihime_v2'}});
    await database.query(`UPDATE agent_runs SET status='waiting_user',wait_reason='additional_credit',
      partial_info='{"orihime_pricing_wait":true,"orihime_budget_error":"pricing_unavailable"}'::jsonb WHERE id=$1`,[revoked.run.id]);
    await database.query("UPDATE organization_members SET status='removed' WHERE organization_id=$1 AND user_id=$2",[org.organizationId,org.editorId]);
    const locked=await pool.connect();
    try{
      await locked.query('BEGIN');await locked.query('SELECT id FROM agent_runs WHERE id=$1 FOR UPDATE',[fixtures.find(f=>f.expected)!.runId]);
      await expect(repository.resumeOrihimePricingWaits({limit:100,pricingVersion:'fresh'})).resolves.toBe(0);
    } finally {await locked.query('ROLLBACK');locked.release();}
    const totals=await Promise.all([repository.resumeOrihimePricingWaits({limit:1,pricingVersion:'fresh'}),repository.resumeOrihimePricingWaits({limit:1,pricingVersion:'fresh'})]);
    expect(totals.reduce((a,b)=>a+b,0)).toBe(1);
    for(const f of fixtures){
      const row=(await database.query('SELECT status,partial_info FROM agent_runs WHERE id=$1',[f.runId])).rows[0];
      expect(row.status).toBe(f.expected?'queued':'waiting_user');
      if(f.expected)expect(row.partial_info).toMatchObject({completed_steps:1,orihime_pricing_recovery_version:'fresh'});
    }
    expect((await database.query('SELECT status FROM agent_runs WHERE id=$1',[revoked.run.id])).rows[0].status).toBe('waiting_user');
    const valid=fixtures.find(f=>f.expected)!;
    await database.query(`UPDATE agent_runs SET status='waiting_user',wait_reason='additional_credit',
      partial_info=partial_info||'{"orihime_pricing_wait":true,"orihime_budget_error":"pricing_unavailable"}'::jsonb WHERE id=$1`,[valid.runId]);
    await expect(repository.resumeOrihimePricingWaits({limit:100,pricingVersion:'fresh'})).resolves.toBe(0);
    await expect(repository.resumeOrihimePricingWaits({limit:100,pricingVersion:'new-snapshot'})).resolves.toBe(1);
    await repository.settleUnauthorizedWaitingRuns(100);
    expect((await database.query('SELECT status FROM agent_runs WHERE id=$1',[revoked.run.id])).rows[0].status).toBe('failed');
  });

  it('選択ボタンは同じrunを再開し、別選択や別actorの再利用を拒否する', async () => {
    const fixture = await seedPersonal();
    const chat = await repository.resolveChat({ actorUserId: fixture.userId, organizationId: null,
      scope: { type: 'episode', id: fixture.episodeId } });
    const receipt = await repository.enqueueUserMessage({ actorUserId: fixture.userId, organizationId: null, chatId: chat.id,
      clientRequestId: randomUUID(), text: '方向を決めたい', attachmentIds: [], context: { origin: 'orihime_v2' }, rejectWhileBusy: true });
    const claim = await repository.claimNextRun({ workerId: 'choice-test', leaseDurationMs: 30_000 });
    const choices = new AgentChoiceService(repository);
    const created = await choices.create({ claim: claim!, prompt: '方向を選んでください', choices: [
      { label: '王道', value: 'classic' }, { label: '意外性', value: 'twist' },
    ] });
    const key = randomUUID();
    const decision = { choiceId: created.card.id, optionId: created.card.options[0]!.id,
      expectedVersion: created.card.version, digest: created.card.digest, idempotencyKey: key };
    const blocker = await pool.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT id FROM agent_chat_messages
      WHERE ((context->>'choice_card')::jsonb->>'id')=$1 FOR UPDATE`, [created.card.id]);
    const unauthorized = choices.decide({ actorUserId: randomUUID(), organizationId: null }, decision)
      .then(() => 'unexpected', (error: unknown) => typeof error === 'object' && error !== null && 'code' in error ? error.code : 'unknown');
    let unauthorizedOutcome: unknown;
    try {
      unauthorizedOutcome = await Promise.race([unauthorized, new Promise((resolve) => setTimeout(() => resolve('blocked'), 500))]);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    expect(unauthorizedOutcome).toBe('NOT_FOUND');
    const first = await choices.decide({ actorUserId: fixture.userId, organizationId: null }, decision);
    expect(first.run).toMatchObject({ id: receipt.run.id, status: 'queued', partialInfo: { choice_decision: { value: 'classic' } } });
    const resumed = await repository.findRequestContext({ actorUserId: fixture.userId, organizationId: null, runId: receipt.run.id });
    expect(resumed?.choiceFollowUps).toEqual([expect.objectContaining({ text: '王道',
      context: expect.objectContaining({ origin: 'orihime_choice', option_id: decision.optionId, value: 'classic' }) })]);
    await expect(choices.decide({ actorUserId: fixture.userId, organizationId: null }, decision)).resolves.toMatchObject({ replayed: true });
    await expect(choices.decide({ actorUserId: fixture.userId, organizationId: null }, {
      ...decision, optionId: created.card.options[1]!.id,
    })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('choice確定とcancelが競合してもcancel後にrunを再開しない', async () => {
    const fixture = await seedPersonal();
    const scope = { actorUserId: fixture.userId, organizationId: null };
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: fixture.episodeId } });
    const receipt = await repository.enqueueUserMessage({ ...scope, chatId: chat.id, clientRequestId: randomUUID(),
      text: '方向を決めたい', attachmentIds: [], context: { origin: 'orihime_v2' }, rejectWhileBusy: true });
    const claim = await repository.claimNextRun({ workerId: 'choice-cancel-test', leaseDurationMs: 30_000 });
    const choices = new AgentChoiceService(repository);
    const created = await choices.create({ claim: claim!, prompt: '方向を選んでください', choices: [
      { label: '王道', value: 'classic' }, { label: '意外性', value: 'twist' },
    ] });
    const [choice, cancellation] = await Promise.allSettled([
      choices.decide(scope, { choiceId: created.card.id, optionId: created.card.options[0]!.id,
        expectedVersion: created.card.version, digest: created.card.digest, idempotencyKey: randomUUID() }),
      repository.requestCancellation({ ...scope, runId: receipt.run.id, idempotencyKey: randomUUID() }),
    ]);
    expect(cancellation.status).toBe('fulfilled');
    expect(['fulfilled', 'rejected']).toContain(choice.status);
    await expect(repository.findRun({ ...scope, runId: receipt.run.id })).resolves
      .toMatchObject({ status: expect.stringMatching(/^(cancel_requested|cancelled)$/u) });
  });

  it('期限切れrunを再claimし古いleaseのcommitをfenceする', async () => {
    const fixture = await seedPersonal();
    const chat = await repository.resolveChat({ actorUserId: fixture.userId, organizationId: null, scope: { type: 'work', id: fixture.workId } });
    const receipt = await repository.enqueueUserMessage({
      actorUserId: fixture.userId, organizationId: null, chatId: chat.id,
      clientRequestId: randomUUID(), text: 'recover', attachmentIds: [],
    });
    const first = await repository.claimNextRun({ workerId: 'worker-old', leaseDurationMs: 30_000 });
    expect(first?.run.id).toBe(receipt.run.id);
    await database.query("UPDATE agent_runs SET lease_expires_at=NOW()-INTERVAL '1 second' WHERE id=$1", [receipt.run.id]);
    const recovered = await repository.claimNextRun({ workerId: 'worker-new', leaseDurationMs: 30_000 });
    expect(recovered).toMatchObject({ reclaimed: true });
    expect(recovered?.leaseToken).not.toBe(first?.leaseToken);
    await expect(repository.transitionRun({
      runId: receipt.run.id, leaseToken: first!.leaseToken,
      expectedStateVersion: first!.run.stateVersion, status: 'completed', waitReason: null,
    })).resolves.toBeNull();
  });

  it('chatを先にlockした読み取りとworker claimが相互待ちにならない', async () => {
    const fixture = await seedPersonal();
    const chat = await repository.resolveChat({ actorUserId: fixture.userId, organizationId: null, scope: { type: 'work', id: fixture.workId } });
    const receipt = await repository.enqueueUserMessage({ actorUserId: fixture.userId, organizationId: null, chatId: chat.id,
      clientRequestId: randomUUID(), text: 'lock order', attachmentIds: [] });
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM agent_chats WHERE id=$1 FOR UPDATE', [chat.id]);
      await expect(repository.claimNextRun({ workerId: 'lock-order', leaseDurationMs: 30_000 })).resolves.toBeNull();
      await blocker.query('SELECT id FROM agent_runs WHERE id=$1 FOR UPDATE', [receipt.run.id]);
      await blocker.query('COMMIT');
      await expect(repository.claimNextRun({ workerId: 'lock-order-retry', leaseDurationMs: 30_000 }))
        .resolves.toMatchObject({ run: { id: receipt.run.id } });
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }
  });

  it('承認待ちで編集権を失ったrunを終端化し後続FIFOを解放する', async () => {
    const organization = await seedOrganization();
    const actor = { actorUserId: organization.editorId, organizationId: organization.organizationId };
    const chat = await repository.resolveChat({ ...actor, scope: { type: 'work', id: organization.workId } });
    const abandoned = await repository.enqueueUserMessage({ ...actor, chatId: chat.id, clientRequestId: randomUUID(), text: 'approval', attachmentIds: [] });
    const claim = await repository.claimNextRun({ workerId: 'revoked-planner', leaseDurationMs: 30_000 });
    const proposalInput = proposalFields(organization.workId);
    await repository.createProposal({ runId: abandoned.run.id, leaseToken: claim!.leaseToken, ...proposalInput,
      digest: canonicalHash(toAgentProposalDigestPayload(proposalInput)) });
    const pendingStepId=randomUUID();
    await database.query(`INSERT INTO agent_run_steps(id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,idempotency_key,status)
      SELECT $1,id,$2,0,'authorization cleanup','update_story','work',$3,$1,'pending' FROM agent_runs WHERE id=$4`,
    [pendingStepId,proposalInput.items[0]!.id,organization.workId,abandoned.run.id]);
    await database.query("UPDATE organization_members SET status='removed' WHERE organization_id=$1 AND user_id=$2", [organization.organizationId, organization.editorId]);
    const next = await repository.enqueueUserMessage({ actorUserId: organization.ownerId, organizationId: organization.organizationId,
      chatId: chat.id, clientRequestId: randomUUID(), text: 'next', attachmentIds: [] });
    expect(await repository.claimNextRun({ workerId: 'blocked', leaseDurationMs: 30_000 })).toBeNull();
    expect(await repository.settleUnauthorizedWaitingRuns(10)).toBe(1);
    expect((await database.query<{ status: string; error_code: string }>('SELECT status,error_code FROM agent_runs WHERE id=$1', [abandoned.run.id])).rows[0])
      .toEqual({ status: 'failed', error_code: 'AUTHORIZATION_REVOKED' });
    expect((await database.query<{status:string;error_code:string}>('SELECT status,error_code FROM agent_run_steps WHERE id=$1',[pendingStepId])).rows[0])
      .toEqual({status:'cancelled',error_code:'AUTHORIZATION_REVOKED'});
    await expect(repository.claimNextRun({ workerId: 'next-worker', leaseDurationMs: 30_000 }))
      .resolves.toMatchObject({ run: { id: next.run.id } });
  });

  // audit06: final worker failure records the sequentially executing step separately from untouched later steps.
  it('完了step後の終端worker失敗で実行中stepをfailed、後続stepをskippedとして保存する', async () => {
    const fixture = await seedPersonal();
    const prepared = await prepareApprovedRun(fixture,3);
    const stepIds=[randomUUID(),randomUUID(),randomUUID()];
    const idempotencyKeys=[randomUUID(),randomUUID(),randomUUID()];
    await repository.transaction(async (bound) => {
      await bound.appendSteps(prepared.receipt.run.id, prepared.leaseToken, stepIds.map((id,index)=>({id,
        proposalItemId:prepared.proposal.items[index]!.id,ordinal:index,label:`step-${index}`,operation:'update_story' as const,
        targetType:'work' as const,targetId:fixture.workId,idempotencyKey:idempotencyKeys[index]!})));
      await bound.completeStepWithReceipt({ stepId:stepIds[0]!, leaseToken: prepared.leaseToken, idempotencyKey:idempotencyKeys[0]!,
        beforeRevision: 'before', afterRevision: 'after', result: { ok: true }, changes: [] });
      await bound.setStepState({stepId:stepIds[1]!,leaseToken:prepared.leaseToken,status:'running'});
    });
    const settled = await repository.settleWorkerFailure({ runId: prepared.receipt.run.id, leaseToken: prepared.leaseToken,
      errorCode: 'INVALID', retryable: false, maxAttempts: 1, nextAttemptAt: new Date() });
    expect(settled).toMatchObject({ outcome: 'terminal_failed', run: { status: 'partially_completed',
      partialInfo: { completed_steps: 1, failure: 'INVALID' } } });
    expect((await database.query<{status:string;error_code:string|null}>('SELECT status,error_code FROM agent_run_steps WHERE run_id=$1 ORDER BY ordinal',[prepared.receipt.run.id])).rows)
      .toEqual([{status:'completed',error_code:null},{status:'failed',error_code:'INVALID'},{status:'skipped',error_code:'PRIOR_STEP_FAILED'}]);
  });

  it('proposal decisionをhuman digest/version/preflightへ束縛し権限剥奪後は拒否する', async () => {
    const organization = await seedOrganization();
    const chat = await repository.resolveChat({ actorUserId: organization.editorId, organizationId: organization.organizationId, scope: { type: 'work', id: organization.workId } });
    const receipt = await repository.enqueueUserMessage({
      actorUserId: organization.editorId, organizationId: organization.organizationId, chatId: chat.id,
      clientRequestId: randomUUID(), text: 'proposal', attachmentIds: [],
    });
    const claim = await repository.claimNextRun({ workerId: 'planner', leaseDurationMs: 30_000 });
    expect(claim?.run.id).toBe(receipt.run.id);
    const proposalInput = proposalFields(organization.workId);
    const proposal = await repository.createProposal({
      runId: receipt.run.id, leaseToken: claim!.leaseToken, ...proposalInput,
      digest: canonicalHash(toAgentProposalDigestPayload(proposalInput)),
    });
    const decision = {
      actorUserId: organization.editorId, organizationId: organization.organizationId,
      proposalId: proposal.id, decision: 'approve' as const, expectedVersion: 1,
      proposalDigest: proposal.digest, idempotencyKey: randomUUID(),
    };
    const preflight = vi.fn(async () => 'valid' as const);
    const approved = await repository.decideProposal(decision, preflight);
    expect(approved.proposal.status).toBe('approved');
    expect(preflight).toHaveBeenCalledTimes(1);
    const replay = await repository.decideProposal(decision, preflight);
    expect(replay.replayed).toBe(true);
    expect(preflight).toHaveBeenCalledTimes(1);

    await database.query("UPDATE organization_members SET status='removed' WHERE organization_id=$1 AND user_id=$2", [organization.organizationId, organization.editorId]);
    await expect(repository.decideProposal({ ...decision, idempotencyKey: randomUUID() }, preflight))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('approval preflightで版が変わったproposalを未承認のstaleとして再提案待ちにする', async () => {
    const fixture = await seedPersonal();
    const chat = await repository.resolveChat({ actorUserId: fixture.userId, organizationId: null, scope: { type: 'work', id: fixture.workId } });
    const receipt = await repository.enqueueUserMessage({ actorUserId: fixture.userId, organizationId: null, chatId: chat.id, clientRequestId: randomUUID(), text: 'stale', attachmentIds: [] });
    const claim = await repository.claimNextRun({ workerId: 'planner-stale', leaseDurationMs: 30_000 });
    const proposalInput = proposalFields(fixture.workId);
    const proposal = await repository.createProposal({
      runId: receipt.run.id, leaseToken: claim!.leaseToken, ...proposalInput,
      digest: canonicalHash(toAgentProposalDigestPayload(proposalInput)),
    });
    const decision = await repository.decideProposal({
      actorUserId: fixture.userId, organizationId: null, proposalId: proposal.id,
      decision: 'approve', expectedVersion: 1, proposalDigest: proposal.digest, idempotencyKey: randomUUID(),
    }, async () => 'stale');
    expect(decision.proposal.status).toBe('stale');
    expect(await repository.findRun({ actorUserId: fixture.userId, organizationId: null, runId: receipt.run.id }))
      .toMatchObject({ status: 'queued', waitReason: null });
    expect((await database.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM agent_proposal_decisions WHERE proposal_id=$1', [proposal.id])).rows[0]?.count).toBe('0');
    await expect(database.query("UPDATE agent_proposal_items SET label='tampered' WHERE proposal_id=$1", [proposal.id]))
      .rejects.toMatchObject({ code: '23514' });
    const replanning = (await repository.claimNextRun({ workerId: 'replanner', leaseDurationMs: 30_000 }))!;
    expect(replanning.run.id).toBe(receipt.run.id);
    await repository.transitionRun({ runId: replanning.run.id, leaseToken: replanning.leaseToken,
      expectedStateVersion: replanning.run.stateVersion, status: 'completed', waitReason: null });
  });

  it('cancelを冪等化し完了済step情報を保持する', async () => {
    const fixture = await seedPersonal();
    const chat = await repository.resolveChat({ actorUserId: fixture.userId, organizationId: null, scope: { type: 'work', id: fixture.workId } });
    const receipt = await repository.enqueueUserMessage({
      actorUserId: fixture.userId, organizationId: null, chatId: chat.id,
      clientRequestId: randomUUID(), text: 'cancel', attachmentIds: [],
    });
    const claim = await repository.claimNextRun({ workerId: 'cancel-worker', leaseDurationMs: 30_000 });
    expect(claim?.run.id).toBe(receipt.run.id);
    const key = randomUUID();
    const first = await repository.requestCancellation({ actorUserId: fixture.userId, organizationId: null, runId: receipt.run.id, idempotencyKey: key });
    const replay = await repository.requestCancellation({ actorUserId: fixture.userId, organizationId: null, runId: receipt.run.id, idempotencyKey: key });
    expect(first?.run.status).toBe('cancel_requested');
    expect(replay).toMatchObject({ replayed: true });
    expect(await repository.transitionRun({
      runId: receipt.run.id, leaseToken: claim!.leaseToken, expectedStateVersion: first!.run.stateVersion,
      status: 'completed', waitReason: null,
    })).toBeNull();
    expect(await repository.transitionRun({
      runId: receipt.run.id, leaseToken: claim!.leaseToken, expectedStateVersion: first!.run.stateVersion,
      status: 'cancelled', waitReason: null, partialInfo: { completed_steps: 0 },
    })).toMatchObject({ status: 'cancelled', partialInfo: { completed_steps: 0 } });
  });

  it('resource mutationとstep receipt・change journalを同じtransactionでcommit/rollbackする', async () => {
    const fixture = await seedPersonal();
    const prepared = await prepareApprovedRun(fixture);
    const stepId = randomUUID();
    const idempotencyKey = randomUUID();
    const changeId = randomUUID();
    const append = async (rollback: boolean): Promise<void> => {
      await repository.transaction(async (bound, client) => {
        await bound.appendSteps(prepared.receipt.run.id, prepared.leaseToken, [{
          id: stepId, proposalItemId: prepared.proposal.items[0]!.id, ordinal: 0,
          label: 'rename', operation: 'update_story', targetType: 'work', targetId: fixture.workId,
          idempotencyKey,
        }]);
        await client.query("UPDATE works SET title='agent changed',updated_at=NOW() WHERE id=$1", [fixture.workId]);
        await bound.completeStepWithReceipt({
          stepId, leaseToken: prepared.leaseToken, idempotencyKey, beforeRevision: 'before', afterRevision: 'after', result: { ok: true },
          changes: [{
            id: changeId, label: 'rename', resourceType: 'work', resourceId: fixture.workId, ordinal: 0,
            beforeRevision: 'before', afterRevision: 'after', beforeFingerprint: 'b'.repeat(64),
            afterFingerprint: 'a'.repeat(64), beforeSnapshot: { title: 'before' }, afterSnapshot: { title: 'agent changed' },
            inverseCommand: { title: 'before' }, dependsOn: [],
          }],
        });
        if (rollback) throw new Error('rollback');
      });
    };
    await expect(append(true)).rejects.toThrow('rollback');
    expect((await database.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM agent_run_steps WHERE id=$1', [stepId])).rows[0]?.count).toBe('0');
    await append(false);
    expect((await database.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM agent_change_items WHERE id=$1', [changeId])).rows[0]?.count).toBe('1');
    const replay = await repository.transaction((bound) => bound.completeStepWithReceipt({
      stepId, leaseToken: prepared.leaseToken, idempotencyKey, beforeRevision: 'before', afterRevision: 'after', result: { ok: true }, changes: [],
    }));
    expect(replay.replayed).toBe(true);
  });

  it('undo previewとhuman confirmationをdigest・選択変更・idempotencyへ束縛する', async () => {
    const fixture = await seedPersonal();
    const prepared = await prepareApprovedRun(fixture);
    const undoId = randomUUID();
    const changeId = randomUUID();
    const digest = 'd'.repeat(64);
    const preview = await repository.createUndoPreviewMetadata({
      id: undoId, runId: prepared.receipt.run.id, actorUserId: fixture.userId, organizationId: null,
      digest, expiresAt: new Date(Date.now() + 60_000), metadata: { changes: [{ id: changeId, status: 'safe' }] },
    });
    expect(await repository.readUndoPreview({ actorUserId: fixture.userId, organizationId: null, undoId }))
      .toMatchObject({ id: preview.id, status: 'pending' });
    const idempotencyKey = randomUUID();
    const confirm = () => repository.transaction((bound) => bound.confirmUndoMetadata({
      actorUserId: fixture.userId, organizationId: null, undoId, digest,
      selectedChangeIds: [changeId], idempotencyKey,
    }));
    expect(await confirm()).toMatchObject({ replayed: false, preview: { status: 'confirmed' } });
    expect(await confirm()).toMatchObject({ replayed: true });
    await expect(repository.transaction((bound) => bound.confirmUndoMetadata({
      actorUserId: fixture.userId, organizationId: null, undoId, digest,
      selectedChangeIds: [randomUUID()], idempotencyKey,
    }))).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('明示した対象を再開後も保持し会話追加で設定承認の版を変えない', async () => {
    const fixture = await seedPersonal();
    const actor = { actorUserId: fixture.userId, organizationId: null };
    const chat = await repository.resolveChat({ ...actor, scope: { type: 'work', id: fixture.workId } });
    const receipt = await repository.enqueueUserMessage({ ...actor, chatId: chat.id, clientRequestId: randomUUID(), text: '設定を変更', attachmentIds: [], context: { page_id: fixture.episodeId } });
    const current = await repository.findRequestContext({ ...actor, runId: receipt.run.id });
    expect(current?.request.context).toEqual({ page_id: fixture.episodeId });
    expect(current?.chat.settingsVersion).toBe(chat.settingsVersion);
    const claim = await repository.claimNextRun({ workerId: 'settings', leaseDurationMs: 30000 });
    await repository.transaction((bound) => bound.appendAssistantMessage({ runId: receipt.run.id, leaseToken: claim!.leaseToken, text: '設定変更の確認', attachmentIds: [] }));
    const changed = await repository.transaction((bound) => bound.applyChatSettings({ runId: receipt.run.id, leaseToken: claim!.leaseToken, chatId: chat.id, expectedVersion: chat.settingsVersion, maxSelfRegenerations: 1 }));
    expect(changed).toMatchObject({ maxSelfRegenerations: 1, settingsVersion: chat.settingsVersion + 1 });
    expect(await repository.transaction((bound) => bound.applyChatSettings({ runId: receipt.run.id, leaseToken: claim!.leaseToken, chatId: chat.id, expectedVersion: chat.settingsVersion, maxSelfRegenerations: 4 }))).toBeNull();
  });

  it('返答と終端checkpointを同じtransactionにして再開時の返答重複を防ぐ', async () => {
    const fixture = await seedPersonal();
    const actor = { actorUserId: fixture.userId, organizationId: null };
    const chat = await repository.resolveChat({ ...actor, scope: { type: 'work', id: fixture.workId } });
    const receipt = await repository.enqueueUserMessage({ ...actor, chatId: chat.id, clientRequestId: randomUUID(), text: '相談', attachmentIds: [] });
    const claim = await repository.claimNextRun({ workerId: 'respond', leaseDurationMs: 30000 });
    const checkpoint = async (fail: boolean): Promise<void> => repository.transaction(async (bound) => {
      await bound.appendAssistantMessage({ runId: receipt.run.id, leaseToken: claim!.leaseToken, text: '相談への回答', attachmentIds: [] });
      expect(await bound.transitionRun({ runId: receipt.run.id, leaseToken: claim!.leaseToken, expectedStateVersion: claim!.run.stateVersion, status: 'completed', waitReason: null })).not.toBeNull();
      if (fail) throw new Error('checkpoint crash');
    });
    await expect(checkpoint(true)).rejects.toThrow('checkpoint crash');
    expect(await repository.listMessages({ ...actor, chatId: chat.id, limit: 20 })).toHaveLength(1);
    await checkpoint(false);
    expect(await repository.claimNextRun({ workerId: 'restarted', leaseDurationMs: 30000 })).toBeNull();
    expect(await repository.listMessages({ ...actor, chatId: chat.id, limit: 20 })).toHaveLength(2);
  });

  it('生成待ちの場合に未完了jobを待ち終端jobを一度だけ再開対象にする', async () => {
    const fixture = await seedPersonal(); const prepared = await prepareApprovedRun(fixture);
    const runId = prepared.receipt.run.id; const actor = { actorUserId: fixture.userId, organizationId: null };
    const run = await repository.findRun({ ...actor, runId });
    const stepId = randomUUID(); const jobId = randomUUID();
    await database.query("INSERT INTO generation_jobs(id,user_id,job_type,status,credit_cost,params) VALUES($1,$2,'page_generate','queued',0,'{}')", [jobId, fixture.userId]);
    await repository.transaction(async (bound) => {
      await bound.appendSteps(runId, prepared.leaseToken, [{ id: stepId, proposalItemId: prepared.proposal.items[0]!.id, ordinal: 0, label: '生成', operation: 'update_story', targetType: 'work', targetId: fixture.workId, idempotencyKey: randomUUID() }]);
      await bound.linkGenerationJob({ stepId, jobId, attemptNumber: 0, purpose: 'initial' });
      await bound.setStepState({ stepId, leaseToken: prepared.leaseToken, status: 'waiting_job' });
      await bound.transitionRun({ runId, leaseToken: prepared.leaseToken, expectedStateVersion: run!.stateVersion, status: 'waiting_job', waitReason: null });
    });
    expect(await repository.wakeCompletedJobRuns(10)).toBe(0);
    await database.query("UPDATE generation_jobs SET status='completed',completed_at=NOW() WHERE id=$1", [jobId]);
    expect(await repository.wakeCompletedJobRuns(10)).toBe(1);
    expect(await repository.wakeCompletedJobRuns(10)).toBe(0);
    expect(await repository.claimNextRun({ workerId: 'completion', leaseDurationMs: 30000 })).toMatchObject({ run: { id: runId } });
  });

  it('停止要求済みrunでは通常の編集を拒否し停止専用checkpointのみ許可する', async () => {
    const fixture = await seedPersonal(); const prepared = await prepareApprovedRun(fixture);
    const runId = prepared.receipt.run.id; const stepId = randomUUID();
    await repository.transaction((bound) => bound.appendSteps(runId, prepared.leaseToken, [{ id: stepId,
      proposalItemId: prepared.proposal.items[0]!.id, ordinal: 0, label: '編集', operation: 'update_story',
      targetType: 'work', targetId: fixture.workId, idempotencyKey: randomUUID() }]));
    await repository.requestCancellation({actorUserId:fixture.userId,organizationId:null,runId,idempotencyKey:randomUUID()});
    await repository.transaction(async (bound) => {
      expect(await bound.lockRunForStep({runId,leaseToken:prepared.leaseToken})).toBeNull();
      expect(await bound.setStepState({stepId,leaseToken:prepared.leaseToken,status:'running'})).toBeNull();
      expect(await bound.lockRunForCancellation({runId,leaseToken:prepared.leaseToken})).toMatchObject({status:'cancel_requested'});
      expect(await bound.cancelStep({stepId,leaseToken:prepared.leaseToken,result:{reason:'user_cancelled'}})).toMatchObject({status:'cancelled'});
      expect(await bound.cancelStep({stepId,leaseToken:randomUUID()})).toBeNull();
    });
  });

  async function prepareApprovedRun(fixture: PersonalFixture, itemCount=1): Promise<{
    receipt: Awaited<ReturnType<PostgresAgentRepository['enqueueUserMessage']>>;
    proposal: Awaited<ReturnType<PostgresAgentRepository['createProposal']>>;
    leaseToken: string;
  }> {
    const chat = await repository.resolveChat({ actorUserId: fixture.userId, organizationId: null, scope: { type: 'work', id: fixture.workId } });
    const receipt = await repository.enqueueUserMessage({ actorUserId: fixture.userId, organizationId: null, chatId: chat.id, clientRequestId: randomUUID(), text: 'prepare', attachmentIds: [] });
    const claim = await repository.claimNextRun({ workerId: randomUUID(), leaseDurationMs: 30_000 });
    const proposalInput = proposalFields(fixture.workId,itemCount);
    const proposal = await repository.createProposal({
      runId: receipt.run.id, leaseToken: claim!.leaseToken, ...proposalInput,
      digest: canonicalHash(toAgentProposalDigestPayload(proposalInput)),
    });
    await repository.decideProposal({ actorUserId: fixture.userId, organizationId: null, proposalId: proposal.id, decision: 'approve', expectedVersion: 1, proposalDigest: proposal.digest, idempotencyKey: randomUUID() }, async () => 'valid');
    const execution = await repository.claimNextRun({ workerId: randomUUID(), leaseDurationMs: 30_000 });
    if (execution?.run.id !== receipt.run.id) throw new Error('approved run was not reclaimed');
    return { receipt, proposal, leaseToken: execution.leaseToken };
  }

  function proposalItem(targetId: string, ordinal=0): Omit<AgentProposalItemRecord, 'proposalId'> {
    return {
      id: randomUUID(), ordinal, operation: 'update_story', targetType: 'work', targetId,
      baseRevision: 'revision', label: 'change', beforeSummary: 'before', afterSummary: 'after',
      amountCredits: 0, dependsOn: [], command: { title: 'after' },
    };
  }

  function proposalFields(targetId: string, itemCount=1): Omit<Parameters<PostgresAgentRepository['createProposal']>[0], 'runId' | 'leaseToken' | 'digest'> {
    return {
      version: 1, summary: 'summary', impact: '', outsideScope: false, amountCredits: 0,
      expiresAt: new Date(Date.now() + 60_000), items: Array.from({length:itemCount},(_,index)=>proposalItem(targetId,index)),
    };
  }

  async function seedPersonal(): Promise<PersonalFixture> {
    const userId = await seedUser();
    const workId = randomUUID();
    const chapterId = randomUUID();
    const episodeId = randomUUID();
    await database.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Agent work')", [workId, userId]);
    await database.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await database.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
    return { userId, workId, chapterId, episodeId };
  }

  async function seedOrganization(): Promise<{
    organizationId: string; ownerId: string; editorId: string; viewerId: string; workId: string;
  }> {
    const ownerId = await seedUser();
    const editorId = await seedUser();
    const viewerId = await seedUser();
    const organizationId = randomUUID();
    const workId = randomUUID();
    await database.query("INSERT INTO organizations(id,name,created_by_user_id,status) VALUES($1,'Agent org',$2,'active')", [organizationId, ownerId]);
    await database.query("INSERT INTO organization_members(organization_id,user_id,role,status) VALUES($1,$2,'owner','active'),($1,$3,'editor','active'),($1,$4,'viewer','active')", [organizationId, ownerId, editorId, viewerId]);
    await database.query("INSERT INTO works(id,user_id,organization_id,title) VALUES($1,$2,$3,'Organization work')", [workId, ownerId, organizationId]);
    return { organizationId, ownerId, editorId, viewerId, workId };
  }

  async function seedUser(): Promise<string> {
    const id = randomUUID();
    await database.query('INSERT INTO users(id,supabase_id,email) VALUES($1,$2,$3)', [id, id, `${id}@example.invalid`]);
    return id;
  }
});

interface PersonalFixture { userId: string; workId: string; chapterId: string; episodeId: string }

function testDatabase(pool: Pool): DatabaseClient & TransactionRunner {
  return {
    query: (text, values) => pool.query(text, values === undefined ? undefined : [...values]),
    transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({ query: (text, values) => client.query(text, values === undefined ? undefined : [...values]) });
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
