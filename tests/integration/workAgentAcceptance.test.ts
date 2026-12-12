import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';
import { env } from '../../src/lib/env.js';
import { createWorkChatAgentRuntime } from '../../src/infrastructure/agent/WorkChatAgentRuntime.js';
import type { AgentImageStoragePort } from '../../src/services/agent/AgentArtifactService.js';
import type { AgentPlan, AgentPlannerPort } from '../../src/services/agent/AgentPlanner.js';
import { PostgresPageGenerationExecutionRepository } from '../../src/repositories/PageGenerationExecutionRepository.js';
import { PostgresGenerationJobRepository } from '../../src/repositories/GenerationJobRepository.js';
import { PostgresCreditRepository } from '../../src/repositories/CreditRepository.js';
import { CreditService } from '../../src/services/credit/CreditService.js';
import { PageGenerationWorkerService, type RenderPageImageInput } from '../../src/services/page/PageGenerationWorkerService.js';
import { PassthroughPagePromptCompiler } from '../../src/services/page/PagePromptCompiler.js';
import { QuotedGenerationInputs } from '../../src/services/generation/QuotedGenerationInputs.js';
import { LayoutGuideImageRenderer } from '../../src/services/page/LayoutGuideImageRenderer.js';
import { GPT_IMAGE_25_SUNBURST, GPT_IMAGE_25_SUNBURST_SNAPSHOT } from '../../src/domain/constants/openAIImageModel.js';
import { EntityGenerationWorkerService } from '../../src/services/entity/EntityGenerationWorkerService.js';
import { PostgresEntityGenerationExecutionRepository } from '../../src/repositories/EntityGenerationExecutionRepository.js';
import { PostgresEntityRepository } from '../../src/repositories/EntityRepository.js';
import { EntityReferencePromptBuilder } from '../../src/services/entity/EntityReferencePromptBuilder.js';
import { PassthroughEntityReferencePromptCompiler } from '../../src/services/entity/EntityReferencePromptCompiler.js';
import { EntityReferenceService } from '../../src/services/entity/EntityReferenceService.js';
import { PostgresAgentArtifactRepository } from '../../src/repositories/AgentArtifactRepository.js';
import { AgentArtifactService } from '../../src/services/agent/AgentArtifactService.js';
import { PostgresAgentHumanActionRepository } from '../../src/repositories/AgentHumanActionRepository.js';
import { AgentHumanActionService } from '../../src/services/agent/AgentHumanActionService.js';
import type { AgentUndoService } from '../../src/services/agent/AgentUndoService.js';

const databaseUrl=process.env.DATABASE_URL;
const pgDescribe=process.env.APP_ENV==='test'&&databaseUrl?describe:describe.skip;
const png=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');

