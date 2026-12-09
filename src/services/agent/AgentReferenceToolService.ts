import { randomUUID } from 'node:crypto';
import { CREDIT_COSTS } from '../../domain/constants/credits.js';
import { ConflictError, ValidationError } from '../../domain/errors/index.js';
import type { AgentWorkActionCommand } from '../../domain/agent/AgentCommand.js';
import type { GenerationJob } from '../../domain/types/job.js';
import type { AgentArtifactService } from './AgentArtifactService.js';
import type { AgentAssistantAttachmentPort } from './AgentExportJobToolService.js';
import type { AgentProposalPricingPort } from './AgentProposalService.js';
import type { AgentActionExecutionContext, AgentActionExecutionResult } from './AgentOperationService.js';
import type {
  AgentCreativeRevisionPort, AgentQueuedCreativeJobAdmissionPort, AgentWorkActionHandlerPort,
} from './AgentCreativeToolService.js';
import type { EntityReferenceServicePort } from '../entity/EntityReferenceService.js';
import type { EntityStateReferenceServicePort } from '../entity/EntityStateReferenceService.js';
import type { JobServicePort } from '../job/JobService.js';
import type { DatabaseClient } from '../../lib/db.js';
import type { TransactionalEntityReferenceServicePort } from '../entity/EntityReferenceService.js';

type ReferenceAction = Extract<AgentWorkActionCommand['payload']['action'],
  'delete_entity_reference' | 'select_primary_entity_reference' | 'analyze_reference_attachment' | 'confirm_reference_attachment'
  | 'apply_entity_appearance_review' | 'generate_entity_state_reference' | 'confirm_entity_state_reference'>;
const REFERENCE_ACTIONS: ReadonlySet<ReferenceAction> = new Set([
  'delete_entity_reference', 'select_primary_entity_reference', 'analyze_reference_attachment', 'confirm_reference_attachment',
  'apply_entity_appearance_review', 'generate_entity_state_reference', 'confirm_entity_state_reference',
]);

export interface AgentReferenceImportPort {
  start(context:AgentActionExecutionContext & {command:AgentWorkActionCommand},artifactId:string):Promise<{jobId:string;durablyLinked:true}>;
}

export interface AgentAppearanceReviewPort {
  read(scope:AgentActionExecutionContext['scope'],entityId:string):Promise<{updatedAt:string}>;
  apply(client:DatabaseClient,scope:AgentActionExecutionContext['scope'],entityId:string,
    input:{field:string;value:string|string[];expectedUpdatedAt:string}):Promise<void>;
}

export interface AgentReferenceToolDependencies {
  references: Pick<EntityReferenceServicePort, 'deleteReference'> & TransactionalEntityReferenceServicePort;
  stateReferences: Pick<EntityStateReferenceServicePort,
    'quoteReferenceGeneration' | 'enqueueReferenceGeneration' | 'confirmReference' | 'exportCandidateImage'>;
  jobs: Pick<JobServicePort, 'getJob'>;
  artifacts: Pick<AgentArtifactService, 'get' | 'upload' | 'saveTrustedImage' | 'prepareUploadedReference' | 'commitUploadedReference'>;
  messages: AgentAssistantAttachmentPort;
  admission: AgentQueuedCreativeJobAdmissionPort;
  revisions: AgentCreativeRevisionPort;
  imports:AgentReferenceImportPort;
  appearances:AgentAppearanceReviewPort;
}

export class AgentReferenceToolService implements AgentWorkActionHandlerPort {
  public constructor(private readonly dependencies: AgentReferenceToolDependencies) {}

  public supports(action: AgentWorkActionCommand['payload']['action']): boolean {
    return REFERENCE_ACTIONS.has(action as ReferenceAction);
  }

