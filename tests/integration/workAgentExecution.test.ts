import { AgentCreativeToolService } from '../../src/services/agent/AgentCreativeToolService.js';
import { PostgresPageRepository } from '../../src/repositories/PageRepository.js';
import { PostgresPanelRepository } from '../../src/repositories/PanelRepository.js';
import { PostgresPanelEntityAssignmentRepository } from '../../src/repositories/PanelEntityAssignmentRepository.js';
import { PostgresCharacterAutofillRepository } from '../../src/repositories/CharacterAutofillRepository.js';
import { PostgresStoryRepository } from '../../src/repositories/StoryRepository.js';
import { CharacterAutofillService } from '../../src/services/story/CharacterAutofillService.js';
import type { StoryAiClientPort } from '../../src/services/story/StoryAiClientPort.js';
import { PageService } from '../../src/services/page/PageService.js';
import { PanelEntityAssignmentService } from '../../src/services/page/PanelEntityAssignmentService.js';
import type { AgentAutofillCommand } from '../../src/domain/agent/AgentCommand.js';
import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { AgentProposalContextRepository } from '../../src/repositories/AgentProposalContextRepository.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { AgentProposalService, parseStoredCommand, readApprovedGenerationTerms } from '../../src/services/agent/AgentProposalService.js';
import { AgentOperationService, type AgentGenerationExecutionPort, type AgentActionExecutionPort } from '../../src/services/agent/AgentOperationService.js';
import { AGENT_SETTINGS_CONTEXT_ORIGIN, AgentRunProcessor } from '../../src/services/agent/AgentRunProcessor.js';
import type { AgentPlan, AgentPlannerPort } from '../../src/services/agent/AgentPlanner.js';
import type { AgentActorScope, AgentRunClaim } from '../../src/services/agent/AgentRepository.js';
import { AgentReferenceToolService } from '../../src/services/agent/AgentReferenceToolService.js';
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

  function processor(plan: AgentPlan, generation: AgentGenerationExecutionPort = { execute: async () => { throw new Error('unexpected generation'); } }, dynamic = false, actions?: AgentActionExecutionPort): { processor: AgentRunProcessor; planner: Mock<AgentPlannerPort['plan']>; proposals: AgentProposalService } {
    const plannerPlan = vi.fn<AgentPlannerPort['plan']>(async () => plan);
    const planner: AgentPlannerPort = { plan: plannerPlan, ...(dynamic ? { next: plannerPlan } : {}), review: async () => ({ passed: true, issues: [], correction: '' }) };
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
    const operations = new AgentOperationService(repository, mutation, generation, actions);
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

  it('v2では複数の重要操作を一つの承認に束ねず旧版の複数操作提案は維持する', async () => {
    const f = await fixture(); const claim = await enqueue(f, '2ページ生成', { origin: 'orihime_v2' });
    const chat = await repository.resolveChat({ ...f, scope: { type: 'work', id: f.workId } });
    const plan: AgentPlan = { kind: 'propose', message: '生成', summary: '生成', impact: '2枚', operations: [1, 2].map(() => ({
      id: randomUUID(), label: '画像生成', dependsOn: [], command: { operation: 'generate_page', target_id: f.pageId,
        payload: { instructions: '静かな風景', source_artifact_ids: [], source_candidate_items: [], render_style: 'color' } },
    })) };
    const service = processor(plan).proposals;
    await expect(service.create({ scope: f, chat, claim, plan, protocolVersion: 2, automatic: true })).rejects.toThrow('one operation');
    expect(await repository.listProposals({ ...f, runId: claim.run.id })).toHaveLength(0);
    expect((await service.create({ scope: f, chat, claim, plan, protocolVersion: 1 })).items).toHaveLength(2);
    await expect(service.create({ scope: f, chat, claim, protocolVersion: 2, plan: { ...plan, operations: [{
      id: randomUUID(), label: '自動採用一括生成', dependsOn: [], command: { operation: 'execute_work_action', target_id: f.workId,
        payload: { action: 'accept_generation_batch', batch_id: randomUUID() } },
    }] } })).rejects.toThrow('individually');
  });

  it('生成receiptの必須確認をplannerに委ねずボタン待ちにし再取得で重複作成しない', async () => {
    const f = await fixture(); const claim = await enqueue(f, '状態画像を確認', { origin: 'orihime_v2' });
    const artifactId = randomUUID(); const linkedJobId = randomUUID();
    const plan: AgentPlan = { kind: 'propose', message: '画像', summary: '画像表示', impact: '確認', operations: [{
      id: randomUUID(), label: '画像表示', dependsOn: [], command: { operation: 'execute_work_action', target_id: f.pageId, payload: { action: 'show_page_image' } },
    }] };
    const referenceProducer = new AgentReferenceToolService({
      references: { deleteReference: vi.fn(), getReferenceSet: vi.fn(async () => ({
        images: [{ refId: 'ref-1' }, { refId: 'ref-2' }, { refId: 'ref-3' }],
      } as never)), readAdoptionTargetRevision: vi.fn(async () => 'entity:1'), prepareReferences: vi.fn(), commitPreparedReferences: vi.fn() },
      stateReferences: {} as never,
      jobs: { getJob: vi.fn(async () => ({ id: linkedJobId, userId: f.actorUserId, organizationId: null,
        jobType: 'entity_import_analysis' as const, status: 'completed' as const, generationMode: null, creditCost: 2,
        params: {}, result: { suggestedFields: { 'hair.color': 'dark auburn streaks' }, promptSupplement: 'Dark auburn streaks' },
        sqsMessageId: null, openaiRequestId: null, errorMessage: null, retryCount: 0, createdAt: new Date(),
        startedAt: new Date(), completedAt: new Date(), expiresAt: null, cancelRequestedAt: null,
        cancelRequestedBy: null, cancelledAt: null, commitStartedAt: null })) },
      artifacts: { get: vi.fn(async () => ({ revision: 2 })) } as never,
      messages: { appendAttachment: vi.fn() }, admission: { persist: vi.fn() }, imports: { start: vi.fn() },
      appearances: { read: vi.fn(), apply: vi.fn() },
      revisions: { read: vi.fn(async () => 'entity:1'), readEpisodeVersion: vi.fn() },
    });
    const actions: AgentActionExecutionPort = { execute: async (context) => referenceProducer.execute({ ...context,
      command: { operation: 'execute_work_action', target_id: f.entityId,
        payload: { action: 'analyze_reference_attachment', artifact_id: artifactId } },
      jobs: [{ stepId: context.step.id, jobId: linkedJobId, status: 'completed', attemptNumber: 0, purpose: 'initial' }],
    }) };
    const harness = processor(plan, undefined, true, actions);
    harness.planner.mockResolvedValue({ kind: 'respond', message: '完了', summary: '', impact: '', operations: [] }).mockResolvedValueOnce(plan);
    await harness.processor.process(claim);
    const proposals = await repository.listProposals({ ...f, runId: claim.run.id });
    expect(proposals).toHaveLength(2);
    expect(proposals[1]?.status).toBe('pending');
    expect(proposals[1]?.impact).toContain('現在の一覧で3枚目以降の1枚を外し');
    expect(harness.planner).toHaveBeenCalledTimes(1);
    const sourceStep = (await repository.listSteps({ ...f, runId: claim.run.id }))[0]!;
    expect(sourceStep.status).toBe('completed');
    expect(proposals[1]?.items[0]?.command).toMatchObject({ required_followup_step_id: sourceStep.id });
    expect((await pool.query('SELECT status,wait_reason FROM agent_runs WHERE id=$1', [claim.run.id])).rows[0]).toMatchObject({ status: 'waiting_user', wait_reason: 'approval' });
    // A worker crash after receipt commit but before proposal persistence must recover.
    await pool.query('DELETE FROM agent_proposals WHERE id=$1', [proposals[1]!.id]);
    await pool.query("UPDATE agent_runs SET status='queued',wait_reason=NULL,processing_token=NULL,lease_expires_at=NULL WHERE id=$1", [claim.run.id]);
    const retry = await repository.claimNextRun({ workerId: 'followup-retry', leaseDurationMs: 120_000 });
    await harness.processor.process(retry!);
    const restored = await repository.listProposals({ ...f, runId: claim.run.id });
    expect(restored).toHaveLength(2);
    expect(restored[1]?.status).toBe('pending');
    expect(harness.planner).toHaveBeenCalledTimes(1);
  });

  async function atomicAutofillHarness(kind: 'page' | 'character', duringPrepare: (f: Fixture) => Promise<void> = async () => {}) {
    const f = await fixture();
    await pool.query('UPDATE panels SET situation_text=NULL WHERE id=$1', [f.panelId]);
    await pool.query('INSERT INTO panel_frames(page_id,panel_id,vertices,reading_order) VALUES($1,$2,$3::jsonb,1)',
      [f.pageId, f.panelId, JSON.stringify([{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}])]);
    await pool.query("UPDATE pages SET dialogue_mode='mixed',page_dialogue_toggle=true WHERE id=$1", [f.pageId]);
    const claim = await enqueue(f, '自動入力');
    const chat = await repository.resolveChat({ ...f, scope: { type: 'work', id: f.workId } });
    const command: AgentAutofillCommand = kind === 'page'
      ? { operation: 'autofill_page_from_scenes', target_id: f.pageId, payload: { language: 'ja' } }
      : { operation: 'autofill_episode_characters', target_id: f.episodeId, payload: { include_appearance_review: false } };
    const plan: AgentPlan = { kind: 'propose', message: '自動入力', summary: '自動入力を保存', impact: '対象だけ更新', operations: [{ id: randomUUID(), label: '自動入力', dependsOn: [], command }] };
    const proposal = await processor(plan).proposals.create({ scope: f, chat, claim, plan, automatic: true, protocolVersion: 2 });
    const provider = vi.fn(async () => { await duringPrepare(f); });
    const page = new PageService(new PostgresPageRepository(database), new PostgresPanelRepository(database),
      new PanelEntityAssignmentService(new PostgresPanelEntityAssignmentRepository(database)), {
        compileSuggestions: async () => { await provider(); return { compilerProvider: 'openai', compilerModel: 'test', compilerPromptVersion: 'test',
          suggestion: { page: { dialogueMode: 'balloon_only', pageDialogueToggle: false }, panels: [{ order: 1, situationText: 'AIの自動入力', entities: [{ entityId: f.entityId, role: 'primary', expression: 'calm', customExpression: null, action: 'standing_firm', customAction: null, position: 'center', facingDirection: 'front', effectNote: null, stateId: null }] }] } }; },
      });
    const characterAutofill = new CharacterAutofillService(new PostgresStoryRepository(database, database), {} as StoryAiClientPort,
      new PostgresCharacterAutofillRepository(database), async () => { await provider(); return { candidates: [{ name: '追加の人物', entityType: 'character',
        freeDescription: null, structuredFields: {}, changes: [] }], unresolved: [] }; });
    const tools = new AgentCreativeToolService({ page, characterAutofill,
      revisions: { read: async (_scope, _command, client) => {
        const result = await (client ?? database).query('SELECT situation_text FROM panels WHERE id=$1', [f.panelId]);
        return JSON.stringify(result.rows);
      }, readEpisodeVersion: async () => 1 },
      pageSkeleton: { enqueueEpisodePageSkeleton: vi.fn() },
      storyAutofill: { enqueueEpisodeStoryAutofill: vi.fn(), retryEpisodeStoryAutofill: vi.fn() },
      jobs: { read: vi.fn() }, admission: { persist: vi.fn() }, existingActions: { supports: () => false, execute: vi.fn() },
      characterSetup: { verify: vi.fn(async () => 1) },
    });
    const operation = new AgentOperationService(repository, new AgentMutationService(), { execute: vi.fn() }, tools);
    return { f, provider, operation, input: { scope: f, chat, claim, proposal } };
  }

  it.each(['page', 'character'] as const)('%s自動入力とreceiptが同じTXで確定し再実行時にproviderを呼ばない', async (kind) => {
    const h = await atomicAutofillHarness(kind);
    const result = await h.operation.executeApproved(h.input);
    expect(result.kind).toBe('completed');
    expect((await repository.listSteps({ ...h.f, runId: h.input.claim.run.id }))[0]?.status).toBe('completed');
    await h.operation.executeApproved(h.input);
    expect(h.provider).toHaveBeenCalledTimes(1);
    if (kind === 'page') {
      const panel = (await pool.query('SELECT situation_text,entities FROM panels WHERE id=$1', [h.f.panelId])).rows[0];
      expect(panel.situation_text).toContain('AIの自動入力');
      expect(panel.entities).toHaveLength(1);
      expect((await pool.query('SELECT dialogue_mode,page_dialogue_toggle FROM pages WHERE id=$1', [h.f.pageId])).rows[0]).toEqual({dialogue_mode:'balloon_only',page_dialogue_toggle:false});
    }
    else expect((await pool.query('SELECT id FROM entities WHERE work_id=$1', [h.f.workId])).rows).toHaveLength(2);
  });

  it.each(['page', 'character'] as const)('%sのreceipt保存失敗では内容もrollbackしpreparedを再利用する', async (kind) => {
    const h = await atomicAutofillHarness(kind);
    await pool.query(`ALTER TABLE agent_run_steps ADD CONSTRAINT test_receipt_failure CHECK (status <> 'completed') NOT VALID`);
    try {
      await expect(h.operation.executeApproved(h.input)).rejects.toThrow();
      expect((await pool.query('SELECT situation_text FROM panels WHERE id=$1', [h.f.panelId])).rows[0].situation_text).toBeNull();
      expect((await pool.query('SELECT id FROM entities WHERE work_id=$1', [h.f.workId])).rows).toHaveLength(1);
      expect((await pool.query('SELECT entities FROM panels WHERE id=$1', [h.f.panelId])).rows[0].entities).toEqual([]);
      expect((await pool.query('SELECT dialogue_mode,page_dialogue_toggle FROM pages WHERE id=$1', [h.f.pageId])).rows[0]).toEqual({dialogue_mode:'mixed',page_dialogue_toggle:true});
      expect((await repository.listSteps({ ...h.f, runId: h.input.claim.run.id }))[0]?.result).toMatchObject({ preparation: 'ready' });
    } finally { await pool.query('ALTER TABLE agent_run_steps DROP CONSTRAINT test_receipt_failure'); }
    // executeApproved restores the durable payload instead of executing the provider again.
    await h.operation.executeApproved(h.input);
    expect(h.provider).toHaveBeenCalledTimes(1);
    expect((await repository.listSteps({ ...h.f, runId: h.input.claim.run.id }))[0]?.status).toBe('completed');
  });

  it('prepare中の結果不明な停止を再実行してもproviderを二重dispatchしない', async () => {
    const h = await atomicAutofillHarness('page', async () => { throw new Error('provider connection lost'); });
    await expect(h.operation.executeApproved(h.input)).rejects.toThrow('provider connection lost');
    await expect(h.operation.executeApproved(h.input)).rejects.toThrow('reconciliation is required');
    expect(h.provider).toHaveBeenCalledTimes(1);
    expect((await repository.listSteps({ ...h.f, runId: h.input.claim.run.id }))[0]?.result).toMatchObject({ preparation: 'dispatching' });
  });

  it('同じleaseで並行実行してもprepareを二重dispatchしない', async () => {
    let signalStarted!: () => void; let finishProvider!: () => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const finish = new Promise<void>((resolve) => { finishProvider = resolve; });
    const h = await atomicAutofillHarness('page', async () => { signalStarted(); await finish; });
    const first = h.operation.executeApproved(h.input);
    await started;
    try { await expect(h.operation.executeApproved(h.input)).rejects.toThrow('reconciliation is required'); }
    finally { finishProvider(); }
    await first;
    expect(h.provider).toHaveBeenCalledTimes(1);
  });

  it.each(['panel', 'frame', 'entity'] as const)('準備中に%sが変化した場合に一切保存せず競合になる', async (target) => {
    const h = await atomicAutofillHarness('page', async (f) => {
      if (target === 'panel') await pool.query(`UPDATE panels SET situation_text='手入力' WHERE id=$1`, [f.panelId]);
      if (target === 'frame') await pool.query(`UPDATE panel_frames SET vertices='[{"x":0,"y":0},{"x":0.5,"y":0},{"x":0.5,"y":1},{"x":0,"y":1}]' WHERE page_id=$1`, [f.pageId]);
      if (target === 'entity') await pool.query(`UPDATE entities SET name='別の名前' WHERE id=$1`, [f.entityId]);
    });
    await expect(h.operation.executeApproved(h.input)).rejects.toMatchObject({ code: 'RESOURCE_STALE' });
    expect((await repository.listSteps({ ...h.f, runId: h.input.claim.run.id }))[0]?.status).toBe('running');
    await expect(h.operation.executeApproved(h.input)).rejects.toMatchObject({ code: 'RESOURCE_STALE' });
    expect(h.provider).toHaveBeenCalledTimes(1);
  });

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

  it('承認済み操作を1件ずつ実行し、永続結果を次のモデル判断へ戻す', async () => {
    const f = await fixture(); const claim = await enqueue(f, '話の題名とキャラ名を変更');
    const firstId = randomUUID(); const secondId = randomUUID();
    const original: AgentPlan = { kind: 'propose', message: '二つの変更', summary: '題名と改名', impact: '現在の話', operations: [
      { id: firstId, label: '話の題名', dependsOn: [], command: { operation: 'update_story', target_id: f.episodeId,
        payload: { layer: 'episode', fields: { title: '完了した題名' } } } },
      { id: secondId, label: '主人公の改名', dependsOn: [firstId], command: { operation: 'update_entity', target_id: f.entityId,
        payload: { name: '完了した名前' } } },
    ] };
    const harness = processor(original, undefined, true);
    await harness.processor.process(claim); await approve(f, claim, harness.proposals);
    const stored = (await repository.findLatestProposal({ ...f, runId: claim.run.id }))!;
    harness.planner
      .mockResolvedValueOnce({ kind: 'continue', message: '', summary: '', impact: '', operations: [], continueOperationId: stored.items[1]!.id })
      .mockResolvedValueOnce({ kind: 'respond', message: '二つの変更が完了しました。', summary: '', impact: '', operations: [] });
    await harness.processor.process((await repository.claimNextRun({ workerId: 'execution-test', leaseDurationMs: 120_000 }))!);
    expect((await pool.query('SELECT title FROM episodes WHERE id=$1', [f.episodeId])).rows[0].title).toBe('完了した題名');
    expect((await pool.query('SELECT name FROM entities WHERE id=$1', [f.entityId])).rows[0].name).toBe('完了した名前');
    expect(harness.planner).toHaveBeenCalledTimes(3);
    const continuationInput = harness.planner.mock.calls[1]![0];
    expect(continuationInput.approvedOperations).toEqual([{ id: stored.items[1]!.id, label: '主人公の改名' }]);
    expect(JSON.stringify(continuationInput.context)).toContain('execution_history');
    expect(JSON.stringify(continuationInput.context)).toContain('話の題名');
    expect((await repository.findRun({ ...f, runId: claim.run.id }))?.status).toBe('completed');
    expect((await repository.findLatestProposal({ ...f, runId: claim.run.id }))?.status).toBe('executed');
  });

  it('v2の通常編集は確認フォームなしで保存し、重要操作だけを確認待ちにする', async () => {
    const f = await fixture();
    const ordinary = await enqueue(f, '題名を変えて', { origin: 'orihime_v2' });
    const ordinaryPlan: AgentPlan = { kind: 'propose', message: '題名を変更します', summary: '題名変更', impact: '現在の話', operations: [{
      id: randomUUID(), label: '題名変更', dependsOn: [], command: { operation: 'update_story', target_id: f.episodeId,
        payload: { layer: 'episode', fields: { title: '自動保存済み' } } },
    }] };
    const ordinaryHarness = processor(ordinaryPlan, undefined, true);
    ordinaryHarness.planner.mockResolvedValueOnce(ordinaryPlan)
      .mockResolvedValueOnce({ kind: 'respond', message: '変更しました。', summary: '', impact: '', operations: [] });
    await ordinaryHarness.processor.process(ordinary);
    expect((await pool.query('SELECT title FROM episodes WHERE id=$1', [f.episodeId])).rows[0].title).toBe('自動保存済み');
    expect(await repository.findRun({ ...f, runId: ordinary.run.id })).toMatchObject({ status: 'completed' });

    const important = await enqueue(f, 'ページを物語から全面更新', { origin: 'orihime_v2' });
    const importantHarness = processor({ kind: 'propose', message: '全面更新を確認してください', summary: '全ページ更新', impact: '現在の話', operations: [{
      id: randomUUID(), label: '全ページ更新', dependsOn: [], command: { operation: 'autofill_episode_pages_from_story',
        target_id: f.episodeId, payload: { language: 'ja' } },
    }] });
    await importantHarness.processor.process(important);
    expect(await repository.findRun({ ...f, runId: important.run.id })).toMatchObject({ status: 'waiting_user', waitReason: 'approval' });
  });

  it('保存済みの全文脚本には再開時に一度だけ既存ページ数推定を実行してから応答する', async () => {
    const f = await fixture(); const claim = await enqueue(f, '脚本を入力してページ数を見積もって', { origin: 'orihime_v2' });
    const manuscript = 'タイトル：雨上がりの約束\n登場人物：紬（黒髪の高校生）\n○駅前（夕方）\n  雨上がりの道を紬が歩く。\n紬「明日もここで待っている」';
    const fullScriptPlan: AgentPlan = { kind: 'propose', message: '脚本案を確認してください', summary: '全文脚本を入力', impact: '保存後に実測のページ数を反映します', operations: [{
      id: randomUUID(), label: '全文脚本を入力', dependsOn: [], command: { operation: 'update_story', target_id: f.episodeId,
        payload: { layer: 'episode', fields: { story_input_mode: 'full', story_full_draft: manuscript } } },
    }] };
    const estimateAction = vi.fn<AgentActionExecutionPort['execute']>(async (context) => {
      expect(context.command).toEqual({ operation: 'execute_work_action', target_id: f.episodeId,
        payload: { action: 'estimate_episode_pages', language: 'ja' } });
      const saved = await pool.query<{ story_full_draft: string | null }>(
        'SELECT story_full_draft FROM episodes WHERE id=$1', [f.episodeId]);
      expect(saved.rows[0]?.story_full_draft).toBe(manuscript);
      return { kind: 'completed', afterRevision: 'episode:estimated', result: { workflow: 'estimate_episode_pages', estimated_pages: 4 } };
    });
    const harness = processor(fullScriptPlan, undefined, true, { execute: estimateAction });
    harness.planner.mockResolvedValueOnce(fullScriptPlan)
      .mockResolvedValue({ kind: 'respond', message: '保存済み本文からページ数を推定しました。', summary: '', impact: '', operations: [] });

    await harness.processor.process(claim);
    expect(estimateAction).not.toHaveBeenCalled();
    await approve(f, claim, harness.proposals);
    const approved = await repository.findLatestProposal({ ...f, runId: claim.run.id });
    const chat = await repository.findChat({ ...f, chatId: f.chatId });
    const writeClaim = await repository.claimNextRun({ workerId: 'full-manuscript-write-test', leaseDurationMs: 120_000 });
    if (approved === null || chat === null || writeClaim === null) throw new Error('approved full manuscript run was unavailable');
    await new AgentOperationService(repository, new AgentMutationService(), { execute: async () => { throw new Error('unexpected generation'); } })
      .executeApproved({ scope: f, chat, claim: writeClaim, proposal: approved });
    expect((await pool.query<{ story_full_draft: string | null }>('SELECT story_full_draft FROM episodes WHERE id=$1', [f.episodeId]))
      .rows[0]?.story_full_draft).toBe(manuscript);
    expect(estimateAction).not.toHaveBeenCalled();

    await harness.processor.process(writeClaim);
    const proposals = await repository.listProposals({ ...f, runId: claim.run.id });
    const estimateProposals = proposals.filter((proposal) => proposal.items.some((item) => {
      const command = parseStoredCommand(item.command);
      return command.operation === 'execute_work_action' && command.payload.action === 'estimate_episode_pages';
    }));
    expect(estimateProposals).toHaveLength(1);
    expect(estimateProposals[0]?.items[0]?.command).toMatchObject({ required_followup_step_id: expect.any(String) });
    expect(estimateAction).toHaveBeenCalledTimes(1);
    expect(harness.planner).toHaveBeenCalledTimes(2);
    expect(harness.planner.mock.results[1]?.value).resolves.toMatchObject({ kind: 'respond' });
    expect(await repository.findRun({ ...f, runId: claim.run.id })).toMatchObject({ status: 'completed' });

    await harness.processor.process(writeClaim);
    expect(estimateAction).toHaveBeenCalledTimes(1);
    expect((await repository.listProposals({ ...f, runId: claim.run.id })).filter((proposal) => proposal.items.some((item) => {
      const command = parseStoredCommand(item.command);
      return command.operation === 'execute_work_action' && command.payload.action === 'estimate_episode_pages';
    }))).toHaveLength(1);
  });

  it('v2会話から再生成上限を2より大きく変更する提案を拒否する', async () => {
    const f = await fixture(); const claim = await enqueue(f, '再生成を5回にして', { origin: 'orihime_v2' });
    const harness = processor({ kind: 'propose', message: '設定変更', summary: '再生成上限', impact: '現在の会話', operations: [{
      id: randomUUID(), label: '上限5', dependsOn: [], command: { operation: 'update_settings', target_id: f.chatId,
        payload: { max_self_regenerations: 5 } },
    }] });
    await expect(harness.processor.process(claim)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('v2の残高不足は完了済み状態を保持してチャージ待ちから同じrunを再開する', async () => {
    const f = await fixture();
    const claim = await enqueue(f, '相談を続ける', { origin: 'orihime_v2' });
    const harness = processor({ kind: 'respond', message: '再開できました。', summary: '', impact: '', operations: [] });
    harness.planner.mockRejectedValueOnce(Object.assign(new Error('budget exhausted'), {
      code: 'ORIHIME_BUDGET_INSUFFICIENT',
    }));
    await harness.processor.process(claim);
    expect(await repository.findRun({ ...f, runId: claim.run.id })).toMatchObject({
      status: 'waiting_user', waitReason: 'additional_credit',
      partialInfo: { orihime_budget_wait: true, orihime_budget_error: 'insufficient' },
    });
    await expect(repository.listOrihimeBudgetWaits({ ...f, limit: 10 })).resolves.toEqual([claim.run.id]);
    await expect(repository.resumeOrihimeBudgetWaits({ ...f, runIds: [claim.run.id] })).resolves.toEqual([claim.run.id]);
    const resumed = await repository.claimNextRun({ workerId: 'budget-resume-test', leaseDurationMs: 120_000 });
    await harness.processor.process(resumed!);
    expect(await repository.findRun({ ...f, runId: claim.run.id })).toMatchObject({ status: 'completed' });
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
