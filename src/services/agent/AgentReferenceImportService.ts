import { createHash } from 'node:crypto';
import { CREDIT_COSTS } from '../../domain/constants/credits.js';
import {
  ENTITY_REFERENCE_UPLOAD_PURPOSE,
  extensionForEntityReferenceUploadMimeType,
  imageDataMatchesEntityReferenceUploadMimeType,
} from '../../domain/constants/entityReferenceUpload.js';
import { ConflictError, ValidationError } from '../../domain/errors/index.js';
import type { AgentWorkActionCommand } from '../../domain/agent/AgentCommand.js';
import type { StoredImageLoaderPort } from '../../infrastructure/aws/S3StoredImageLoader.js';
import type { EntityReferenceUploadTokenRepository } from '../../repositories/EntityReferenceUploadTokenRepository.js';
import type { EntityReferenceRepository } from '../../repositories/EntityRepository.js';
import type { GenerationQuoteService } from '../generation/GenerationQuoteService.js';
import type { EntityReferenceUploadStoragePort } from '../entity/EntityReferenceUploadStorage.js';
import type { AgentArtifactService } from './AgentArtifactService.js';
import type { AgentActionExecutionContext } from './AgentOperationService.js';
import type { AgentQueuedCreativeJobAdmissionPort } from './AgentCreativeToolService.js';
import type { AgentReferenceImportPort } from './AgentReferenceToolService.js';

const TRUSTED_UPLOAD_TTL_MS=10*60*1000;

/** Bridges an authenticated chat attachment into the existing quoted import
 * analysis job without exposing a storage key or upload token to the model. */
export class AgentReferenceImportService implements AgentReferenceImportPort{
  public constructor(private readonly dependencies:{
    artifacts:Pick<AgentArtifactService,'get'>;
    images:StoredImageLoaderPort;
    uploads:EntityReferenceUploadStoragePort;
    tokens:EntityReferenceUploadTokenRepository;
    entities:Pick<EntityReferenceRepository,'findReferenceContextByIdAndUserId'>;
    quotes:Pick<GenerationQuoteService,'issue'|'acceptLinkedImport'>;
    admission:AgentQueuedCreativeJobAdmissionPort;
    now?:()=>Date;
  }){}

  public async start(
    context:AgentActionExecutionContext & {command:AgentWorkActionCommand},artifactId:string,
  ):Promise<{jobId:string;durablyLinked:true}>{
    const scope={...context.scope,chatId:context.chat.id};
    const [artifact,entity]=await Promise.all([
      this.dependencies.artifacts.get(scope,artifactId),
      this.dependencies.entities.findReferenceContextByIdAndUserId(
        context.command.target_id,context.scope.actorUserId,context.scope.organizationId),
    ]);
    if(entity===null||entity.workId!==context.scope.workId)throw new ValidationError('Reference entity is unavailable in this work');
    if(artifact.kind!=='reference'||artifact.status!=='available'||artifact.targetType!==null||artifact.targetId!==null
      ||artifact.uploadState!=='ready'||artifact.s3Key===null||artifact.sizeBytes<=0||artifact.sizeBytes>5*1024*1024){
      throw new ConflictError('Reference attachment is stale or unavailable');
    }
    const image=await this.dependencies.images.loadByS3Key(artifact.s3Key);
    if(image.mimeType!==artifact.mimeType||image.imageData.length!==artifact.sizeBytes
      ||!imageDataMatchesEntityReferenceUploadMimeType(image.imageData,image.mimeType)
      ||artifact.contentSha256===null||sha256(image.imageData)!==artifact.contentSha256){
      throw new ConflictError('Reference attachment content changed after upload');
    }
    if(this.dependencies.uploads.storeTrustedUpload===undefined||this.dependencies.tokens.createOrRefreshTrusted===undefined){
      throw new ConflictError('Trusted reference import is unavailable');
    }
    const extension=extensionForEntityReferenceUploadMimeType(image.mimeType);
    const s3Key=`tmp/${context.scope.actorUserId}/entities/imports/${context.step.id}.${extension}`;
    await this.dependencies.uploads.storeTrustedUpload({s3Key,imageData:image.imageData,mimeType:image.mimeType});
    const tokenHash=sha256(Buffer.from(`orihime-reference:${context.scope.actorUserId}:${context.step.id}:${artifact.id}:${artifact.contentSha256}`,'utf8'));
    await this.dependencies.tokens.createOrRefreshTrusted({tokenHash,userId:context.scope.actorUserId,
      organizationId:context.scope.organizationId,entityId:entity.entityId,purpose:ENTITY_REFERENCE_UPLOAD_PURPOSE,
      mimeType:image.mimeType,sizeBytes:image.imageData.length,s3Key,
      expiresAt:new Date((this.dependencies.now?.()??new Date()).getTime()+TRUSTED_UPLOAD_TTL_MS)});
    const issued=await this.dependencies.quotes.issue(context.scope.actorUserId,{
      operation:'entity_import_analysis',uploadTokenHash:tokenHash,entityType:entity.entityType,entityId:entity.entityId,
    },context.scope.organizationId);
    if(issued.quote.plan.amountCredits!==CREDIT_COSTS.ENTITY_IMPORT_ANALYSIS
      ||issued.quote.plan.amountCredits!==context.item.amountCredits){
      throw new ConflictError('Reference import analysis price changed after approval');
    }
    const accepted=await this.dependencies.quotes.acceptLinkedImport({userId:context.scope.actorUserId,
      quoteId:issued.quote.id,quoteToken:issued.quoteToken,requestKey:context.step.id,
      organizationId:context.scope.organizationId,onJobPersisted:(client,jobId)=>this.dependencies.admission.persist(context,jobId,{
        workflow:'analyze_reference_attachment',job_id:jobId,artifact_id:artifact.id,entity_id:entity.entityId,
      },client)});
    if(accepted.quote.acceptedJobId===null)throw new ConflictError('Reference import analysis admission did not create a job');
    return{jobId:accepted.quote.acceptedJobId,durablyLinked:true};
  }
}

function sha256(value:Buffer):string{return createHash('sha256').update(value).digest('hex');}