  public async execute(context: AgentActionExecutionContext & { command: AgentWorkActionCommand }): Promise<AgentActionExecutionResult> {
    const payload = context.command.payload;
    if (!this.supports(payload.action)) throw new ValidationError(`Agent reference action is unavailable: ${payload.action}`);
    if (payload.action === 'delete_entity_reference') {
      const result = await this.dependencies.references.deleteReference(
        context.scope.actorUserId, context.command.target_id, payload.ref_id,
        context.scope.organizationId, { latestConfirmedOnly: true },
      );
      return { kind: 'completed', afterRevision: await this.dependencies.revisions.read(context.scope, context.command),
        result: { workflow: payload.action, entity_id: context.command.target_id,
          remaining_reference_count: result.images.length } };
    }
    if(payload.action==='select_primary_entity_reference')return this.selectPrimary(context,payload.ref_id);
    if(payload.action==='analyze_reference_attachment'){
      const linked=context.jobs.at(-1);
      if(linked!==undefined)return this.observeImport(context,payload.artifact_id,linked.jobId);
      if(context.item.amountCredits!==CREDIT_COSTS.ENTITY_IMPORT_ANALYSIS){
        throw new ConflictError('Approved reference import analysis cost does not match current pricing');
      }
      const started=await this.dependencies.imports.start(context,payload.artifact_id);
      return{kind:'waiting_job',jobId:started.jobId,durablyLinked:true,result:{workflow:payload.action,
        job_id:started.jobId,artifact_id:payload.artifact_id,entity_id:context.command.target_id}};
    }
    if(payload.action==='confirm_reference_attachment')return this.confirmAttachment(context,payload);
    if(payload.action==='apply_entity_appearance_review')return this.applyAppearance(context,payload.field,payload.value);
    if (payload.action === 'generate_entity_state_reference') return this.generate(context, payload.state_id);
    if (payload.action === 'confirm_entity_state_reference') return this.confirm(context, payload.state_id, payload.job_id);
    throw new ValidationError(`Agent reference action is unavailable: ${payload.action}`);
  }

  private async selectPrimary(
    context:AgentActionExecutionContext & {command:AgentWorkActionCommand},refId:string,
  ):Promise<AgentActionExecutionResult>{
    const current=await this.dependencies.references.getReferenceSet(
      context.scope.actorUserId,context.command.target_id,context.scope.organizationId);
    const primary=current.images.find((image)=>image.refId===refId);
    if(primary===undefined)throw new ConflictError('Selected primary reference is stale');
    const targetRevision=await this.dependencies.references.readAdoptionTargetRevision(
      context.scope.actorUserId,context.command.target_id,context.scope.organizationId);
    if(this.dependencies.references.prepareAgentPrimarySelection===undefined){
      throw new ConflictError('Primary reference selection is unavailable');
    }
    const prepared=await this.dependencies.references.prepareAgentPrimarySelection(
      context.scope.actorUserId,context.command.target_id,{primaryRefId:primary.refId,expectedTargetRevision:targetRevision},
      context.scope.organizationId);
    return{kind:'prepared',payload:null,apply:async(client)=>{
      const saved=await this.dependencies.references.commitPreparedReferences(prepared,targetRevision,client);
      return{kind:'completed',afterRevision:await this.dependencies.revisions.read(context.scope,context.command,client),
        result:{workflow:'select_primary_entity_reference',entity_id:context.command.target_id,primary_ref_id:saved.primaryRefId}};
    }};
  }

