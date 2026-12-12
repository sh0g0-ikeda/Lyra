import { randomUUID } from 'node:crypto';
import type { AgentCommand } from '../../domain/agent/AgentCommand.js';
import { canonicalHash } from '../../domain/agent/AgentPolicy.js';
import { ConflictError, ResourceStaleError, ValidationError } from '../../domain/errors/index.js';
import type { GenerationJob } from '../../domain/types/job.js';
import type { PostgresAgentArtifactRepository } from '../../repositories/AgentArtifactRepository.js';
import type { AgentPlan, AgentPlannerPort } from './AgentPlanner.js';
import type {
  AgentGenerationExecutionContext, AgentGenerationExecutionPort, AgentGenerationExecutionResult,
} from './AgentOperationService.js';
import { AgentArtifactService } from './AgentArtifactService.js';
import { AgentGenerationService, requiresAgentQuoteRefresh } from './AgentGenerationService.js';
import {
  AgentImageReviewContextUnavailableError,
  buildAgentImageReviewContext,
  type AgentImageReviewSnapshotPort,
} from './AgentImageReviewContext.js';
import type { AgentGenerationBaseRevision } from './AgentProposalService.js';

type GenerationCommand = Extract<AgentCommand, { operation: 'generate_page' | 'generate_reference' }>;

export interface AgentGenerationJobReadPort {
  findByIdAndUserId(jobId: string, userId: string, organizationId?: string | null): Promise<GenerationJob | null>;
}

export interface AgentGenerationTargetRevisionPort {
  page(scope: AgentGenerationExecutionContext['scope'], pageId: string, chatId: string): Promise<{targetRevision:string;operation:'page_generate'|'page_regenerate'}>;
  entity(scope: AgentGenerationExecutionContext['scope'], entityId: string): Promise<string>;
  approved(scope:AgentGenerationExecutionContext['scope'],command:GenerationCommand,resolvedTargetId:string):Promise<AgentGenerationBaseRevision>;
  dependencyReferenceRevisions(scope:AgentGenerationExecutionContext['scope'],runId:string,stepIds:string[]):Promise<Record<string,{
    targetRevision:string;fingerprint:string;
  }>>;
}

/** Durable generation state machine. Jobs are never inferred from chat text. */
export class AgentGenerationExecutionService implements AgentGenerationExecutionPort {
  public constructor(
    private readonly artifactRepository: PostgresAgentArtifactRepository,
    private readonly artifacts: AgentArtifactService,
    private readonly generation: AgentGenerationService,
    private readonly jobs: AgentGenerationJobReadPort,
    private readonly reviewSnapshots: AgentImageReviewSnapshotPort,
    private readonly reviewer: Pick<AgentPlannerPort, 'review'>,
    private readonly revisions: AgentGenerationTargetRevisionPort,
    private readonly imageModel: string,
  ) {}

