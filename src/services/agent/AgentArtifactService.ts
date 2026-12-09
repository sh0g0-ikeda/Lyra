import { createHash, randomUUID } from 'node:crypto';
import { ConflictError, ValidationError } from '../../domain/errors/index.js';
import { imageDataMatchesEntityReferenceUploadMimeType } from '../../domain/constants/entityReferenceUpload.js';
import type { EntityReferenceSet } from '../../domain/types/entityReference.js';
import { assertImageDeliveryAllowed, readImageProvenance } from '../../domain/generation/ImageAccessPolicy.js';
import type { AgentArtifact } from '../../../packages/api-contract/src/workAgent.js';
import type { DatabaseClient } from '../../lib/db.js';
import type { AgentResourceSnapshot } from '../../repositories/AgentWorkRepository.js';
import type {
  AgentArtifactMimeType,
  AgentArtifactIngestTrust,
  AgentArtifactPurpose,
  AgentArtifactRecord,
  AgentArtifactReview,
  AgentArtifactScope,
  AgentArtifactWorkScope,
  PostgresAgentArtifactRepository,
} from '../../repositories/AgentArtifactRepository.js';
import type { TransactionalEntityReferenceServicePort } from '../entity/EntityReferenceService.js';

export const AGENT_USER_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const AGENT_TRUSTED_SAVED_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

export interface AgentImageStoragePort {
  store(input: { artifactId: string; userId: string; workId: string; data: Buffer;
    mimeType: AgentArtifactMimeType; ingestTrust?: AgentArtifactIngestTrust }): Promise<{ s3Key: string; thumbnailS3Key: string | null }>;
  signedUrl(key: string): Promise<string>;
}

export interface AgentArtifactView extends AgentArtifactRecord {
  imageUrl: string | null;
  thumbnailUrl: string | null;
}

export interface AgentAdoptionJournalInput {
  artifactBefore: AgentArtifactRecord;
  artifactAfter: AgentArtifactRecord;
  targetBefore: EntityReferenceSet;
  targetAfter: EntityReferenceSet;
  idempotencyKey: string;
}

export interface AgentAdoptionOptions {
  journal?: (client: DatabaseClient, input: AgentAdoptionJournalInput) => Promise<void>;
}

export interface AgentPageAdoptionJournalInput {
  artifactBefore: AgentArtifactRecord;
  artifactAfter: AgentArtifactRecord;
  targetBefore: AgentResourceSnapshot;
  targetAfter: AgentResourceSnapshot;
  idempotencyKey: string;
}

export interface AgentPageAdoptionOptions {
  journal?: (client: DatabaseClient, input: AgentPageAdoptionJournalInput) => Promise<void>;
}

export interface PreparedUploadedReferenceAdoption {
  artifact:AgentArtifactRecord;
  references:import('../entity/EntityReferenceService.js').PreparedEntityReferences;
  expectedTargetRevision:string;
}

export class AgentArtifactService {
  public constructor(private readonly repository: PostgresAgentArtifactRepository, private readonly storage: AgentImageStoragePort) {}

  public async upload(scope: AgentArtifactScope, input: {
    clientRequestId: string;
    data: Buffer;
    mimeType: AgentArtifactMimeType;
    purpose: Exclude<AgentArtifactPurpose, 'result'>;
  }): Promise<AgentArtifactView> {
    if (input.data.length === 0 || input.data.length > AGENT_USER_UPLOAD_MAX_BYTES) throw new ValidationError('Agent image size is invalid');
    if (!imageDataMatchesEntityReferenceUploadMimeType(input.data,input.mimeType)) {
      throw new ValidationError('Agent image content does not match its declared type');
    }
    return this.saveImage(scope, input, 'user_upload');
  }

