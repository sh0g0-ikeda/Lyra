import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { parseEnv } from '../../src/lib/env.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { createOrihimeToolRuntime } from '../../src/infrastructure/agent/OrihimeToolRuntime.js';
import { OpenAIClient } from '../../src/infrastructure/openai/OpenAIClient.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { AgentProposalService } from '../../src/services/agent/AgentProposalService.js';
import { AgentOperationService } from '../../src/services/agent/AgentOperationService.js';
import type { AgentAutofillCommand } from '../../src/domain/agent/AgentCommand.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;

pgDescribe('Orihime production tool composition', () => {
  const schema = `orihime_tools_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool; let database: TestDatabase; let repository: PostgresAgentRepository;
  beforeAll(async () => {
    admin = new Pool({ connectionString: url }); await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 8 });
    database = new TestDatabase(pool); repository = new PostgresAgentRepository(database);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
  }, 120000);
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); } });

  it.each(['generate_episode_page_skeleton', 'autofill_episode_pages_from_story'] as const)(
    '%sは送信前に同一DBへlinkを保存しqueue停止後も同じjobを回復する', async (operation) => {
      const actorUserId = randomUUID(); const workId = randomUUID(); const chapterId = randomUUID(); const episodeId = randomUUID();
      await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [actorUserId, `${actorUserId}@example.invalid`]);
      await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Runtime integration')", [workId, actorUserId]);
      await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
      await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
      const scope = {actorUserId,organizationId:null,workId};
      const chat = await repository.resolveChat({...scope,scope:{type:'work',id:workId}});
      await repository.enqueueUserMessage({...scope,chatId:chat.id,clientRequestId:randomUUID(),text:'自動入力',attachmentIds:[],context:{origin:'orihime_v2'}});
      const initialClaim = await repository.claimNextRun({workerId:'runtime-test',leaseDurationMs:120000});
      if (initialClaim === null) throw new Error('claim missing');
      let acceptQueue = false;
      const enqueueJob = vi.fn(async ({jobId}: {jobId:string}) => {
        const linked = await pool.query(`SELECT steps.status AS step_status,runs.status AS run_status
          FROM agent_step_generation_jobs links JOIN agent_run_steps steps ON steps.id=links.step_id
          JOIN agent_runs runs ON runs.id=steps.run_id WHERE links.job_id=$1`, [jobId]);
        expect(linked.rows).toEqual([{step_status:'waiting_job',run_status:'waiting_job'}]);
        if (!acceptQueue) throw new Error('local simulated queue failure');
        return {messageId:'accepted-message'};
      });
      const runtime = createOrihimeToolRuntime({environment:parseEnv({}),database,profile:'canonical',repository,
        client:new OpenAIClient({apiKey:'local-test-key',baseUrl:'https://api.openai.com/v1',timeoutMs:1000}),
        imageLoader:{loadByS3Key:vi.fn()},artifacts:{get:vi.fn(),upload:vi.fn(),saveTrustedImage:vi.fn(),prepareUploadedReference:vi.fn(),commitUploadedReference:vi.fn()},messages:{appendAttachment:vi.fn()},generationQueue:{enqueueJob},
        entityImageStorage:{storeImportedImage:vi.fn(),storeGeneratedCandidate:vi.fn(),finalizeReferenceImage:vi.fn(),finalizeStateReferenceImage:vi.fn()},
        finalPageImageStorage:{finalizePageImage:vi.fn(),storeFinalPageImage:vi.fn()},pageBalloonComposer:{compose:vi.fn()}});
      const mutation = new AgentMutationService();
      const proposals = new AgentProposalService(repository,database,mutation,runtime.pricing,
        {isOutsideScope:async()=>false},{read:async()=>({settingsVersion:1,maxSelfRegenerations:2})});
      const command: AgentAutofillCommand = operation==='generate_episode_page_skeleton'
        ? {operation,target_id:episodeId,payload:{overwrite_existing:false,preserve_generated_images:true,apply_production_notes:false,language:'ja'}}
        : {operation,target_id:episodeId,payload:{language:'ja'}};
      const proposal = await proposals.create({scope,chat,claim:initialClaim,protocolVersion:2,
        plan:{kind:'propose',message:'自動入力',summary:'ページを準備',impact:'ページ更新',operations:[{id:randomUUID(),label:'自動入力',dependsOn:[],command}]}});
      const approved = await repository.decideProposal({...scope,proposalId:proposal.id,decision:'approve',expectedVersion:proposal.version,
        proposalDigest:proposal.digest,idempotencyKey:randomUUID()},(client,current)=>proposals.preflight(client,scope,current));
      const claim = await repository.claimNextRun({workerId:'runtime-test',leaseDurationMs:120000});
      if (claim === null) throw new Error('approved claim missing');
      const operations = new AgentOperationService(repository,mutation,{execute:async()=>{throw new Error('unexpected image generation');}},runtime.actions);
      const execution = await operations.executeApproved({scope,chat,claim,proposal:approved.proposal});
      expect(execution.kind).toBe('waiting_job');
      const steps = await repository.listSteps({...scope,runId:claim.run.id}); const step = steps[0];
      expect(step?.status).toBe('waiting_job');
      const job = (await pool.query('SELECT id,status,sqs_message_id FROM generation_jobs WHERE id=$1', [step!.id])).rows[0];
      expect(job).toEqual({id:step!.id,status:'queued',sqs_message_id:null});
      acceptQueue = true;
      await expect(runtime.creativeDispatcher.recoverMissing(10)).resolves.toBe(1);
      expect(enqueueJob).toHaveBeenCalledTimes(2);
      expect((await pool.query('SELECT sqs_message_id FROM generation_jobs WHERE id=$1',[step!.id])).rows[0]?.sqs_message_id).toBe('accepted-message');
      await expect(runtime.creativeDispatcher.recoverMissing(10)).resolves.toBe(0);
      await pool.query("UPDATE generation_jobs SET status='completed',result=$2::jsonb,completed_at=NOW() WHERE id=$1",[step!.id,
        JSON.stringify({pagesCreated:2,secret_provider_payload:'must not appear',s3_key:'private/internal'})]);
      const observed = await runtime.actions.execute({scope,chat,claim,proposal:approved.proposal,step:step!,item:approved.proposal.items[0]!,
        command,expectedRevision:'unused',jobs:await repository.listStepJobs({...scope,runId:claim.run.id})});
      expect(observed).toMatchObject({kind:'completed',result:{job_id:step!.id,status:'completed',pagesCreated:2}});
      expect(JSON.stringify(observed)).not.toContain('secret_provider_payload');expect(JSON.stringify(observed)).not.toContain('s3_key');
    }, 30000);

  it('外見解析の自由記述をcanonical EntityServiceで値を変えず同一TX保存する', async () => {
    const actorUserId=randomUUID();const workId=randomUUID();const chapterId=randomUUID();const episodeId=randomUUID();const entityId=randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)',[actorUserId,`${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Appearance runtime')",[workId,actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)',[chapterId,workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)',[episodeId,chapterId]);
    await pool.query("INSERT INTO entities(id,work_id,user_id,entity_type,name,structured_fields,speech_profile) VALUES($1,$2,$3,'character','主人公',$4,$5)",
      [entityId,workId,actorUserId,JSON.stringify({hair:{color:'black',length:'short'}}),JSON.stringify({})]);
    const scope={actorUserId,organizationId:null,workId};
    const chat=await repository.resolveChat({...scope,scope:{type:'work',id:workId}});
    await repository.enqueueUserMessage({...scope,chatId:chat.id,clientRequestId:randomUUID(),text:'髪色候補を反映',attachmentIds:[],context:{origin:'orihime_v2'}});
    const initialClaim=await repository.claimNextRun({workerId:'appearance-runtime-test',leaseDurationMs:120000});
    if(initialClaim===null)throw new Error('claim missing');
    const runtime=createOrihimeToolRuntime({environment:parseEnv({ENTITY_STATE_REFERENCE_GENERATION_ENABLED:'true'}),database,profile:'canonical',repository,
      client:new OpenAIClient({apiKey:'local-test-key',baseUrl:'https://api.openai.com/v1',timeoutMs:1000}),
      imageLoader:{loadByS3Key:vi.fn()},artifacts:{get:vi.fn(),upload:vi.fn(),saveTrustedImage:vi.fn(),prepareUploadedReference:vi.fn(),commitUploadedReference:vi.fn()},
      messages:{appendAttachment:vi.fn()},generationQueue:{enqueueJob:vi.fn()},
      entityImageStorage:{storeImportedImage:vi.fn(),storeGeneratedCandidate:vi.fn(),finalizeReferenceImage:vi.fn(),finalizeStateReferenceImage:vi.fn()},
      finalPageImageStorage:{finalizePageImage:vi.fn(),storeFinalPageImage:vi.fn()},pageBalloonComposer:{compose:vi.fn()}});
    const mutation=new AgentMutationService();
    const proposals=new AgentProposalService(repository,database,mutation,runtime.pricing,
      {isOutsideScope:async()=>false},{read:async()=>({settingsVersion:1,maxSelfRegenerations:2})});
    const command={operation:'execute_work_action' as const,target_id:entityId,
      payload:{action:'apply_entity_appearance_review' as const,field:'hair.color',value:'dark auburn streaks'}};
    const proposal=await proposals.create({scope,chat,claim:initialClaim,protocolVersion:2,
      plan:{kind:'propose',message:'候補を反映',summary:'髪色更新',impact:'髪色を解析結果へ更新',operations:[{
        id:randomUUID(),label:'髪色を反映',dependsOn:[],command,
      }]}});
    const approved=await repository.decideProposal({...scope,proposalId:proposal.id,decision:'approve',expectedVersion:proposal.version,
      proposalDigest:proposal.digest,idempotencyKey:randomUUID()},(client,current)=>proposals.preflight(client,scope,current));
    const claim=await repository.claimNextRun({workerId:'appearance-runtime-test',leaseDurationMs:120000});
    if(claim===null)throw new Error('approved claim missing');
    const operations=new AgentOperationService(repository,mutation,{execute:async()=>{throw new Error('unexpected generation');}},runtime.actions);
    await expect(operations.executeApproved({scope,chat,claim,proposal:approved.proposal})).resolves.toMatchObject({kind:'completed'});
    expect((await pool.query<{structured_fields:{hair:{color:string;length:string}}}>('SELECT structured_fields FROM entities WHERE id=$1',[entityId])).rows[0]?.structured_fields)
      .toEqual({hair:{color:'dark auburn streaks',length:'short'}});
  },30000);
});

class TestDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}
  public query<T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<T>> {
    return this.pool.query<T>(text,values?[...values]:undefined);
  }
  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client=await this.pool.connect();
    try { await client.query('BEGIN'); const result=await work({query:<R extends QueryResultRow=QueryResultRow>(text:string,values?:readonly unknown[]):Promise<QueryResult<R>>=>client.query<R>(text,values?[...values]:undefined)});await client.query('COMMIT');return result; }
    catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
}