  public async execute(context: AgentGenerationExecutionContext): Promise<AgentGenerationExecutionResult> {
    const latest = [...context.jobs].sort((a,b) => b.attemptNumber-a.attemptNumber).at(0);
    if (latest === undefined) {
      const continuedId=continuationArtifactId(context);
      if(continuedId!==null){
        const continued=await this.artifacts.get(artifactScope(context),continuedId);
        if(continued.review?.passed===false){
          if(continued.regenerationCount>=context.chat.maxSelfRegenerations){
            return {kind:'waiting_adoption',artifactId:continued.id,afterRevision:continued.targetRevision!,result:{artifact_id:continued.id,review:continued.review,regeneration_count:continued.regenerationCount}};
          }
          return this.beginAttempt(context,continued.regenerationCount+1,[continued.id],continued.targetRevision??undefined);
        }
      }
      return this.beginAttempt(context,0,[]);
    }
    if (latest.status === 'queued' || latest.status === 'processing') {
      return {kind:'waiting_job',jobId:latest.jobId,attemptNumber:latest.attemptNumber,purpose:latest.purpose,
        result:{artifact_id:(await this.jobAndArtifactIdForJob(context,latest.jobId)).artifactId}};
    }
    if (latest.status === 'failed' || latest.status === 'cancelled') {
      throw new ConflictError(`Agent generation job ${latest.status}`);
    }
    const linked = await this.jobAndArtifactIdForJob(context,latest.jobId);
    const artifactId = linked.artifactId;
    const scope = artifactScope(context);
    let artifact = await this.artifacts.get(scope,artifactId);
    if (artifact.s3Key === null || artifact.imageUrl === null) throw new ConflictError('Completed generation has no durable candidate');
    if (artifact.review === null) {
      const plan = await this.reviewSnapshots.findAcceptedPlan(linked.job);
      if (plan === null) throw new AgentImageReviewContextUnavailableError();
      const reviewInput = buildAgentImageReviewContext({
        plan,artifact,approvedInstruction:context.command.payload.instructions,
      });
      const references = await Promise.all(reviewInput.images.map(async(reference)=>({
        id:reference.id,label:reference.label,url:await this.reviewSnapshots.signedUrl(reference.s3Key),
      })));
      const review = await this.reviewer.review({
        instruction:context.command.payload.instructions,imageUrl:artifact.imageUrl,
        references,context:reviewInput.context,
      });
      artifact = await this.artifacts.review(scope,artifact.id,{passed:review.passed,issues:review.issues});
      if (!review.passed && artifact.regenerationCount < context.chat.maxSelfRegenerations) {
        const targetId=resolveTargetId(context);
        return {kind:'additional_credit',plan:regenerationPlan(context.command,targetId,
          uniqueSources(context,[artifact.id]),review.correction)};
      }
    }
    return {kind:'waiting_adoption',artifactId:artifact.id,afterRevision:artifact.targetRevision!,
      result:{artifact_id:artifact.id,review:artifact.review,regeneration_count:artifact.regenerationCount}};
  }

  private async beginAttempt(
    context: AgentGenerationExecutionContext,
    regenerationCount: number,
    extraSources: string[],
    expectedPreviousRevision?:string,
  ): Promise<AgentGenerationExecutionResult> {
    const targetId = resolveTargetId(context);
    const targetType = context.command.operation === 'generate_page' ? 'page' : 'entity';
    await this.assertApprovedInputsCurrent(context,targetId);
    const pageTarget=targetType==='page'?await this.revisions.page(context.scope,targetId,context.chat.id):null;
    const targetRevision=pageTarget?.targetRevision??await this.revisions.entity(context.scope,targetId);
    if(expectedPreviousRevision!==undefined&&expectedPreviousRevision!==targetRevision)throw new ResourceStaleError();
    if (regenerationCount > 0) {
      const first = [...context.jobs].sort((a,b) => a.attemptNumber-b.attemptNumber)[0];
      if (first !== undefined) {
        const original = await this.artifactRepository.findByGenerationJob(first.jobId);
        if (original.targetRevision !== targetRevision) throw new ResourceStaleError();
      }
    }
    const sourceArtifactIds = uniqueSources(context,extraSources);
    const pending=await this.artifactRepository.findPendingForStep(generationContext(context),regenerationCount);
    const artifactId=pending?.id??randomUUID();
    if(pending!==null&&(pending.targetType!==targetType||pending.targetId!==targetId||pending.targetRevision!==targetRevision
      || JSON.stringify(pending.sourceArtifactIds)!==JSON.stringify(sourceArtifactIds))){
      throw new ConflictError('Pending generation candidate no longer matches the approved attempt');
    }
    const receipt=pending===null?null:await this.artifactRepository.findQuoteReceiptForArtifact(generationContext(context),artifactId);
    if(!approvedTermsMatchRuntime(context,this.imageModel)){
      return{kind:'additional_credit',plan:priceChangedPlan(context.command,targetId,sourceArtifactIds)};
    }
    if(pending===null)await this.artifactRepository.create({...artifactScope(context),id:artifactId,runId:context.claim.run.id,stepId:context.step.id,
      kind:'candidate',status:'candidate',purpose:targetType==='page'?'result':'character',mimeType:'image/png',sizeBytes:1,
      targetType,targetId,targetRevision,sourceArtifactIds,regenerationCount});
    const request = quoteRequest(context.command,targetId,this.imageModel,pageTarget?.operation);
    const agentInput={instructions:context.command.payload.instructions,sourceArtifactIds};
    let quote:{quoteId:string;amountCredits:number;inputRevision:string;imageModel:string|null};
    if(receipt===null){
      quote=await this.generation.begin(generationContext(context),request,artifactId,agentInput);
    }else if(requiresAgentQuoteRefresh(receipt)){
      const refreshed=await this.generation.refreshExpired(generationContext(context),request,artifactId,agentInput,receipt);
      if(refreshed.kind==='changed')return{kind:'additional_credit',plan:priceChangedPlan(context.command,targetId,sourceArtifactIds)};
      quote=refreshed.quote;
    }else{
      quote={quoteId:receipt.quoteId,amountCredits:receipt.amountCredits,inputRevision:receipt.inputRevision,imageModel:receipt.imageModel};
    }
    await this.assertApprovedInputsCurrent(context,targetId);
    if (!quoteMatchesApprovedTerms(context,quote)) return {kind:'additional_credit',plan:priceChangedPlan(context.command,targetId,sourceArtifactIds)};
    const accepted = await this.generation.accept(generationContext(context),{
      quoteId:quote.quoteId,requestKey:context.step.idempotencyKey,artifactId,
    });
    return {kind:'waiting_job',jobId:accepted.jobId,attemptNumber:regenerationCount,
      purpose:regenerationCount===0?'initial':'self_regeneration',result:{artifact_id:artifactId,quote_id:quote.quoteId}};
  }