  /** Server-only bridge for an already-authorized saved/generated raster.
   * Routes must keep using upload(), whose public request remains capped at 5MB. */
  public async saveTrustedImage(scope: AgentArtifactScope, input: {
    clientRequestId: string;
    data: Buffer;
    mimeType: AgentArtifactMimeType;
    purpose: AgentArtifactPurpose;
  }): Promise<AgentArtifactView> {
    if (input.data.length === 0 || input.data.length > AGENT_TRUSTED_SAVED_IMAGE_MAX_BYTES) {
      throw new ValidationError('Trusted saved image size is invalid');
    }
    if (!imageDataMatchesEntityReferenceUploadMimeType(input.data,input.mimeType)) {
      throw new ValidationError('Agent image content does not match its declared type');
    }
    return this.saveImage(scope, input, 'trusted_saved');
  }

  private async saveImage(scope: AgentArtifactScope, input: {
    clientRequestId: string; data: Buffer; mimeType: AgentArtifactMimeType; purpose: AgentArtifactPurpose;
  }, ingestTrust: AgentArtifactIngestTrust): Promise<AgentArtifactView> {
    const contentSha256 = createHash('sha256').update(input.data).digest('hex');
    const reserved = await this.repository.reserveUpload({
      ...scope,id:randomUUID(),clientRequestId:input.clientRequestId,purpose:input.purpose,
      mimeType:input.mimeType,sizeBytes:input.data.length,contentSha256,ingestTrust,
    });
    if (!reserved.shouldStore) return this.withUrls(reserved.artifact);
    let finalized:AgentArtifactRecord;
    try{
      const stored = await this.storage.store({
        artifactId:reserved.artifact.id,userId:scope.actorUserId,workId:scope.workId,data:input.data,mimeType:input.mimeType,
        ingestTrust,
      });
      finalized=await this.repository.finalizeUpload(scope,reserved.artifact.id,stored);
    }catch(error){
      try{await this.repository.markUploadUnresolved({artifactId:reserved.artifact.id,workId:scope.workId});}
      catch(settlementError){throw new AggregateError([error,settlementError],'Image upload failed and its storage operation could not be fenced');}
      throw error;
    }
    return this.withUrls(finalized);
  }

  public async get(scope: AgentArtifactScope, id: string): Promise<AgentArtifactView> {
    return this.withUrls(await this.repository.findScoped(scope,id));
  }

  public async listByRun(scope: AgentArtifactScope, runId: string): Promise<AgentArtifactView[]> {
    return Promise.all((await this.repository.listByRun(scope,runId)).map((artifact) => this.withUrls(artifact)));
  }

  public async listByIds(scope: AgentArtifactWorkScope, ids: string[]): Promise<AgentArtifactView[]> {
    return Promise.all((await this.repository.listByIds(scope,ids)).map((artifact) => this.withUrls(artifact)));
  }

  public async review(scope: AgentArtifactScope, id: string, review: AgentArtifactReview): Promise<AgentArtifactView> {
    return this.withUrls(await this.repository.setReview(scope,id,review));
  }

