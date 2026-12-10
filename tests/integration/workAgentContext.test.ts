import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { AgentContextService } from '../../src/services/agent/AgentContextService.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';
import { AgentApplicationService } from '../../src/services/agent/AgentApplicationService.js';
import { AgentArtifactService } from '../../src/services/agent/AgentArtifactService.js';
import { PostgresAgentArtifactRepository } from '../../src/repositories/AgentArtifactRepository.js';
import { agentMessageReceiptSchema, agentMessagesResponseSchema } from '../../packages/api-contract/src/workAgent.js';
import { AgentProposalContextRepository } from '../../src/repositories/AgentProposalContextRepository.js';
import { createWorkChatAgentRuntime } from '../../src/infrastructure/agent/WorkChatAgentRuntime.js';
import { env } from '../../src/lib/env.js';
import { assessSavedPageGeneration } from '../../src/services/page/PageGenerationReadiness.js';

const pgDescribe = process.env.APP_ENV === 'test' && process.env.DATABASE_URL ? describe : describe.skip;
pgDescribe('制作エージェントの作品内文脈取得', () => {
  const schema = `agent_context_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool; let db: DatabaseClient & TransactionRunner;
  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema},public` });
    db = { query: <T extends QueryResultRow = QueryResultRow>(sql: string, params?: readonly unknown[]): Promise<QueryResult<T>> => pool.query<T>(sql, params ? [...params] : undefined),
      transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try { await client.query('BEGIN'); const value = await work({ query: <R extends QueryResultRow = QueryResultRow>(sql: string, params?: readonly unknown[]): Promise<QueryResult<R>> => client.query<R>(sql, params ? [...params] : undefined) }); await client.query('COMMIT'); return value; }
        catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      } };
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(db));
  }, 120000);
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); } });
  async function fixture(): Promise<{ actorUserId: string; organizationId: null; workId: string; chapter: string; episode: string; entity: string; page: string; chatId: string }> {
    const actorUserId = randomUUID(); const workId = randomUUID(); const chapter = randomUUID(); const episode = randomUUID(); const entity = randomUUID(); const page = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [actorUserId, `${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title,world_setting) VALUES($1,$2,'作品','正式設定')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order",title) VALUES($1,$2,1,$3)', [chapter, workId, '章']);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order",title,story_input_mode,story_full_draft) VALUES($1,$2,1,$3,$4,$5)', [episode, chapter, '話', 'full', '原稿'.repeat(20000)]);
    await pool.query("INSERT INTO entities(id,work_id,user_id,entity_type,name) VALUES($1,$2,$3,'character','主人公')", [entity, workId, actorUserId]);
    await pool.query('INSERT INTO pages(id,episode_id,page_number,generated_image) VALUES($1,$2,1,$3)', [page, episode, JSON.stringify({ s3_key: 'authorized/page.png', cdn_url: 'https://untrusted.invalid/cached' })]);
    const chat = await new PostgresAgentRepository(db).resolveChat({ actorUserId, organizationId: null, scope: { type: 'work', id: workId } });
    return { actorUserId, organizationId: null, workId, chapter, episode, entity, page, chatId: chat.id };
  }
  function reader(): AgentContextService {
    return new AgentContextService(db, { signedUrl: async (key) => `https://signed.invalid/${key}`, artifact: async () => { throw new Error('unexpected artifact'); } });
  }
  it('編集ツールの入力仕様はv2の認可済み作品だけで取得でき書込みしない', async () => {
    const f = await fixture(); const other = await fixture();
    const service = new AgentContextService(db, { signedUrl: async () => '', artifact: async () => { throw new Error('unused'); } }, 'canonical', () => true);
    const request = { tool: 'get_tool_schema' as const, target_id: null, query: 'autofill_episode_pages_from_story', cursor: null };
    const result = await service.read(f, request);
    expect(result).toMatchObject({ data: { source: 'tool_schema', operation: 'autofill_episode_pages_from_story', command_schema: { type: 'object' } }, images: [] });
    await expect(service.read({ ...f, workId: other.workId }, request)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(reader().read(f, request)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await pool.query('SELECT id FROM generation_jobs WHERE user_id=$1', [f.actorUserId])).rows).toHaveLength(0);
    expect((await pool.query('SELECT id FROM credit_ledger WHERE user_id=$1', [f.actorUserId])).rows).toHaveLength(0);
  });
  it('v2のジョブ検索は同じ作品だけを返し内部paramsや別作品のジョブを漏らさない', async () => {
    const f = await fixture(); const other = await fixture(); const ownJob = randomUUID(), otherJob = randomUUID();
    for (const [jobId, actor, pageId] of [[ownJob, f.actorUserId, f.page], [otherJob, f.actorUserId, other.page]]) {
      await pool.query("INSERT INTO generation_jobs(id,user_id,job_type,status,credit_cost,params) VALUES($1,$2,'page_generate','queued',0,$3::jsonb)",
        [jobId, actor, JSON.stringify({ page_id: pageId, private_provider_body: 'must-not-leak', s3_key: 'private.png' })]);
    }
    const v2 = new AgentContextService(db, { signedUrl: async () => '', artifact: async () => { throw new Error('unused'); } }, 'canonical', () => true);
    const listed = await v2.read(f, { tool: 'list_jobs', target_id: null, query: '', cursor: null });
    expect(listed.data).toMatchObject({ items: [{ id: ownJob, status: 'queued' }], next_cursor: null });
    expect(JSON.stringify(listed)).not.toContain('must-not-leak');
    expect(JSON.stringify(listed)).not.toContain(otherJob);
    await expect(v2.read(f, { tool: 'get_job', target_id: otherJob, query: '', cursor: null })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(reader().read(f, { tool: 'list_jobs', target_id: null, query: '', cursor: null })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
  it('生成前診断は既存blocker検査を使い別作品を拒否してジョブや課金を作らない', async () => {
    const f = await fixture(); const other = await fixture();
    const assess = vi.fn((scope: { actorUserId: string; organizationId: string | null }, pageId: string) => assessSavedPageGeneration(db, scope.actorUserId, pageId, scope.organizationId, true));
    const v2 = new AgentContextService(db, { signedUrl: async () => '', artifact: async () => { throw new Error('unused'); } }, 'canonical', () => true, { page: assess });
    const result = await v2.read(f, { tool: 'get_generation_readiness', target_id: f.page, query: '', cursor: null });
    expect(result.data).toMatchObject({ ready: false, blockers: expect.arrayContaining([expect.objectContaining({ code: 'FRAME_REQUIRED' })]) });
    await expect(v2.read(f, { tool: 'get_generation_readiness', target_id: other.page, query: '', cursor: null })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(assess).toHaveBeenCalledTimes(1);
    expect((await pool.query('SELECT id FROM generation_jobs WHERE user_id=$1', [f.actorUserId])).rows).toHaveLength(0);
    expect((await pool.query('SELECT id FROM credit_ledger WHERE user_id=$1', [f.actorUserId])).rows).toHaveLength(0);
  });
  function application(enabled = true): AgentApplicationService {
    return new AgentApplicationService({enabled,database:db,repository:new PostgresAgentRepository(db),
      artifacts:new AgentArtifactService(new PostgresAgentArtifactRepository(db),{signedUrl:async(key)=>`https://signed.invalid/${key}`,store:async()=>{throw new Error('not uploading');}}),
      proposals:{preflight:async()=> 'valid'},humanActions:{adopt:async()=>{throw new Error('not adopting');},previewUndo:async()=>{throw new Error('not undoing');},confirmUndo:async()=>{throw new Error('not undoing');}}});
  }
  it('実runtimeから相談を受け付けworkerを再開して履歴へ返し作品を変更しない', async () => {
    const f=await fixture(); const plan=vi.fn(async () => ({kind:'respond' as const,message:'対立から描く案と日常から描く案があります。',summary:'',impact:'',operations:[]}));
    const runtime=createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:true,GENERATION_ENABLED:true,PAGE_GENERATION_ENABLED:true,
      ENTITY_GENERATION_ENABLED:true,GENERATION_QUOTES_ENABLED:true,GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
      OPENAI_API_KEY:'local-test-no-provider-call',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,AWS_REGION:'ap-northeast-1',
      SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/old',WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent'},db,'canonical',{
      planner:{plan,review:async()=>{throw new Error('consultation must not generate');}},
      images:{signedUrl:async(key)=>`https://private.invalid/${key}`,store:async()=>{throw new Error('consultation must not upload');}},
    })!;
    const request={client_request_id:randomUUID(),text:'ストーリーの相談をしたい',attachment_ids:[]};
    const sent=await runtime.application.send(f,f.chatId,request);
    const claim=await runtime.repository.claimNextRun({workerId:'runtime-integration',leaseDurationMs:120000});
    expect(claim?.run.id).toBe(sent.run.id);
    await runtime.processor.process(claim!);
    const history=await runtime.application.messages(f,f.chatId,{limit:20,cursor:null});
    expect(history.runs[0]?.status).toBe('completed');
    expect(history.messages.map((message)=>message.text)).toEqual([request.text,'対立から描く案と日常から描く案があります。']);
    expect((await pool.query('SELECT world_setting FROM works WHERE id=$1',[f.workId])).rows[0].world_setting).toBe('正式設定');
    expect(plan).toHaveBeenCalledOnce();
  });
  it('話のコマ編集と作品共通キャラ変更の影響範囲を区別する', async () => {
    const f=await fixture(); const policy=new AgentProposalContextRepository(db);
    const chat=await new PostgresAgentRepository(db).resolveChat({...f,scope:{type:'episode',id:f.episode}});
    expect(await policy.isOutsideScope({scope:f,chat,command:{operation:'update_page',target_id:f.page,payload:{story_page_purpose:'緊張'}}})).toBe(false);
    expect(await policy.isOutsideScope({scope:f,chat,command:{operation:'update_entity',target_id:f.entity,payload:{name:'改名'}}})).toBe(true);
    expect(await policy.isOutsideScope({scope:f,chat,command:{operation:'update_story',target_id:f.workId,payload:{layer:'work',fields:{theme:'成長'}}}})).toBe(true);
    const other=await fixture();
    await expect(policy.isOutsideScope({scope:f,chat,command:{operation:'update_page',target_id:other.page,payload:{story_page_purpose:'混入'}}})).rejects.toMatchObject({code:'NOT_FOUND'});
    expect(await policy.read(db,{...f,chatId:other.chatId})).toBeNull();
  });
  it('参考画像と未生成の依存候補を既存のページ料金計算に数え別作品画像を拒否する', async () => {
    const f=await fixture(); const policy=new AgentProposalContextRepository(db); const panel=randomUUID();
    await pool.query("UPDATE pages SET layout_config='{\"type\":\"template\",\"template_id\":\"splash_1\"}' WHERE id=$1",[f.page]);
    await pool.query('INSERT INTO panels(id,page_id,"order",situation_text) VALUES($1,$2,1,$3)',[panel,f.page,'夕日の街']);
    await pool.query(`INSERT INTO panel_frames(page_id,panel_id,vertices,reading_order) VALUES($1,$2,'[{"x":0,"y":0},{"x":1,"y":0},{"x":1,"y":1},{"x":0,"y":1}]',1)`,[f.page,panel]);
    const ids=Array.from({length:4},()=>randomUUID());
    for(const id of ids) await pool.query(`INSERT INTO agent_image_artifacts(id,chat_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key)
      VALUES($1,$2,$3,$4,'reference','available','composition','image/png',10,$5)`,[id,f.chatId,f.actorUserId,f.workId,`saved/${f.actorUserId}/agent/${id}.png`]);
    const command={operation:'generate_page' as const,target_id:f.page,payload:{instructions:'構図を参照',source_artifact_ids:ids,render_style:'color' as const,source_candidate_items:[] as string[]}};
    expect(await policy.count({scope:f,command,baseRevision:'server-revision'})).toBe(4);
    const dependency=randomUUID();
    expect(await policy.count({scope:f,command:{...command,payload:{...command.payload,source_candidate_items:[dependency]}},baseRevision:'server-revision',
      dependencies:[{id:dependency,command:{operation:'generate_reference',target_id:f.entity,payload:{instructions:'赤い髪',source_artifact_ids:[]}}}]})).toBe(5);
    const other=await fixture();
    await expect(policy.count({scope:other,command:{...command,target_id:other.page},baseRevision:'server-revision'})).rejects.toMatchObject({code:'CONFLICT'});
  });
  it('チャットAPIの送信を永続化し再送は同じrunを返して内部leaseを公開しない', async () => {
    const f = await fixture(); const app = application();
    const request = {client_request_id:randomUUID(),text:'このコマについて相談',attachment_ids:[],context:{page_id:f.page}};
    const first = await app.send(f,f.chatId,request); const again = await app.send(f,f.chatId,request);
    expect(again.run.id).toBe(first.run.id); expect(agentMessageReceiptSchema.safeParse(first).success).toBe(true);
    const history = await app.messages(f,f.chatId,{limit:20,cursor:null});
    expect(history.messages).toHaveLength(1); expect(history.runs).toHaveLength(1);
    expect(agentMessagesResponseSchema.safeParse(history).success).toBe(true);
    expect(JSON.stringify(history)).not.toContain('processing_token');
  });
  it('明示対象が別作品の場合に新しいメッセージを保存せず拒否する', async () => {
    const f = await fixture(); const other = await fixture(); const app = application();
    await expect(app.send(f,f.chatId,{client_request_id:randomUUID(),text:'編集',attachment_ids:[],context:{page_id:other.page}})).rejects.toMatchObject({code:'NOT_FOUND'});
    expect((await app.messages(f,f.chatId,{limit:20,cursor:null})).messages).toHaveLength(0);
  });
  it('設定変更は提案用依頼として保存し承認まで設定値を変えない', async () => {
    const f = await fixture(); const app = application();
    const queued = await app.settings(f,f.chatId,{client_request_id:randomUUID(),max_self_regenerations:1});
    expect(queued.run.status).toBe('queued');
    const context = await new PostgresAgentRepository(db).findRequestContext({...f,runId:queued.run.id});
    expect(context?.chat.maxSelfRegenerations).toBe(2);
    expect(context?.request.context).toMatchObject({origin:'agent_settings_endpoint',max_self_regenerations:'1'});
    expect(application(false).capabilities().enabled).toBe(false);
    await expect(application(false).resolve(f,{type:'work',id:f.workId})).rejects.toMatchObject({code:'NOT_FOUND'});
  });
  it('別作品や別ユーザーのIDが渡された場合に正式データも画像も取得できない', async () => {
    const f = await fixture(); const other = await fixture(); const context = reader();
    await expect(context.read(f, { tool: 'get_entity', target_id: other.entity, query: '', cursor: null })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(context.read({ ...f, actorUserId: other.actorUserId }, { tool: 'get_page', target_id: f.page, query: '', cursor: null })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('全ページ取得の場合に続きのカーソルを返し末尾まで重複なく列挙する', async () => {
    const f = await fixture();
    await pool.query('INSERT INTO pages(episode_id,page_number) SELECT $1,i FROM generate_series(2,61) i', [f.episode]);
    const context = reader(); const ids: string[] = []; let cursor: string | null = null;
    do {
      const result = await context.read(f, { tool: 'list_pages', target_id: f.workId, query: '', cursor });
      const data = result.data as { items: Array<{ id: string }>; next_cursor: string | null };
      ids.push(...data.items.map((item) => item.id)); cursor = data.next_cursor;
    } while (cursor !== null);
    expect(ids).toHaveLength(61); expect(new Set(ids).size).toBe(61);
  });
  it('関連チャットの相談を取得した場合に未採用情報として表示し他作品を混ぜない', async () => {
    const f = await fixture(); const other = await fixture(); const repo = new PostgresAgentRepository(db);
    await repo.enqueueUserMessage({ ...f, clientRequestId: randomUUID(), text: '主人公を赤髪にする案、まだ未採用', attachmentIds: [] });
    await repo.enqueueUserMessage({ ...other, clientRequestId: randomUUID(), text: '主人公の別作品の秘密', attachmentIds: [] });
    const value = await reader().read(f, { tool: 'search_chats', target_id: null, query: '主人公', cursor: null });
    expect(value.data).toMatchObject({ source: 'unapproved_conversation', items: [{ text: '主人公を赤髪にする案、まだ未採用' }] });
    expect(JSON.stringify(value)).not.toContain('秘密');
  });
  it('正式画像を見る場合に認可した保存キーからURLを再発行し保存済みCDN URLを信用しない', async () => {
    const f = await fixture(); const signedUrl = vi.fn(async (key: string) => `https://signed.invalid/${key}`);
    const context = new AgentContextService(db, { signedUrl, artifact: async () => { throw new Error('unexpected'); } });
    const value = await context.read(f, { tool: 'view_image', target_id: f.page, query: 'page', cursor: null });
    expect(value.images).toEqual([{ id: f.page, url: 'https://signed.invalid/authorized/page.png', label: '正式なページ画像' }]);
    expect(signedUrl).toHaveBeenCalledWith('authorized/page.png');
  });
  it('長い原稿の場合に切り捨てを隠さず分割して全文を取得できる', async () => {
    const f = await fixture(); const context = reader(); let cursor: string | null = null; let text = ''; let count = 0;
    do {
      const result = await context.read(f, { tool: 'get_story', target_id: f.episode, query: 'episode', cursor });
      const data = result.data as { content_json: string; next_cursor: string | null };
      text += data.content_json; cursor = data.next_cursor; count += 1;
    } while (cursor !== null);
    expect(count).toBeGreaterThan(1); expect(JSON.parse(text)).toMatchObject({ storyFullDraft: '原稿'.repeat(20000) });
  });
  it('v2では編集対象のsceneとentity stateを読み旧contextの形を維持する', async () => {
    const f = await fixture(); const sceneId = randomUUID(); const stateId = randomUUID();
    await pool.query("UPDATE episodes SET story_full_draft='短い原稿' WHERE id=$1", [f.episode]);
    await pool.query('INSERT INTO scenes(id,episode_id,"order",location) VALUES($1,$2,1,$3)', [sceneId, f.episode, '学校']);
    await pool.query('INSERT INTO entity_states(id,entity_id,scene_id,hair_note) VALUES($1,$2,$3,$4)', [stateId, f.entity, sceneId, '赤い髪']);
    const images = { signedUrl: vi.fn(), artifact: vi.fn() };
    const next = new AgentContextService(db, images, 'canonical', () => true);
    const current = new AgentContextService(db, images);
    const episode = await next.read(f, { tool: 'get_story', target_id: f.episode, query: 'episode', cursor: null });
    expect(JSON.parse((episode.data as { content_json: string }).content_json)).toMatchObject({
      story: { storyFullDraft: '短い原稿' }, related: { scenes: [{ id: sceneId, location: '学校' }] },
    });
    const entity = await next.read(f, { tool: 'get_entity', target_id: f.entity, query: '', cursor: null });
    expect(JSON.parse((entity.data as { content_json: string }).content_json)).toMatchObject({ entity_states: [{ id: stateId, hair_note: '赤い髪' }] });
    const legacy = await current.read(f, { tool: 'get_story', target_id: f.episode, query: 'episode', cursor: null });
    expect(JSON.parse((legacy.data as { content_json: string }).content_json)).toMatchObject({ storyFullDraft: '短い原稿' });
    expect(JSON.parse((legacy.data as { content_json: string }).content_json)).not.toHaveProperty('related');
  });
});
