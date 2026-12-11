import { ENTITY_REFERENCE_GENERATION } from '../../domain/constants/entityReference.js';
import { GPT_IMAGE_25_SUNBURST_SNAPSHOT } from '../../domain/constants/openAIImageModel.js';
import { hasGenerationQuote, type QuotedGenerationInputsPort } from '../generation/QuotedGenerationInputs.js';
import { OPENAI_INPUT_IMAGE_MAX_BYTES } from '../../domain/constants/imageInput.js';
import { ConfigurationError, ValidationError } from '../../domain/errors/index.js';
import { claimGenerationJobWithRetry } from '../../domain/generation/GenerationJobClaimRetry.js';
import {
  requireOpenAIEntityInputCompatible,
  requireOpenAIEntityJobCompatible,
  resolveQuotedOpenAIImageModel,
} from '../../domain/generation/ImageInputProviderPolicy.js';
import { sanitizePersistedErrorMessage } from '../../lib/errorSanitizer.js';
import type {
  EntityReferenceContext,
  PersistedEntityGenerationJobParams,
} from '../../domain/types/entityReference.js';
import type { GenerationJob } from '../../domain/types/job.js';
import { computeStateReferenceFingerprint } from '../../domain/state/StateReferenceFingerprint.js';
import {
  isReadyEntityStateReferenceContext,
  type EntityStateReferenceContext,
} from '../../domain/types/entityStateReference.js';
import type { CreditServicePort } from '../credit/CreditService.js';
import type { OrganizationServicePort } from '../organization/OrganizationService.js';
import type { EntityReferenceRepository } from '../../repositories/EntityRepository.js';
import type { EntityGenerationExecutionRepository } from '../../repositories/EntityGenerationExecutionRepository.js';
import type { EntityStateReferenceRepository } from '../../repositories/EntityStateReferenceRepository.js';
import type {
  GenerationJobCancellationControlRepository,
  GenerationJobRepository,
} from '../../repositories/GenerationJobRepository.js';
import type {
  EntityReferenceGeneratorPort,
} from '../../infrastructure/openai/OpenAIEntityReferenceGenerator.js';
import type {
  EntityImageStoragePort,
} from '../../infrastructure/aws/S3EntityImageStorage.js';
import type { StoredImageLoaderPort } from '../../infrastructure/aws/S3StoredImageLoader.js';
import type { EntityReferencePromptBuilderPort } from './EntityReferencePromptBuilder.js';
import type {
  CompiledEntityReferencePrompt,
  EntityReferencePromptCompilerPort,
} from './EntityReferencePromptCompiler.js';
import { ensureAllowedReferenceSourceKey } from './EntityReferenceSourceKeyPolicy.js';
import { ensureOwnedEntityReferenceImageKey } from '../storage/StoredImageKeyPolicy.js';
import { resolveEntityImageProvenance } from './EntityImageProvenance.js';
import { runImageProviderAttempts } from '../generation/ImageProviderAttempts.js';
import { assertRasterImageInput } from '../../domain/generation/RasterImageInput.js';
import { generationFailureDiagnostic } from '../generation/GenerationFailureDiagnostic.js';
import { parseAgentGenerationInput, type AgentGenerationInput } from '../../domain/agent/AgentGenerationInput.js';
import type { AgentImageStoragePort } from '../agent/AgentArtifactService.js';
import { normalizeAgentProviderImage } from '../../infrastructure/image/AgentProviderImageNormalizer.js';
import { randomUUID } from 'node:crypto';

export interface ProcessEntityGenerationJobResult {
  status: 'processed' | 'skipped';
  jobStatus?: 'completed' | 'failed' | 'cancelled';
}

const ENTITY_GENERATION_HEARTBEAT_INTERVAL_MS = 60_000;