  public async adoptReference(
    scope: AgentArtifactScope,
    input: { artifactId: string; expectedCandidateRevision: number; expectedTargetRevision: string; idempotencyKey: string },
    references: TransactionalEntityReferenceServicePort,
    options: AgentAdoptionOptions = {},
  ): Promise<{ artifact: AgentArtifactView; target: EntityReferenceSet }> {
    const artifact = await this.repository.findScoped(scope,input.artifactId);
    if (artifact.status === 'adopted' && artifact.adoptionKey === input.idempotencyKey) {
      if (artifact.targetRevision !== input.expectedTargetRevision
        || artifact.revision !== input.expectedCandidateRevision + 1) {
        throw new ConflictError('Reference adoption replay does not match the original request');
      }
      return { artifact:await this.withUrls(artifact), target: artifact.targetId === null
        ? invalidTarget()
        : await currentReferenceSet(references,scope,artifact.targetId) };
    }
    if (artifact.targetType !== 'entity' || artifact.targetId === null || artifact.s3Key === null) {
      throw new ValidationError('Reference candidate has no entity target');
    }
    if (artifact.review === null) throw new ConflictError('Reference candidate must be reviewed before adoption');
    if (artifact.targetRevision !== input.expectedTargetRevision) throw new ValidationError('Reference candidate target revision does not match');
    if(references.prepareAgentArtifactReferences===undefined){
      throw new ConflictError('Agent reference adoption storage is unavailable');
    }
    const provenance=readImageProvenance(artifact.provenance);
    assertImageDeliveryAllowed(provenance,'mobile');
    const prepared = await references.prepareAgentArtifactReferences(scope.actorUserId,artifact.targetId,{
      selectedS3Keys:[artifact.s3Key],primaryS3Key:artifact.s3Key,referenceIdsByS3Key:{[artifact.s3Key]:artifact.id},
      expectedTargetRevision:input.expectedTargetRevision,
    },{artifactId:artifact.id,workId:artifact.workId,s3Key:artifact.s3Key,provenance,
      referenceSource:artifact.kind==='reference'?'upload':'generated'},scope.organizationId,'mobile');
    const committed = await this.repository.transaction(async (client) => {
      const current = await this.repository.findScoped(scope,input.artifactId,client);
      if (current.status === 'adopted' && current.adoptionKey === input.idempotencyKey) {
        return { artifact:current,target:prepared.baseReferenceSet };
      }
      const target = await references.commitPreparedReferences(prepared,input.expectedTargetRevision,client);
      const adopted = await this.repository.markAdopted(scope,{
        artifactId:input.artifactId,expectedRevision:input.expectedCandidateRevision,
        expectedTargetRevision:input.expectedTargetRevision,idempotencyKey:input.idempotencyKey,
      },client);
      await options.journal?.(client,{
        artifactBefore:current,artifactAfter:adopted,targetBefore:prepared.baseReferenceSet,targetAfter:target,idempotencyKey:input.idempotencyKey,
      });
      return { artifact:adopted,target };
    });
    return { artifact:await this.withUrls(committed.artifact),target:committed.target };
  }

  public async prepareUploadedReference(
    scope:AgentArtifactScope,
    input:{artifactId:string;entityId:string;expectedArtifactRevision:number;expectedTargetRevision:string;
      keepRefIds:string[];primary:{source:'attachment'}|{source:'existing';refId:string};promptSupplement?:string|null},
    references:TransactionalEntityReferenceServicePort,
  ):Promise<PreparedUploadedReferenceAdoption>{
    const artifact=await this.repository.findScoped(scope,input.artifactId);
    const artifactSizeLimit=artifact.provenance.ingest_trust==='trusted_saved'
      ? AGENT_TRUSTED_SAVED_IMAGE_MAX_BYTES : AGENT_USER_UPLOAD_MAX_BYTES;
    if(artifact.kind!=='reference'||artifact.status!=='available'||artifact.targetType!==null||artifact.targetId!==null
      ||artifact.revision!==input.expectedArtifactRevision||artifact.uploadState!=='ready'||artifact.s3Key===null
      ||artifact.sizeBytes<=0||artifact.sizeBytes>artifactSizeLimit){
      throw new ConflictError('Uploaded reference is stale or unavailable');
    }
    if(references.prepareAgentArtifactSelection===undefined)throw new ConflictError('Uploaded reference selection is unavailable');
    const prepared=await references.prepareAgentArtifactSelection(scope.actorUserId,input.entityId,{
      keepRefIds:input.keepRefIds,primary:input.primary,expectedTargetRevision:input.expectedTargetRevision,
      ...(input.promptSupplement===undefined?{}:{promptSupplement:input.promptSupplement}),
    },{artifactId:artifact.id,workId:artifact.workId,s3Key:artifact.s3Key,
      provenance:readImageProvenance(artifact.provenance),referenceSource:'upload'},scope.organizationId,'mobile');
    return{artifact,references:prepared,expectedTargetRevision:input.expectedTargetRevision};
  }