  private async observeImport(
    context:AgentActionExecutionContext & {command:AgentWorkActionCommand},artifactId:string,jobId:string,
  ):Promise<AgentActionExecutionResult>{
    const job=await this.dependencies.jobs.getJob(context.scope.actorUserId,jobId,context.scope.organizationId);
    if(job.status==='queued'||job.status==='processing')return{kind:'waiting_job',jobId,result:{workflow:'analyze_reference_attachment',
      job_id:jobId,artifact_id:artifactId,status:job.status,entity_id:context.command.target_id}};
    if(job.status!=='completed'||job.jobType!=='entity_import_analysis')throw new ConflictError('Reference import analysis did not complete');
    const artifact=await this.dependencies.artifacts.get({...context.scope,chatId:context.chat.id},artifactId);
    const references=await this.dependencies.references.getReferenceSet(context.scope.actorUserId,context.command.target_id,context.scope.organizationId);
    const targetRevision=await this.dependencies.references.readAdoptionTargetRevision(context.scope.actorUserId,context.command.target_id,context.scope.organizationId);
    const keptReferenceIds=references.images.slice(0,2).map((image)=>image.refId);
    const removedReferenceCount=Math.max(0,references.images.length-keptReferenceIds.length);
    const removalImpact=removedReferenceCount===0?'':`既存の参考画像のうち現在の一覧で3枚目以降の${removedReferenceCount}枚を外し、`;
    return{kind:'completed',afterRevision:await this.dependencies.revisions.read(context.scope,context.command),result:{
      workflow:'analyze_reference_attachment',job_id:jobId,artifact_id:artifactId,entity_id:context.command.target_id,
      suggested_fields:boundedRecord(job.result?.suggestedFields),prompt_supplement:boundedString(job.result?.promptSupplement,2000),
      required_followup:{message:'解析した添付画像はまだ正式な参考画像ではありません。',summary:'添付画像の正式採用',
        impact:`${removalImpact}添付画像をキャラクターの正式な参考画像に追加し、主参考に設定します。`,operation:{id:randomUUID(),
          label:'この画像を主参考として採用',command:{operation:'execute_work_action',target_id:context.command.target_id,
            payload:{action:'confirm_reference_attachment',artifact_id:artifactId,artifact_revision:artifact.revision,
              keep_ref_ids:keptReferenceIds,primary:{source:'attachment'},
              prompt_supplement:boundedString(job.result?.promptSupplement,2000)}}}},
      target_revision:targetRevision,
    }};
  }

  private async confirmAttachment(
    context:AgentActionExecutionContext & {command:AgentWorkActionCommand},
    payload:Extract<AgentWorkActionCommand['payload'],{action:'confirm_reference_attachment'}>,
  ):Promise<AgentActionExecutionResult>{
    const scope={...context.scope,chatId:context.chat.id};
    const targetRevision=await this.dependencies.references.readAdoptionTargetRevision(
      context.scope.actorUserId,context.command.target_id,context.scope.organizationId);
    const prepared=await this.dependencies.artifacts.prepareUploadedReference(scope,{
      artifactId:payload.artifact_id,entityId:context.command.target_id,expectedArtifactRevision:payload.artifact_revision,
      expectedTargetRevision:targetRevision,keepRefIds:payload.keep_ref_ids,
      primary:payload.primary.source==='attachment'?payload.primary:{source:'existing',refId:payload.primary.ref_id},
      ...(payload.prompt_supplement===undefined?{}:{promptSupplement:payload.prompt_supplement}),
    },this.dependencies.references);
    return{kind:'prepared',payload:null,apply:async(client)=>{
      const adopted=await this.dependencies.artifacts.commitUploadedReference(scope,{
        prepared,entityId:context.command.target_id,expectedArtifactRevision:payload.artifact_revision,
        idempotencyKey:context.step.idempotencyKey,
      },this.dependencies.references,client);
      return{kind:'completed',afterRevision:await this.dependencies.revisions.read(context.scope,context.command,client),
        result:{workflow:payload.action,artifact_id:payload.artifact_id,entity_id:context.command.target_id,
          primary_ref_id:adopted.target.primaryRefId,reference_count:adopted.target.images.length}};
    }};
  }