pgDescribe('work chat agent acceptance',()=>{
  const schema=`agent_acceptance_${process.pid}_${Date.now()}`;
  let admin:Pool;let pool:Pool;let database:DatabaseClient&TransactionRunner;
  beforeAll(async()=>{
    admin=new Pool({connectionString:databaseUrl});
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool=new Pool({connectionString:databaseUrl,options:`-c search_path=${schema},public`,max:12});
    database=testDatabase(pool);
    await withPostgresTestMigrationLock(admin,()=>runPendingMigrations(database));
  },120_000);
  afterAll(async()=>{await pool?.end();if(admin){await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}});

  it('一つの依頼で赤髪設定、候補生成、画像review、明示採用、undoを課金一回で完遂する',async()=>{
    const fixture=await seed(pool);
    const plan:AgentPlan={kind:'propose',message:'主人公の髪色と影響ページを更新します。',summary:'赤髪へ変更してページを再生成',impact:'主人公と対象ページ',operations:[
      {id:'hair',label:'主人公の髪を赤くする',dependsOn:[],command:{operation:'update_entity',target_id:fixture.entityId,
        payload:{structured_fields:{hair:{color:'red'}}}}},
      {id:'page',label:'赤髪を反映してページを再生成',dependsOn:['hair'],command:{operation:'generate_page',target_id:fixture.pageId,
        payload:{instructions:'主人公の赤い髪を正確に反映する',source_artifact_ids:[],render_style:'color',source_candidate_items:[]}}},
      {id:'page-2',label:'赤髪を反映して2ページ目も再生成',dependsOn:['hair'],command:{operation:'generate_page',target_id:fixture.page2Id,
        payload:{instructions:'2ページ目にも主人公の赤い髪を正確に反映する',source_artifact_ids:[],render_style:'color',source_candidate_items:[]}}},
    ]};
    const planCall=vi.fn<AgentPlannerPort['plan']>().mockResolvedValue(plan);
    const reviewCall=vi.fn<AgentPlannerPort['review']>().mockResolvedValue({passed:true,issues:[],correction:''});
    const images=new MemoryAgentImages();
    const queueSend=vi.fn(async()=>({messageId:'acceptance-agent-message'}));
    const runtime=createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:true,GENERATION_ENABLED:true,PAGE_GENERATION_ENABLED:true,
      ENTITY_GENERATION_ENABLED:true,GENERATION_QUOTES_ENABLED:true,GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
      OPENAI_API_KEY:'local-test-no-provider-call',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,AWS_REGION:'ap-northeast-1',
      SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/old',WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent'},
    database,'canonical',{planner:{plan:planCall,review:reviewCall},images,queue:{enqueueJob:queueSend,wakeWorker:async()=>{}}})!;
    const scope={actorUserId:fixture.userId,organizationId:null};
    const sent=await runtime.application.send(scope,fixture.chatId,{client_request_id:randomUUID(),
      text:'主人公の髪を赤くして、このページにも反映して',attachment_ids:[],context:{entity_id:fixture.entityId,page_id:fixture.pageId}});

    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const proposed=await runtime.application.getRun(scope,sent.run.id);
    expect(proposed.status).toBe('waiting_user');
    expect(proposed.proposal?.amount_credits).toBe(6);
    await runtime.application.decide(scope,proposed.proposal!.id,{decision:'approve',expected_version:proposed.proposal!.version,
      proposal_digest:proposed.proposal!.digest,idempotency_key:randomUUID()});

    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingJob=await runtime.application.getRun(scope,sent.run.id);
    const jobId=waitingJob.steps.find((step)=>step.operation==='generate_page')?.job_id;
    expect(waitingJob.status).toBe('waiting_job');
    expect(jobId).toEqual(expect.any(String));
    expect((await pool.query('SELECT structured_fields FROM entities WHERE id=$1',[fixture.entityId])).rows[0].structured_fields)
      .toMatchObject({hair:{color:'red',length:'short'}});
    expect(await officialKey(pool,fixture.pageId)).toBe('official/original.png');
    expect(await officialKey(pool,fixture.page2Id)).toBe('official/second.png');
    expect(await billing(pool,fixture.userId)).toEqual({credits:27,debits:1,jobs:1});
    expect(queueSend).toHaveBeenCalledTimes(1);

    const rendered:RenderPageImageInput[]=[];
    const worker=new PageGenerationWorkerService(
      new PostgresPageGenerationExecutionRepository(database),
      {buildPagePrompt:async()=>{throw new Error('accepted quote must provide the frozen prompt');}},
      new PassthroughPagePromptCompiler(),
      {assertRenderableState:async()=>{},buildInputImages:async()=>{throw new Error('accepted quote must provide frozen images');}},
      {buildPlan:async()=> 'Keep the approved layout and character identity.'},
      {render:async(input)=>{rendered.push(input);return{imageData:png,mimeType:'image/png',openaiRequestId:'local-review-image',costUsd:0,
        imageModel:GPT_IMAGE_25_SUNBURST,providerModelId:GPT_IMAGE_25_SUNBURST_SNAPSHOT,provider:'openai'};}},
      {store:async()=>{throw new Error('agent jobs must not use official page storage');}},
      new CreditService(new PostgresCreditRepository(database,database)),true,undefined,
      new PostgresGenerationJobRepository(database),
      new QuotedGenerationInputs(database,GPT_IMAGE_25_SUNBURST_SNAPSHOT,{loadByS3Key:async()=>({imageData:png,mimeType:'image/png'})},new LayoutGuideImageRenderer()),
      GPT_IMAGE_25_SUNBURST_SNAPSHOT,{audit:async()=>({verdict:'pass',directives:[]})},
      {loadByS3Key:async()=>({imageData:png,mimeType:'image/png'})},images,
    );
    await expect(worker.processJob(jobId!)).resolves.toEqual({status:'processed',jobStatus:'completed'});
    expect(rendered).toHaveLength(1);
    expect(rendered[0]!.prompt).toMatch(/red|赤/u);
    expect(await officialKey(pool,fixture.pageId)).toBe('official/original.png');
    expect(await billing(pool,fixture.userId)).toEqual({credits:27,debits:1,jobs:1});

    expect(await runtime.repository.wakeCompletedJobRuns(20)).toBe(1);
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingAdoption=await runtime.application.getRun(scope,sent.run.id);
    const candidate=waitingAdoption.candidates.find((artifact)=>artifact.target_type==='page');
    expect(waitingAdoption).toMatchObject({status:'waiting_user',wait_reason:'image_adoption'});
    expect(candidate?.review).toEqual({passed:true,issues:[]});
    expect(candidate?.thumbnail_url).toContain('/thumbnail.webp');
    expect(reviewCall).toHaveBeenCalledWith(expect.objectContaining({instruction:'主人公の赤い髪を正確に反映する',imageUrl:expect.stringContaining('/reference.png')}));

    const adopted=await runtime.application.adopt(scope,candidate!.id,{expected_candidate_revision:candidate!.revision,
      expected_target_revision:candidate!.target_revision!,idempotency_key:randomUUID()});
    expect(adopted.status).toBe('adopted');
    expect(await officialKey(pool,fixture.pageId)).toContain(`/agent/${fixture.workId}/${candidate!.id}/reference.png`);
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingSecondJob=await runtime.application.getRun(scope,sent.run.id);
    const secondJobId=waitingSecondJob.steps.find((step)=>step.status==='waiting_job')?.job_id;
    expect(waitingSecondJob.status).toBe('waiting_job');
    expect(secondJobId).toEqual(expect.any(String));
    expect(await officialKey(pool,fixture.page2Id)).toBe('official/second.png');
    expect(await billing(pool,fixture.userId)).toEqual({credits:24,debits:2,jobs:2});
    expect(queueSend).toHaveBeenCalledTimes(2);

    await expect(worker.processJob(secondJobId!)).resolves.toEqual({status:'processed',jobStatus:'completed'});
    expect(rendered).toHaveLength(2);
    expect(await officialKey(pool,fixture.page2Id)).toBe('official/second.png');
    expect(await runtime.repository.wakeCompletedJobRuns(20)).toBe(1);
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingSecondAdoption=await runtime.application.getRun(scope,sent.run.id);
    const secondCandidate=waitingSecondAdoption.candidates.find((artifact)=>artifact.target_id===fixture.page2Id);
    expect(waitingSecondAdoption).toMatchObject({status:'waiting_user',wait_reason:'image_adoption'});
    expect(secondCandidate?.review).toEqual({passed:true,issues:[]});
    await runtime.application.adopt(scope,secondCandidate!.id,{expected_candidate_revision:secondCandidate!.revision,
      expected_target_revision:secondCandidate!.target_revision!,idempotency_key:randomUUID()});
    expect(await officialKey(pool,fixture.page2Id)).toContain(`/agent/${fixture.workId}/${secondCandidate!.id}/reference.png`);
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const completed=await runtime.application.getRun(scope,sent.run.id);
    expect(completed).toMatchObject({status:'completed',can_undo:true});
    expect(await billing(pool,fixture.userId)).toEqual({credits:24,debits:2,jobs:2});

    const undo=await runtime.application.previewUndo(scope,sent.run.id);
    expect(undo.changes).toHaveLength(3);
    expect(undo.changes.every((change)=>change.status==='safe')).toBe(true);
    await runtime.application.confirmUndo(scope,undo.undo_id,{digest:undo.digest,
      selected_change_ids:undo.changes.map((change)=>change.change_id),idempotency_key:randomUUID()});
    expect((await pool.query('SELECT structured_fields FROM entities WHERE id=$1',[fixture.entityId])).rows[0].structured_fields)
      .toMatchObject({hair:{color:'black',length:'short'}});
    expect(await officialKey(pool,fixture.pageId)).toBe('official/original.png');
    expect(await officialKey(pool,fixture.page2Id)).toBe('official/second.png');
    expect(await billing(pool,fixture.userId)).toEqual({credits:24,debits:2,jobs:2});
    expect(planCall).toHaveBeenCalledOnce();
    expect(reviewCall).toHaveBeenCalledTimes(2);
  },60_000);

  it('新規キャラ作成から参考画像生成、review、明示採用、依頼単位undoまで再送と課金を重複せず完遂する',async()=>{
    const fixture=await seed(pool);
    const plan:AgentPlan={kind:'propose',message:'新しいキャラと参考画像を作成します。',summary:'青髪の案内役を追加',impact:'作品共通キャラと正式参考画像',operations:[
      {id:'create-guide',label:'青髪の案内役を作成',dependsOn:[],command:{operation:'create_entity',target_id:fixture.workId,
        payload:{entity_type:'character',name:'青髪の案内役',free_description:'青い短髪で穏やかな表情の案内役',structured_fields:{hair:{color:'blue',length:'short'}}}}},
      {id:'reference-guide',label:'案内役の参考画像を生成',dependsOn:['create-guide'],command:{operation:'generate_reference',target_id:fixture.workId,
        payload:{instructions:'青い短髪と穏やかな表情を正確に描く',source_artifact_ids:[],created_by_item:'create-guide'}}},
    ]};
    const planCall=vi.fn<AgentPlannerPort['plan']>().mockResolvedValue(plan);
    const reviewCall=vi.fn<AgentPlannerPort['review']>().mockResolvedValue({passed:true,issues:[],correction:''});
    const images=new MemoryAgentImages();
    const queueSend=vi.fn(async()=>({messageId:'entity-agent-message'}));
    const runtime=createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:true,GENERATION_ENABLED:true,PAGE_GENERATION_ENABLED:true,
      ENTITY_GENERATION_ENABLED:true,GENERATION_QUOTES_ENABLED:true,GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
      OPENAI_API_KEY:'local-test-no-provider-call',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,AWS_REGION:'ap-northeast-1',
      SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/old',WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent'},
    database,'canonical',{planner:{plan:planCall,review:reviewCall},images,queue:{enqueueJob:queueSend,wakeWorker:async()=>{}}})!;
    const scope={actorUserId:fixture.userId,organizationId:null};
    const clientRequestId=randomUUID();
    const request={client_request_id:clientRequestId,text:'青髪の案内役を新しく作り、正式な参考画像も用意して',attachment_ids:[],context:{}};
    const sent=await runtime.application.send(scope,fixture.chatId,request);
    const replay=await runtime.application.send(scope,fixture.chatId,request);
    expect(replay.run.id).toBe(sent.run.id);
    expect(replay.message.id).toBe(sent.message.id);

    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const proposed=await runtime.application.getRun(scope,sent.run.id);
    expect(proposed).toMatchObject({status:'waiting_user'});
    expect(proposed.proposal?.amount_credits).toBe(1);
    expect(proposed.proposal?.changes.map((change)=>change.operation)).toEqual(['create_entity','generate_reference']);
    await runtime.application.decide(scope,proposed.proposal!.id,{decision:'approve',expected_version:proposed.proposal!.version,
      proposal_digest:proposed.proposal!.digest,idempotency_key:randomUUID()});

    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingJob=await runtime.application.getRun(scope,sent.run.id);
    const jobId=waitingJob.steps.find((step)=>step.operation==='generate_reference')?.job_id;
    const created=(await pool.query<{id:string}>('SELECT id FROM entities WHERE work_id=$1 AND name=$2',[fixture.workId,'青髪の案内役'])).rows[0];
    expect(waitingJob).toMatchObject({status:'waiting_job'});
    expect(created?.id).toEqual(expect.any(String));
    expect(jobId).toEqual(expect.any(String));
    expect((await pool.query<{entity_id:string}>("SELECT params->>'entity_id' AS entity_id FROM generation_jobs WHERE id=$1",[jobId])).rows[0]?.entity_id).toBe(created!.id);
    expect(await referenceState(pool,created!.id)).toEqual({status:'empty',images:[],primaryRefId:null});
    expect(await billing(pool,fixture.userId)).toEqual({credits:29,debits:1,jobs:1});
    expect(queueSend).toHaveBeenCalledOnce();

    const generatedInputs:Array<{prompt:string;inputImages:Array<{dataUrl:string}>}>=[];
    const jobs=new PostgresGenerationJobRepository(database);
    const worker=new EntityGenerationWorkerService(
      new PostgresEntityGenerationExecutionRepository(database),new PostgresEntityRepository(database),new EntityReferencePromptBuilder(),
      new PassthroughEntityReferencePromptCompiler(),{generateCandidates:async(input)=>{generatedInputs.push(input);return{
        candidates:[{imageData:png,mimeType:'image/png'}],openaiRequestId:'local-entity-review-image',costUsd:0,
        imageModel:GPT_IMAGE_25_SUNBURST,providerModelId:GPT_IMAGE_25_SUNBURST_SNAPSHOT,provider:'openai',
      };}},
      {storeImportedImage:async()=>{throw new Error('agent entity generation must not use import storage');},
        storeGeneratedCandidate:async()=>{throw new Error('agent entity generation must not use official candidate storage');},
        finalizeReferenceImage:async()=>{throw new Error('worker must not finalize an official reference');}},
      new CreditService(new PostgresCreditRepository(database,database)),{loadByS3Key:async()=>({imageData:png,mimeType:'image/png'})},
      GPT_IMAGE_25_SUNBURST_SNAPSHOT,true,undefined,jobs,undefined,
      new QuotedGenerationInputs(database,GPT_IMAGE_25_SUNBURST_SNAPSHOT,{loadByS3Key:async()=>({imageData:png,mimeType:'image/png'})},new LayoutGuideImageRenderer()),
      jobs,images,
    );
    await expect(worker.processJob(jobId!)).resolves.toEqual({status:'processed',jobStatus:'completed'});
    expect(generatedInputs).toHaveLength(1);
    expect(generatedInputs[0]!.prompt).toMatch(/blue|青/u);
    expect(await referenceState(pool,created!.id)).toEqual({status:'empty',images:[],primaryRefId:null});
    expect(await billing(pool,fixture.userId)).toEqual({credits:29,debits:1,jobs:1});

    expect(await runtime.repository.wakeCompletedJobRuns(20)).toBe(1);
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingAdoption=await runtime.application.getRun(scope,sent.run.id);
    const candidate=waitingAdoption.candidates.find((artifact)=>artifact.target_type==='entity'&&artifact.target_id===created!.id);
    expect(waitingAdoption).toMatchObject({status:'waiting_user',wait_reason:'image_adoption'});
    expect(candidate?.review).toEqual({passed:true,issues:[]});
    expect(await referenceState(pool,created!.id)).toEqual({status:'empty',images:[],primaryRefId:null});
    expect(reviewCall).toHaveBeenCalledWith(expect.objectContaining({instruction:'青い短髪と穏やかな表情を正確に描く',imageUrl:expect.stringContaining('/reference.png')}));

    const artifactRepository=new PostgresAgentArtifactRepository(database);
    const artifacts=new AgentArtifactService(artifactRepository,images);
    const referenceStorage={storeImportedImage:async()=>{throw new Error('unexpected import');},
      storeGeneratedCandidate:async()=>{throw new Error('unexpected legacy candidate');},
      finalizeReferenceImage:async(input:{userId:string;entityId:string;refId:string})=>({
        s3Key:`saved/${input.userId}/entities/${input.entityId}/${input.refId}.png`,cdnUrl:'https://saved.invalid/reference.png',
      })};
    const references=new EntityReferenceService(new PostgresEntityRepository(database),jobs,
      new CreditService(new PostgresCreditRepository(database,database)),{analyze:async()=>{throw new Error('unexpected analysis');}},referenceStorage,
      {enqueue:async()=>{throw new Error('unexpected legacy queue');}},{perUser:1,global:1},false);
    const humanActions=new AgentHumanActionService({repository:new PostgresAgentHumanActionRepository(),artifacts,artifactRepository,references,
      undo:{} as unknown as AgentUndoService});
    const adoptionKey=randomUUID();
    const adopted=await humanActions.adopt(scope,candidate!.id,{expected_candidate_revision:candidate!.revision,
      expected_target_revision:candidate!.target_revision!,idempotency_key:adoptionKey});
    const adoptedReplay=await humanActions.adopt(scope,candidate!.id,{expected_candidate_revision:candidate!.revision,
      expected_target_revision:candidate!.target_revision!,idempotency_key:adoptionKey});
    expect(adopted.status).toBe('adopted');
    expect(adoptedReplay.revision).toBe(adopted.revision);
    const official=await referenceState(pool,created!.id);
    expect(official).toMatchObject({status:'partial',primaryRefId:candidate!.id});
    expect(official.images).toHaveLength(1);

    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    expect(await runtime.application.getRun(scope,sent.run.id)).toMatchObject({status:'completed',can_undo:true});
    const entityBaseline=(await pool.query<{name:string;updated_at:Date}>('SELECT name,updated_at FROM entities WHERE id=$1',[created!.id])).rows[0]!;
    await pool.query("UPDATE entities SET name='external edit',updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$1",[created!.id]);
    const entityConflict=await runtime.application.previewUndo(scope,sent.run.id);
    expect(entityConflict.changes.some((change)=>change.status==='conflict')).toBe(true);
    await pool.query('UPDATE entities SET name=$2,updated_at=$3 WHERE id=$1',[created!.id,entityBaseline.name,entityBaseline.updated_at]);
    const referenceBaseline=(await pool.query<{status:string;reference_images:unknown;primary_ref_id:string|null;updated_at:Date}>(
      'SELECT status,reference_images,primary_ref_id,updated_at FROM reference_sets WHERE entity_id=$1',[created!.id])).rows[0]!;
    await pool.query("UPDATE reference_sets SET status='ready',updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE entity_id=$1",[created!.id]);
    const referenceConflict=await runtime.application.previewUndo(scope,sent.run.id);
    expect(referenceConflict.changes.some((change)=>change.status==='conflict')).toBe(true);
    await pool.query('UPDATE reference_sets SET status=$2,reference_images=$3::jsonb,primary_ref_id=$4,updated_at=$5 WHERE entity_id=$1',
      [created!.id,referenceBaseline.status,JSON.stringify(referenceBaseline.reference_images),referenceBaseline.primary_ref_id,referenceBaseline.updated_at]);
    const undo=await runtime.application.previewUndo(scope,sent.run.id);
    expect(undo.changes).toHaveLength(2);
    expect(undo.changes.every((change)=>change.status==='safe')).toBe(true);
    await runtime.application.confirmUndo(scope,undo.undo_id,{digest:undo.digest,
      selected_change_ids:undo.changes.map((change)=>change.change_id),idempotency_key:randomUUID()});
    expect((await pool.query('SELECT id FROM entities WHERE id=$1',[created!.id])).rowCount).toBe(0);
    expect(await billing(pool,fixture.userId)).toEqual({credits:29,debits:1,jobs:1});
    expect(planCall).toHaveBeenCalledOnce();
    expect(reviewCall).toHaveBeenCalledOnce();
    expect(queueSend).toHaveBeenCalledOnce();
  },60_000);

  it('既存キャラ更新から単一参考画像を採用し、元のreference setとentityを依頼単位でundoする',async()=>{
    const fixture=await seed(pool);
    const originalReference=await referenceState(pool,fixture.entityId);
    const plan:AgentPlan={kind:'propose',message:'主人公の設定と参考画像を更新します。',summary:'紫髪設定と参考画像',impact:'主人公の正式設定と参考画像',operations:[
      {id:'purple',label:'主人公の髪を紫にする',dependsOn:[],command:{operation:'update_entity',target_id:fixture.entityId,
        payload:{structured_fields:{hair:{color:'purple'}}}}},
      {id:'rename',label:'主人公の名前を更新する',dependsOn:['purple'],command:{operation:'update_entity',target_id:fixture.entityId,
        payload:{name:'紫髪の主人公'}}},
      {id:'reference',label:'紫髪の参考画像を生成',dependsOn:['rename'],command:{operation:'generate_reference',target_id:fixture.entityId,
        payload:{instructions:'主人公の紫の短髪を正確に描く',source_artifact_ids:[]}}},
    ]};
    const reviewCall=vi.fn<AgentPlannerPort['review']>().mockResolvedValue({passed:true,issues:[],correction:''});
    const images=new MemoryAgentImages();
    const queueSend=vi.fn(async()=>({messageId:'existing-entity-agent-message'}));
    const runtime=createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:true,GENERATION_ENABLED:true,PAGE_GENERATION_ENABLED:true,
      ENTITY_GENERATION_ENABLED:true,GENERATION_QUOTES_ENABLED:true,GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
      OPENAI_API_KEY:'local-test-no-provider-call',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,AWS_REGION:'ap-northeast-1',
      SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/old',WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent'},
    database,'canonical',{planner:{plan:vi.fn().mockResolvedValue(plan),review:reviewCall},images,
      queue:{enqueueJob:queueSend,wakeWorker:async()=>{}}})!;
    const scope={actorUserId:fixture.userId,organizationId:null};
    const sent=await runtime.application.send(scope,fixture.chatId,{client_request_id:randomUUID(),text:'主人公を紫髪に更新して参考画像も作り直して',attachment_ids:[],
      context:{entity_id:fixture.entityId}});
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const proposed=await runtime.application.getRun(scope,sent.run.id);
    await runtime.application.decide(scope,proposed.proposal!.id,{decision:'approve',expected_version:proposed.proposal!.version,
      proposal_digest:proposed.proposal!.digest,idempotency_key:randomUUID()});
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingJob=await runtime.application.getRun(scope,sent.run.id);
    const jobId=waitingJob.steps.find((step)=>step.operation==='generate_reference')?.job_id;
    expect((await pool.query('SELECT structured_fields FROM entities WHERE id=$1',[fixture.entityId])).rows[0].structured_fields)
      .toMatchObject({hair:{color:'purple',length:'short'}});
    expect((await pool.query('SELECT name FROM entities WHERE id=$1',[fixture.entityId])).rows[0].name).toBe('紫髪の主人公');
    expect(await referenceState(pool,fixture.entityId)).toEqual(originalReference);
    const generatedInputs:Array<{prompt:string;inputImages:Array<{dataUrl:string}>}>=[];
    await expect(createEntityWorker(database,images,generatedInputs).processJob(jobId!)).resolves.toEqual({status:'processed',jobStatus:'completed'});
    expect(await runtime.repository.wakeCompletedJobRuns(20)).toBe(1);
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingAdoption=await runtime.application.getRun(scope,sent.run.id);
    const candidate=waitingAdoption.candidates.find((artifact)=>artifact.target_type==='entity'&&artifact.target_id===fixture.entityId);
    expect(await referenceState(pool,fixture.entityId)).toEqual(originalReference);
    await createReferenceHumanActions(database,images).adopt(scope,candidate!.id,{expected_candidate_revision:candidate!.revision,
      expected_target_revision:candidate!.target_revision!,idempotency_key:randomUUID()});
    expect(await referenceState(pool,fixture.entityId)).toMatchObject({images:[expect.objectContaining({ref_id:candidate!.id})],primaryRefId:candidate!.id});
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const undo=await runtime.application.previewUndo(scope,sent.run.id);
    expect(undo.changes).toHaveLength(3);
    expect(undo.changes.every((change)=>change.status==='safe')).toBe(true);
    const referenceChange=undo.changes.find((change)=>change.label.includes('参照画像として採用'));
    const renameChange=undo.changes.find((change)=>change.label==='主人公の名前を更新する');
    await expect(runtime.application.confirmUndo(scope,undo.undo_id,{digest:undo.digest,
      selected_change_ids:[referenceChange!.change_id,renameChange!.change_id],idempotency_key:randomUUID()})).rejects.toMatchObject({
        code:'CONFLICT',message:'同じキャラの設定と参照画像の変更はすべて一緒にundoしてください',
      });
    expect((await pool.query('SELECT structured_fields FROM entities WHERE id=$1',[fixture.entityId])).rows[0].structured_fields)
      .toMatchObject({hair:{color:'purple',length:'short'}});
    expect((await pool.query('SELECT name FROM entities WHERE id=$1',[fixture.entityId])).rows[0].name).toBe('紫髪の主人公');
    expect(await referenceState(pool,fixture.entityId)).toMatchObject({images:[expect.objectContaining({ref_id:candidate!.id})],primaryRefId:candidate!.id});
    await runtime.application.confirmUndo(scope,undo.undo_id,{digest:undo.digest,
      selected_change_ids:undo.changes.map((change)=>change.change_id),idempotency_key:randomUUID()});
    expect((await pool.query('SELECT structured_fields FROM entities WHERE id=$1',[fixture.entityId])).rows[0].structured_fields)
      .toMatchObject({hair:{color:'black',length:'short'}});
    expect((await pool.query('SELECT name FROM entities WHERE id=$1',[fixture.entityId])).rows[0].name).toBe('主人公');
    expect(await referenceState(pool,fixture.entityId)).toEqual(originalReference);
    expect(await billing(pool,fixture.userId)).toEqual({credits:29,debits:1,jobs:1});
    expect(queueSend).toHaveBeenCalledOnce();
  },60_000);

  it('相談で正式storyを読み複数案だけ返し、次の承認済みstory修正だけを保存する',async()=>{
    const fixture=await seed(pool);
    const readStories:string[]=[];
    const planCall=vi.fn<AgentPlannerPort['plan']>().mockImplementation(async(input)=>{
      if(input.instruction.includes('複数案')){
        const story=await input.read({tool:'get_story',target_id:fixture.episodeId,query:'episode',cursor:null});
        const data=story.data as {content_json:string};
        readStories.push(data.content_json);
        return{kind:'respond',message:'A案：赤髪を決意の象徴にする\nB案：赤髪を過去の謎に結びつける',summary:'相談への複数案',impact:'正式データは変更しない',operations:[]};
      }
      return{kind:'propose',message:'選択した案をstoryに反映します。',summary:'episode原稿の更新',impact:'episodeのstory原稿',operations:[{
        id:'story',label:'選択したA案を反映',dependsOn:[],command:{operation:'update_story',target_id:fixture.episodeId,
          payload:{layer:'episode',fields:{story_full_draft:'主人公は赤髪を新たな決意の象徴として受け入れ、朝の教室へ向かう。'}}},
      }]};
    });
    const queueSend=vi.fn(async()=>({messageId:'must-not-dispatch'}));
    const runtime=createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:true,GENERATION_ENABLED:true,PAGE_GENERATION_ENABLED:true,
      ENTITY_GENERATION_ENABLED:true,GENERATION_QUOTES_ENABLED:true,GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
      OPENAI_API_KEY:'local-test-no-provider-call',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,AWS_REGION:'ap-northeast-1',
      SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/old',WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent'},
    database,'canonical',{planner:{plan:planCall,review:async()=>{throw new Error('consultation and story edits do not review images');}},
      images:new MemoryAgentImages(),queue:{enqueueJob:queueSend,wakeWorker:async()=>{}}})!;
    const scope={actorUserId:fixture.userId,organizationId:null};
    const consultation=await runtime.application.send(scope,fixture.chatId,{client_request_id:randomUUID(),text:'正式のstoryを読んで、赤髪の意味について複数案を相談したい',
      attachment_ids:[],context:{page_id:fixture.pageId}});
    await runtime.processor.process(await claim(runtime.repository,consultation.run.id));

    const consulted=await runtime.application.getRun(scope,consultation.run.id);
    const messages=await runtime.application.messages(scope,fixture.chatId,{limit:20,cursor:null});
    expect(consulted).toMatchObject({status:'completed',proposal:null,steps:[]});
    expect(readStories.join('\n')).toContain('原本では黒髪の主人公が教室で振り返る');
    expect(messages.messages.some((message)=>message.role==='assistant'&&message.text.includes('A案')&&message.text.includes('B案'))).toBe(true);
    expect((await pool.query('SELECT story_full_draft FROM episodes WHERE id=$1',[fixture.episodeId])).rows[0].story_full_draft)
      .toBe('原本では黒髪の主人公が教室で振り返る。');
    expect(await billing(pool,fixture.userId)).toEqual({credits:30,debits:0,jobs:0});
    expect(queueSend).not.toHaveBeenCalled();

    const edit=await runtime.application.send(scope,fixture.chatId,{client_request_id:randomUUID(),text:'相談したA案を正式のstoryへ反映して',attachment_ids:[],
      context:{page_id:fixture.pageId}});
    await runtime.processor.process(await claim(runtime.repository,edit.run.id));
    const proposed=await runtime.application.getRun(scope,edit.run.id);
    expect(proposed).toMatchObject({status:'waiting_user'});
    expect(proposed.proposal?.amount_credits).toBe(0);
    await runtime.application.decide(scope,proposed.proposal!.id,{decision:'approve',expected_version:proposed.proposal!.version,
      proposal_digest:proposed.proposal!.digest,idempotency_key:randomUUID()});
    await runtime.processor.process(await claim(runtime.repository,edit.run.id));
    expect(await runtime.application.getRun(scope,edit.run.id)).toMatchObject({status:'completed',can_undo:true});
    expect((await pool.query('SELECT story_full_draft FROM episodes WHERE id=$1',[fixture.episodeId])).rows[0].story_full_draft)
      .toBe('主人公は赤髪を新たな決意の象徴として受け入れ、朝の教室へ向かう。');
    expect(await billing(pool,fixture.userId)).toEqual({credits:30,debits:0,jobs:0});
    expect(queueSend).not.toHaveBeenCalled();
  },60_000);

  it('plannerが実pageとpanelと正式画像を読み、承認後だけlayout更新から候補採用まで完遂する',async()=>{
    const fixture=await seed(pool);
    const readEvidence:{page:string;image:string}[]=[];
    const planCall=vi.fn<AgentPlannerPort['plan']>().mockImplementation(async(input)=>{
      const page=await input.read({tool:'get_page',target_id:fixture.pageId,query:'',cursor:null});
      const image=await input.read({tool:'view_image',target_id:fixture.pageId,query:'page',cursor:null});
      readEvidence.push({page:JSON.stringify(page.data),image:JSON.stringify(image.images)});
      return{kind:'propose',message:'右側に余白を作る構図へ改善して再生成します。',summary:'layout改善とpage再生成',impact:'対象pageのpanel frameと候補画像',operations:[
        {id:'layout',label:'panel frameを右余白構図に変更',dependsOn:[],command:{operation:'update_layout',target_id:fixture.pageId,payload:{frames:[{
          panel_id:fixture.panelId,vertices:[{x:0,y:0},{x:0.82,y:0},{x:0.82,y:1},{x:0,y:1}],border_style:'solid',border_width:3,
          border_color:'#000000',z_index:1,reading_order:1,
        }]}}},
        {id:'generate',label:'改善layoutでpageを再生成',dependsOn:['layout'],command:{operation:'generate_page',target_id:fixture.pageId,
          payload:{instructions:'承認済みの右余白layoutを保ち、主人公の同一性を維持する',source_artifact_ids:[],render_style:'color',source_candidate_items:[]}}},
      ]};
    });
    const reviewCall=vi.fn<AgentPlannerPort['review']>().mockResolvedValue({passed:true,issues:[],correction:''});
    const images=new MemoryAgentImages();
    const queueSend=vi.fn(async()=>({messageId:'layout-agent-message'}));
    const runtime=createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:true,GENERATION_ENABLED:true,PAGE_GENERATION_ENABLED:true,
      ENTITY_GENERATION_ENABLED:true,GENERATION_QUOTES_ENABLED:true,GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
      OPENAI_API_KEY:'local-test-no-provider-call',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,AWS_REGION:'ap-northeast-1',
      SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/old',WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent'},
    database,'canonical',{planner:{plan:planCall,review:reviewCall},images,queue:{enqueueJob:queueSend,wakeWorker:async()=>{}}})!;
    const scope={actorUserId:fixture.userId,organizationId:null};
    const sent=await runtime.application.send(scope,fixture.chatId,{client_request_id:randomUUID(),text:'このpageの実画像とpanel配置を見てlayoutを改善し、画像候補を作って',attachment_ids:[],
      context:{page_id:fixture.pageId,panel_id:fixture.panelId}});
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const proposed=await runtime.application.getRun(scope,sent.run.id);
    expect(proposed).toMatchObject({status:'waiting_user'});
    expect(readEvidence[0]?.page).toContain(fixture.panelId);
    expect(readEvidence[0]?.image).toContain('https://signed.invalid/official/original.png');
    expect(await frameRight(pool,fixture.pageId)).toBe(1);
    expect(await officialKey(pool,fixture.pageId)).toBe('official/original.png');
    expect(await billing(pool,fixture.userId)).toEqual({credits:30,debits:0,jobs:0});
    await runtime.application.decide(scope,proposed.proposal!.id,{decision:'approve',expected_version:proposed.proposal!.version,
      proposal_digest:proposed.proposal!.digest,idempotency_key:randomUUID()});

    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingJob=await runtime.application.getRun(scope,sent.run.id);
    const jobId=waitingJob.steps.find((step)=>step.operation==='generate_page')?.job_id;
    expect(waitingJob).toMatchObject({status:'waiting_job'});
    expect(await frameRight(pool,fixture.pageId)).toBe(0.82);
    expect(await officialKey(pool,fixture.pageId)).toBe('official/original.png');
    expect(await billing(pool,fixture.userId)).toEqual({credits:27,debits:1,jobs:1});
    expect(queueSend).toHaveBeenCalledOnce();

    const rendered:RenderPageImageInput[]=[];
    const worker=createPageWorker(database,images,rendered);
    await expect(worker.processJob(jobId!)).resolves.toEqual({status:'processed',jobStatus:'completed'});
    expect(rendered).toHaveLength(1);
    expect(await officialKey(pool,fixture.pageId)).toBe('official/original.png');
    expect(await runtime.repository.wakeCompletedJobRuns(20)).toBe(1);
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    const waitingAdoption=await runtime.application.getRun(scope,sent.run.id);
    const candidate=waitingAdoption.candidates.find((artifact)=>artifact.target_type==='page');
    expect(waitingAdoption).toMatchObject({status:'waiting_user',wait_reason:'image_adoption'});
    expect(candidate?.review).toEqual({passed:true,issues:[]});
    expect(reviewCall).toHaveBeenCalledWith(expect.objectContaining({imageUrl:expect.stringContaining('/reference.png')}));
    await runtime.application.adopt(scope,candidate!.id,{expected_candidate_revision:candidate!.revision,
      expected_target_revision:candidate!.target_revision!,idempotency_key:randomUUID()});
    expect(await officialKey(pool,fixture.pageId)).toContain(`/agent/${fixture.workId}/${candidate!.id}/reference.png`);
    await runtime.processor.process(await claim(runtime.repository,sent.run.id));
    expect(await runtime.application.getRun(scope,sent.run.id)).toMatchObject({status:'completed',can_undo:true});
    expect(await billing(pool,fixture.userId)).toEqual({credits:27,debits:1,jobs:1});
  },60_000);

  it.each(['page','character','shared-reference'] as const)(
    '承認後の外部%s変更は同額でもquoteと課金の前に再提案する',async(changed)=>{
      const fixture=await seed(pool);
      const plan:AgentPlan={kind:'propose',message:'対象pageを再生成します。',summary:'page再生成',impact:'対象page',operations:[{
        id:'page',label:'pageを再生成',dependsOn:[],command:{operation:'generate_page',target_id:fixture.pageId,
          payload:{instructions:'承認済みのキャラと構図で再生成',source_artifact_ids:[],render_style:'color',source_candidate_items:[]}},
      }]};
      const planCall=vi.fn<AgentPlannerPort['plan']>().mockResolvedValue(plan);
      const queueSend=vi.fn(async()=>({messageId:'must-not-dispatch-stale-input'}));
      const runtime=createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:true,GENERATION_ENABLED:true,PAGE_GENERATION_ENABLED:true,
        ENTITY_GENERATION_ENABLED:true,GENERATION_QUOTES_ENABLED:true,GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
        OPENAI_API_KEY:'local-test-no-provider-call',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,AWS_REGION:'ap-northeast-1',
        SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/old',WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent'},
      database,'canonical',{planner:{plan:planCall,review:async()=>{throw new Error('stale inputs must not reach review');}},
        images:new MemoryAgentImages(),queue:{enqueueJob:queueSend,wakeWorker:async()=>{}}})!;
      const scope={actorUserId:fixture.userId,organizationId:null};
      const sent=await runtime.application.send(scope,fixture.chatId,{client_request_id:randomUUID(),text:'このpageを再生成して',attachment_ids:[],
        context:{page_id:fixture.pageId}});
      await runtime.processor.process(await claim(runtime.repository,sent.run.id));
      const proposed=await runtime.application.getRun(scope,sent.run.id);
      await runtime.application.decide(scope,proposed.proposal!.id,{decision:'approve',expected_version:proposed.proposal!.version,
        proposal_digest:proposed.proposal!.digest,idempotency_key:randomUUID()});
      if(changed==='page'){
        await pool.query("UPDATE panels SET situation_text='external page edit',updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$1",[fixture.panelId]);
      }else if(changed==='character'){
        await pool.query("UPDATE entities SET structured_fields=jsonb_set(structured_fields,'{hair,color}','\"blue\"'),updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$1",[fixture.entityId]);
      }else{
        await pool.query(`UPDATE reference_sets SET reference_images=jsonb_set(reference_images,'{0,s3_key}',to_jsonb($2::text)),
          updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE entity_id=$1`,
        [fixture.entityId,`saved/${fixture.userId}/entities/${fixture.entityId}/${randomUUID()}.png`]);
      }

      await runtime.processor.process(await claim(runtime.repository,sent.run.id));
      const replanned=await runtime.application.getRun(scope,sent.run.id);
      expect(replanned).toMatchObject({status:'waiting_user'});
      expect(replanned.proposal?.version).toBe(2);
      expect(await billing(pool,fixture.userId)).toEqual({credits:30,debits:0,jobs:0});
      expect(queueSend).not.toHaveBeenCalled();
      expect(planCall).toHaveBeenCalledTimes(2);
    },60_000,
  );
  it('8人のページ生成と同じ依頼の重複配信が重なっても各人の候補保存と課金は一度だけになる',async()=>{
    const images=new MemoryAgentImages();
    const store=vi.spyOn(images,'store');
    const queueSend=vi.fn(async()=>({messageId:randomUUID()}));
    const jobs:Array<{id:string;userId:string;pageId:string;workId:string}>=[];
    // Approve through the real admission path, then race independent consumers.
    // Only the planner, queue transport, storage and provider are simulated.
    for(let i=0;i<8;i++){
      const fixture=await seed(pool);
      const plan:AgentPlan={kind:'propose',message:'候補を作ります。',summary:'ページの生成',impact:'対象ページ',operations:[
        {id:'page',label:'ページ生成',dependsOn:[],command:{operation:'generate_page',target_id:fixture.pageId,
          payload:{instructions:'主人公を描いて',source_artifact_ids:[],render_style:'color',source_candidate_items:[]}}},
      ]};
      const runtime=createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:true,GENERATION_ENABLED:true,
        PAGE_GENERATION_ENABLED:true,ENTITY_GENERATION_ENABLED:true,GENERATION_QUOTES_ENABLED:true,
        GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
        OPENAI_API_KEY:'local-test-no-provider-call',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,
        AWS_REGION:'ap-northeast-1',SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/old',
        WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent'},database,'canonical',{
          planner:{plan:async()=>plan,review:async()=>({passed:true,issues:[],correction:''})},
          images,queue:{enqueueJob:queueSend,wakeWorker:async()=>{}},
        })!;
      const scope={actorUserId:fixture.userId,organizationId:null};
      const sent=await runtime.application.send(scope,fixture.chatId,{client_request_id:randomUUID(),
        text:'ページを生成して',attachment_ids:[],context:{page_id:fixture.pageId,panel_id:fixture.panelId}});
      await runtime.processor.process(await claim(runtime.repository,sent.run.id));
      const {proposal}=await runtime.application.getRun(scope,sent.run.id);
      if(!proposal)throw new Error('Expected approval before image generation');
      await runtime.application.decide(scope,proposal.id,{decision:'approve',expected_version:proposal.version,
        proposal_digest:proposal.digest,idempotency_key:randomUUID()});
      await runtime.processor.process(await claim(runtime.repository,sent.run.id));
      const waiting=await runtime.application.getRun(scope,sent.run.id);
      const id=waiting.steps.find(step=>step.operation==='generate_page')?.job_id;
      if(!id)throw new Error('Expected a queued image candidate');
      jobs.push({id,userId:fixture.userId,pageId:fixture.pageId,workId:fixture.workId});
    }
    expect(queueSend).toHaveBeenCalledTimes(8);
    const rendered:RenderPageImageInput[]=[];
    const results=await Promise.all([...jobs,jobs[0]!].map(job=>createPageWorker(database,images,rendered).processJob(job.id)));
    expect(results.filter(result=>result.status==='processed' && result.jobStatus==='completed')).toHaveLength(8);
    expect(results.filter(result=>result.status==='retry'||result.status==='skipped')).toHaveLength(1);
    expect(rendered).toHaveLength(8);
    expect(store).toHaveBeenCalledTimes(8);
    for(const job of jobs){
      expect(store.mock.calls.filter(([input])=>input.userId===job.userId && input.workId===job.workId)).toHaveLength(1);
      expect(await billing(pool,job.userId)).toEqual({credits:27,debits:1,jobs:1});
      expect(await officialKey(pool,job.pageId)).toBe('official/original.png');
    }
  },60_000);

});

