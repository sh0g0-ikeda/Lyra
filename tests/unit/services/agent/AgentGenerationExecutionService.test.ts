import { describe,expect,it,vi } from 'vitest';
import { AgentGenerationExecutionService, type AgentGenerationTargetRevisionPort } from '../../../../src/services/agent/AgentGenerationExecutionService.js';
import type { AgentGenerationExecutionContext } from '../../../../src/services/agent/AgentOperationService.js';
import type { PostgresAgentArtifactRepository } from '../../../../src/repositories/AgentArtifactRepository.js';
import type { AgentArtifactService } from '../../../../src/services/agent/AgentArtifactService.js';
import type { AgentGenerationService } from '../../../../src/services/agent/AgentGenerationService.js';
import type { AgentPlannerPort } from '../../../../src/services/agent/AgentPlanner.js';
import type { GenerationJob } from '../../../../src/domain/types/job.js';
import type { GenerationQuotePlan } from '../../../../src/domain/types/generationQuote.js';
import { canonicalHash } from '../../../../src/domain/agent/AgentPolicy.js';

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

describe('AgentGenerationExecutionService',()=>{
  it('承認額と一致するquoteだけをcandidateへbindしてjob待機にする',async()=>{
    const create=vi.fn().mockResolvedValue({});
    const begin=vi.fn().mockResolvedValue({quoteId:id(20),amountCredits:3,inputRevision:'input',imageModel:'gpt-image-2'});
    const accept=vi.fn().mockResolvedValue({jobId:id(21)});
    const service=build({create,begin,accept});
    await expect(service.execute(context())).resolves.toMatchObject({kind:'waiting_job',jobId:id(21),attemptNumber:0,purpose:'initial'});
    expect(begin).toHaveBeenCalledWith(expect.objectContaining({leaseToken:id(9)}),expect.objectContaining({operation:'page_regenerate'}),expect.any(String),
      {instructions:'make it bright',sourceArtifactIds:[id(15)]});
    expect(accept).toHaveBeenCalledTimes(1);
  });

  // audit04 cleanup boundary: a short-lived quote receipt is not the source of
  // truth for human-approved commercial terms. Missing/changed model binding
  // must re-propose, while an already accepted durable job is always replayed.
  it('receipt保存前にruntime modelが承認時から変わればquoteを発行せず再承認に戻す',async()=>{
    const begin=vi.fn(),accept=vi.fn();
    const input=context();
    input.approvedGenerationTerms={imageModel:'approved-image-model',amountCredits:3};
    const service=build({begin,accept});
    await expect(service.execute(input)).resolves.toMatchObject({kind:'additional_credit'});
    expect(begin).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it('model bindingのない旧proposalは未acceptなら現行modelを推測せず再承認に戻す',async()=>{
    const begin=vi.fn(),accept=vi.fn();
    const input=context();
    input.approvedGenerationTerms=null;
    const service=build({begin,accept});
    await expect(service.execute(input)).resolves.toMatchObject({kind:'additional_credit'});
    expect(begin).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it('新規quoteが承認済みmodelと異なれば同額でもacceptせず再承認に戻す',async()=>{
    const begin=vi.fn().mockResolvedValue({quoteId:id(20),amountCredits:3,inputRevision:'input',imageModel:'changed-image-model'});
    const accept=vi.fn();
    const service=build({begin,accept});
    await expect(service.execute(context())).resolves.toMatchObject({kind:'additional_credit'});
    expect(begin).toHaveBeenCalledOnce();
    expect(accept).not.toHaveBeenCalled();
  });

  it('旧proposalでもaccept済みjobがstepに保存済みならmodel bindingなしで既存jobを再利用する',async()=>{
    const begin=vi.fn(),accept=vi.fn();
    const input=context([{stepId:id(8),jobId:id(21),status:'queued',attemptNumber:0,purpose:'initial'}]);
    input.approvedGenerationTerms=null;
    const service=build({begin,accept,findByGenerationJob:vi.fn().mockResolvedValue(record()),findJob:vi.fn().mockResolvedValue({id:id(21),status:'queued'})});
    await expect(service.execute(input)).resolves.toMatchObject({kind:'waiting_job',jobId:id(21)});
    expect(begin).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it('初回生成で承認後にpage全体revisionが変わっていればquoteを発行しない',async()=>{
    const begin=vi.fn();
    const service=build({begin,approvedBase:generationBase({targetRevision:'external-page-revision'})});
    await expect(service.execute(context())).rejects.toMatchObject({code:'RESOURCE_STALE'});
    expect(begin).not.toHaveBeenCalled();
  });

  it('承認後のキャラまたは共有参照の変更は価格が同じでもquoteを発行しない',async()=>{
    const begin=vi.fn();
    const service=build({begin,approvedBase:generationBase({entities:[{
      entityId:id(40),entityRevision:'external-entity',referenceFingerprint:'external-reference',referenceTargetRevision:'external-target',
    }]})});
    await expect(service.execute(context())).rejects.toMatchObject({code:'RESOURCE_STALE'});
    expect(begin).not.toHaveBeenCalled();
  });

  it('quote発行中に承認済みinputが変わった場合はacceptと課金へ進まない',async()=>{
    const begin=vi.fn().mockResolvedValue({quoteId:id(20),amountCredits:3,inputRevision:'input',imageModel:'gpt-image-2'});
    const accept=vi.fn();
    const approved=vi.fn()
      .mockResolvedValueOnce(generationBase())
      .mockResolvedValueOnce(generationBase({targetRevision:'changed-during-quote'}));
    const service=build({begin,accept,approved});
    await expect(service.execute(context())).rejects.toMatchObject({code:'RESOURCE_STALE'});
    expect(begin).toHaveBeenCalledOnce();
    expect(accept).not.toHaveBeenCalled();
  });

  it('同じ承認済み依頼の先行entity変更はafterRevisionと現在版が厳密一致する場合だけ許可する',async()=>{
    const begin=vi.fn().mockResolvedValue({quoteId:id(20),amountCredits:3,inputRevision:'input',imageModel:'gpt-image-2'});
    const input=context();
    input.dependencySteps=[{...input.step,id:id(41),proposalItemId:id(42),operation:'update_entity',targetType:'entity',targetId:id(40),
      status:'completed',afterRevision:'same-run-entity'}];
    const service=build({begin,accept:vi.fn().mockResolvedValue({jobId:id(21)}),approvedBase:generationBase({entities:[{
      entityId:id(40),entityRevision:'same-run-entity',referenceFingerprint:'approved-reference',referenceTargetRevision:'approved-target',
    }]})});
    await expect(service.execute(input)).resolves.toMatchObject({kind:'waiting_job'});
    expect(begin).toHaveBeenCalledOnce();
  });

  it('参照採用後の外部entity変更は参照fingerprintが同じでもtarget revision不一致で拒否する',async()=>{
    const begin=vi.fn();
    const input=context();
    input.dependencySteps=[{...input.step,id:id(43),proposalItemId:id(44),operation:'generate_reference',targetType:'entity',targetId:id(40),
      status:'completed',afterRevision:'reference-before-external-entity'}];
    const service=build({begin,approvedBase:generationBase({entities:[{
      entityId:id(40),entityRevision:'external-entity',referenceFingerprint:'adopted-reference',referenceTargetRevision:'after-external-entity',
    }]}),dependencyReferenceRevisions:{[id(40)]:{targetRevision:'reference-before-external-entity',fingerprint:'adopted-reference'}}});
    await expect(service.execute(input)).rejects.toMatchObject({code:'RESOURCE_STALE'});
    expect(begin).not.toHaveBeenCalled();
  });

  it('新規entityはcreate receiptが一致しても外部参照が追加済みなら生成を始めない',async()=>{
    const begin=vi.fn();
    const input=context();
    input.command={operation:'generate_reference',target_id:id(2),payload:{instructions:'make a reference',source_artifact_ids:[],created_by_item:id(42)}};
    input.expectedRevision='created-entity';
    input.approvedGenerationBase=generationBase({targetRevision:'approved-work',entities:[]});
    input.dependencySteps=[{...input.step,id:id(41),proposalItemId:id(42),operation:'create_entity',targetType:'work',targetId:id(2),
      status:'completed',afterRevision:'created-entity',result:{entity_id:id(40)}}];
    const service=build({begin,approvedBase:generationBase({targetRevision:'created-entity',entities:[{
      entityId:id(40),entityRevision:'created-entity',referenceFingerprint:'externally-added-reference',referenceTargetRevision:'external-reference-target',
    }]})});
    await expect(service.execute(input)).rejects.toMatchObject({code:'RESOURCE_STALE'});
    expect(begin).not.toHaveBeenCalled();
  });

  it('新規entityのcreate receiptとempty referenceが厳密一致する場合は初回参照生成を許可する',async()=>{
    const begin=vi.fn().mockResolvedValue({quoteId:id(20),amountCredits:3,inputRevision:'input',imageModel:'gpt-image-2'});
    const input=context();
    input.command={operation:'generate_reference',target_id:id(2),payload:{instructions:'make a reference',source_artifact_ids:[],created_by_item:id(42)}};
    input.expectedRevision='created-entity';
    input.approvedGenerationBase=generationBase({targetRevision:'approved-work',entities:[]});
    input.dependencySteps=[{...input.step,id:id(41),proposalItemId:id(42),operation:'create_entity',targetType:'work',targetId:id(2),
      status:'completed',afterRevision:'created-entity',result:{entity_id:id(40)}}];
    const empty=canonicalHash({entity_id:id(40),images:[],primary_ref_id:null,status:'empty'});
    const service=build({begin,accept:vi.fn().mockResolvedValue({jobId:id(21)}),approvedBase:generationBase({targetRevision:'created-entity',entities:[{
      entityId:id(40),entityRevision:'created-entity',referenceFingerprint:empty,referenceTargetRevision:'created-reference-target',
    }]})});
    await expect(service.execute(input)).resolves.toMatchObject({kind:'waiting_job'});
  });

  it('完了candidateを実画像reviewして採用待ちへ進める',async()=>{
    const setReview=vi.fn().mockResolvedValue(view({review:{passed:true,issues:[]}}));
    const service=build({
      findByGenerationJob:vi.fn().mockResolvedValue(record()),
      get:vi.fn().mockResolvedValue(view()),review:setReview,
      findJob:vi.fn().mockResolvedValue({id:id(21),status:'completed'}),
      reviewer:vi.fn().mockResolvedValue({passed:true,issues:[],correction:''}),
    });
    await expect(service.execute(context([{stepId:id(8),jobId:id(21),status:'completed',attemptNumber:0,purpose:'initial'}])))
      .resolves.toMatchObject({kind:'waiting_adoption',artifactId:id(16),result:{review:{passed:true,issues:[]}}});
    expect(setReview).toHaveBeenCalledTimes(1);
  });

  // Design: image review may observe only the immutable snapshot accepted for
  // this exact paid generation job. It must never rebuild context from a newer
  // mutable page, silently omit saved composition/dialogue/cast, or add a
  // previous-page image that the approved generation did not receive.
  it('完了candidateの画像reviewに承認済み生成snapshotのページ文脈と実参照を渡す',async()=>{
    const reviewer=vi.fn().mockResolvedValue({passed:true,issues:[],correction:''});
    const service=build({
      findByGenerationJob:vi.fn().mockResolvedValue(record()),get:vi.fn().mockResolvedValue(view()),
      review:vi.fn().mockResolvedValue(view({review:{passed:true,issues:[]}})),
      findJob:vi.fn().mockResolvedValue({id:id(21),status:'completed'}),reviewer,
    });
    await service.execute(context([{stepId:id(8),jobId:id(21),status:'completed',attemptNumber:0,purpose:'initial'}]));
    expect(reviewer).toHaveBeenCalledWith(expect.objectContaining({
      context:expect.objectContaining({target:{type:'page',id:id(6),inputRevision:'input'},page:expect.objectContaining({
        compilerBrief:expect.stringContaining('二人を左右に配置'),previousPageImageSupplied:false,
      })}),references:[expect.objectContaining({id:id(15),url:'https://example.invalid/signed-reference'})],
    }));
  });

  it('承認済み生成snapshotがないlegacy jobはreview・再生成・追加課金せずfail closedする',async()=>{
    const reviewer=vi.fn(),setReview=vi.fn();
    const service=build({findByGenerationJob:vi.fn().mockResolvedValue(record()),get:vi.fn().mockResolvedValue(view()),
      review:setReview,findJob:vi.fn().mockResolvedValue({id:id(21),status:'completed'}),reviewer,
      reviewPlan:null});
    await expect(service.execute(context([{stepId:id(8),jobId:id(21),status:'completed',attemptNumber:0,purpose:'initial'}])))
      .rejects.toMatchObject({code:'IMAGE_REVIEW_CONTEXT_UNAVAILABLE',statusCode:409});
    expect(reviewer).not.toHaveBeenCalled();expect(setReview).not.toHaveBeenCalled();
  });

  it('再開時は同stepの未accept candidateとdurable quoteを再利用する',async()=>{
    const begin=vi.fn(),create=vi.fn(),accept=vi.fn().mockResolvedValue({jobId:id(21)});
    const pending={...record(),generationJobId:null,s3Key:null,sizeBytes:1,sourceArtifactIds:[id(15)]};
    const service=build({begin,create,accept,pending,receipt:{quoteId:id(20),quoteToken:'token',artifactId:id(16),requestKey:null,acceptedJobId:null,
      amountCredits:3,inputRevision:'input',imageModel:'gpt-image-2',expiresAt:new Date(Date.now()+60_000)}});
    await expect(service.execute(context())).resolves.toMatchObject({kind:'waiting_job',jobId:id(21)});
    expect(create).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
  });

  // audit04: only an expired, unaccepted quote with the exact approved commercial/input tuple may be replaced.
  it('再開時の期限切れ未accept quoteは同一条件の新quoteに差し替えて1度だけacceptする',async()=>{
    const begin=vi.fn(),create=vi.fn(),accept=vi.fn().mockResolvedValue({jobId:id(22)});
    const refreshExpired=vi.fn().mockResolvedValue({kind:'ready',quote:{quoteId:id(21),amountCredits:3,inputRevision:'input',imageModel:'gpt-image-2'}});
    const pending={...record(),generationJobId:null,s3Key:null,sizeBytes:1,sourceArtifactIds:[id(15)]};
    const service=build({begin,create,accept,refreshExpired,pending,receipt:{quoteId:id(20),quoteToken:'token',artifactId:id(16),requestKey:null,acceptedJobId:null,
      amountCredits:3,inputRevision:'input',imageModel:'gpt-image-2',expiresAt:new Date(Date.now()-60_000)}});
    await expect(service.execute(context())).resolves.toMatchObject({kind:'waiting_job',jobId:id(22),result:{quote_id:id(21)}});
    expect(refreshExpired).toHaveBeenCalledOnce();
    expect(begin).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalledOnce();
  });

  it('期限切れquoteの再発行で価格・input・modelが変わればacceptせず再承認に戻す',async()=>{
    const accept=vi.fn();
    const refreshExpired=vi.fn().mockResolvedValue({kind:'changed'});
    const pending={...record(),generationJobId:null,s3Key:null,sizeBytes:1,sourceArtifactIds:[id(15)]};
    const service=build({accept,refreshExpired,pending,receipt:{quoteId:id(20),quoteToken:'token',artifactId:id(16),requestKey:null,acceptedJobId:null,
      amountCredits:3,inputRevision:'input',imageModel:'gpt-image-2',expiresAt:new Date(Date.now()-60_000)}});
    await expect(service.execute(context())).resolves.toMatchObject({kind:'additional_credit'});
    expect(accept).not.toHaveBeenCalled();
  });

  it('review不合格は同額でも自動課金せずcorrection付き追加承認を返す',async()=>{
    const service=build({findByGenerationJob:vi.fn().mockResolvedValue(record()),get:vi.fn().mockResolvedValue(view()),
      review:vi.fn().mockResolvedValue(view({review:{passed:false,issues:['face']}})),findJob:vi.fn().mockResolvedValue({id:id(21),status:'completed'}),
      reviewer:vi.fn().mockResolvedValue({passed:false,issues:['face'],correction:'fix the face'})});
    const result=await service.execute(context([{stepId:id(8),jobId:id(21),status:'completed',attemptNumber:0,purpose:'initial'}]));
    expect(result).toMatchObject({kind:'additional_credit',plan:{operations:[{command:{payload:{instructions:expect.stringContaining('fix the face'),source_artifact_ids:[id(15),id(16)]}}}]}});
  });

  it('追加承認後でも元候補からpage内容が変わっていれば再生成を開始しない',async()=>{
    const service=build({get:vi.fn().mockResolvedValue(view({review:{passed:false,issues:['face']},targetRevision:'target-r0'})),
      pageTarget:{targetRevision:'target-r1',operation:'page_regenerate'}});
    const input=context();
    input.continuationSteps=[{...input.step,result:{artifact_id:id(16)}}];
    await expect(service.execute(input)).rejects.toMatchObject({code:'RESOURCE_STALE'});
  });
});

function build(overrides:Record<string,unknown>){
  const repository={create:overrides.create??vi.fn(),findByGenerationJob:overrides.findByGenerationJob??vi.fn(),
    findPendingForStep:vi.fn().mockResolvedValue(overrides.pending??null),findQuoteReceiptForArtifact:vi.fn().mockResolvedValue(overrides.receipt??null)} as unknown as PostgresAgentArtifactRepository;
  const artifacts={get:overrides.get??vi.fn(),review:overrides.review??vi.fn(),listByIds:vi.fn().mockResolvedValue([])} as unknown as AgentArtifactService;
  const generation={begin:overrides.begin??vi.fn(),refreshExpired:overrides.refreshExpired??vi.fn(),accept:overrides.accept??vi.fn()} as unknown as AgentGenerationService;
  const findJob=(overrides.findJob??vi.fn()) as (jobId:string,userId:string,organizationId?:string|null)=>Promise<unknown>;
  const review=(overrides.reviewer??vi.fn()) as AgentPlannerPort['review'];
  const approvedBase=(overrides.approvedBase??generationBase()) as Awaited<ReturnType<AgentGenerationTargetRevisionPort['approved']>>;
  return new AgentGenerationExecutionService(repository,artifacts,generation,
    {findByIdAndUserId:async(jobId,userId,organizationId)=>(await findJob(jobId,userId,organizationId)) as GenerationJob|null},
    {findAcceptedPlan:vi.fn().mockResolvedValue(Object.prototype.hasOwnProperty.call(overrides,'reviewPlan')?overrides.reviewPlan:pagePlan()),
      signedUrl:vi.fn().mockResolvedValue('https://example.invalid/signed-reference')}, {review},
    {page:vi.fn().mockResolvedValue(overrides.pageTarget??{targetRevision:'target-r1',operation:'page_regenerate'}),entity:vi.fn().mockResolvedValue('entity-r1'),
      approved:(overrides.approved as AgentGenerationTargetRevisionPort['approved']|undefined)??vi.fn<AgentGenerationTargetRevisionPort['approved']>().mockResolvedValue(approvedBase),
      dependencyReferenceRevisions:vi.fn().mockResolvedValue(overrides.dependencyReferenceRevisions??{})},'gpt-image-2');
}
function context(jobs:AgentGenerationExecutionContext['jobs']=[]):AgentGenerationExecutionContext{return{
  scope:{actorUserId:id(1),organizationId:null,workId:id(2)},
  chat:{id:id(3),workId:id(2),scope:{type:'work',id:id(2)},maxSelfRegenerations:2,settingsVersion:1,createdAt:new Date(),updatedAt:new Date()},
  claim:{reclaimed:false,run:{id:id(4),chatId:id(3),requestMessageId:id(5),actorUserId:id(1),organizationId:null,status:'running',waitReason:null,stateVersion:1,
    processingToken:id(9),leaseExpiresAt:new Date(Date.now()+60000),cancelRequestedAt:null,cancelRequestedBy:null,completedAt:null,errorCode:null,partialInfo:{},createdAt:new Date(),updatedAt:new Date()},leaseToken:id(9)},
  step:{id:id(8),runId:id(4),proposalItemId:id(7),ordinal:0,label:'generate',operation:'generate_page',targetType:'page',targetId:id(6),
    idempotencyKey:id(8),status:'running',beforeRevision:null,afterRevision:null,result:null,errorCode:null},
  item:{id:id(7),proposalId:id(30),ordinal:0,operation:'generate_page',targetType:'page',targetId:id(6),baseRevision:'base',label:'generate',
    beforeSummary:'',afterSummary:'',amountCredits:3,dependsOn:[],command:{}},
  command:{operation:'generate_page',target_id:id(6),payload:{instructions:'make it bright',source_artifact_ids:[id(15)],render_style:'color',source_candidate_items:[]}},
  dependencySteps:[],continuationSteps:[],approvedAmountCredits:3,
  approvedGenerationTerms:{imageModel:'gpt-image-2',amountCredits:3},
  expectedRevision:'base',approvedGenerationBase:generationBase(),jobs,
};}
function generationBase(overrides:{targetRevision?:string;entities?:Array<{
  entityId:string;entityRevision:string;referenceFingerprint:string|null;referenceTargetRevision:string|null;
}>}={}){
  return{targetRevision:overrides.targetRevision??'base',entities:overrides.entities??[{
    entityId:id(40),entityRevision:'approved-entity',referenceFingerprint:'approved-reference',referenceTargetRevision:'approved-target',
  }]};
}
function record(){return{id:id(16),chatId:id(3),runId:id(4),stepId:id(8),generationJobId:id(21),actorUserId:id(1),organizationId:null,workId:id(2),
  kind:'candidate',status:'candidate',purpose:'result',revision:1,targetType:'page',targetId:id(6),targetRevision:'target-r1',generationInputRevision:'input',sourceArtifactIds:[id(15)],regenerationCount:0,
  provenance:{},review:null,s3Key:'candidate.png',thumbnailS3Key:null,mimeType:'image/png',sizeBytes:10,uploadState:'ready',clientRequestId:null,contentSha256:null,adoptionKey:null,createdAt:new Date(),retainedUntil:null};}
function view(overrides:Record<string,unknown>={}){return{...record(),imageUrl:'https://example.invalid/candidate.png',thumbnailUrl:null,...overrides};}

function pagePlan():GenerationQuotePlan{return{operation:'page_regenerate',targetId:id(6),workId:id(2),inputRevision:'input',
  imageModel:'gpt-image-2',providerModelId:'gpt-image-2',quality:'medium',renderStyle:'color',referenceCount:1,amountCredits:3,
  pricingVersion:'test',generationMode:'standard',jobParams:{},snapshot:{kind:'page',layoutConfig:{},prompt:{workId:id(2),
    draftPrompt:'not sent to review',compilerBrief:'Panel 1\n- Composition beat: 二人を左右に配置',layoutControl:null,
    inputSnapshot:{pageId:id(6),requestKind:'regenerate',generationMode:'standard',renderStyle:'color',panelCount:1,
      panels:[{panelId:id(50),order:1,entityIds:[id(40)],entityNames:['ハル'],dialogue:[{entityId:id(40),speakerName:'ハル',type:'speech',position:'right',text:'おはよう'}]}],references:[]}},
    agentInput:{version:1,instructions:'make it bright',references:[{artifact_id:id(15),purpose:'character',
      s3_key:`saved/${id(1)}/agent/${id(2)}/${id(15)}/reference.png`,mime_type:'image/png',size_bytes:10,
      subject_entity_id:id(40),image_model:'gpt-image-2',provider_model_id:'gpt-image-2',provider:'openai'}]}}};}