  public async commitUploadedReference(
    scope:AgentArtifactScope,
    input:{prepared:PreparedUploadedReferenceAdoption;entityId:string;expectedArtifactRevision:number;idempotencyKey:string},
    references:TransactionalEntityReferenceServicePort,
    client:DatabaseClient,
  ):Promise<{artifact:AgentArtifactRecord;target:EntityReferenceSet}>{
    const current=await this.repository.findScoped(scope,input.prepared.artifact.id,client,true);
    if(current.kind==='reference'&&current.status==='available'&&current.targetType==='entity'
      &&current.targetId===input.entityId&&current.targetRevision===input.prepared.expectedTargetRevision
      &&current.revision===input.expectedArtifactRevision+1){
      return{artifact:current,target:await references.getReferenceSet(scope.actorUserId,input.entityId,scope.organizationId)};
    }
    const target=await references.commitPreparedReferences(input.prepared.references,input.prepared.expectedTargetRevision,client);
    const artifact=await this.repository.markUploadedReferenceAdopted(scope,{
      artifactId:input.prepared.artifact.id,entityId:input.entityId,expectedRevision:input.expectedArtifactRevision,
      expectedTargetRevision:input.prepared.expectedTargetRevision,idempotencyKey:input.idempotencyKey,
    },client);
    return{artifact,target};
  }

  public async adoptPage(
    scope: AgentArtifactScope,
    input: { artifactId: string; expectedCandidateRevision: number; expectedTargetRevision: string; idempotencyKey: string },
    options: AgentPageAdoptionOptions = {},
  ): Promise<{ artifact: AgentArtifactView; targetBefore: AgentResourceSnapshot; targetAfter: AgentResourceSnapshot }> {
    const committed = await this.repository.transaction(async (client) => {
      const result = await this.repository.commitPageAdoption(scope,{
        artifactId:input.artifactId,expectedRevision:input.expectedCandidateRevision,
        expectedTargetRevision:input.expectedTargetRevision,idempotencyKey:input.idempotencyKey,
      },client);
      if (!result.replayed) {
        await options.journal?.(client,{
          artifactBefore:result.artifactBefore,artifactAfter:result.artifactAfter,
          targetBefore:result.targetBefore,targetAfter:result.targetAfter,idempotencyKey:input.idempotencyKey,
        });
      }
      return result;
    });
    return {
      artifact:await this.withUrls(committed.artifactAfter),
      targetBefore:committed.targetBefore,
      targetAfter:committed.targetAfter,
    };
  }

  private async withUrls(artifact: AgentArtifactRecord): Promise<AgentArtifactView> {
    assertImageDeliveryAllowed(readImageProvenance(artifact.provenance),'mobile');
    return {
      ...artifact,
      imageUrl:artifact.s3Key === null ? null : await this.storage.signedUrl(artifact.s3Key),
      thumbnailUrl:artifact.thumbnailS3Key === null ? null : await this.storage.signedUrl(artifact.thumbnailS3Key),
    };
  }
}

export function toAgentArtifact(view: AgentArtifactView): AgentArtifact {
  return {
    id:view.id,chat_id:view.chatId,run_id:view.runId,kind:view.kind,status:view.status,purpose:view.purpose,
    mime_type:view.mimeType,size_bytes:view.sizeBytes,image_url:view.imageUrl,thumbnail_url:view.thumbnailUrl,
    revision:view.revision,target_type:view.targetType,target_id:view.targetId,target_revision:view.targetRevision,
    source_artifact_ids:view.sourceArtifactIds,regeneration_count:view.regenerationCount,review:view.review,
    created_at:view.createdAt.toISOString(),retained_until:view.retainedUntil?.toISOString()??null,
  };
}

function invalidTarget(): never {
  throw new ValidationError('Reference candidate has no entity target');
}

async function currentReferenceSet(
  references: TransactionalEntityReferenceServicePort,
  scope: AgentArtifactScope,
  entityId: string,
): Promise<EntityReferenceSet> {
  return references.getReferenceSet(scope.actorUserId,entityId,scope.organizationId);
}