class MemoryAgentImages implements AgentImageStoragePort{
  public async store(input:Parameters<AgentImageStoragePort['store']>[0]):Promise<{s3Key:string;thumbnailS3Key:string}>{
    const prefix=`saved/${input.userId}/agent/${input.workId}/${input.artifactId}`;
    return{s3Key:`${prefix}/reference.png`,thumbnailS3Key:`${prefix}/thumbnail.webp`};
  }
  public async signedUrl(key:string):Promise<string>{return `https://signed.invalid/${key}`;}
}

async function seed(pool:Pool):Promise<{userId:string;workId:string;episodeId:string;entityId:string;pageId:string;page2Id:string;panelId:string;chatId:string}>{
  const userId=randomUUID(),workId=randomUUID(),chapterId=randomUUID(),episodeId=randomUUID();
  const entityId=randomUUID(),pageId=randomUUID(),page2Id=randomUUID(),panelId=randomUUID(),panel2Id=randomUUID(),refId=randomUUID();
  await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)',[userId,`${userId}@example.invalid`]);
  await pool.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,30)',[userId]);
  await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Acceptance work')",[workId,userId]);
  await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)',[chapterId,workId]);
  await pool.query('INSERT INTO episodes(id,chapter_id,"order",title,story_input_mode,story_full_draft) VALUES($1,$2,1,$3,$4,$5)',
    [episodeId,chapterId,'Red hair episode','full','原本では黒髪の主人公が教室で振り返る。']);
  await pool.query("INSERT INTO entities(id,work_id,user_id,entity_type,name,structured_fields,status) VALUES($1,$2,$3,'character','主人公',$4::jsonb,'ready')",
    [entityId,workId,userId,JSON.stringify({hair:{color:'black',length:'short'}})]);
  await pool.query(`INSERT INTO reference_sets(entity_id,reference_images,primary_ref_id,status) VALUES($1,$2::jsonb,$3,'ready')`,
    [entityId,JSON.stringify([{ref_id:refId,s3_key:`saved/${userId}/entities/${entityId}/${refId}.png`,cdn_url:'https://old.invalid/ref.png',source:'upload',
      image_model:GPT_IMAGE_25_SUNBURST,provider_model_id:GPT_IMAGE_25_SUNBURST_SNAPSHOT,provider:'openai',created_at:new Date().toISOString()}]),refId]);
  await pool.query(`INSERT INTO pages(id,episode_id,page_number,status,generated_image,generation_mode,layout_config)
    VALUES($1,$2,1,'generated',$3::jsonb,'standard',$4::jsonb)`,[pageId,episodeId,JSON.stringify({s3_key:'official/original.png',cdn_url:null,generation_mode:'standard',generated_at:new Date().toISOString()}),
    JSON.stringify({type:'template',template_id:'splash_1'})]);
  await pool.query(`INSERT INTO pages(id,episode_id,page_number,status,generated_image,generation_mode,layout_config)
    VALUES($1,$2,2,'generated',$3::jsonb,'standard',$4::jsonb)`,[page2Id,episodeId,JSON.stringify({s3_key:'official/second.png',cdn_url:null,generation_mode:'standard',generated_at:new Date().toISOString()}),
    JSON.stringify({type:'template',template_id:'splash_1'})]);
  await pool.query(`INSERT INTO panels(id,page_id,"order",situation_text,entities) VALUES($1,$2,1,$3,$4::jsonb)`,
    [panelId,pageId,'主人公が朝の教室で振り返る',JSON.stringify([{entity_id:entityId,state_id:null,role:'primary',expression:'calm',action:'standing_firm',position:'center'}])]);
  await pool.query(`INSERT INTO panel_frames(page_id,panel_id,vertices,reading_order) VALUES($1,$2,$3::jsonb,1)`,
    [pageId,panelId,JSON.stringify([{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}])]);
  await pool.query(`INSERT INTO panels(id,page_id,"order",situation_text,entities) VALUES($1,$2,1,$3,$4::jsonb)`,
    [panel2Id,page2Id,'主人公が放課後の廊下を歩く',JSON.stringify([{entity_id:entityId,state_id:null,role:'primary',expression:'calm',action:'standing_firm',position:'center'}])]);
  await pool.query(`INSERT INTO panel_frames(page_id,panel_id,vertices,reading_order) VALUES($1,$2,$3::jsonb,1)`,
    [page2Id,panel2Id,JSON.stringify([{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}])]);
  const runtimeRepository=(await import('../../src/repositories/AgentRepository.js')).PostgresAgentRepository;
  const chat=await new runtimeRepository(testDatabase(pool)).resolveChat({actorUserId:userId,organizationId:null,scope:{type:'work',id:workId}});
  return{userId,workId,episodeId,entityId,pageId,page2Id,panelId,chatId:chat.id};
}

