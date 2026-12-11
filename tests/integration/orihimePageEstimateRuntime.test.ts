import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { parseEnv } from '../../src/lib/env.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { createOrihimeToolRuntime } from '../../src/infrastructure/agent/OrihimeToolRuntime.js';
import { OpenAIClient } from '../../src/infrastructure/openai/OpenAIClient.js';
import { OrihimeExecutionContext } from '../../src/infrastructure/agent/OrihimeExecutionContext.js';
import { OrihimeBudgetService } from '../../src/services/agent/OrihimeBudgetService.js';
import { PostgresOrihimeBudgetRepository } from '../../src/repositories/OrihimeBudgetRepository.js';
import { PostgresOrihimeStepProviderResultRepository } from '../../src/repositories/OrihimeStepProviderResultRepository.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { AgentProposalService } from '../../src/services/agent/AgentProposalService.js';
import { AgentOperationService } from '../../src/services/agent/AgentOperationService.js';
import type { AgentWorkActionCommand } from '../../src/domain/agent/AgentCommand.js';

const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;
// Regression design: use the real production tool composition, authorization,
// proposal/step transaction and real StoryCollaborationService. Only the provider
// is substituted; a hand-built story handler would miss composition errors.
pgDescribe('Orihime page estimator runtime', () => {
  const profile='canonical' as const;
  const schema = `orihime_estimate_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool; let database: TestDatabase;
  beforeAll(async () => {
    admin = new Pool({connectionString:url}); await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({connectionString:url, options:`-c search_path=${schema},public`, max:8});
    database = new TestDatabase(pool);
    await withPostgresTestMigrationLock(admin,()=>runPendingMigrations(database));
  },120000);
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {await pool?.end(); if(admin){await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}});
  it.each([false,true])('本番配線の推定結果を保存しreceipt失敗後もproviderを二重実行しない 再開=%s', async (retryReceipt) => {
    const actorUserId=randomUUID(),workId=randomUUID(),chapterId=randomUUID(),episodeId=randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)',[actorUserId,`${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Estimate runtime')",[workId,actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)',[chapterId,workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order",story_input_mode,story_full_draft,estimated_pages) VALUES($1,$2,1,$3,$4,4)',[episodeId,chapterId,'full','タイトル：運動会\n登場人物\n・愛：黒髪、赤い体操服。\n○校庭（昼）\n愛がスタートラインに立つ。\n愛「最後まで走るよ」']);
    const scope={actorUserId,organizationId:null,workId};
    const repository=new PostgresAgentRepository(database);
    const chat=await repository.resolveChat({...scope,scope:{type:'episode',id:episodeId}});
    await repository.enqueueUserMessage({...scope,chatId:chat.id,clientRequestId:randomUUID(),text:'話の長さから推定',attachmentIds:[],context:{origin:'orihime_v2'}});
    const claim=await repository.claimNextRun({workerId:'page-estimate-runtime',leaseDurationMs:120000});
    if(claim===null)throw new Error('test claim missing');
    const now=new Date();
    const pricing={fxMicroJpyPerUsd:150000000n,surchargeBasisPoints:0,version:'test',verifiedAt:new Date(now.getTime()-60000),validUntil:new Date(now.getTime()+3600000)};
    const budget=new OrihimeBudgetService(new PostgresOrihimeBudgetRepository(database),{verifiedRevenueFloorMicroJpyPerCredit:10000000n,marginBasisPoints:1500,initialPromoCredits:50,pricingVersion:'test',verifiedAt:pricing.verifiedAt,validUntil:pricing.validUntil});
    await budget.ensure(scope);await budget.updateAutoCharge(scope,false,randomUUID());
    const fetchFn=vi.fn<typeof fetch>(async(url,init)=>{
      if(String(url).endsWith('/input_tokens'))return new Response(JSON.stringify({input_tokens:100}));
      const request=JSON.parse(String(init?.body)) as {input:Array<{role:string;content:Array<{text:string}>}>};
      const input=JSON.parse(request.input.find(row=>row.role==='user')!.content[0]!.text) as {blocks:Array<{block_id:string}>};
      return new Response(JSON.stringify({status:'completed',model:'gpt-6-luna',output_text:JSON.stringify({blocks:input.blocks.map(block=>({block_id:block.block_id,panel_count:12}))}),usage:{input_tokens:100,output_tokens:20,input_tokens_details:{cached_tokens:0,cache_write_tokens:0}}}),{headers:{'Content-Type':'application/json'}});
    });
    const runtime=createOrihimeToolRuntime({environment:parseEnv({}),database,profile,repository,
      client:new OpenAIClient({apiKey:'local-test-key',baseUrl:'https://api.openai.com/v1',timeoutMs:1000,fetchFn}),
      imageLoader:{loadByS3Key:vi.fn()},artifacts:{get:vi.fn(),upload:vi.fn(),saveTrustedImage:vi.fn(),prepareUploadedReference:vi.fn(),commitUploadedReference:vi.fn()},
      messages:{appendAttachment:vi.fn()},generationQueue:{enqueueJob:vi.fn()},
      entityImageStorage:{storeImportedImage:vi.fn(),storeGeneratedCandidate:vi.fn(),finalizeReferenceImage:vi.fn(),finalizeStateReferenceImage:vi.fn()},
      finalPageImageStorage:{finalizePageImage:vi.fn(),storeFinalPageImage:vi.fn()},pageBalloonComposer:{compose:vi.fn()}});
    const mutation=new AgentMutationService(undefined,profile);
    const proposals=new AgentProposalService(repository,database,mutation,runtime.pricing,{isOutsideScope:async()=>false},{read:async()=>null});
    const command:AgentWorkActionCommand={operation:'execute_work_action',target_id:episodeId,payload:{action:'estimate_episode_pages',language:'ja'}};
    const proposal=await proposals.create({scope,chat,claim,protocolVersion:2,automatic:true,plan:{kind:'propose',message:'推定するコト！',summary:'推定',impact:'ページ数の設定',operations:[{id:randomUUID(),label:'話の長さから推定',dependsOn:[],command}]}});
    const operations=new AgentOperationService(repository,mutation,{execute:async()=>{throw new Error('unexpected image generation');}},runtime.actions);
    const execution=new OrihimeExecutionContext(budget,pricing,new PostgresOrihimeStepProviderResultRepository(database));
    const context={...scope,chatId:chat.id,runId:claim.run.id,stepId:proposal.items[0]!.id,phase:'tool_execution' as const,protocolVersion:2 as const,metered:true,trustedOrigin:'orihime_v2' as const};
    if(retryReceipt){
      await pool.query("ALTER TABLE agent_run_steps ADD CONSTRAINT test_estimate_receipt_retry CHECK (status <> 'completed') NOT VALID");
      try{await expect(execution.run(context,()=>operations.executeApproved({scope,chat,claim,proposal}))).rejects.toMatchObject({code:'23514'});}
      finally{await pool.query('ALTER TABLE agent_run_steps DROP CONSTRAINT test_estimate_receipt_retry');}
      expect((await pool.query<{estimated_pages:number}>('SELECT estimated_pages FROM episodes WHERE id=$1',[episodeId])).rows[0]?.estimated_pages).toBe(4);
    }
    await expect(execution.run(context,()=>operations.executeApproved({scope,chat,claim,proposal}))).resolves.toMatchObject({kind:'completed'});
    expect(fetchFn.mock.calls.filter(call=>!String(call[0]).endsWith('/input_tokens'))).toHaveLength(1);
    expect((await pool.query('SELECT status FROM orihime_budget_reservations WHERE run_id=$1',[claim.run.id])).rows).toEqual([{status:'settled'}]);
    expect((await pool.query('SELECT count(*)::int AS count FROM orihime_step_provider_results WHERE step_id=$1',[proposal.items[0]!.id])).rows[0]?.count).toBe(1);
    expect((await pool.query<{estimated_pages:number}>('SELECT estimated_pages FROM episodes WHERE id=$1',[episodeId])).rows[0]?.estimated_pages).toBe(3);
  },30000);
});
class TestDatabase implements DatabaseClient,TransactionRunner {
  public constructor(private readonly pool:Pool){}
  public query<T extends QueryResultRow=QueryResultRow>(text:string,values?:readonly unknown[]):Promise<QueryResult<T>>{return this.pool.query<T>(text,values?[...values]:undefined);}
  public async transaction<T>(work:(client:DatabaseClient)=>Promise<T>):Promise<T>{const client=await this.pool.connect();try{await client.query('BEGIN');const result=await work({query:<R extends QueryResultRow=QueryResultRow>(text:string,values?:readonly unknown[]):Promise<QueryResult<R>>=>client.query<R>(text,values?[...values]:undefined)});await client.query('COMMIT');return result;}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}}
}
