import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { AgentProposalContextRepository } from '../../src/repositories/AgentProposalContextRepository.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { AgentProposalService, parseStoredCommand, readApprovedGenerationTerms } from '../../src/services/agent/AgentProposalService.js';
import { AgentOperationService, type AgentGenerationExecutionPort } from '../../src/services/agent/AgentOperationService.js';
import { AGENT_SETTINGS_CONTEXT_ORIGIN, AgentRunProcessor } from '../../src/services/agent/AgentRunProcessor.js';
import type { AgentPlan, AgentPlannerPort } from '../../src/services/agent/AgentPlanner.js';
import type { AgentActorScope, AgentRunClaim } from '../../src/services/agent/AgentRepository.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;

pgDescribe('作品チャットagentの永続run実行', () => {
  const schema = `agent_execution_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool; let database: TestDatabase; let repository: PostgresAgentRepository;
  beforeAll(async () => {
    admin = new Pool({ connectionString: url }); await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 8 });
    database = new TestDatabase(pool); repository = new PostgresAgentRepository(database);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
  }, 120000);
  beforeEach(async () => { await pool.query('DELETE FROM agent_chats'); });
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); } });

  async function fixture(): Promise<Fixture> {
    const actorUserId = randomUUID(); const workId = randomUUID(); const chapterId = randomUUID();
    const episodeId = randomUUID(); const entityId = randomUUID(); const pageId = randomUUID(); const panelId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [actorUserId, `${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Agent execution')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
    await pool.query("INSERT INTO entities(id,work_id,user_id,entity_type,name,structured_fields,speech_profile) VALUES($1,$2,$3,'character','主人公',$4,$5)",
      [entityId, workId, actorUserId, JSON.stringify({ hair: { color: 'black', length: 'short' }, distinguishing_features: '眼鏡' }), JSON.stringify({ first_person: '僕', tone: '丁寧' })]);
    await pool.query("INSERT INTO pages(id,episode_id,page_number,generated_image,status) VALUES($1,$2,1,$3,'generated')",
      [pageId, episodeId, JSON.stringify({ s3_key: 'official/page.png', generation_mode: 'nanobanana' })]);
    await pool.query("INSERT INTO panels(id,page_id,\"order\",situation_text) VALUES($1,$2,1,'元の状況')", [panelId, pageId]);
    const scope: AgentActorScope = { actorUserId, organizationId: null };
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'work', id: workId } });
    return { ...scope, workId, chapterId, episodeId, entityId, pageId, panelId, chatId: chat.id };
  }

  async function enqueue(f: Fixture, text: string, context: Record<string, string> = {}): Promise<AgentRunClaim> {
    await repository.enqueueUserMessage({ ...f, chatId: f.chatId, clientRequestId: randomUUID(), text, attachmentIds: [], context });
    const claim = await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 });
    if (claim === null) throw new Error('run was not claimable');
    return claim;
  }

  function processor(plan: AgentPlan, generation: AgentGenerationExecutionPort = { execute: async () => { throw new Error('unexpected generation'); } }): { processor: AgentRunProcessor; planner: Mock<AgentPlannerPort['plan']>; proposals: AgentProposalService } {
    const plannerPlan = vi.fn<AgentPlannerPort['plan']>(async () => plan);
    const planner: AgentPlannerPort = { plan: plannerPlan, review: async () => ({ passed: true, issues: [], correction: '' }) };
    const mutation = new AgentMutationService();
    const proposalContext=new AgentProposalContextRepository(database);
    const proposals = new AgentProposalService(
      repository, database, mutation,
      { quote: async () => ({ amountCredits: 0, generationTerms:{imageModel:'gpt-image-2',amountCredits:0} }) },
      { isOutsideScope: async () => false,readGenerationBase:(input)=>proposalContext.readGenerationBase(input) },
      { read: async (client, input) => {
        const result = await client.query<{ settings_version: number; max_self_regenerations: number }>(
          'SELECT settings_version,max_self_regenerations FROM agent_chats WHERE id=$1::uuid', [input.chatId]);
        const row = result.rows[0];
        return row === undefined ? null : { settingsVersion: row.settings_version, maxSelfRegenerations: row.max_self_regenerations };
      } },
    );
    const operations = new AgentOperationService(repository, mutation, generation);
    return {
      planner: plannerPlan,
      proposals,
      processor: new AgentRunProcessor(repository, planner, { read: async () => ({ data: {}, images: [] }) }, proposals, operations, {
        recoverIfRequested: async (claim) => {
          const run = (await pool.query<{ status: string }>('SELECT status FROM agent_runs WHERE id=$1 AND processing_token=$2', [claim.run.id, claim.leaseToken])).rows[0];
          if (run?.status !== 'cancel_requested') return null;
          const steps = (await pool.query<{ id: string; status: string }>('SELECT id,status FROM agent_run_steps WHERE run_id=$1 ORDER BY ordinal', [claim.run.id])).rows;
          return {
            stepIds: steps.filter((step) => !['completed', 'failed', 'skipped', 'cancelled'].includes(step.status)).map((step) => step.id),
            completedSteps: steps.filter((step) => step.status === 'completed').length,
            totalSteps: steps.length,
          };
        },
      }),
    };
  }

  async function approve(f: Fixture, claim: AgentRunClaim, service: AgentProposalService): Promise<void> {
    const proposal = await repository.findLatestProposal({ ...f, runId: claim.run.id });
    if (proposal === null) throw new Error('proposal missing');
    await repository.decideProposal({ ...f, proposalId: proposal.id, decision: 'approve', expectedVersion: proposal.version,
      proposalDigest: proposal.digest, idempotencyKey: randomUUID() },
    (client, current) => service.preflight(client, f, current));
  }

  it('相談だけの場合に作品を書き換えず、再送でもassistant返答を重複させない', async () => {
    const f = await fixture(); const claim = await enqueue(f, '物語の方向性を相談したい');
    const future = await repository.enqueueUserMessage({ ...f, chatId: f.chatId, clientRequestId: randomUUID(),
      text: 'これは次の依頼', attachmentIds: [], context: {} });
    const harness = processor({ kind: 'respond', message: '対立を先に示す案があります。', summary: '', impact: '', operations: [] });
    await harness.processor.process(claim);
    const plannedContext = JSON.stringify(harness.planner.mock.calls[0]?.[0].context);
    expect(plannedContext).toContain('current_user_instruction');
    expect(plannedContext).not.toContain('これは次の依頼');
    expect((await pool.query('SELECT theme FROM works WHERE id=$1', [f.workId])).rows[0].theme).toBeNull();
    expect((await pool.query("SELECT count(*)::int AS count FROM agent_chat_messages WHERE run_id=$1 AND role='assistant'", [claim.run.id])).rows[0].count).toBe(1);
    await harness.processor.process(claim);
    expect(harness.planner).toHaveBeenCalledOnce();
    expect((await pool.query("SELECT count(*)::int AS count FROM agent_chat_messages WHERE run_id=$1 AND role='assistant'", [claim.run.id])).rows[0].count).toBe(1);
    await repository.requestCancellation({ ...f, runId: future.run.id, idempotencyKey: randomUUID() });
  });

  it.each(['approve', 'reject'] as const)('追加生成を%sした場合に元の生成を二重実行せず後続操作を扱う', async (decision) => {
    const f = await fixture(); const claim = await enqueue(f, 'ページを生成してメモを更新');
    const firstId = randomUUID();
    const command = { operation: 'generate_page' as const, target_id: f.pageId,
      payload: { instructions: '髪を赤く', source_artifact_ids: [], render_style: 'color' as const, source_candidate_items: [] } };
    const continuation: AgentPlan = { kind: 'propose', message: '追加費用の確認', summary: '修正して再生成', impact: '同じページ',
      operations: [{ id: randomUUID(), label: '再生成', dependsOn: [], command }] };
    const execute = vi.fn<AgentGenerationExecutionPort['execute']>()
      .mockResolvedValueOnce({ kind: 'additional_credit', plan: continuation })
      .mockResolvedValue({ kind: 'completed', afterRevision: 'candidate-revision', result: { artifact_id: randomUUID() } });
    const harness = processor({ kind: 'propose', message: '生成します', summary: 'ページ', impact: 'ページ内', operations: [
      { id: firstId, label: '初回生成', dependsOn: [], command },
      { id: randomUUID(), label: 'メモ更新', dependsOn: [firstId], command: { operation: 'update_story', target_id: f.episodeId,
        payload: { layer: 'episode', fields: { title: '更新済み' } } } },
    ] }, { execute });
    await harness.processor.process(claim); await approve(f, claim, harness.proposals);
    await harness.processor.process((await repository.claimNextRun({workerId:'execution-test',leaseDurationMs:120000}))!);
    expect(execute).toHaveBeenCalledTimes(1);
    const extra = (await repository.findLatestProposal({...f,runId:claim.run.id}))!;
    expect(extra.version).toBe(2);
    await repository.decideProposal({...f,proposalId:extra.id,decision,expectedVersion:extra.version,proposalDigest:extra.digest,idempotencyKey:randomUUID()},
      (client, proposal) => harness.proposals.preflight(client,f,proposal));
    await harness.processor.process((await repository.claimNextRun({workerId:'execution-test',leaseDurationMs:120000}))!);
    expect(execute).toHaveBeenCalledTimes(decision === 'approve' ? 2 : 1);
    const episode = (await pool.query('SELECT title FROM episodes WHERE id=$1',[f.episodeId])).rows[0];
    expect(episode.title).toBe(decision === 'approve' ? '更新済み' : null);
    expect((await repository.findRun({...f,runId:claim.run.id}))?.status).toBe('completed');
  });

  it('生成の作成元と参考候補の依存IDを保存済み提案IDへ束ねる', async () => {
    const f = await fixture(); const claim = await enqueue(f, '新しいキャラの参考画像とページを作る');
    const createId = randomUUID(); const referenceId = randomUUID(); const pageId = randomUUID();
    const plan: AgentPlan = { kind: 'propose', message: '生成案', summary: 'キャラとページ', impact: '作品共通', operations: [
      { id: createId, label: 'キャラ作成', dependsOn: [], command: { operation: 'create_entity', target_id: f.workId,
        payload: { entity_type: 'character', name: '新しいキャラ' } } },
      { id: referenceId, label: '参考画像', dependsOn: [createId], command: { operation: 'generate_reference', target_id: f.workId,
        payload: { instructions: '赤い髪', source_artifact_ids: [], created_by_item: createId } } },
      { id: pageId, label: 'ページ生成', dependsOn: [referenceId], command: { operation: 'generate_page', target_id: f.pageId,
        payload: { instructions: '新しい参考画像を使う', source_artifact_ids: [], render_style: 'color', source_candidate_items: [referenceId] } } },
    ] };
    await processor(plan).processor.process(claim);
    const proposal = await repository.findLatestProposal({ ...f, runId: claim.run.id });
    const reference = parseStoredCommand(proposal!.items[1]!.command);
    const page = parseStoredCommand(proposal!.items[2]!.command);
    expect(reference.operation === 'generate_reference' && reference.payload.created_by_item).toBe(proposal!.items[0]!.id);
    expect(page.operation === 'generate_page' && page.payload.source_candidate_items).toEqual([proposal!.items[1]!.id]);
    expect(proposal!.items[2]!.dependsOn).toContain(proposal!.items[1]!.id);
    expect(readApprovedGenerationTerms(proposal!.items[1]!.command)).toEqual({imageModel:'gpt-image-2',amountCredits:0});
    expect(readApprovedGenerationTerms(proposal!.items[2]!.command)).toEqual({imageModel:'gpt-image-2',amountCredits:0});
  });

  it('キャラPATCHを承認後に実行し、兄弟設定とundo journalを保持する', async () => {
    const f = await fixture(); const claim = await enqueue(f, '髪を赤く');
    const plan: AgentPlan = { kind: 'propose', message: '変更案です', summary: '髪色変更', impact: 'キャラ設定を更新', operations: [{
      id: 'hair', label: '主人公の髪を赤くする', dependsOn: [],
      command: { operation: 'update_entity', target_id: f.entityId, payload: { structured_fields: { hair: { color: 'red' } } } },
    }] };
    const harness = processor(plan); await harness.processor.process(claim);
    const mutation = new AgentMutationService();
    const proposalService = new AgentProposalService(repository, database, mutation, { quote: async () => ({ amountCredits: 0 }) },
      { isOutsideScope: async () => false }, { read: async () => ({ settingsVersion: 1, maxSelfRegenerations: 2 }) });
    await approve(f, claim, proposalService);
    const resumed = await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 });
    if (resumed === null) throw new Error('approved run not claimable');
    await harness.processor.process(resumed);
    expect((await pool.query('SELECT structured_fields FROM entities WHERE id=$1', [f.entityId])).rows[0].structured_fields)
      .toMatchObject({ hair: { color: 'red', length: 'short' }, distinguishing_features: '眼鏡' });
    expect(await repository.listChanges({ ...f, runId: claim.run.id })).toHaveLength(1);
    expect((await repository.findLatestProposal({ ...f, runId: claim.run.id }))?.status).toBe('executed');
  });

  it('承認後の手動編集を古いbase revisionで上書きしない', async () => {
    const f = await fixture(); const claim = await enqueue(f, '名前を変更');
    const harness = processor({ kind: 'propose', message: '変更案', summary: '改名', impact: '', operations: [{
      id: 'rename', label: '改名', dependsOn: [], command: { operation: 'update_entity', target_id: f.entityId, payload: { name: '新名' } },
    }] });
    await harness.processor.process(claim);
    const mutation = new AgentMutationService();
    const proposalService = new AgentProposalService(repository, database, mutation, { quote: async () => ({ amountCredits: 0 }) },
      { isOutsideScope: async () => false }, { read: async () => ({ settingsVersion: 1, maxSelfRegenerations: 2 }) });
    await approve(f, claim, proposalService);
    await pool.query("UPDATE entities SET name='手動名',updated_at=clock_timestamp() WHERE id=$1", [f.entityId]);
    const resumed = await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 });
    if (resumed === null) throw new Error('approved run not claimable');
    await harness.processor.process(resumed);
    expect((await pool.query('SELECT name FROM entities WHERE id=$1', [f.entityId])).rows[0].name).toBe('手動名');
    expect(await repository.listChanges({ ...f, runId: claim.run.id })).toHaveLength(0);
    expect(await repository.findRun({ ...f, runId: claim.run.id })).toMatchObject({ status: 'waiting_user', waitReason: 'approval' });
    const fresh = (await repository.findLatestProposal({ ...f, runId: claim.run.id }))!;
    expect(fresh.version).toBe(2);
    expect(fresh.status).toBe('pending');
    expect(fresh.items[0]!.beforeSummary).toContain('手動名');
    expect(harness.planner).toHaveBeenCalledTimes(2);
    await approve(f, claim, harness.proposals);
    await harness.processor.process((await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 }))!);
    expect((await pool.query('SELECT name FROM entities WHERE id=$1', [f.entityId])).rows[0].name).toBe('新名');
    expect(await repository.listChanges({ ...f, runId: claim.run.id })).toHaveLength(1);
  });

  it('承認前の競合は古い提案を実行せず最新内容の再提案をキューへ戻す', async () => {
    const f = await fixture(); const claim = await enqueue(f, '名前を変更');
    const harness = processor({ kind: 'propose', message: '変更案', summary: '改名', impact: '', operations: [{
      id: 'rename', label: '改名', dependsOn: [], command: { operation: 'update_entity', target_id: f.entityId, payload: { name: '新名' } },
    }] });
    await harness.processor.process(claim);
    await pool.query("UPDATE entities SET name='別チャットの編集',updated_at=clock_timestamp() WHERE id=$1", [f.entityId]);
    await approve(f, claim, harness.proposals);
    const resumed = await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 });
    expect(resumed?.run.id).toBe(claim.run.id);
    await harness.processor.process(resumed!);
    expect((await repository.findLatestProposal({ ...f, runId: claim.run.id }))?.version).toBe(2);
    expect(await repository.listChanges({ ...f, runId: claim.run.id })).toHaveLength(0);
    expect((await pool.query('SELECT name FROM entities WHERE id=$1', [f.entityId])).rows[0].name).toBe('別チャットの編集');
  });

  it('一部実行後に競合した場合に完了済み操作を再提案へ伝えて再実行しない', async () => {
    const f = await fixture(); const claim = await enqueue(f, '話の題名とキャラ名を変更');
    const remaining: AgentPlan = { kind: 'propose', message: '残りの改名案', summary: '改名', impact: '', operations: [{
      id: 'rename', label: '改名', dependsOn: [], command: { operation: 'update_entity', target_id: f.entityId, payload: { name: '新名' } },
    }] };
    const original: AgentPlan = { ...remaining, operations: [
      { id: 'story', label: '題名変更', dependsOn: [], command: { operation: 'update_story', target_id: f.episodeId,
        payload: { layer: 'episode', fields: { title: '完了した題名' } } } },
      { ...remaining.operations[0]!, dependsOn: ['story'] },
    ] };
    const harness = processor(original);
    harness.planner.mockResolvedValueOnce(original).mockResolvedValue(remaining);
    await harness.processor.process(claim); await approve(f, claim, harness.proposals);
    await pool.query("UPDATE entities SET name='手動名',updated_at=clock_timestamp() WHERE id=$1", [f.entityId]);
    await harness.processor.process((await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 }))!);
    expect(await repository.listChanges({ ...f, runId: claim.run.id })).toHaveLength(1);
    const context = JSON.stringify(harness.planner.mock.calls[1]![0].context);
    expect(context).toContain('prior_steps'); expect(context).toContain('completed'); expect(context).toContain('題名変更');
    await approve(f, claim, harness.proposals);
    await harness.processor.process((await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 }))!);
    expect(await repository.listChanges({ ...f, runId: claim.run.id })).toHaveLength(2);
    expect((await repository.findRun({ ...f, runId: claim.run.id }))?.status).toBe('completed');
  });

  it('却下した提案では作品を書き換えない', async () => {
    const f = await fixture(); const claim = await enqueue(f, 'コマを変えて');
    const harness = processor({ kind: 'propose', message: '変更案', summary: 'コマ変更', impact: '', operations: [{
      id: 'panel', label: '状況変更', dependsOn: [], command: { operation: 'update_panel', target_id: f.panelId, payload: { situation_text: '変更後' } },
    }] });
    await harness.processor.process(claim);
    const proposal = await repository.findLatestProposal({ ...f, runId: claim.run.id }); if (proposal === null) throw new Error('proposal missing');
    await repository.decideProposal({ ...f, proposalId: proposal.id, decision: 'reject', expectedVersion: proposal.version,
      proposalDigest: proposal.digest, idempotencyKey: randomUUID() }, async () => 'valid');
    const resumed = await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 }); if (resumed === null) throw new Error('rejected run not claimable');
    await harness.processor.process(resumed);
    expect((await pool.query('SELECT situation_text FROM panels WHERE id=$1', [f.panelId])).rows[0].situation_text).toBe('元の状況');
  });

  it('settings endpoint由来の変更はmodelを呼ばず独立versionで承認実行する', async () => {
    const f = await fixture(); const claim = await enqueue(f, '自動再生成上限を4回に変更', { origin: AGENT_SETTINGS_CONTEXT_ORIGIN, max_self_regenerations: '4' });
    const harness = processor({ kind: 'respond', message: '呼ばれない', summary: '', impact: '', operations: [] });
    await harness.processor.process(claim); expect(harness.planner).not.toHaveBeenCalled();
    const mutation = new AgentMutationService();
    const proposalService = new AgentProposalService(repository, database, mutation, { quote: async () => ({ amountCredits: 0 }) },
      { isOutsideScope: async () => false }, { read: async (client, input) => {
        const row = (await client.query<{ settings_version: number; max_self_regenerations: number }>('SELECT settings_version,max_self_regenerations FROM agent_chats WHERE id=$1', [input.chatId])).rows[0];
        return row ? { settingsVersion: row.settings_version, maxSelfRegenerations: row.max_self_regenerations } : null;
      } });
    await approve(f, claim, proposalService);
    const resumed = await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 }); if (resumed === null) throw new Error('settings run not claimable');
    await harness.processor.process(resumed);
    expect((await repository.findChat({ ...f, chatId: f.chatId }))).toMatchObject({ maxSelfRegenerations: 4, settingsVersion: 2 });
  });

  it('同じresourceの2stepへ依存を注入し、先行after revisionから続ける', async () => {
    const f = await fixture(); const claim = await enqueue(f, '髪色と口調を変更');
    const harness = processor({ kind: 'propose', message: '2件の変更案', summary: '設定変更', impact: '', operations: [
      { id: 'first', label: '髪色', dependsOn: [], command: { operation: 'update_entity', target_id: f.entityId, payload: { structured_fields: { hair: { color: 'red' } } } } },
      { id: 'second', label: '口調', dependsOn: [], command: { operation: 'update_entity', target_id: f.entityId, payload: { speech_profile: { tone: '元気' } } } },
    ] });
    await harness.processor.process(claim);
    const proposal = await repository.findLatestProposal({ ...f, runId: claim.run.id }); if (proposal === null) throw new Error('proposal missing');
    expect(proposal.items[1]?.dependsOn).toEqual([proposal.items[0]?.id]);
    const mutation = new AgentMutationService();
    const proposalService = new AgentProposalService(repository, database, mutation, { quote: async () => ({ amountCredits: 0 }) },
      { isOutsideScope: async () => false }, { read: async () => ({ settingsVersion: 1, maxSelfRegenerations: 2 }) });
    await approve(f, claim, proposalService);
    const resumed = await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 }); if (resumed === null) throw new Error('run not claimable');
    await harness.processor.process(resumed);
    const row = (await pool.query('SELECT structured_fields,speech_profile FROM entities WHERE id=$1', [f.entityId])).rows[0];
    expect(row.structured_fields.hair.color).toBe('red'); expect(row.speech_profile).toMatchObject({ first_person: '僕', tone: '元気' });
    expect(await repository.listChanges({ ...f, runId: claim.run.id })).toHaveLength(2);
  });

  it('コマ変更を承認実行しても正式ページ画像を置換しない', async () => {
    const f = await fixture(); const claim = await enqueue(f, 'コマの状況を夕景に変更');
    const harness = processor({ kind: 'propose', message: 'コマ変更案', summary: '状況文変更', impact: '', operations: [{
      id: 'panel', label: '夕景へ変更', dependsOn: [],
      command: { operation: 'update_panel', target_id: f.panelId, payload: { situation_text: '夕焼けの街を歩く' } },
    }] });
    await harness.processor.process(claim);
    const mutation = new AgentMutationService();
    const proposalService = new AgentProposalService(repository, database, mutation, { quote: async () => ({ amountCredits: 0 }) },
      { isOutsideScope: async () => false }, { read: async () => ({ settingsVersion: 1, maxSelfRegenerations: 2 }) });
    await approve(f, claim, proposalService);
    const resumed = await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 }); if (resumed === null) throw new Error('run not claimable');
    await harness.processor.process(resumed);
    expect((await pool.query('SELECT situation_text FROM panels WHERE id=$1', [f.panelId])).rows[0].situation_text).toBe('夕焼けの街を歩く');
    expect((await pool.query('SELECT generated_image FROM pages WHERE id=$1', [f.pageId])).rows[0].generated_image.s3_key).toBe('official/page.png');
  });

  it('実行中に取消要求されたrunは未実行mutationを適用しない', async () => {
    const f = await fixture(); const claim = await enqueue(f, '名前を変更');
    const harness = processor({ kind: 'propose', message: '改名案', summary: '改名', impact: '', operations: [{
      id: 'rename', label: '改名', dependsOn: [], command: { operation: 'update_entity', target_id: f.entityId, payload: { name: '取消対象' } },
    }] });
    await harness.processor.process(claim);
    const proposal = await repository.findLatestProposal({ ...f, runId: claim.run.id }); if (proposal === null) throw new Error('proposal missing');
    await repository.decideProposal({ ...f, proposalId: proposal.id, decision: 'approve', expectedVersion: proposal.version,
      proposalDigest: proposal.digest, idempotencyKey: randomUUID() }, async () => 'valid');
    const resumed = await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 }); if (resumed === null) throw new Error('run not claimable');
    await repository.requestCancellation({ ...f, runId: claim.run.id, idempotencyKey: randomUUID() });
    await harness.processor.process(resumed);
    expect((await pool.query('SELECT name FROM entities WHERE id=$1', [f.entityId])).rows[0].name).toBe('主人公');
    expect((await repository.findRun({ ...f, runId: claim.run.id }))?.status).toBe('cancelled');
  });
});

interface Fixture extends AgentActorScope {
  workId: string; chapterId: string; episodeId: string; entityId: string; pageId: string; panelId: string; chatId: string;
}
class TestDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}
  public query<T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<T>> { return this.pool.query<T>(text, values ? [...values] : undefined); }
  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> => client.query<R>(text, values ? [...values] : undefined) }); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
}