async function claim(repository:{claimNextRun(input:{workerId:string;leaseDurationMs:number}):Promise<import('../../src/services/agent/AgentRepository.js').AgentRunClaim|null>},runId:string){
  const value=await repository.claimNextRun({workerId:'acceptance-worker',leaseDurationMs:120_000});
  if(value===null||value.run.id!==runId)throw new Error('Expected run was not claimable');
  return value;
}
async function officialKey(pool:Pool,pageId:string):Promise<string|null>{
  return (await pool.query(`SELECT generated_image->>'s3_key' AS key FROM pages WHERE id=$1`,[pageId])).rows[0]?.key??null;
}
async function frameRight(pool:Pool,pageId:string):Promise<number>{
  const vertices=(await pool.query<{vertices:Array<{x:number;y:number}>}>('SELECT vertices FROM panel_frames WHERE page_id=$1 ORDER BY reading_order LIMIT 1',[pageId])).rows[0]?.vertices;
  if(vertices===undefined)throw new Error('Expected a panel frame');
  return vertices[1]!.x;
}
async function referenceState(pool:Pool,entityId:string):Promise<{status:string;images:unknown[];primaryRefId:string|null}>{
  const row=(await pool.query<{status:string;reference_images:unknown;primary_ref_id:string|null}>(
    'SELECT status,reference_images,primary_ref_id FROM reference_sets WHERE entity_id=$1',[entityId])).rows[0];
  if(row===undefined)throw new Error('Expected an entity reference set');
  return{status:row.status,images:Array.isArray(row.reference_images)?row.reference_images:[],primaryRefId:row.primary_ref_id};
}
async function billing(pool:Pool,userId:string):Promise<{credits:number;debits:number;jobs:number}>{
  return (await pool.query(`SELECT balance.purchased_credits AS credits,
    (SELECT count(*)::int FROM credit_ledger WHERE user_id=$1 AND type='consume') AS debits,
    (SELECT count(*)::int FROM generation_jobs WHERE user_id=$1) AS jobs FROM credit_balances balance WHERE user_id=$1`,[userId])).rows[0];
}
function createPageWorker(database:DatabaseClient&TransactionRunner,images:AgentImageStoragePort,rendered:RenderPageImageInput[]):PageGenerationWorkerService{
  return new PageGenerationWorkerService(
    new PostgresPageGenerationExecutionRepository(database),
    {buildPagePrompt:async()=>{throw new Error('accepted quote must provide the frozen prompt');}},
    new PassthroughPagePromptCompiler(),
    {assertRenderableState:async()=>{},buildInputImages:async()=>{throw new Error('accepted quote must provide frozen images');}},
    {buildPlan:async()=> 'Keep the approved layout and character identity.'},
    {render:async(input)=>{rendered.push(input);return{imageData:png,mimeType:'image/png',openaiRequestId:'local-layout-review-image',costUsd:0,
      imageModel:GPT_IMAGE_25_SUNBURST,providerModelId:GPT_IMAGE_25_SUNBURST_SNAPSHOT,provider:'openai'};}},
    {store:async()=>{throw new Error('agent jobs must not use official page storage');}},
    new CreditService(new PostgresCreditRepository(database,database)),true,undefined,
    new PostgresGenerationJobRepository(database),
    new QuotedGenerationInputs(database,GPT_IMAGE_25_SUNBURST_SNAPSHOT,{loadByS3Key:async()=>({imageData:png,mimeType:'image/png'})},new LayoutGuideImageRenderer()),
    GPT_IMAGE_25_SUNBURST_SNAPSHOT,{audit:async()=>({verdict:'pass',directives:[]})},
    {loadByS3Key:async()=>({imageData:png,mimeType:'image/png'})},images,
  );
}
function createEntityWorker(database:DatabaseClient&TransactionRunner,images:AgentImageStoragePort,
  generatedInputs:Array<{prompt:string;inputImages:Array<{dataUrl:string}>}>):EntityGenerationWorkerService{
  const jobs=new PostgresGenerationJobRepository(database);
  return new EntityGenerationWorkerService(
    new PostgresEntityGenerationExecutionRepository(database),new PostgresEntityRepository(database),new EntityReferencePromptBuilder(),
    new PassthroughEntityReferencePromptCompiler(),{generateCandidates:async(input)=>{generatedInputs.push(input);return{
      candidates:[{imageData:png,mimeType:'image/png'}],openaiRequestId:'local-entity-review-image',costUsd:0,
      imageModel:GPT_IMAGE_25_SUNBURST,providerModelId:GPT_IMAGE_25_SUNBURST_SNAPSHOT,provider:'openai',
    };}},
    {storeImportedImage:async()=>{throw new Error('agent entity generation must not use import storage');},
      storeGeneratedCandidate:async()=>{throw new Error('agent entity generation must not use official candidate storage');},
      finalizeReferenceImage:async()=>{throw new Error('worker must not finalize an official reference');}},
    new CreditService(new PostgresCreditRepository(database,database)),{loadByS3Key:async()=>({imageData:png,mimeType:'image/png'})},
    GPT_IMAGE_25_SUNBURST_SNAPSHOT,true,undefined,jobs,undefined,
    new QuotedGenerationInputs(database,GPT_IMAGE_25_SUNBURST_SNAPSHOT,{loadByS3Key:async()=>({imageData:png,mimeType:'image/png'})},new LayoutGuideImageRenderer()),
    jobs,images,
  );
}
function createReferenceHumanActions(database:DatabaseClient&TransactionRunner,images:AgentImageStoragePort):AgentHumanActionService{
  const jobs=new PostgresGenerationJobRepository(database);
  const artifactRepository=new PostgresAgentArtifactRepository(database);
  const artifacts=new AgentArtifactService(artifactRepository,images);
  const referenceStorage={storeImportedImage:async()=>{throw new Error('unexpected import');},
    storeGeneratedCandidate:async()=>{throw new Error('unexpected legacy candidate');},
    finalizeReferenceImage:async(input:{userId:string;entityId:string;refId:string})=>({
      s3Key:`saved/${input.userId}/entities/${input.entityId}/${input.refId}.png`,cdnUrl:'https://saved.invalid/reference.png',
    })};
  const references=new EntityReferenceService(new PostgresEntityRepository(database),jobs,
    new CreditService(new PostgresCreditRepository(database,database)),{analyze:async()=>{throw new Error('unexpected analysis');}},referenceStorage,
    {enqueue:async()=>{throw new Error('unexpected legacy queue');}},{perUser:1,global:1},false);
  return new AgentHumanActionService({repository:new PostgresAgentHumanActionRepository(),artifacts,artifactRepository,references,
    undo:{} as unknown as AgentUndoService});
}
function testDatabase(pool:Pool):DatabaseClient&TransactionRunner{return{
  query:<T extends QueryResultRow=QueryResultRow>(sql:string,values?:readonly unknown[]):Promise<QueryResult<T>>=>pool.query<T>(sql,values?[...values]:undefined),
  transaction:async<T>(work:(client:DatabaseClient)=>Promise<T>):Promise<T>=>{
    const client=await pool.connect();try{await client.query('BEGIN');const result=await work({query:<R extends QueryResultRow=QueryResultRow>(sql:string,values?:readonly unknown[])=>client.query<R>(sql,values?[...values]:undefined)});await client.query('COMMIT');return result;}
    catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  },
};}