export class EntityGenerationWorkerService {
  public constructor(
    private readonly executionRepository: EntityGenerationExecutionRepository,
    private readonly entityRepository: EntityReferenceRepository,
    private readonly promptBuilder: EntityReferencePromptBuilderPort,
    private readonly promptCompiler: EntityReferencePromptCompilerPort,
    private readonly generator: EntityReferenceGeneratorPort,
    private readonly imageStorage: EntityImageStoragePort,
    private readonly creditService: CreditServicePort,
    private readonly storedImageLoader: StoredImageLoaderPort,
    private readonly imageModel: string = ENTITY_REFERENCE_GENERATION.MODEL,
    private readonly generationEnabled = true,
    private readonly organizationService?: OrganizationServicePort,
    private readonly cancellationControl?: GenerationJobCancellationControlRepository,
    private readonly stateRepository?: EntityStateReferenceRepository,
    private readonly quotedInputs?: QuotedGenerationInputsPort,
    private readonly sourceProvenanceJobs?: Pick<GenerationJobRepository, 'findByIdAndUserId'>,
    private readonly agentCandidateStorage?:AgentImageStoragePort,
  ) {}

  public async processJob(jobId: string): Promise<ProcessEntityGenerationJobResult> {
    if (!this.generationEnabled) {
      throw new ConfigurationError('Entity generation worker is temporarily disabled');
    }

    const job = await claimGenerationJobWithRetry(() => this.executionRepository.claimQueuedEntityGenerationJob(jobId));
    if (job === null) {
      return { status: 'skipped' };
    }
    if (await this.finalizeCancellationIfRequested(job.id)) {
      return { status: 'processed', jobStatus: 'cancelled' };
    }

    const heartbeatTimer = await this.startProgressHeartbeat(job);
    try {
      const params = parsePersistedParams(job.params);
      if (params === null) {
        await this.failJob(job, 'Entity generation job params are invalid', null);
        return { status: 'processed', jobStatus: 'failed' };
      }
      let workIdForAudit: string | null = null;
      let currentStage = 'prepare_inputs';
      try {
        const sealedAgentInput=agentGenerationInput(job.params);
        const agentMarker=agentEntityCandidate(job.params);
        const providerModelId = resolveQuotedOpenAIImageModel(job.params, this.imageModel);
        requireOpenAIEntityJobCompatible(job.params, providerModelId);
        if (hasGenerationQuote(job) && this.quotedInputs === undefined) {
          throw new ConfigurationError('Quoted entity execution is not configured');
        }
        const quoted = hasGenerationQuote(job) ? await this.quotedInputs!.entity(job) : null;
        let entity: EntityReferenceContext;
        let compilerBrief: string;
        let compiled: CompiledEntityReferencePrompt;
        let inputImages: Array<{ dataUrl: string }>;
        let generationPrompt: string;

        if (params.target === 'entity_state') {
          if (!isPersistedEntityStateGenerationParams(params)) {
            throw new ConfigurationError('Entity state generation job params are invalid');
          }
          const state = quoted?.snapshot.state ?? await this.loadCurrentStateContext(job, params);
          requireOpenAIEntityInputCompatible(state.baseReference);
          entity = toEntityReferenceContext(state);
          workIdForAudit = state.workId;
          const draftPrompt = this.promptBuilder.buildStateGenerationPrompt(state);
          compilerBrief = this.promptBuilder.buildStateCompilerBrief(state);
          compiled = await compilePromptSafely(this.promptCompiler, entity, draftPrompt, compilerBrief);
          inputImages = quoted?.inputImages ?? await buildStateGeneratorInputImages(state, this.storedImageLoader);
          generationPrompt = buildStatePreviewPrompt(compiled.prompt);
        } else {
          const baseEntity = quoted?.snapshot.entity ?? await this.entityRepository.findReferenceContextByIdAndUserId(
            params.entity_id,
            job.userId,
            job.organizationId ?? null,
          );
          if (baseEntity === null) {
            throw new ConfigurationError('Entity not found for generation job');
          }
          if (quoted === null && params.source_s3_key !== undefined) {
            ensureAllowedReferenceSourceKey(
              params.source_s3_key,
              job.userId,
              params.entity_id,
              'source_s3_key',
            );
            requireOpenAIEntityInputCompatible(await resolveEntityImageProvenance({
              userId: job.userId,
              entityId: params.entity_id,
              organizationId: job.organizationId ?? null,
              s3Key: params.source_s3_key,
              references: baseEntity.referenceSet.images,
              jobs: this.sourceProvenanceJobs,
            }));
          }
          entity = baseEntity;
          workIdForAudit = entity.workId;
          const draftPrompt = this.promptBuilder.buildGenerationPrompt(entity);
          compilerBrief = this.promptBuilder.buildCompilerBrief(entity);
          compiled = await compilePromptSafely(this.promptCompiler, entity, draftPrompt, compilerBrief);
          inputImages = quoted?.inputImages ?? await buildGeneratorInputImages(params, job.userId, this.storedImageLoader);
          generationPrompt = buildPreviewVariationPrompt(
            compiled.prompt,
            job.id,
            params.source_s3_key !== undefined,
            entity.entityType,
          );
        }
        if(sealedAgentInput!==null){
          inputImages=await loadAgentEntityInputImages(sealedAgentInput,this.storedImageLoader);
          generationPrompt=appendAgentEntityInstructions(generationPrompt,sealedAgentInput);
        }
      currentStage = 'rendering';
      const generationAttempt = await runImageProviderAttempts({
        jobId: job.id,
        stage: 'entity_render',
        finalizeCancellation: () => this.finalizeCancellationIfRequested(job.id),
        attempt: () => this.generator.generateCandidates({
          prompt: generationPrompt,
          inputImages,
          ...(quoted !== null && providerModelId !== undefined && providerModelId !== this.imageModel
            ? { providerModelId } : {}),
        }),
        validate: (result) => {
          assertGeneratedCandidates(result.candidates);
          if (providerModelId !== undefined
            && (providerModelId !== this.imageModel || providerModelId === GPT_IMAGE_25_SUNBURST_SNAPSHOT)
            && result.providerModelId !== providerModelId) {
            throw new ValidationError('Entity preview did not return the quoted model');
          }
        },
      });
      if (generationAttempt.status === 'cancelled') {
        return { status: 'processed', jobStatus: 'cancelled' };
      }
      const generated = generationAttempt.value;
      currentStage = 'commit_gate';
      if (!(await this.beginCommit(job.id))) {
        return { status: 'processed', jobStatus: 'cancelled' };
      }

      const storedCandidates = [];
      currentStage = 'storage';

      for (let index = 0; index < generated.candidates.length; index += 1) {
        const candidate = generated.candidates[index];
        const artifactId=index===0?agentMarker?.artifactId??randomUUID():randomUUID();
        if(agentMarker===null){
          const storedImage=await this.imageStorage.storeGeneratedCandidate({userId:job.userId,entityId:entity.entityId,
            jobId:job.id,candidateIndex:index+1,imageData:candidate.imageData,mimeType:candidate.mimeType});
          storedCandidates.push({refId:`${job.id}-${index+1}`,s3Key:storedImage.s3Key,cdnUrl:storedImage.cdnUrl,
            mimeType:artifactMimeType(candidate.mimeType),sizeBytes:candidate.imageData.length});
        }else{
          const storedImage=await storeAgentEntityCandidate(this.agentCandidateStorage,agentMarker,artifactId,job.userId,candidate.imageData,candidate.mimeType);
          storedCandidates.push({refId:`${job.id}-${index+1}`,artifactId,thumbnailS3Key:storedImage.thumbnailS3Key,
            s3Key:storedImage.s3Key,cdnUrl:storedImage.cdnUrl,mimeType:artifactMimeType(candidate.mimeType),sizeBytes:candidate.imageData.length});
        }
      }

      currentStage = 'persist_result';
      const completed = await this.executionRepository.completeEntityGeneration({
        jobId: job.id,
        userId: job.userId,
        structuredFields: entity.structuredFields,
        candidates: storedCandidates,
        compiledBrief: compilerBrief,
        compiledPrompt: generationPrompt,
        openaiRequestId: generated.openaiRequestId,
        costUsd: generated.costUsd,
        compiledPromptUsed: compiled.compilerProvider !== 'none',
        promptCompilerProvider: compiled.compilerProvider,
        compilerModel: compiled.compilerModel,
        compilerPromptVersion: compiled.compilerPromptVersion,
        compilerError: compiled.compilerProvider === 'none' ? 'Entity prompt compiler fallback used' : null,
        imageModel: generated.imageModel ?? this.imageModel,
        ...(generated.providerModelId === undefined ? {} : { providerModelId: generated.providerModelId }),
        ...(generated.provider === undefined ? {} : { provider: generated.provider }),
        imageParams: {
          quality: ENTITY_REFERENCE_GENERATION.QUALITY,
          size: ENTITY_REFERENCE_GENERATION.SIZE,
        },
        createdAt: new Date().toISOString(),
      });

      if (!completed) {
        throw new ConfigurationError('Failed to persist entity generation job result');
      }

        await this.recordGenerationCompleted(job, entity, generated);
        return { status: 'processed', jobStatus: 'completed' };
      } catch (error) {
        if (await this.finalizeCancellationIfRequested(job.id)) {
          return { status: 'processed', jobStatus: 'cancelled' };
        }
        console.error('entity_generation_failed', { jobId: job.id, stage: currentStage, ...generationFailureDiagnostic(error) });
        await this.failJob(job, sanitizePersistedErrorMessage(error, 'Entity generation failed'), workIdForAudit);
        return { status: 'processed', jobStatus: 'failed' };
      }
    } finally {
      clearInterval(heartbeatTimer);
    }
  }