  private async assertApprovedInputsCurrent(context:AgentGenerationExecutionContext,targetId:string):Promise<void>{
    const current=await this.revisions.approved(context.scope,context.command,targetId);
    if(current.targetRevision!==context.expectedRevision)throw new ResourceStaleError();
    const approved=new Map(context.approvedGenerationBase.entities.map((entry)=>[entry.entityId,entry]));
    const dependencies=new Map<string,string>();
    for(const step of context.dependencySteps){
      const result=record(step.result);
      const entityId=step.targetType==='entity'?step.targetId:typeof result.entity_id==='string'?result.entity_id:null;
      if(entityId!==null&&step.afterRevision!==null)dependencies.set(entityId,step.afterRevision);
    }
    const referenceDependencies=await this.revisions.dependencyReferenceRevisions(
      context.scope,context.claim.run.id,context.dependencySteps.map((step)=>step.id),
    );
    const currentIds=new Set(current.entities.map((entry)=>entry.entityId));
    for(const entity of current.entities){
      const base=approved.get(entity.entityId);
      const exactEntityDependency=dependencies.get(entity.entityId)===entity.entityRevision;
      const referenceDependency=referenceDependencies[entity.entityId];
      const exactReferenceDependency=entity.referenceTargetRevision!==null&&entity.referenceFingerprint!==null
        && referenceDependency?.targetRevision===entity.referenceTargetRevision
        && referenceDependency.fingerprint===entity.referenceFingerprint;
      if(base===undefined){
        // A newly-created entity is approved with no prior entity snapshot.
        // Only the exact create receipt plus its canonical empty reference set
        // may cross that boundary; a concurrently attached reference must replan.
        if(!exactEntityDependency||entity.referenceFingerprint!==emptyReferenceFingerprint(entity.entityId))throw new ResourceStaleError();
        continue;
      }
      if(base.entityRevision!==entity.entityRevision&&!exactEntityDependency&&!exactReferenceDependency)throw new ResourceStaleError();
      if(base.referenceFingerprint!==entity.referenceFingerprint&&!exactReferenceDependency)throw new ResourceStaleError();
    }
    for(const entityId of approved.keys())if(!currentIds.has(entityId))throw new ResourceStaleError();
  }

  private async jobAndArtifactIdForJob(
    context: AgentGenerationExecutionContext,
    jobId: string,
  ): Promise<{job:GenerationJob;artifactId:string}> {
    const job = await this.jobs.findByIdAndUserId(jobId,context.scope.actorUserId,context.scope.organizationId);
    if (job === null) throw new ConflictError('Agent generation job is unavailable');
    const artifact = await this.artifactRepository.findByGenerationJob(job.id);
    if (artifact.runId !== context.claim.run.id || artifact.stepId !== context.step.id) throw new ConflictError('Generation job belongs to another agent step');
    return {job,artifactId:artifact.id};
  }
}

function emptyReferenceFingerprint(entityId:string):string{
  return canonicalHash({entity_id:entityId,images:[],primary_ref_id:null,status:'empty'});
}

