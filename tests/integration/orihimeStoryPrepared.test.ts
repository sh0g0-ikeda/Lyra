import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { snapshotRevision } from '../../src/repositories/AgentWorkRepository.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { AgentProposalService, readCommandSnapshot } from '../../src/services/agent/AgentProposalService.js';
import { AgentOperationService } from '../../src/services/agent/AgentOperationService.js';
import { AgentCreativeToolService } from '../../src/services/agent/AgentCreativeToolService.js';
import { AgentStoryToolService } from '../../src/services/agent/AgentStoryToolService.js';
import type { AgentPlan } from '../../src/services/agent/AgentPlanner.js';
import type { AgentCommand, AgentWorkActionCommand } from '../../src/domain/agent/AgentCommand.js';
import { ResourceStaleError } from '../../src/domain/errors/index.js';
import type { Episode } from '../../src/domain/types/story.js';

const url = process.env.DATABASE_URL;
const suite = process.env.APP_ENV === 'test' && url && new URL(url).hostname === '127.0.0.1'
  && new URL(url).pathname === '/lyra_test' ? describe : describe.skip;

suite('Orihime Story prepared receipt', () => {
  const schema = `orihime_story_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool; let database: DatabaseClient & TransactionRunner;
  let repository: PostgresAgentRepository;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 6 });
    database = {
      query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> =>
        pool.query<R>(text, values ? [...values] : undefined),
      transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> =>
            client.query<R>(text, values ? [...values] : undefined) });
          await client.query('COMMIT'); return result;
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      },
    };
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    repository = new PostgresAgentRepository(database);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin !== undefined) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
  });

  it('receipt失敗後は保存済み改善結果を復元しproviderを二重呼出ししない', async () => {
    const actorUserId=randomUUID(),workId=randomUUID(),chapterId=randomUUID(),episodeId=randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)',[actorUserId,`${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Story improve')",[workId,actorUserId]); await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)',[chapterId,workId]); await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)',[episodeId,chapterId]);
    const scope={actorUserId,organizationId:null,workId}; const chat=await repository.resolveChat({...scope,scope:{type:'episode',id:episodeId}}); await repository.enqueueUserMessage({...scope,chatId:chat.id,clientRequestId:randomUUID(),text:'改善',attachmentIds:[],context:{origin:'orihime_v2'}}); const claim=await repository.claimNextRun({workerId:'improve',leaseDurationMs:120000}); if(claim===null)throw new Error('claim');
    const command:AgentWorkActionCommand={operation:'execute_work_action',target_id:episodeId,payload:{action:'improve_episode_draft',instruction:'改善',language:'ja',include_production_notes:false}}; const mutation=new AgentMutationService(); const proposal=await new AgentProposalService(repository,database,mutation,{quote:async()=>({amountCredits:0})},{isOutsideScope:async()=>false},{read:async()=>null}).create({scope,chat,claim,automatic:true,protocolVersion:2,plan:{kind:'propose',message:'改善',summary:'改善',impact:'read',operations:[{id:randomUUID(),label:'改善',dependsOn:[],command}]}});
    const revisions={read:async(s:typeof scope,c:AgentCommand,client?:DatabaseClient)=>snapshotRevision(await readCommandSnapshot(client??database,s,c,mutation)),readEpisodeVersion:async()=>1}; const improveEpisodeDraft=vi.fn(async()=>({draft:episode(episodeId,chapterId),compilerProvider:'openai' as const,compilerModel:'test',compilerPromptVersion:'v1',compilerError:null})); const story=new AgentStoryToolService({story:{collaborate:vi.fn(),improveEpisodeDraft},repository:{findEpisodeByIdAndUserId:vi.fn(async()=>episode(episodeId,chapterId))},revisions}); const actions=new AgentCreativeToolService({existingActions:story,revisions,characterAutofill:{} as never,pageSkeleton:{} as never,storyAutofill:{} as never,page:{} as never,jobs:{read:vi.fn()},admission:{persist:vi.fn()}}); const operation=new AgentOperationService(repository,mutation,{execute:vi.fn()},actions); const input={scope,chat,claim,proposal};
    await pool.query("ALTER TABLE agent_run_steps ADD CONSTRAINT test_improve_receipt_failure CHECK (status <> 'completed') NOT VALID"); try{await expect(operation.executeApproved(input)).rejects.toThrow();}finally{await pool.query('ALTER TABLE agent_run_steps DROP CONSTRAINT test_improve_receipt_failure');} await operation.executeApproved(input); expect(improveEpisodeDraft).toHaveBeenCalledTimes(1);
  });

  it('見積結果はreceipt失敗時にrollbackしprepared復元でproviderを二重呼出しせず保存する', async () => {
    const actorUserId = randomUUID(); const workId = randomUUID();
    const chapterId = randomUUID(); const episodeId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)',
      [actorUserId, `${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Story prepared')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query("INSERT INTO episodes(id,chapter_id,\"order\",title,purpose,introduction,middle,climax,ending_hook) VALUES($1,$2,1,'第1話','出会い','導入','中盤','山場','引き')", [episodeId, chapterId]);
    const scope = { actorUserId, organizationId: null, workId };
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: episodeId } });
    await repository.enqueueUserMessage({ ...scope, chatId: chat.id, clientRequestId: randomUUID(),
      text: 'ページ数を推定', attachmentIds: [], context: { origin: 'orihime_v2' } });
    const claim = await repository.claimNextRun({ workerId: 'story-prepared-test', leaseDurationMs: 120_000 });
    if (claim === null) throw new Error('run was not claimed');
    const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: episodeId,
      payload: { action: 'estimate_episode_pages', language: 'ja' } };
    const plan: AgentPlan = { kind: 'propose', message: 'ページ数を推定します', summary: 'ページ数推定', impact: '本文から推定した値を保存します',
      operations: [{ id: randomUUID(), label: 'ページ数を推定', dependsOn: [], command }] };
    const mutation = new AgentMutationService();
    const proposals = new AgentProposalService(repository, database, mutation,
      { quote: async () => ({ amountCredits: 0 }) }, { isOutsideScope: async () => false }, { read: async () => null });
    const proposal = await proposals.create({ scope, chat, claim, plan, automatic: true, protocolVersion: 2 });
    const revisions = {
      read: async (readScope: typeof scope, readCommand: AgentCommand, client?: DatabaseClient) =>
        snapshotRevision(await readCommandSnapshot(client ?? database, readScope, readCommand, mutation)),
      readEpisodeVersion: async () => 1,
    };
    const estimateEpisodePages = vi.fn(async () => ({ panel_count: 12, calculated_pages: 6, estimated_pages: 6, explicit_page_count: 7 }));
    const story = new AgentStoryToolService({
      story: { collaborate: vi.fn(), estimateEpisodePages, improveEpisodeDraft: vi.fn() },
      repository: { findEpisodeByIdAndUserId: vi.fn(async () => episode(episodeId, chapterId)) }, revisions,
      pageCountApply: { readRevision: async ({ scope: readScope, episodeId: readEpisodeId }) => snapshotRevision(await readCommandSnapshot(database, readScope, {
        operation: 'update_story', target_id: readEpisodeId, payload: { layer: 'episode', fields: { estimated_pages: 1 } },
      }, mutation)), apply: async (client, input) => {
        const receipt = await mutation.execute(client, input.scope, { operation: 'update_story', target_id: input.episodeId,
          payload: { layer: 'episode', fields: { estimated_pages: input.estimatedPages } } }, input.expectedRevision);
        return { afterRevision: receipt.afterRevision, result: receipt.result };
      } },
    });
    const actions = new AgentCreativeToolService({ existingActions: story, revisions,
      characterAutofill: {} as never, pageSkeleton: {} as never, storyAutofill: {} as never,
      page: {} as never, jobs: { read: vi.fn() }, admission: { persist: vi.fn() } });
    const operation = new AgentOperationService(repository, mutation, { execute: vi.fn() }, actions);
    const input = { scope, chat, claim, proposal };

    await pool.query("ALTER TABLE agent_run_steps ADD CONSTRAINT test_story_receipt_failure CHECK (status <> 'completed') NOT VALID");
    try { await expect(operation.executeApproved(input)).rejects.toThrow(); }
    finally { await pool.query('ALTER TABLE agent_run_steps DROP CONSTRAINT test_story_receipt_failure'); }
    expect(estimateEpisodePages).toHaveBeenCalledTimes(1);
    expect((await pool.query<{ estimated_pages: number }>('SELECT estimated_pages FROM episodes WHERE id=$1', [episodeId])).rows[0]?.estimated_pages).toBe(16);
    expect((await repository.listSteps({ ...scope, runId: claim.run.id }))[0]?.result).toMatchObject({ preparation: 'ready' });
    await operation.executeApproved(input);
    expect(estimateEpisodePages).toHaveBeenCalledTimes(1);
    expect((await repository.listSteps({ ...scope, runId: claim.run.id }))[0]?.status).toBe('completed');
    expect((await pool.query<{ estimated_pages: number }>('SELECT estimated_pages FROM episodes WHERE id=$1', [episodeId])).rows[0]?.estimated_pages).toBe(7);
  });

  it('見積provider中に原稿が更新された場合はページ数を保存せずResourceStaleErrorになる', async () => {
    const actorUserId = randomUUID(); const workId = randomUUID();
    const chapterId = randomUUID(); const episodeId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)',
      [actorUserId, `${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Story estimate race')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query("INSERT INTO episodes(id,chapter_id,\"order\",title,purpose,introduction,middle,climax,ending_hook,estimated_pages) VALUES($1,$2,1,'第1話','出会い','導入','中盤','山場','引き',16)", [episodeId, chapterId]);
    const scope = { actorUserId, organizationId: null, workId };
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: episodeId } });
    await repository.enqueueUserMessage({ ...scope, chatId: chat.id, clientRequestId: randomUUID(),
      text: 'ページ数を推定', attachmentIds: [], context: { origin: 'orihime_v2' } });
    const claim = await repository.claimNextRun({ workerId: 'story-estimate-race-test', leaseDurationMs: 120_000 });
    if (claim === null) throw new Error('run was not claimed');
    const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: episodeId,
      payload: { action: 'estimate_episode_pages', language: 'ja' } };
    const plan: AgentPlan = { kind: 'propose', message: 'ページ数を推定します', summary: 'ページ数推定', impact: '本文から推定した値を保存します',
      operations: [{ id: randomUUID(), label: 'ページ数を推定', dependsOn: [], command }] };
    const mutation = new AgentMutationService();
    const proposal = await new AgentProposalService(repository, database, mutation,
      { quote: async () => ({ amountCredits: 0 }) }, { isOutsideScope: async () => false }, { read: async () => null })
      .create({ scope, chat, claim, plan, automatic: true, protocolVersion: 2 });
    const revisions = {
      read: async (readScope: typeof scope, readCommand: AgentCommand, client?: DatabaseClient) =>
        snapshotRevision(await readCommandSnapshot(client ?? database, readScope, readCommand, mutation)),
      readEpisodeVersion: async () => 1,
    };
    const estimateEpisodePages = vi.fn(async () => {
      const changed = await pool.query('UPDATE episodes SET introduction=$2, version=version+1 WHERE id=$1',
        [episodeId, 'provider実行中の原稿更新']);
      expect(changed.rowCount).toBe(1);
      return { panel_count: 12, calculated_pages: 6, estimated_pages: 6, explicit_page_count: 7 };
    });
    const applyPageCount = vi.fn(async (client: DatabaseClient, input: { scope: typeof scope; episodeId: string; estimatedPages: number; expectedRevision: string }) => {
      const receipt = await mutation.execute(client, input.scope, { operation: 'update_story', target_id: input.episodeId,
        payload: { layer: 'episode', fields: { estimated_pages: input.estimatedPages } } }, input.expectedRevision);
      return { afterRevision: receipt.afterRevision, result: receipt.result };
    });
    const story = new AgentStoryToolService({
      story: { collaborate: vi.fn(), estimateEpisodePages, improveEpisodeDraft: vi.fn() },
      repository: { findEpisodeByIdAndUserId: vi.fn(async () => episode(episodeId, chapterId)) }, revisions,
      pageCountApply: { readRevision: async ({ scope: readScope, episodeId: readEpisodeId }) => snapshotRevision(await readCommandSnapshot(database, readScope, {
        operation: 'update_story', target_id: readEpisodeId, payload: { layer: 'episode', fields: { estimated_pages: 1 } },
      }, mutation)), apply: applyPageCount },
    });
    const actions = new AgentCreativeToolService({ existingActions: story, revisions,
      characterAutofill: {} as never, pageSkeleton: {} as never, storyAutofill: {} as never,
      page: {} as never, jobs: { read: vi.fn() }, admission: { persist: vi.fn() } });
    const operation = new AgentOperationService(repository, mutation, { execute: vi.fn() }, actions);

    await expect(operation.executeApproved({ scope, chat, claim, proposal })).rejects.toBeInstanceOf(ResourceStaleError);
    expect(estimateEpisodePages).toHaveBeenCalledTimes(1);
    expect(applyPageCount).not.toHaveBeenCalled();
    expect((await pool.query<{ estimated_pages: number; introduction: string; version: number }>(
      'SELECT estimated_pages,introduction,version FROM episodes WHERE id=$1', [episodeId])).rows[0]).toMatchObject({
      estimated_pages: 16, introduction: 'provider実行中の原稿更新', version: 2,
    });
  });
});

function episode(id: string, chapterId: string): Episode {
  return { id, chapterId, order: 1, title: '第1話', purpose: '出会い', storyInputMode: 'structured', storyFullDraft: null,
    introduction: '導入', middle: '中盤', climax: '山場', endingHook: '引き', estimatedPages: 8,
    entitiesInvolved: [], pageSkeletonGenerated: false, version: 1, editHistory: [], status: 'draft',
    createdAt: new Date(), updatedAt: new Date() };
}