  private async applyAppearance(
    context:AgentActionExecutionContext & {command:AgentWorkActionCommand},field:string,value:string|string[],
  ):Promise<AgentActionExecutionResult>{
    const current=await this.dependencies.appearances.read(context.scope,context.command.target_id);
    return{kind:'prepared',payload:null,apply:async(client)=>{
      await this.dependencies.appearances.apply(client,context.scope,context.command.target_id,{field,value,expectedUpdatedAt:current.updatedAt});
      return{kind:'completed',afterRevision:await this.dependencies.revisions.read(context.scope,context.command,client),
        result:{workflow:'apply_entity_appearance_review',entity_id:context.command.target_id,field,value}};
    }};
  }

  private async generate(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand }, stateId: string,
  ): Promise<AgentActionExecutionResult> {
    const linked = context.jobs.at(-1);
    if (linked !== undefined) return this.observeCandidate(context, stateId, linked.jobId);
    if (context.item.amountCredits !== CREDIT_COSTS.ENTITY_STATE_GENERATION) {
      throw new ConflictError('Approved entity state reference cost does not match current pricing');
    }
    const quote = await this.dependencies.stateReferences.quoteReferenceGeneration?.(
      context.scope.actorUserId, context.command.target_id, stateId, context.scope.organizationId,
    );
    if (quote === undefined || quote.amountCredits !== context.item.amountCredits) {
      throw new ConflictError('Entity state reference pricing is unavailable');
    }
    const created = await this.dependencies.stateReferences.enqueueReferenceGeneration(
      context.scope.actorUserId, context.command.target_id, stateId, context.scope.organizationId,
      { reservedJobId: context.step.id, approvedCredits: context.item.amountCredits,
        expectedStateRevision: quote.stateRevision,
        onJobPersisted: (jobId) => this.dependencies.admission.persist(context, jobId,
          { workflow: 'generate_entity_state_reference', job_id: jobId,
            entity_id: context.command.target_id, state_id: stateId }) },
    );
    return { kind: 'waiting_job', jobId: created.jobId, durablyLinked: true,
      result: { workflow: 'generate_entity_state_reference', job_id: created.jobId,
        entity_id: context.command.target_id, state_id: stateId } };
  }

  private async observeCandidate(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand }, stateId: string, jobId: string,
  ): Promise<AgentActionExecutionResult> {
    const job = await this.dependencies.jobs.getJob(context.scope.actorUserId, jobId, context.scope.organizationId);
    if (job.status === 'queued' || job.status === 'processing') return { kind: 'waiting_job', jobId,
      result: { workflow: 'generate_entity_state_reference', job_id: jobId, status: job.status,
        entity_id: context.command.target_id, state_id: stateId } };
    if (job.status !== 'completed') throw new ConflictError('Entity state reference generation did not complete');
    const candidate = requireStateCandidate(job, context.command.target_id, stateId);
    if (this.dependencies.stateReferences.exportCandidateImage === undefined) throw new ConflictError('State candidate image export is unavailable');
    const image = await this.dependencies.stateReferences.exportCandidateImage(
      context.scope.actorUserId, context.command.target_id, stateId,
      { jobId, candidateS3Key: candidate.s3Key, expectedStateRevision: candidate.stateRevision },
      context.scope.organizationId, 'mobile',
    );
    const artifact = await this.dependencies.artifacts.saveTrustedImage({ ...context.scope, chatId: context.chat.id }, {
      clientRequestId: context.step.id, data: image.imageData, mimeType: image.mimeType, purpose: 'character',
    });
    await this.dependencies.messages.appendAttachment({
      scope: context.scope, chatId: context.chat.id, runId: context.claim.run.id,
      leaseToken: context.claim.leaseToken, stepId: context.step.id,
      idempotencyKey: context.step.idempotencyKey, text: '生成した状態参考画像です。確認して採用してください。',
      attachmentId: artifact.id,
    });
    return { kind: 'completed', afterRevision: await this.dependencies.revisions.read(context.scope, context.command),
      result: { workflow: 'generate_entity_state_reference', job_id: jobId, artifact_id: artifact.id,
        entity_id: context.command.target_id, state_id: stateId, state_revision: candidate.stateRevision,
        required_followup: {
          message: '生成した状態参考画像はまだ採用されていません。',
          summary: '状態参考画像の採用確認',
          impact: 'この画像を対象状態の正式な参考画像として保存します。',
          operation: {
            id: randomUUID(),
            label: 'この状態参考画像を採用',
            command: { operation: 'execute_work_action', target_id: context.command.target_id,
              payload: { action: 'confirm_entity_state_reference', state_id: stateId, job_id: jobId } },
          },
        } } };
  }

  private async confirm(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand }, stateId: string, jobId: string,
  ): Promise<AgentActionExecutionResult> {
    const job = await this.dependencies.jobs.getJob(context.scope.actorUserId, jobId, context.scope.organizationId);
    const candidate = requireStateCandidate(job, context.command.target_id, stateId);
    const confirmed = await this.dependencies.stateReferences.confirmReference(
      context.scope.actorUserId, context.command.target_id, stateId,
      { jobId, candidateS3Key: candidate.s3Key, expectedStateRevision: candidate.stateRevision },
      context.scope.organizationId,
    );
    return { kind: 'completed', afterRevision: await this.dependencies.revisions.read(context.scope, context.command),
      result: { workflow: 'confirm_entity_state_reference', job_id: jobId,
        entity_id: context.command.target_id, state_id: stateId,
        reference_id: confirmed.referenceImage.refId, state_revision: confirmed.stateRevision } };
  }
}