  private async loadCurrentStateContext(
    job: GenerationJob,
    params: PersistedEntityStateGenerationJobParams,
  ): Promise<EntityStateReferenceContext> {
    if (this.stateRepository === undefined) {
      throw new ConfigurationError('Entity state reference repository is not configured');
    }
    const state = await this.stateRepository.findContextByIdAndUserId(
      params.entity_id,
      params.entity_state_id,
      job.userId,
      job.organizationId ?? null,
    );
    if (state === null || !isReadyEntityStateReferenceContext(state)) {
      throw new ConfigurationError('Entity state reference inputs are no longer available');
    }
    const currentFingerprint = computeStateReferenceFingerprint({
      entityId: state.entityId,
      stateId: state.stateId,
      name: state.stateName,
      description: state.stateDescription,
      baseRefId: state.baseReference.refId,
    });
    if (
      state.stateRevision !== params.state_revision
      || state.stateName !== params.state_name
      || state.stateDescription !== params.state_description
      || state.baseReference.refId !== params.base_primary_ref_id
      || currentFingerprint !== params.state_input_fingerprint
    ) {
      throw new ConfigurationError('Entity state or base reference changed after the preview was queued');
    }
    return state;
  }

  private async finalizeCancellationIfRequested(jobId: string): Promise<boolean> {
    return this.cancellationControl?.finalizeCancellation(jobId) ?? false;
  }