function artifactScope(context: AgentGenerationExecutionContext) {
  return {...context.scope,chatId:context.chat.id};
}
function generationContext(context: AgentGenerationExecutionContext) {
  return {...artifactScope(context),runId:context.claim.run.id,stepId:context.step.id,leaseToken:context.claim.leaseToken};
}
function resolveTargetId(context: AgentGenerationExecutionContext): string {
  const command = context.command;
  if (command.operation !== 'generate_reference' || command.payload.created_by_item === undefined) return command.target_id;
  const dependency = context.dependencySteps.find((step) => step.proposalItemId === command.payload.created_by_item);
  const result = record(dependency?.result);
  if (typeof result.entity_id !== 'string') throw new ConflictError('Created entity dependency has no durable identity');
  return result.entity_id;
}
function uniqueSources(context: AgentGenerationExecutionContext, extra: string[]): string[] {
  const dependencyIds = context.command.operation === 'generate_page'
    ? context.command.payload.source_candidate_items.map((itemId) => {
      const result = record(context.dependencySteps.find((step) => step.proposalItemId===itemId)?.result);
      if (typeof result.artifact_id !== 'string') throw new ConflictError('Source candidate dependency is incomplete');
      return result.artifact_id;
    }) : [];
  const ids = [...context.command.payload.source_artifact_ids,...dependencyIds,...extra];
  const unique=[...new Set(ids)];
  if (unique.length > 32) throw new ValidationError('Too many generation source artifacts');
  return unique;
}
function quoteRequest(command: GenerationCommand,targetId:string,imageModel:string,pageOperation?:'page_generate'|'page_regenerate'): Record<string, unknown> {
  return command.operation==='generate_page'
    ? {operation:pageOperation??'page_generate',targetId,imageModel,renderStyle:command.payload.render_style}
    : {operation:'entity_preview',targetId,imageModel};
}
function approvedTermsMatchRuntime(context:AgentGenerationExecutionContext,imageModel:string):boolean{
  const terms=context.approvedGenerationTerms;
  return terms!==null&&terms.imageModel===imageModel&&terms.amountCredits===context.approvedAmountCredits;
}
function quoteMatchesApprovedTerms(
  context:AgentGenerationExecutionContext,
  quote:{amountCredits:number;imageModel:string|null},
):boolean{
  const terms=context.approvedGenerationTerms;
  return terms!==null&&quote.amountCredits===terms.amountCredits&&quote.imageModel===terms.imageModel;
}
function priceChangedPlan(command: GenerationCommand,targetId:string,sourceArtifactIds:string[]): AgentPlan {
  const resolved:GenerationCommand=command.operation==='generate_page'
    ? {...command,target_id:targetId,payload:{...command.payload,source_artifact_ids:sourceArtifactIds,source_candidate_items:[]}}
    : {...command,target_id:targetId,payload:{instructions:command.payload.instructions,source_artifact_ids:sourceArtifactIds}};
  return {kind:'propose',message:'生成条件または料金が変わったため、最新条件で再承認が必要です。',summary:'最新の生成料金を再確認',impact:'承認後にのみ画像生成を開始します。',
    operations:[{id:randomUUID(),label:'最新条件で画像を生成',command:resolved,dependsOn:[]}]};
}
function regenerationPlan(command:GenerationCommand,targetId:string,sourceArtifactIds:string[],correction:string):AgentPlan{
  const instructions=[command.payload.instructions,correction.trim()].filter((value)=>value.length>0).join('\n\nReview correction:\n').slice(0,4000);
  const resolved:GenerationCommand=command.operation==='generate_page'
    ? {...command,target_id:targetId,payload:{...command.payload,instructions,source_artifact_ids:sourceArtifactIds,source_candidate_items:[]}}
    : {...command,target_id:targetId,payload:{instructions,source_artifact_ids:sourceArtifactIds}};
  return {kind:'propose',message:'画像レビューで修正点が見つかりました。追加料金を確認して再生成できます。',summary:'レビュー結果を反映して再生成',
    impact:'承認後に追加の画像生成料金が発生します。',operations:[{id:randomUUID(),label:'修正案で画像を再生成',command:resolved,dependsOn:[]}]};
}
function record(value: unknown): Record<string, unknown> {
  return typeof value==='object'&&value!==null&&!Array.isArray(value)?value as Record<string,unknown>:{};
}
function continuationArtifactId(context:AgentGenerationExecutionContext):string|null{
  for(const step of context.continuationSteps){const value=record(step.result);if(typeof value.artifact_id==='string')return value.artifact_id;}
  return null;
}