export class AgentReferenceToolPricing implements AgentProposalPricingPort {
  public constructor(private readonly stateReferences: Pick<EntityStateReferenceServicePort, 'quoteReferenceGeneration'>) {}
  public async quote(input: Parameters<AgentProposalPricingPort['quote']>[0]): Promise<{ amountCredits: number }> {
    if (input.command.operation !== 'execute_work_action'
      || (input.command.payload.action !== 'generate_entity_state_reference'
        && input.command.payload.action !== 'analyze_reference_attachment')) return { amountCredits: 0 };
    if(input.command.payload.action==='analyze_reference_attachment')return{amountCredits:CREDIT_COSTS.ENTITY_IMPORT_ANALYSIS};
    const quote = await this.stateReferences.quoteReferenceGeneration?.(
      input.scope.actorUserId, input.command.target_id, input.command.payload.state_id, input.scope.organizationId,
    );
    if (quote === undefined || quote.amountCredits !== CREDIT_COSTS.ENTITY_STATE_GENERATION) {
      throw new ConflictError('Entity state reference pricing is unavailable');
    }
    return { amountCredits: quote.amountCredits };
  }
}

function boundedString(value:unknown,max:number):string|null{
  return typeof value==='string'?value.slice(0,max):null;
}

function boundedRecord(value:unknown):Record<string,unknown>{
  if(typeof value!=='object'||value===null||Array.isArray(value))return{};
  return value as Record<string,unknown>;
}

function requireStateCandidate(job: GenerationJob, entityId: string, stateId: string): { s3Key: string; stateRevision: string } {
  const stateRevision = job.params.state_revision;
  const candidates = Array.isArray(job.result?.candidates) ? job.result.candidates : [];
  const first = candidates[0];
  const candidate = typeof first === 'object' && first !== null && !Array.isArray(first)
    ? first as Record<string, unknown> : null;
  if (job.status !== 'completed' || job.jobType !== 'entity_generate' || job.params.target !== 'entity_state'
    || job.params.entity_id !== entityId || job.params.entity_state_id !== stateId
    || typeof stateRevision !== 'string' || typeof candidate?.s3_key !== 'string'
    || typeof candidate.ref_id !== 'string') {
    throw new ConflictError('State reference preview is stale or does not match this state');
  }
  return { s3Key: candidate.s3_key, stateRevision };
}