  private async beginCommit(jobId: string): Promise<boolean> {
    if (this.cancellationControl === undefined) {
      return true;
    }
    if (await this.cancellationControl.beginCommit(jobId)) {
      return true;
    }
    if (await this.cancellationControl.finalizeCancellation(jobId)) {
      return false;
    }
    throw new ConfigurationError('Entity generation commit gate could not be acquired');
  }

  private async startProgressHeartbeat(job: GenerationJob): Promise<ReturnType<typeof setInterval>> {
    await this.touchJobProgress(job);
    return setInterval(() => {
      void this.touchJobProgress(job);
    }, ENTITY_GENERATION_HEARTBEAT_INTERVAL_MS);
  }

  private async touchJobProgress(job: GenerationJob): Promise<void> {
    try {
      await this.executionRepository.touchEntityGenerationProgress({
        jobId: job.id,
        userId: job.userId,
        message: 'Generating entity reference.',
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[entity-generation-worker] heartbeat failed for job ${job.id}: ${reason}`);
    }
  }

  private async failJob(
    job: GenerationJob,
    errorMessage: string,
    workId: string | null,
  ): Promise<void> {
    const failed = await this.executionRepository.failEntityGeneration({
      jobId: job.id,
      userId: job.userId,
      errorMessage,
    });
    if (!failed) {
      return;
    }

    if (job.creditCost > 0) {
      try {
        await this.refundFailedJobCredits(job);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(
          `[entity-generation-worker] failed to refund failed job ${job.id}; recovery will retry missing refund ledger: ${reason}`,
        );
      }
    }

    await this.recordGenerationFailed(job, workId, errorMessage);
  }

  private async refundFailedJobCredits(job: GenerationJob): Promise<void> {
    const organizationId = job.organizationId ?? null;
    if (organizationId === null) {
      await this.creditService.refundCredits({
        userId: job.userId,
        amount: job.creditCost,
        description: 'Refund for failed entity generation job',
        jobId: job.id,
      });
      return;
    }

    if (this.organizationService === undefined) {
      throw new ConfigurationError('Organization service is required to refund enterprise entity generation jobs');
    }

    await this.organizationService.refundCredits({
      organizationId,
      actorUserId: job.userId,
      amount: job.creditCost,
      description: 'Refund for failed entity generation job',
      jobId: job.id,
    });
  }

  private async recordGenerationCompleted(
    job: GenerationJob,
    entity: EntityReferenceContext,
    generated: { openaiRequestId: string | null; costUsd: number | null; imageModel?: string | null },
  ): Promise<void> {
    const organizationId = job.organizationId ?? null;
    if (organizationId === null || this.organizationService === undefined) {
      return;
    }

    try {
      await this.organizationService.recordGenerationCompleted({
        organizationId,
        userId: job.userId,
        workId: entity.workId,
        jobId: job.id,
        generationType: 'entity_generate',
        metadata: {
          entity_id: entity.entityId,
          entity_type: entity.entityType,
          image_model: generated.imageModel ?? this.imageModel,
          cost_usd: generated.costUsd,
          openai_request_id: generated.openaiRequestId,
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[entity-generation-worker] failed to record enterprise generation completion ${job.id}: ${reason}`);
    }
  }

  private async recordGenerationFailed(
    job: GenerationJob,
    workId: string | null,
    errorMessage: string,
  ): Promise<void> {
    const organizationId = job.organizationId ?? null;
    if (organizationId === null || this.organizationService === undefined) {
      return;
    }

    try {
      await this.organizationService.recordGenerationFailed({
        organizationId,
        userId: job.userId,
        workId,
        jobId: job.id,
        generationType: 'entity_generate',
        errorMessage,
        metadata: {
          entity_id: typeof job.params.entity_id === 'string' ? job.params.entity_id : null,
          entity_type: typeof job.params.entity_type === 'string' ? job.params.entity_type : null,
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[entity-generation-worker] failed to record enterprise generation failure ${job.id}: ${reason}`);
    }
  }
}

function assertGeneratedCandidates(
  candidates: Array<{ imageData: Buffer; mimeType: string }>,
): void {
  if (candidates.length === 0) {
    throw new ConfigurationError('Entity reference generator returned no candidates');
  }

  if (candidates.some((candidate) => candidate.imageData.length === 0)) {
    throw new ConfigurationError('Entity reference generator returned empty image data');
  }
  for (const candidate of candidates) {
    assertRasterImageInput(candidate.imageData, candidate.mimeType);
  }
}

function artifactMimeType(value:string):'image/jpeg'|'image/png'|'image/webp' {
  if(value==='image/jpeg'||value==='image/png'||value==='image/webp')return value;
  throw new ConfigurationError('Generated entity image type is not supported for an agent artifact');
}

function parsePersistedParams(value: Record<string, unknown>): PersistedEntityGenerationJobParams | null {
  const entityId = value.entity_id;
  const entityType = value.entity_type;
  const previousEntityStatus = value.previous_entity_status;
  const sourceS3Key = value.source_s3_key;
  const target = value.target;

  if (
    typeof entityId !== 'string' ||
    (entityType !== 'character' && entityType !== 'nonhuman' && entityType !== 'object') ||
    (previousEntityStatus !== 'draft' && previousEntityStatus !== 'ready') ||
    (sourceS3Key !== undefined && typeof sourceS3Key !== 'string') ||
    (target !== undefined && target !== 'entity' && target !== 'entity_state')
  ) {
    return null;
  }

  if (target === 'entity_state') {
    const entityStateId = value.entity_state_id;
    const basePrimaryRefId = value.base_primary_ref_id;
    const stateInputFingerprint = value.state_input_fingerprint;
    const stateRevision = value.state_revision;
    const stateName = value.state_name;
    const stateDescription = value.state_description;
    const imageModel = value.image_model;
    const pricingVersion = value.pricing_version;
    if (
      sourceS3Key !== undefined
      || typeof entityStateId !== 'string'
      || typeof basePrimaryRefId !== 'string'
      || typeof stateInputFingerprint !== 'string'
      || typeof stateRevision !== 'string'
      || typeof stateName !== 'string'
      || typeof stateDescription !== 'string'
      || typeof imageModel !== 'string'
      || typeof pricingVersion !== 'string'
    ) {
      return null;
    }
    return {
      entity_id: entityId,
      entity_type: entityType,
      previous_entity_status: previousEntityStatus,
      target,
      entity_state_id: entityStateId,
      base_primary_ref_id: basePrimaryRefId,
      state_input_fingerprint: stateInputFingerprint,
      state_revision: stateRevision,
      state_name: stateName,
      state_description: stateDescription,
      image_model: imageModel,
      pricing_version: pricingVersion,
    };
  }

  return {
    entity_id: entityId,
    entity_type: entityType,
    previous_entity_status: previousEntityStatus,
    ...(target === undefined ? {} : { target }),
    ...(sourceS3Key === undefined ? {} : { source_s3_key: sourceS3Key }),
  };
}

type PersistedEntityStateGenerationJobParams = PersistedEntityGenerationJobParams & {
  target: 'entity_state';
  entity_state_id: string;
  base_primary_ref_id: string;
  state_input_fingerprint: string;
  state_revision: string;
  state_name: string;
  state_description: string;
  image_model: string;
  pricing_version: string;
};

function isPersistedEntityStateGenerationParams(
  params: PersistedEntityGenerationJobParams,
): params is PersistedEntityStateGenerationJobParams {
  return params.target === 'entity_state'
    && params.entity_state_id !== undefined
    && params.base_primary_ref_id !== undefined
    && params.state_input_fingerprint !== undefined
    && params.state_revision !== undefined
    && params.state_name !== undefined
    && params.state_description !== undefined
    && params.image_model !== undefined
    && params.pricing_version !== undefined;
}

function buildPreviewVariationPrompt(
  prompt: string,
  jobId: string,
  isImageConditioned: boolean,
  entityType: EntityReferenceContext['entityType'],
): string {
  if (entityType === 'nonhuman') {
    return buildNonhumanPreviewVariationPrompt(prompt, jobId, isImageConditioned);
  }

  const profile = PREVIEW_VARIATION_PROFILES[selectPreviewVariationProfileIndex(jobId)];
  const sourceImageInstruction = isImageConditioned
    ? 'Use the uploaded source image only as a user-supplied visual anchor for this request; if it conflicts with the current saved text, obey the current saved text.'
    : 'No source image is attached, so the current saved text prompt is the only visual source.';

  return [
    prompt.trim(),
    '',
    'Create this as a new reference preview from the current saved entity inputs only.',
    'Do not preserve, restore, imitate, or edit any previous generated preview or any previously confirmed reference image unless it is explicitly attached in this request.',
    'If the current saved text differs from earlier previews, the current saved text must win.',
    sourceImageInstruction,
    'Use a clearly new neutral presentation while keeping the authored subject readable.',
    `Variation profile ${profile.code}: ${profile.instruction}`,
  ].join(' ');
}

function buildNonhumanPreviewVariationPrompt(
  prompt: string,
  jobId: string,
  isImageConditioned: boolean,
): string {
  const profile = NONHUMAN_PREVIEW_PRESENTATION_PROFILES[
    selectPreviewVariationProfileIndex(jobId) % NONHUMAN_PREVIEW_PRESENTATION_PROFILES.length
  ];
  const sourceImageInstruction = isImageConditioned
    ? 'Keep the uploaded source image\'s established overall silhouette, anatomy, part count, connections, proportions, and markings; apply only explicitly authored differences from the current saved text.'
    : 'No source image is attached, so the current saved text is the only visual source; do not invent human anatomy or unrequested body parts.';

  return [
    prompt.trim(),
    '',
    'Create this as a new non-human reference preview from the current saved entity inputs only.',
    'Do not preserve, restore, imitate, or edit any previous generated preview or any previously confirmed reference image unless it is explicitly attached in this request.',
    sourceImageInstruction,
    'Keep the authored non-human subject readable without adding a humanoid pose, head, hands, feet, limbs, clothing, or hair unless explicitly authored.',
    `Nonhuman presentation profile ${profile.code}: ${profile.instruction}`,
  ].join(' ');
}

function buildStatePreviewPrompt(prompt: string): string {
  return [
    prompt.trim(),
    '',
    'Create one new state reference preview from the attached confirmed base reference and the frozen state description.',
    'Keep every identity feature and every undescribed visual detail consistent with the attached base reference.',
    'Do not use any previous state preview or previously confirmed state image as an input.',
  ].join(' ');
}

function selectPreviewVariationProfileIndex(jobId: string): number {
  let hash = 0;

  for (let index = 0; index < jobId.length; index += 1) {
    hash = (hash * 31 + jobId.charCodeAt(index)) >>> 0;
  }

  return hash % PREVIEW_VARIATION_PROFILES.length;
}

const PREVIEW_VARIATION_PROFILES = [
  {
    code: 'A',
    instruction:
      'Slightly shift the body weight onto one leg, keep the shoulders relaxed and uneven by a small amount, let the front hair separate into clearer clumps, and keep the outfit folds broad and clean.',
  },
  {
    code: 'B',
    instruction:
      'Use a balanced upright stance, increase the spacing between the arms and torso a little, keep the bangs tidier, and make the collar and sleeve folds sharper and more structured.',
  },
  {
    code: 'C',
    instruction:
      'Use a reserved inward stance, give the head a subtle tilt, keep the hair mass compact with softer side locks, and make the fabric folds lighter and more delicate.',
  },
  {
    code: 'D',
    instruction:
      'Use a more open neutral stance, raise the chin slightly, let the ponytail or back hair arc a little wider, and make the skirt or lower-garment folds read in larger simple shapes.',
  },
] as const;

const NONHUMAN_PREVIEW_PRESENTATION_PROFILES = [
  {
    code: 'A',
    instruction:
      'Use a neutral presentation that makes the complete outline and all authored parts easy to inspect without changing their count, connections, or proportions.',
  },
  {
    code: 'B',
    instruction:
      'Use a clear centered presentation that keeps asymmetric markings and the authored orientation legible without adding unrequested anatomy.',
  },
  {
    code: 'C',
    instruction:
      'Use a simple neutral presentation that keeps the full form, surface pattern placement, and support method visible without humanizing the subject.',
  },
  {
    code: 'D',
    instruction:
      'Use a calm reference presentation that keeps the silhouette, appendage placement, and relative scale stable without adding body parts.',
  },
] as const;

async function compilePromptSafely(
  compiler: EntityReferencePromptCompilerPort,
  context: EntityReferenceContext,
  draftPrompt: string,
  compilerBrief: string,
): Promise<CompiledEntityReferencePrompt> {
  try {
    return await compiler.compilePrompt({ context, draftPrompt, compilerBrief });
  } catch (error) {
    if (!(error instanceof ConfigurationError)) {
      throw error;
    }

    return {
      prompt: draftPrompt,
      compilerProvider: 'none',
      compilerModel: null,
      compilerPromptVersion: null,
    };
  }
}

async function buildGeneratorInputImages(
  params: PersistedEntityGenerationJobParams,
  userId: string,
  storedImageLoader: StoredImageLoaderPort,
): Promise<Array<{ dataUrl: string }>> {
  if (params.source_s3_key === undefined) {
    return [];
  }

  ensureAllowedReferenceSourceKey(params.source_s3_key, userId, params.entity_id, 'source_s3_key');
  const loadedImage = await storedImageLoader.loadByS3Key(params.source_s3_key);
  ensureInputImageWithinLimit(loadedImage.imageData);
  return [
    {
      dataUrl: `data:${loadedImage.mimeType};base64,${loadedImage.imageData.toString('base64')}`,
    },
  ];
}

async function buildStateGeneratorInputImages(
  context: EntityStateReferenceContext,
  storedImageLoader: StoredImageLoaderPort,
): Promise<Array<{ dataUrl: string }>> {
  ensureOwnedEntityReferenceImageKey(
    context.baseReference.s3Key,
    context.baseReference.storageOwnerUserId,
    context.entityId,
    'base primary reference image key',
  );
  const loadedImage = await storedImageLoader.loadByS3Key(context.baseReference.s3Key);
  ensureInputImageWithinLimit(loadedImage.imageData);
  return [{ dataUrl: `data:${loadedImage.mimeType};base64,${loadedImage.imageData.toString('base64')}` }];
}

function toEntityReferenceContext(context: EntityStateReferenceContext): EntityReferenceContext {
  return {
    entityId: context.entityId,
    workId: context.workId,
    userId: context.entityOwnerUserId,
    entityType: context.entityType,
    name: context.entityName,
    freeDescription: context.entityFreeDescription,
    structuredFields: context.entityStructuredFields,
    promptSupplement: context.entityPromptSupplement,
    status: context.entityStatus,
    referenceSet: {
      entityId: context.entityId,
      images: [],
      primaryRefId: context.baseReference.refId,
      status: 'ready',
      updatedAt: new Date(context.stateRevision),
    },
  };
}

function ensureInputImageWithinLimit(imageData: Buffer): void {
  if (imageData.length > OPENAI_INPUT_IMAGE_MAX_BYTES) {
    throw new ConfigurationError(
      `Entity generation input image is too large. Maximum size is ${OPENAI_INPUT_IMAGE_MAX_BYTES} bytes.`,
    );
  }
}

function agentGenerationInput(params:Record<string,unknown>):AgentGenerationInput|null{
  if(params.agent_candidate===undefined){if(params.agent_generation_input!==undefined)throw new ValidationError('Agent input has no candidate fence');return null;}
  return parseAgentGenerationInput(params.agent_generation_input);
}
function appendAgentEntityInstructions(prompt:string,input:AgentGenerationInput):string{
  return input.instructions.trim().length===0?prompt:`${prompt}\n\nUser-approved image instructions:\n${input.instructions.trim()}`;
}
async function loadAgentEntityInputImages(input:AgentGenerationInput,loader:StoredImageLoaderPort):Promise<Array<{dataUrl:string}>>{
  return Promise.all(input.references.map(async(reference)=>{
    requireOpenAIEntityInputCompatible({imageModel:reference.image_model,providerModelId:reference.provider_model_id,provider:reference.provider});
    const loaded=await loader.loadByS3Key(reference.s3_key);
    if(loaded.mimeType!==reference.mime_type||loaded.imageData.length!==reference.size_bytes){
      throw new ValidationError('Agent entity reference changed after admission');
    }
    const providerImage=await normalizeAgentProviderImage(loaded);
    return {dataUrl:`data:${providerImage.mimeType};base64,${providerImage.imageData.toString('base64')}`};
  }));
}

interface AgentEntityCandidateMarker{artifactId:string;workId:string}
function agentEntityCandidate(value:Record<string,unknown>):AgentEntityCandidateMarker|null{
  if(!Object.hasOwn(value,'agent_candidate'))return null;
  const raw=value.agent_candidate;
  if(typeof raw!=='object'||raw===null||Array.isArray(raw))throw new ConfigurationError('Invalid agent entity candidate marker');
  const marker=raw as Record<string,unknown>;
  const ids=['artifact_id','chat_id','run_id','step_id','work_id','target_id'] as const;
  if(marker.target_type!=='entity'||ids.some((key)=>typeof marker[key]!=='string'||!isUuid(marker[key] as string))
    ||marker.target_id!==value.entity_id||typeof marker.target_revision!=='string'||marker.target_revision.length===0
    ||!Array.isArray(marker.source_artifact_ids)||!marker.source_artifact_ids.every((id)=>typeof id==='string'&&isUuid(id))
    ||!Number.isInteger(marker.regeneration_count)||(marker.regeneration_count as number)<0||(marker.regeneration_count as number)>5){
    throw new ConfigurationError('Invalid agent entity candidate marker');
  }
  return {artifactId:marker.artifact_id as string,workId:marker.work_id as string};
}
function isUuid(value:string):boolean{return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)}
async function storeAgentEntityCandidate(
  storage:AgentImageStoragePort|undefined,
  marker:AgentEntityCandidateMarker,
  artifactId:string,
  userId:string,
  data:Buffer,
  mimeType:string,
):Promise<{s3Key:string;cdnUrl:string;thumbnailS3Key:string}>{
  if(storage===undefined)throw new ConfigurationError('Agent candidate image storage is not configured');
  const stored=await storage.store({artifactId,userId,workId:marker.workId,data,mimeType:artifactMimeType(mimeType),ingestTrust:'trusted_saved'});
  if(stored.thumbnailS3Key===null)throw new ConfigurationError('Agent candidate thumbnail was not stored');
  return {s3Key:stored.s3Key,thumbnailS3Key:stored.thumbnailS3Key,cdnUrl:await storage.signedUrl(stored.s3Key)};
}
