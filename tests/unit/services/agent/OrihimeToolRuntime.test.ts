import type { AgentCreativeRevisionPort } from '../../../../src/services/agent/AgentCreativeToolService.js';
import { PostgresGenerationJobRepository } from '../../../../src/repositories/GenerationJobRepository.js';
import type { GenerationJob } from '../../../../src/domain/types/job.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOrihimeToolRuntime, type OrihimeToolRuntimeDependencies } from '../../../../src/infrastructure/agent/OrihimeToolRuntime.js';
import { parseEnv } from '../../../../src/lib/env.js';
import type { DatabaseClient, TransactionRunner } from '../../../../src/lib/db.js';
import { PostgresAgentRepository } from '../../../../src/repositories/AgentRepository.js';
import { OpenAIClient } from '../../../../src/infrastructure/openai/OpenAIClient.js';
import { PostgresEntityStateReferenceRepository } from '../../../../src/repositories/EntityStateReferenceRepository.js';

function fixture(overrides: Partial<OrihimeToolRuntimeDependencies> = {}) {
  const query = vi.fn(async () => ({rows:[],rowCount:0}));
  const database = {query,transaction:vi.fn()} as unknown as DatabaseClient & TransactionRunner;
  const repository = new PostgresAgentRepository(database);
  const enqueueJob = vi.fn(async () => ({messageId:'message-1'}));
  const runtime = createOrihimeToolRuntime({environment:parseEnv({ENTITY_STATE_REFERENCE_GENERATION_ENABLED:'true'}),database,profile:'canonical',repository,
    client:new OpenAIClient({apiKey:'unit-test-key',baseUrl:'https://api.openai.com/v1',timeoutMs:1000}), imageLoader:{loadByS3Key:vi.fn()},
    artifacts:{get:vi.fn(),upload:vi.fn(),saveTrustedImage:vi.fn(),prepareUploadedReference:vi.fn(),commitUploadedReference:vi.fn()},messages:{appendAttachment:vi.fn()}, generationQueue:{enqueueJob},
    entityImageStorage:{storeImportedImage:vi.fn(),storeGeneratedCandidate:vi.fn(),finalizeReferenceImage:vi.fn(),finalizeStateReferenceImage:vi.fn()},
    finalPageImageStorage:{finalizePageImage:vi.fn(),storeFinalPageImage:vi.fn()},pageBalloonComposer:{compose:vi.fn()},...overrides});
  return {runtime,query,repository,enqueueJob};
}

describe('Orihime tool production composition',()=>{
  afterEach(()=>vi.restoreAllMocks());
  it('applyのrevisionは渡されたtransaction clientを使い通常DBへ逃げない',async()=>{
    let revisions: AgentCreativeRevisionPort | undefined;
    const f=fixture({additionalActionFactory:(value)=>{revisions=value;return [];}});
    const marker=new Error('injected transaction');
    const query=vi.fn(async()=>{throw marker;});
    await expect(revisions!.read({actorUserId:'11111111-1111-4111-8111-111111111111',organizationId:null,workId:'22222222-2222-4222-8222-222222222222'},
      {operation:'autofill_episode_characters',target_id:'33333333-3333-4333-8333-333333333333',payload:{include_appearance_review:false}},{query})).rejects.toBe(marker);
    expect(query).toHaveBeenCalled();expect(f.query).not.toHaveBeenCalled();
  });
  it('画像jobのretryは提案価格確認時点で拒否し新しい画像生成承認へ誘導する',async()=>{
    const f=fixture();
    const job:GenerationJob={id:'33333333-3333-4333-8333-333333333333',userId:'user',jobType:'page_generate',status:'failed',
      generationMode:null,creditCost:1,params:{},result:null,sqsMessageId:null,openaiRequestId:null,errorMessage:'provider timeout',retryCount:0,
      createdAt:new Date(),startedAt:null,completedAt:null,expiresAt:null,cancelRequestedAt:null,cancelRequestedBy:null,cancelledAt:null,commitStartedAt:null};
    vi.spyOn(PostgresGenerationJobRepository.prototype,'findByIdAndUserId').mockResolvedValue(job);
    await expect(f.runtime.pricing.quote({scope:{actorUserId:'user',organizationId:null,workId:'work'},baseRevision:'base',
      command:{operation:'execute_work_action',target_id:job.id,payload:{action:'retry_job',job_id:job.id}}})).rejects.toMatchObject({code:'VALIDATION_ERROR'});
    expect(f.enqueueJob).not.toHaveBeenCalled();
  });
  it('構築時にDBへアクセスせず注入した依存だけで既存toolを構成する',()=>{
    const f=fixture();expect(f.query).not.toHaveBeenCalled();expect(f.runtime.actions.execute).toBeTypeOf('function');
  });
  it('default compositionがfenced state reference生成の既存価格を提案へ固定する',async()=>{
    vi.spyOn(PostgresEntityStateReferenceRepository.prototype,'findContextByIdAndUserId').mockResolvedValue({
      entityId:'33333333-3333-4333-8333-333333333333',workId:'22222222-2222-4222-8222-222222222222',
      entityOwnerUserId:'11111111-1111-4111-8111-111111111111',entityType:'character',entityName:'人物',
      entityFreeDescription:null,entityStructuredFields:{},entityPromptSupplement:null,entityStatus:'ready',
      stateId:'44444444-4444-4444-8444-444444444444',stateName:'負傷',stateDescription:'頬に傷',
      stateRevision:'state:1',baseReference:{refId:'base-1',s3Key:'saved/owner/entity/base.png',storageOwnerUserId:'11111111-1111-4111-8111-111111111111'},referenceImage:null,
    });
    const f=fixture();
    await expect(f.runtime.pricing.quote({
      scope:{actorUserId:'11111111-1111-4111-8111-111111111111',organizationId:null,workId:'22222222-2222-4222-8222-222222222222'},
      baseRevision:'entity:1',command:{operation:'execute_work_action',target_id:'33333333-3333-4333-8333-333333333333',
        payload:{action:'generate_entity_state_reference',state_id:'44444444-4444-4444-8444-444444444444'}},
    })).resolves.toEqual({amountCredits:1});
  });
  it('失われたcreative queue送信は同じjob IDで通常queueへ再送し注入DBへmessage IDを保存する',async()=>{
    const f=fixture();vi.spyOn(f.repository,'listMissingCreativeDispatches').mockResolvedValue([{jobId:'11111111-1111-4111-8111-111111111111',jobType:'episode_story_autofill',actorUserId:'user',organizationId:null,episodeId:'episode',language:'ja',protocolVersion:2}]);
    await expect(f.runtime.creativeDispatcher.recoverMissing(10)).resolves.toBe(1);
    expect(f.enqueueJob).toHaveBeenCalledWith({jobId:'11111111-1111-4111-8111-111111111111',jobType:'episode_story_autofill'});
    expect(f.query).toHaveBeenCalledWith(expect.stringContaining('sqs_message_id'),expect.arrayContaining(['message-1']));
  });
});
