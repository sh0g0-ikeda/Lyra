import { assertImageDeliveryAllowed, type ImageDeliveryAudience, type ImageProvenance } from '../../domain/generation/ImageAccessPolicy.js';
import { requireOpenAIEntityInputCompatible } from '../../domain/generation/ImageInputProviderPolicy.js';
import { resolveEntityImageProvenance } from './EntityImageProvenance.js';
import { randomUUID } from 'node:crypto';
import { canonicalHash } from '../../domain/agent/AgentPolicy.js';
import { CREDIT_COSTS } from '../../domain/constants/credits.js';
import {
  ENTITY_IMPORT_MAX_FILE_SIZE_BYTES,
  ENTITY_REFERENCE_LIMITS,
} from '../../domain/constants/entityReference.js';
import {
  imageDataMatchesEntityReferenceUploadMimeType,
  type EntityReferenceUploadMimeType,
} from '../../domain/constants/entityReferenceUpload.js';
import {
  ConfigurationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../domain/errors/index.js';
import type { EntityType } from '../../domain/types/entity.js';
import type {
  EntityImportAnalysis,
  EntityReferenceImage,
  EntityReferenceSet,
} from '../../domain/types/entityReference.js';
import { parseStructuredFields } from '../../lib/validators/entity.schema.js';
import type { GenerationJobRepository } from '../../repositories/GenerationJobRepository.js';
import {
  isGenerationJobCancellationRace,
  isUniqueViolation,
} from '../../repositories/GenerationJobRepository.js';
import type { EntityReferenceRepository } from '../../repositories/EntityRepository.js';
import type { CreditServicePort } from '../credit/CreditService.js';
import type { OrganizationServicePort } from '../organization/OrganizationService.js';
import type { EntityGenerationQueuePort } from './EntityGenerationQueue.js';
import {
  NoopEntityGenerationRecoveryService,
  type EntityGenerationRecoveryServicePort,
} from './EntityGenerationRecoveryService.js';
import type { EntityImportAnalyzerPort } from '../../infrastructure/openai/OpenAIEntityImportAnalyzer.js';
import type { EntityImageStoragePort } from '../../infrastructure/aws/S3EntityImageStorage.js';
import {
  DEFAULT_GENERATION_CAPACITY_LIMITS,
  type GenerationCapacityLimits,
} from '../generation/GenerationCapacityGuard.js';
import { ensureAllowedReferenceSourceKey } from './EntityReferenceSourceKeyPolicy.js';
import type { OpenAIImageRuntimeProvenance } from '../../domain/constants/openAIImageModel.js';
import type { DatabaseClient } from '../../lib/db.js';

export interface ConfirmEntityReferencesRequest {
  selectedS3Keys: string[];
  primaryS3Key?: string;
  promptSupplement?: string | null;
  expectedUpdatedAt?: string;
  /** Internal retry key; public routes never accept this field. */
  referenceIdsByS3Key?: Readonly<Record<string, string>>;
  /** Internal adoption fence checked before storage finalization. */
  expectedTargetRevision?: string;
}

export interface PreparedEntityReferences {
  entityId: string;
  userId: string;
  organizationId: string | null;
  images: EntityReferenceImage[];
  primaryRefId: string;
  baseReferenceSet: EntityReferenceSet;
  targetRevision: string | null;
  entityUpdatedAt: string | null;
  referenceUpdatedAt: string | null;
  promptSupplement?: string | null;
  /** Internal persistence contract. Public/legacy confirmation keeps merge semantics. */
  persistenceMode?: 'merge' | 'replace';
}

/** Internal adoption port: storage finalization happens before the caller TX. */
export interface TransactionalEntityReferenceServicePort {
  getReferenceSet(userId: string, entityId: string, organizationId?: string | null): Promise<EntityReferenceSet>;
  readAdoptionTargetRevision(userId: string, entityId: string, organizationId?: string | null): Promise<string>;
  prepareReferences(
    userId: string,
    entityId: string,
    input: ConfirmEntityReferencesRequest,
    organizationId?: string | null,
    audience?: ImageDeliveryAudience,
  ): Promise<PreparedEntityReferences>;
  prepareAgentArtifactReferences?(
    userId:string,
    entityId:string,
    input:ConfirmEntityReferencesRequest,
    source:{artifactId:string;workId:string;s3Key:string;provenance:ImageProvenance;referenceSource:'upload'|'generated'},
    organizationId?:string|null,
    audience?:ImageDeliveryAudience,
  ):Promise<PreparedEntityReferences>;
  prepareAgentArtifactSelection?(
    userId:string,
    entityId:string,
    input:{keepRefIds:string[];primary:{source:'attachment'}|{source:'existing';refId:string};
      promptSupplement?:string|null;expectedTargetRevision:string},
    source:{artifactId:string;workId:string;s3Key:string;provenance:ImageProvenance;referenceSource:'upload'},
    organizationId?:string|null,
    audience?:ImageDeliveryAudience,
  ):Promise<PreparedEntityReferences>;
  prepareAgentPrimarySelection?(
    userId:string,entityId:string,input:{primaryRefId:string;expectedTargetRevision:string},
    organizationId?:string|null,
  ):Promise<PreparedEntityReferences>;
  commitPreparedReferences(
    prepared: PreparedEntityReferences,
    expectedUpdatedAt: string,
    transactionClient: DatabaseClient,
  ): Promise<EntityReferenceSet>;
}

export interface EntityReferenceServicePort {
  getReferenceSet(userId: string, entityId: string, organizationId?: string | null): Promise<EntityReferenceSet>;
  importImage(
    userId: string,
    input: {
      entityType: EntityType;
      imageBase64: string;
    },
    organizationId?: string | null,
  ): Promise<EntityImportAnalysis>;
  importUploadedImage(
    userId: string,
    input: {
      entityType: EntityType;
      imageData: Buffer;
      mimeType: EntityReferenceUploadMimeType;
      tmpImageS3Key: string;
      tmpImageCdnUrl: string;
    },
    organizationId?: string | null,
  ): Promise<EntityImportAnalysis>;
  enqueueReferenceGeneration(
    userId: string,
    entityId: string,
    input?: {
      sourceS3Key?: string | null;
    },
    organizationId?: string | null,
  ): Promise<{ jobId: string }>;
  confirmReferences(
    userId: string,
    entityId: string,
    input: ConfirmEntityReferencesRequest,
    organizationId?: string | null,
    audience?: ImageDeliveryAudience,
  ): Promise<EntityReferenceSet>;
  deleteReference(
    userId: string,
    entityId: string,
    refId: string,
    organizationId?: string | null,
    options?: { latestConfirmedOnly?: boolean },
  ): Promise<EntityReferenceSet>;
}

/**
 * Handles entity import/reference workflows: temporary upload analysis, async
 * candidate generation, and reference_set confirmation.
 */
export class EntityReferenceService implements EntityReferenceServicePort {
  public constructor(
    private readonly entityRepository: EntityReferenceRepository,
    private readonly generationJobRepository: GenerationJobRepository,
    private readonly creditService: CreditServicePort,
    private readonly imageAnalyzer: EntityImportAnalyzerPort,
    private readonly imageStorage: EntityImageStoragePort,
    private readonly generationQueue: EntityGenerationQueuePort,
    private readonly capacityLimits: GenerationCapacityLimits = DEFAULT_GENERATION_CAPACITY_LIMITS,
    private readonly generationEnabled = true,
    private readonly recoveryService: EntityGenerationRecoveryServicePort = new NoopEntityGenerationRecoveryService(),
    private readonly importAnalysisEnabled = true,
    private readonly organizationService?: OrganizationServicePort,
    private readonly imageProvenance?: OpenAIImageRuntimeProvenance,
  ) {}

  public async getReferenceSet(
    userId: string,
    entityId: string,
    organizationId: string | null = null,
  ): Promise<EntityReferenceSet> {
    const entity = await this.entityRepository.findReferenceContextByIdAndUserId(entityId, userId, organizationId);
    if (entity === null) {
      throw new NotFoundError('Entity not found');
    }

    return entity.referenceSet;
  }

  public async readAdoptionTargetRevision(
    userId: string,
    entityId: string,
    organizationId: string | null = null,
  ): Promise<string> {
    const read = this.entityRepository.findReferenceAdoptionContextByIdAndUserId;
    if (read === undefined) throw new ConfigurationError('Entity adoption revision reads are unavailable');
    const entity = await read.call(this.entityRepository,entityId,userId,organizationId);
    if (entity === null) throw new NotFoundError('Entity not found');
    return fingerprintEntityReferenceAdoptionTarget(entity.entityUpdatedAt,entity.referenceSet.updatedAt);
  }

  public async importImage(
    userId: string,
    input: {
      entityType: EntityType;
      imageBase64: string;
    },
    organizationId: string | null = null,
  ): Promise<EntityImportAnalysis> {
    const uploadedImage = parseImageDataUrl(input.imageBase64);
    if (uploadedImage.sizeBytes > ENTITY_IMPORT_MAX_FILE_SIZE_BYTES) {
      throw new ValidationError('Image file is too large');
    }
    if (!imageDataMatchesDeclaredMimeType(uploadedImage)) {
      throw new ValidationError('image_base64 content does not match declared image type');
    }

    return this.analyzeImportedImage(userId, {
      entityType: input.entityType,
      imageData: uploadedImage.imageData,
      mimeType: uploadedImage.mimeType,
      dataUrl: input.imageBase64,
      storedImage: null,
    }, organizationId);
  }

  public async importUploadedImage(
    userId: string,
    input: {
      entityType: EntityType;
      imageData: Buffer;
      mimeType: EntityReferenceUploadMimeType;
      tmpImageS3Key: string;
      tmpImageCdnUrl: string;
    },
    organizationId: string | null = null,
  ): Promise<EntityImportAnalysis> {
    if (
      input.imageData.length > ENTITY_IMPORT_MAX_FILE_SIZE_BYTES
      || !imageDataMatchesEntityReferenceUploadMimeType(input.imageData, input.mimeType)
    ) {
      throw new ValidationError('Uploaded image does not match the approved upload');
    }

    return this.analyzeImportedImage(userId, {
      entityType: input.entityType,
      imageData: input.imageData,
      mimeType: input.mimeType,
      dataUrl: `data:${input.mimeType};base64,${input.imageData.toString('base64')}`,
      storedImage: {
        s3Key: input.tmpImageS3Key,
        cdnUrl: input.tmpImageCdnUrl,
      },
    }, organizationId);
  }

  public async enqueueReferenceGeneration(
    userId: string,
    entityId: string,
    input?: {
      sourceS3Key?: string | null;
    },
    organizationId: string | null = null,
  ): Promise<{ jobId: string }> {
    if (!this.generationEnabled) {
      throw new ConflictError('Generation is temporarily disabled');
    }

    const entity = await this.entityRepository.findReferenceContextByIdAndUserId(entityId, userId, organizationId);
    if (entity === null) {
      throw new NotFoundError('Entity not found');
    }
    const sourceS3Key = input?.sourceS3Key ?? null;
    if (sourceS3Key !== null) {
      ensureAllowedReferenceSourceKey(sourceS3Key, userId, entityId);
      requireOpenAIEntityInputCompatible(await resolveEntityImageProvenance({
        userId,
        entityId,
        organizationId,
        s3Key: sourceS3Key,
        references: entity.referenceSet.images,
        jobs: this.generationJobRepository,
      }));
    }

    await this.recoveryService.recoverStaleJobsForEntity(userId, entity.entityId, organizationId);
    await this.ensureNoActiveGenerationJob(userId, entity.entityId, organizationId);

    let creditsConsumed = false;
    const reservedJobId = randomUUID();
    let createdJobId: string | null = null;

    try {
      const job = await this.generationJobRepository.create({
        id: reservedJobId,
        userId,
        organizationId,
        jobType: 'entity_generate',
        generationMode: null,
        creditCost: CREDIT_COSTS.ENTITY_GENERATION,
        capacityLimits: this.capacityLimits,
        params: {
          entity_id: entity.entityId,
          entity_type: entity.entityType,
          previous_entity_status: entity.status,
          ...(sourceS3Key === null ? {} : { source_s3_key: sourceS3Key }),
          ...(this.imageProvenance === undefined ? {} : {
            image_model: this.imageProvenance.imageModel,
            provider_model_id: this.imageProvenance.providerModelId,
            provider: this.imageProvenance.provider,
          }),
        },
      });
      createdJobId = job.id;

      if (organizationId === null) {
        await this.creditService.consumeCredits({
          userId,
          cost: CREDIT_COSTS.ENTITY_GENERATION,
          description: 'Entity reference generation',
          jobId: job.id,
        });
      } else {
        await this.getOrganizationService().consumeCredits({
          userId,
          organizationId,
          workId: entity.workId,
          cost: CREDIT_COSTS.ENTITY_GENERATION,
          description: 'Entity reference generation',
          jobId: job.id,
          eventType: 'entity_generation.started',
        });
      }
      creditsConsumed = true;

      const enqueueResult = await this.generationQueue.enqueue({
        jobId: job.id,
        userId,
        entityId: entity.entityId,
      });

      if (enqueueResult.messageId !== null) {
        await this.persistQueueMessageId(job.id, enqueueResult.messageId);
      }

      return { jobId: job.id };
    } catch (error) {
      let compensationError: unknown = null;

      if (createdJobId !== null) {
        try {
          await this.generationJobRepository.markFailed(createdJobId, 'Failed to enqueue entity generation job');
        } catch (markError) {
          compensationError ??= markError;
        }
      }

      if (creditsConsumed) {
        try {
          if (organizationId === null) {
            await this.creditService.refundCredits({
              userId,
              amount: CREDIT_COSTS.ENTITY_GENERATION,
              description: 'Refund for failed entity generation enqueue',
              jobId: createdJobId ?? reservedJobId,
            });
          } else {
            await this.getOrganizationService().refundCredits({
              organizationId,
              actorUserId: userId,
              amount: CREDIT_COSTS.ENTITY_GENERATION,
              description: 'Refund for failed entity generation enqueue',
              jobId: createdJobId ?? reservedJobId,
            });
          }
        } catch (refundError) {
          compensationError ??= refundError;
        }
      }

      if (compensationError !== null) {
        logEntityReferenceCompensationFailure('entity_generation_enqueue_compensation_failed', compensationError, {
          job_id: createdJobId ?? reservedJobId,
          entity_id: entity.entityId,
        });
      }

      if (error instanceof Error) {
        if (isGenerationJobCancellationRace(error)) {
          throw new ConflictError('Entity reference generation was stopped before it entered the queue');
        }
        if (isUniqueViolation(error)) {
          throw new ConflictError('Entity reference generation is already queued or processing');
        }

        throw error;
      }

      throw new ConfigurationError('Failed to enqueue entity generation job');
    }
  }

  public async confirmReferences(
    userId: string,
    entityId: string,
    input: ConfirmEntityReferencesRequest,
    organizationId: string | null = null,
    audience: ImageDeliveryAudience = 'mobile',
  ): Promise<EntityReferenceSet> {
    const prepared = await this.prepareReferences(userId,entityId,input,organizationId,audience);
    return this.persistPreparedReferences(prepared,input.expectedUpdatedAt);
  }

  public async prepareReferences(
    userId: string,
    entityId: string,
    input: ConfirmEntityReferencesRequest,
    organizationId: string | null = null,
    audience: ImageDeliveryAudience = 'mobile',
  ): Promise<PreparedEntityReferences> {
    return this.prepareReferencesInternal(userId,entityId,input,organizationId,audience);
  }

  public async prepareAgentArtifactReferences(
    userId:string,
    entityId:string,
    input:ConfirmEntityReferencesRequest,
    source:{artifactId:string;workId:string;s3Key:string;provenance:ImageProvenance;referenceSource:'upload'|'generated'},
    organizationId:string|null=null,
    audience:ImageDeliveryAudience='mobile',
  ):Promise<PreparedEntityReferences>{
    if(input.selectedS3Keys.length!==1||input.selectedS3Keys[0]!==source.s3Key){
      throw new ValidationError('Agent reference adoption must use its authorized artifact source');
    }
    const prepared = await this.prepareReferencesInternal(userId,entityId,input,organizationId,audience,source);
    return { ...prepared, persistenceMode:'replace' };
  }

  public async prepareAgentArtifactSelection(
    userId:string,
    entityId:string,
    input:{keepRefIds:string[];primary:{source:'attachment'}|{source:'existing';refId:string};
      promptSupplement?:string|null;expectedTargetRevision:string},
    source:{artifactId:string;workId:string;s3Key:string;provenance:ImageProvenance;referenceSource:'upload'},
    organizationId:string|null=null,
    audience:ImageDeliveryAudience='mobile',
  ):Promise<PreparedEntityReferences>{
    if(input.keepRefIds.length>ENTITY_REFERENCE_LIMITS.MAX_CONFIRM_COUNT-1
      || new Set(input.keepRefIds).size!==input.keepRefIds.length){
      throw new ValidationError('Agent reference selection is invalid');
    }
    const entity=await this.entityRepository.findReferenceContextByIdAndUserId(entityId,userId,organizationId);
    if(entity===null)throw new NotFoundError('Entity not found');
    if(entity.workId!==source.workId)throw new ValidationError('Agent artifact and entity must belong to the same work');
    const existingById=new Map(entity.referenceSet.images.map((image)=>[image.refId,image]));
    const kept=input.keepRefIds.map((refId)=>{
      const image=existingById.get(refId);
      if(image===undefined)throw new ConflictError('Selected entity reference is stale');
      return image;
    });
    if(input.primary.source==='existing'){
      if(!input.keepRefIds.includes(input.primary.refId))throw new ValidationError('Primary reference must be selected');
      if(!existingById.has(input.primary.refId))throw new ConflictError('Selected primary reference is stale');
    }
    const attachment=await this.prepareReferencesInternal(userId,entityId,{
      selectedS3Keys:[source.s3Key],primaryS3Key:source.s3Key,referenceIdsByS3Key:{[source.s3Key]:source.artifactId},
      expectedTargetRevision:input.expectedTargetRevision,
      ...(input.promptSupplement===undefined?{}:{promptSupplement:input.promptSupplement}),
    },organizationId,audience,source);
    const images=[...kept,...attachment.images];
    return{...attachment,images,primaryRefId:input.primary.source==='attachment' ? source.artifactId : input.primary.refId};
  }

  public async prepareAgentPrimarySelection(
    userId:string,entityId:string,input:{primaryRefId:string;expectedTargetRevision:string},organizationId:string|null=null,
  ):Promise<PreparedEntityReferences>{
    const adoptionRead=this.entityRepository.findReferenceAdoptionContextByIdAndUserId;
    if(adoptionRead===undefined)throw new ConfigurationError('Entity adoption revision reads are unavailable');
    const entity=await adoptionRead.call(this.entityRepository,entityId,userId,organizationId);
    if(entity===null)throw new NotFoundError('Entity not found');
    const entityUpdatedAt='entityUpdatedAt' in entity&&entity.entityUpdatedAt instanceof Date?entity.entityUpdatedAt:null;
    const targetRevision=entityUpdatedAt===null?null:fingerprintEntityReferenceAdoptionTarget(entityUpdatedAt,entity.referenceSet.updatedAt);
    if(targetRevision!==input.expectedTargetRevision)throw new ConflictError('Entity or its references changed; review the selection again');
    if(!entity.referenceSet.images.some((image)=>image.refId===input.primaryRefId))throw new ConflictError('Selected primary reference is stale');
    return{entityId,userId,organizationId,images:[...entity.referenceSet.images],primaryRefId:input.primaryRefId,
      baseReferenceSet:entity.referenceSet,targetRevision,entityUpdatedAt:entityUpdatedAt?.toISOString()??null,
      referenceUpdatedAt:entity.referenceSet.updatedAt.toISOString()};
  }

  private async prepareReferencesInternal(
    userId:string,
    entityId:string,
    input:ConfirmEntityReferencesRequest,
    organizationId:string|null,
    audience:ImageDeliveryAudience,
    agentSource?:{artifactId:string;workId:string;s3Key:string;provenance:ImageProvenance;referenceSource:'upload'|'generated'},
  ):Promise<PreparedEntityReferences>{
    const adoptionRead = input.expectedTargetRevision === undefined
      ? undefined : this.entityRepository.findReferenceAdoptionContextByIdAndUserId;
    if (input.expectedTargetRevision !== undefined && adoptionRead === undefined) {
      throw new ConfigurationError('Entity adoption revision reads are unavailable');
    }
    const entity = adoptionRead === undefined
      ? await this.entityRepository.findReferenceContextByIdAndUserId(entityId,userId,organizationId)
      : await adoptionRead.call(this.entityRepository,entityId,userId,organizationId);
    if (entity === null) {
      throw new NotFoundError('Entity not found');
    }
    if(agentSource!==undefined&&entity.workId!==agentSource.workId){
      throw new ValidationError('Agent artifact and entity must belong to the same work');
    }
    const entityUpdatedAt = 'entityUpdatedAt' in entity && entity.entityUpdatedAt instanceof Date
      ? entity.entityUpdatedAt : null;
    const targetRevision = entityUpdatedAt === null
      ? null : fingerprintEntityReferenceAdoptionTarget(entityUpdatedAt,entity.referenceSet.updatedAt);
    if (input.expectedTargetRevision !== undefined && targetRevision !== input.expectedTargetRevision) {
      throw new ConflictError('Entity or its references changed; review the candidate again');
    }

    if (input.selectedS3Keys.length < ENTITY_REFERENCE_LIMITS.MIN_CONFIRM_COUNT) {
      throw new ValidationError('At least one reference image must be selected');
    }
    if (input.selectedS3Keys.length > ENTITY_REFERENCE_LIMITS.MAX_CONFIRM_COUNT) {
      throw new ValidationError('Too many reference images were selected');
    }
    const selectedS3Keys = [...input.selectedS3Keys];

    const primaryS3Key = input.primaryS3Key ?? selectedS3Keys[0];
    if (!selectedS3Keys.includes(primaryS3Key)) {
      throw new ValidationError('primary_s3_key must be included in selected_s3_keys');
    }
    const finalizedImages: EntityReferenceImage[] = [];

    const provenanceByKey = new Map(await Promise.all(selectedS3Keys.map(async (s3Key) => {
      const provenance = agentSource?.s3Key===s3Key ? agentSource.provenance
        : await resolveEntityImageProvenance({ userId, entityId, organizationId, s3Key,
          references: entity.referenceSet.images, jobs: this.generationJobRepository });
      assertImageDeliveryAllowed(provenance, audience);
      return [s3Key, provenance] as const;
    })));

    for (const sourceS3Key of selectedS3Keys) {
      if(agentSource?.s3Key!==sourceS3Key)ensureAllowedReferenceSourceKey(sourceS3Key, userId, entityId);

      const requestedRefId = input.referenceIdsByS3Key?.[sourceS3Key];
      if (requestedRefId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(requestedRefId)) {
        throw new ValidationError('Prepared reference identity is invalid');
      }
      const refId = requestedRefId ?? randomUUID();
      const storedImage = await this.imageStorage.finalizeReferenceImage({
        userId,
        entityId,
        refId,
        sourceS3Key,
        ...(agentSource?.s3Key===sourceS3Key?{agentArtifactSource:{artifactId:agentSource.artifactId,workId:agentSource.workId}}:{}),
      });

      finalizedImages.push({
        ...provenanceByKey.get(sourceS3Key),
        refId,
        s3Key: storedImage.s3Key,
        cdnUrl: storedImage.cdnUrl,
        source: agentSource?.s3Key===sourceS3Key ? agentSource.referenceSource
          : sourceS3Key.startsWith(`session/${userId}/entities/${entityId}/`) ? 'generated' : 'upload',
        createdAt: new Date().toISOString(),
      });
    }

    const primaryReference = finalizedImages.find(
      (_image, index) => selectedS3Keys[index] === primaryS3Key,
    ) ?? finalizedImages[0];
    return {
      entityId,userId,organizationId,images:finalizedImages,primaryRefId:primaryReference.refId,
      baseReferenceSet:entity.referenceSet,targetRevision,
      entityUpdatedAt:entityUpdatedAt?.toISOString()??null,
      referenceUpdatedAt:targetRevision===null?null:entity.referenceSet.updatedAt.toISOString(),
      ...(input.promptSupplement === undefined ? {} : { promptSupplement:input.promptSupplement }),
    };
  }

  public async commitPreparedReferences(
    prepared: PreparedEntityReferences,
    expectedTargetRevision: string,
    transactionClient: DatabaseClient,
  ): Promise<EntityReferenceSet> {
    if (prepared.targetRevision !== expectedTargetRevision
      || prepared.entityUpdatedAt === null || prepared.referenceUpdatedAt === null) {
      throw new ConflictError('Entity or its references changed; review the candidate again');
    }
    return this.persistPreparedReferences(prepared,{
      expectedUpdatedAt:prepared.referenceUpdatedAt,expectedEntityUpdatedAt:prepared.entityUpdatedAt,
    },transactionClient);
  }

  private async persistPreparedReferences(
    prepared: PreparedEntityReferences,
    expected?: { expectedUpdatedAt?: string; expectedEntityUpdatedAt?: string } | string,
    transactionClient?: DatabaseClient,
  ): Promise<EntityReferenceSet> {
    const fences = typeof expected === 'string' ? {expectedUpdatedAt:expected} : expected;
    const saved = await this.entityRepository.saveConfirmedReferences({
      entityId:prepared.entityId,userId:prepared.userId,organizationId:prepared.organizationId,
      images:prepared.images,primaryRefId:prepared.primaryRefId,
      ...(prepared.persistenceMode === undefined ? {} : { persistenceMode:prepared.persistenceMode }),
      ...(prepared.promptSupplement === undefined ? {} : { promptSupplement:prepared.promptSupplement }),
      ...(fences?.expectedUpdatedAt === undefined ? {} : {expectedUpdatedAt:fences.expectedUpdatedAt}),
      ...(fences?.expectedEntityUpdatedAt === undefined ? {} : {expectedEntityUpdatedAt:fences.expectedEntityUpdatedAt}),
    },transactionClient);

    if (saved === null) {
      if (fences !== undefined) throw new ConflictError('Entity or its references changed; review the candidate again');
      throw new ConfigurationError('Failed to persist entity references');
    }

    return saved;
  }

  public async deleteReference(
    userId: string,
    entityId: string,
    refId: string,
    organizationId: string | null = null,
    options: { latestConfirmedOnly?: boolean } = {},
  ): Promise<EntityReferenceSet> {
    const entity = await this.entityRepository.findReferenceContextByIdAndUserId(entityId, userId, organizationId);
    if (entity === null) {
      throw new NotFoundError('Entity not found');
    }

    if (!entity.referenceSet.images.some((image) => image.refId === refId)) {
      throw new NotFoundError('Reference image not found');
    }

    const usageCount = await this.entityRepository.countEntityStateUsageByReferenceId(
      entityId,
      userId,
      refId,
      organizationId,
    );
    if (usageCount > 0) {
      throw new ConflictError('Reference image is currently used by an entity state');
    }

    const updated = await this.entityRepository.deleteReferenceImage({
      entityId,
      userId,
      organizationId,
      refId,
      latestConfirmedOnly: options.latestConfirmedOnly,
    });
    if (updated === null) {
      throw new ConfigurationError('Failed to delete entity reference');
    }

    return updated;
  }

  private async analyzeImportedImage(
    userId: string,
    input: {
      entityType: EntityType;
      imageData: Buffer;
      mimeType: EntityReferenceUploadMimeType;
      dataUrl: string;
      storedImage: {
        s3Key: string;
        cdnUrl: string;
      } | null;
    },
    organizationId: string | null,
  ): Promise<EntityImportAnalysis> {
    if (!this.importAnalysisEnabled) {
      throw new ConflictError('Entity import analysis is temporarily disabled');
    }

    let creditsConsumed = false;
    try {
      if (organizationId === null) {
        await this.creditService.consumeCredits({
          userId,
          cost: CREDIT_COSTS.ENTITY_IMPORT_ANALYSIS,
          description: 'Entity import analysis',
        });
      } else {
        await this.getOrganizationService().consumeCredits({
          userId,
          organizationId,
          cost: CREDIT_COSTS.ENTITY_IMPORT_ANALYSIS,
          description: 'Entity import analysis',
          eventType: 'entity_import.started',
        });
      }
      creditsConsumed = true;

      const storedImage = input.storedImage
        ?? await this.imageStorage.storeImportedImage({
          userId,
          imageData: input.imageData,
          mimeType: input.mimeType,
        });
      const analysis = await this.imageAnalyzer.analyze({
        entityType: input.entityType,
        dataUrl: input.dataUrl,
      });

      return {
        suggestedFields: parseStructuredFields(input.entityType, analysis.suggestedFields),
        promptSupplement: analysis.promptSupplement.slice(
          0,
          ENTITY_REFERENCE_LIMITS.MAX_PROMPT_SUPPLEMENT_LENGTH,
        ),
        tmpImageS3Key: storedImage.s3Key,
        tmpImageCdnUrl: storedImage.cdnUrl,
      };
    } catch (error) {
      if (creditsConsumed) {
        try {
          if (organizationId === null) {
            await this.creditService.refundCredits({
              userId,
              amount: CREDIT_COSTS.ENTITY_IMPORT_ANALYSIS,
              description: 'Refund for failed entity import analysis',
            });
          } else {
            await this.getOrganizationService().refundCredits({
              organizationId,
              actorUserId: userId,
              amount: CREDIT_COSTS.ENTITY_IMPORT_ANALYSIS,
              description: 'Refund for failed entity import analysis',
            });
          }
        } catch (refundError) {
          logEntityReferenceCompensationFailure('entity_import_refund_failed', refundError, {
            user_id: userId,
            organization_id: organizationId,
          });
        }
      }

      throw error;
    }
  }

  private async persistQueueMessageId(jobId: string, messageId: string): Promise<void> {
    try {
      await this.generationJobRepository.attachQueueMessageId(jobId, messageId);
    } catch {
      // The queue accepted the job already. Missing metadata should not refund
      // or mark the entity generation as failed.
    }
  }

  private async ensureNoActiveGenerationJob(
    userId: string,
    entityId: string,
    organizationId: string | null,
  ): Promise<void> {
    const activeJob = await this.generationJobRepository.findActiveEntityGenerationJob(userId, entityId, organizationId);
    if (activeJob !== null) {
      throw new ConflictError('Entity reference generation is already queued or processing');
    }
  }

  private getOrganizationService(): OrganizationServicePort {
    if (this.organizationService === undefined) {
      throw new ConfigurationError('Organization service is required for enterprise entity generation');
    }
    return this.organizationService;
  }
}

export function fingerprintEntityReferenceAdoptionTarget(entityUpdatedAt: Date, referenceUpdatedAt: Date): string {
  return canonicalHash({entity_updated_at:entityUpdatedAt.toISOString(),reference_updated_at:referenceUpdatedAt.toISOString()});
}

interface ParsedImageDataUrl {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  imageData: Buffer;
  sizeBytes: number;
}

function parseImageDataUrl(value: string): ParsedImageDataUrl {
  const match = value.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/u);
  if (match === null) {
    throw new ValidationError('image_base64 must be a PNG, JPEG, or WebP data URL');
  }

  const imageData = Buffer.from(match[2], 'base64');
  if (imageData.length === 0) {
    throw new ValidationError('image_base64 must not be empty');
  }

  return {
    mimeType: match[1] as ParsedImageDataUrl['mimeType'],
    imageData,
    sizeBytes: imageData.length,
  };
}

function imageDataMatchesDeclaredMimeType(image: ParsedImageDataUrl): boolean {
  switch (image.mimeType) {
    case 'image/png':
      return startsWithBytes(image.imageData, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg':
      return startsWithBytes(image.imageData, [0xff, 0xd8, 0xff]);
    case 'image/webp':
      return (
        image.imageData.length >= 12 &&
        image.imageData.subarray(0, 4).toString('ascii') === 'RIFF' &&
        image.imageData.subarray(8, 12).toString('ascii') === 'WEBP'
      );
  }
}

function startsWithBytes(value: Buffer, expectedBytes: number[]): boolean {
  if (value.length < expectedBytes.length) {
    return false;
  }

  return expectedBytes.every((expectedByte, index) => value[index] === expectedByte);
}

function logEntityReferenceCompensationFailure(
  event: string,
  error: unknown,
  metadata: Record<string, unknown>,
): void {
  console.error(
    JSON.stringify({
      level: 'error',
      event,
      message: error instanceof Error ? error.message : String(error),
      ...metadata,
    }),
  );
}
