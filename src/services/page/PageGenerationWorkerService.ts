import type { PageGenerationLayoutControl } from './PageGenerationLayoutControl.js';
import { ConfigurationError, ValidationError } from '../../domain/errors/index.js';
import { claimGenerationJobWithRetry } from '../../domain/generation/GenerationJobClaimRetry.js';
import {
  requireOpenAIImageInputCompatible,
  requireOpenAIPageJobCompatible,
  resolveQuotedOpenAIImageModel,
} from '../../domain/generation/ImageInputProviderPolicy.js';
import type { ImageProvenance } from '../../domain/generation/ImageAccessPolicy.js';
import { hasGenerationQuote, type QuotedGenerationInputsPort } from '../generation/QuotedGenerationInputs.js';
import sharp from 'sharp';
import { assertRasterImageInput } from '../../domain/generation/RasterImageInput.js';
import { GPT_IMAGE_25_SUNBURST_SNAPSHOT } from '../../domain/constants/openAIImageModel.js';
import { PAGE_GENERATION_INTERNAL_PLAN_MAX_CHARS, PAGE_GENERATION_MONOCHROME_MAX_INPUT_PIXELS } from '../../domain/constants/generation.js';
import { sanitizePersistedErrorMessage } from '../../lib/errorSanitizer.js';
import type { GenerationJob } from '../../domain/types/job.js';
import type {
  PageGenerationInputImage,
  PageGenerationInputSnapshot,
  PageGenerationInputSnapshotReference,
  PersistedPageGenerationJobParams,
} from '../../domain/types/pageGeneration.js';
import type { PageStatus } from '../../domain/types/page.js';
import type { CreditServicePort } from '../credit/CreditService.js';
import type { OrganizationServicePort } from '../organization/OrganizationService.js';
import type {
  CompiledPagePrompt,
  PagePromptCompilerPort,
} from './PagePromptCompiler.js';
import type { PromptBuilderPort } from './PromptBuilder.js';
import {
  buildPageSceneGuidance,
  NoopPagePreRenderSceneAuditor,
  type PagePreRenderSceneAuditorPort,
} from './PagePreRenderSceneAudit.js';
import { PAGE_SCENE_AUDIT_VERSION } from '../../domain/constants/generation.js';
import type {
  CompletePageGenerationInput,
  PageGenerationExecutionRepository,
  SavePageGenerationInputSnapshotInput,
  TouchPageGenerationProgressInput,
} from '../../repositories/PageGenerationExecutionRepository.js';
import type {
  GenerationJobCancellationControlRepository,
} from '../../repositories/GenerationJobRepository.js';
import { runImageProviderAttempts } from '../generation/ImageProviderAttempts.js';
import { generationFailureDiagnostic } from '../generation/GenerationFailureDiagnostic.js';
import { StructuredOpenAIResponseError } from '../../infrastructure/openai/StructuredOpenAIResponse.js';
import type { StoredImageLoaderPort } from '../../infrastructure/aws/S3StoredImageLoader.js';
import { parseAgentGenerationInput, type AgentGenerationInput } from '../../domain/agent/AgentGenerationInput.js';
import type { AgentImageStoragePort } from '../agent/AgentArtifactService.js';
import { normalizeAgentProviderImage } from '../../infrastructure/image/AgentProviderImageNormalizer.js';

export interface PageGenerationPlanInput {
  jobId: string;
  userId: string;
  organizationId?: string | null;
  pageId: string;
  requestKind: PersistedPageGenerationJobParams['request_kind'];
  generationMode: PersistedPageGenerationJobParams['generation_mode'];
  prompt: string;
}

export interface PagePromptCompilationMetadata {
  draftPrompt: string;
  compilerBrief: string;
  compiledPrompt: string;
  compiledPromptUsed: boolean;
  promptCompilerProvider: CompiledPagePrompt['compilerProvider'];
  compilerModel: string | null;
  compilerPromptVersion: string | null;
  compilerError: string | null;
}

export interface PageGenerationStageTimingsMs {
  prompt_build: number;
  prompt_compile: number;
  reference_images: number;
  planning: number;
  scene_audit?: number;
  rendering: number;
  storage: number;
  total_before_persist: number;
}

interface CompiledPagePromptResult {
  compiledPrompt: CompiledPagePrompt;
  compilerError: string | null;
}

export interface PageGenerationPlannerPort {
  buildPlan(input: PageGenerationPlanInput): Promise<string>;
}

export interface RenderPageImageInput extends PageGenerationPlanInput {
  providerModelId?: string;
  sceneGuidance?: string | null;
  layoutControl?: PageGenerationLayoutControl | null;
  panelCount?: number;
  renderStyle?: PersistedPageGenerationJobParams['render_style'];
  quality: PersistedPageGenerationJobParams['quality'];
  internalPlan: string | null;
  inputImages: PageGenerationInputImage[];
}

export interface RenderPageImageResult extends ImageProvenance {
  imageData: Buffer;
  mimeType: string;
  openaiRequestId: string | null;
  costUsd: number | null;
  providerPromptSha256?: string;
  providerPromptBytes?: number;
}

export interface PageImageRendererPort {
  render(input: RenderPageImageInput): Promise<RenderPageImageResult>;
}

export interface StorePageImageInput {
  jobId: string;
  userId: string;
  organizationId?: string | null;
  pageId: string;
  imageData: Buffer;
  mimeType: string;
}

export interface StoredPageImage {
  s3Key: string;
  cdnUrl: string;
  thumbnailS3Key?: string;
}

export interface PageImageStoragePort {
  store(input: StorePageImageInput): Promise<StoredPageImage>;
}

export interface ProcessPageGenerationJobResult {
  status: 'processed' | 'skipped' | 'retry';
  jobStatus?: 'completed' | 'failed' | 'cancelled';
  reason?: string;
}

export interface BuildPageGenerationInputImagesInput {
  layoutControl?: PageGenerationLayoutControl | null;
  userId: string;
  organizationId?: string | null;
  pageId: string;
}

export interface PageGenerationInputImageBuilderPort {
  assertRenderableState(input: BuildPageGenerationInputImagesInput): Promise<void>;
  buildInputImages(input: BuildPageGenerationInputImagesInput): Promise<PageGenerationInputImage[]>;
}

export class PageGenerationWorkerService {
  public constructor(
    private readonly executionRepository: PageGenerationExecutionRepository,
    private readonly promptBuilder: PromptBuilderPort,
    private readonly promptCompiler: PagePromptCompilerPort,
    private readonly inputImageBuilder: PageGenerationInputImageBuilderPort,
    private readonly planner: PageGenerationPlannerPort,
    private readonly renderer: PageImageRendererPort,
    private readonly storage: PageImageStoragePort,
    private readonly creditService: CreditServicePort,
    private readonly generationEnabled = true,
    private readonly organizationService?: OrganizationServicePort,
    private readonly cancellationControl?: GenerationJobCancellationControlRepository,
    private readonly quotedInputs?: QuotedGenerationInputsPort,
    private readonly configuredImageModel?: string,
    private readonly sceneAuditor: PagePreRenderSceneAuditorPort = new NoopPagePreRenderSceneAuditor(),
    private readonly agentInputImageLoader?: StoredImageLoaderPort,
    private readonly agentCandidateStorage?: AgentImageStoragePort,
  ) {}

  public async processJob(jobId: string): Promise<ProcessPageGenerationJobResult> {
    if (!this.generationEnabled) {
      throw new ConfigurationError('Page generation worker is temporarily disabled');
    }

    const job = await claimGenerationJobWithRetry(() => this.executionRepository.claimQueuedPageGenerationJob(jobId));
    if (job === null) {
      return this.resolveUnclaimedJobResult(jobId);
    }
    if (await this.finalizeCancellationIfRequested(job.id)) {
      return { status: 'processed', jobStatus: 'cancelled' };
    }

    const params = parsePersistedParams(job.params);
    const failureCompensation = extractFailureCompensation(job.params);
    if (params === null) {
      await this.failJob(job, failureCompensation, 'Page generation job params are invalid');
      return { status: 'processed', jobStatus: 'failed' };
    }

    let currentStage = 'quoted_inputs';
    try {
      // Validate before any provider call. A malformed marker must never fall
      // through to the legacy official-image completion branch.
      const candidateMarker=agentCandidate(job.params);
      const providerModelId = resolveQuotedOpenAIImageModel(job.params, this.configuredImageModel);
      requireOpenAIPageJobCompatible(job.params, providerModelId);
      if (hasGenerationQuote(job) && this.quotedInputs === undefined) {
        throw new ConfigurationError('Quoted page execution is not configured');
      }
      const quoted = hasGenerationQuote(job) ? await this.quotedInputs!.page(job) : null;
      const sealedAgentInput = agentGenerationInput(job.params);
      const startedAtMs = Date.now();
      const stageTimingsMs = createEmptyPageGenerationStageTimings();
      currentStage = 'input_readiness';
      if(sealedAgentInput===null){
        await this.inputImageBuilder.assertRenderableState({
          userId: job.userId,
          organizationId: job.organizationId ?? null,
          pageId: params.page_id,
        });
      }
      await this.touchJobProgress(job, 'Building page prompt.');
      currentStage = 'prompt_build';
      const builtPrompt = quoted?.prompt ?? await measurePageGenerationStage(stageTimingsMs, 'prompt_build', () =>
        this.promptBuilder.buildPagePrompt({
          userId: job.userId,
          organizationId: job.organizationId ?? null,
          pageId: params.page_id,
          requestKind: params.request_kind,
          generationMode: params.generation_mode,
          renderStyle: params.render_style,
        }),
      );
      await this.saveInputSnapshot(job, builtPrompt.inputSnapshot);
      await this.touchJobProgress(job, 'Compiling page prompt.');
      currentStage = 'prompt_compile';
      const compiledPromptResult = await measurePageGenerationStage(stageTimingsMs, 'prompt_compile', () =>
        compilePromptSafely(this.promptCompiler, builtPrompt),
      );
      const compiledPrompt = compiledPromptResult.compiledPrompt;
      const baseProviderPrompt = appendAgentInstructions(compiledPrompt.prompt,sealedAgentInput);
      await this.touchJobProgress(job, 'Preparing reference images.');
      currentStage = 'reference_images';
      const officialInputImages = quoted?.inputImages ?? await measurePageGenerationStage(stageTimingsMs, 'reference_images', () =>
        this.inputImageBuilder.buildInputImages({
          userId: job.userId,
          organizationId: job.organizationId ?? null,
          pageId: params.page_id,
          layoutControl: builtPrompt.layoutControl,
        }),
      );
      // First prove that the immutable official quote/prompt snapshot still
      // describes the exact official images. The authorized agent overlay is
      // validated separately below; it never weakens this base guard.
      const officialInputSnapshot=appendInputImageSnapshot(builtPrompt.inputSnapshot,officialInputImages);
      const inputImages = sealedAgentInput === null ? officialInputImages
        : mergeAgentPageInputImages(officialInputImages,await loadAgentPageInputImages(
          sealedAgentInput,this.agentInputImageLoader,officialInputSnapshot.references ?? [],
        ));
      const effectiveInputSnapshot=sealedAgentInput===null ? officialInputSnapshot
        : appendAgentInputImageSnapshot(officialInputSnapshot,inputImages,sealedAgentInput);
      const providerPrompt=sealedAgentInput===null ? baseProviderPrompt
        : appendEffectiveInputImageRoles(baseProviderPrompt,inputImages);
      currentStage = 'input_snapshot';
      await this.saveInputSnapshot(job,effectiveInputSnapshot);

      currentStage = 'planning';
      const internalPlan = params.requires_planner
        ? normalizeOptionalInternalPlan(
            await measurePageGenerationStage(stageTimingsMs, 'planning', () =>
              this.withProgressHeartbeat(job, 'Planning page image generation.', () =>
              this.planner.buildPlan({
                jobId: job.id,
                userId: job.userId,
                organizationId: job.organizationId ?? null,
                pageId: params.page_id,
                requestKind: params.request_kind,
                generationMode: params.generation_mode,
                prompt: providerPrompt,
              }),
              ),
            ),
          )
        : null;

      if (await this.finalizeCancellationIfRequested(job.id)) {
        return { status: 'processed', jobStatus: 'cancelled' };
      }
      for (const image of inputImages) {
        if (image.role === 'entity_reference' && image.reference !== undefined) {
          requireOpenAIImageInputCompatible(image.reference);
        }
      }

      // Audit only the frozen pre-render inputs. The result can reinforce existing
      // panel contracts; it cannot rewrite saved content or inspect a finished image.
      const sceneAuditInput = {
        prompt: providerPrompt,
        compilerBrief: builtPrompt.compilerBrief,
        inputSnapshot: effectiveInputSnapshot,
        inputImages,
        layoutControl: builtPrompt.layoutControl,
        internalPlan,
      };
      // Audit and rendering share two passes. Cache only validated, persisted
      // guidance, so a renderer retry cannot produce a different scene audit.
      let auditedScene: { guidance: string | null } | null = null;
      const renderAttempt = await runImageProviderAttempts({
          jobId: job.id,
          stage: () => currentStage,
          finalizeCancellation: () => this.finalizeCancellationIfRequested(job.id),
          retryable: (error) => {
            if (currentStage !== 'scene_audit' && currentStage !== 'rendering') return false;
            if (error instanceof StructuredOpenAIResponseError) return error.retryable;
            if (currentStage === 'scene_audit' && error instanceof ValidationError) return true;
            return undefined;
          },
          attempt: async (checkpoint) => {
            if (auditedScene === null) {
              currentStage = 'scene_audit';
              const sceneAudit = await measurePageGenerationStage(stageTimingsMs, 'scene_audit', () =>
                this.withProgressHeartbeat(job, 'Checking page scene consistency before generation.', () =>
                  this.sceneAuditor.audit(sceneAuditInput),
                ),
              );
              const guidance = buildPageSceneGuidance(sceneAuditInput, sceneAudit);
              await checkpoint();
              if (!(this.sceneAuditor instanceof NoopPagePreRenderSceneAuditor)) {
                currentStage = 'audit_snapshot';
                await this.saveInputSnapshot(job, {
                  ...effectiveInputSnapshot,
                  sceneAudit: { verdict: sceneAudit.verdict, directiveCount: sceneAudit.directives.length, version: PAGE_SCENE_AUDIT_VERSION },
                });
              }
              auditedScene = { guidance };
            }
            await checkpoint();
            currentStage = 'rendering';
            return measurePageGenerationStage(stageTimingsMs, 'rendering', () =>
              this.withProgressHeartbeat(job, 'Requesting page image from image model.', () =>
            this.renderer.render({
            jobId: job.id,
            userId: job.userId,
            organizationId: job.organizationId ?? null,
            pageId: params.page_id,
            requestKind: params.request_kind,
            generationMode: params.generation_mode,
            prompt: providerPrompt,
            ...(quoted !== null && providerModelId !== undefined && providerModelId !== this.configuredImageModel
              ? { providerModelId } : {}),
            quality: params.quality,
            renderStyle: params.render_style,
            internalPlan,
            inputImages,
            sceneGuidance: auditedScene!.guidance,
            layoutControl: builtPrompt.layoutControl,
            panelCount: builtPrompt.layoutControl === undefined ? undefined : builtPrompt.inputSnapshot.panelCount,
            }),
              ),
            );
          },
          validate: (result) => {
            assertRenderedPageImage(result);
            if (providerModelId !== undefined
              && (providerModelId !== this.configuredImageModel || providerModelId === GPT_IMAGE_25_SUNBURST_SNAPSHOT)
              && result.providerModelId !== providerModelId) {
              throw new ValidationError('Page render did not return the quoted model');
            }
          },
        });
      if (renderAttempt.status === 'cancelled') {
        return { status: 'processed', jobStatus: 'cancelled' };
      }
      const renderResult = renderAttempt.value;
      currentStage = 'image_transform';
      const imageToStore = params.render_style === 'monochrome'
        ? {
            ...renderResult,
            imageData: await sharp(renderResult.imageData, { limitInputPixels: PAGE_GENERATION_MONOCHROME_MAX_INPUT_PIXELS })
              .greyscale().png().toBuffer(),
            mimeType: 'image/png',
          }
        : renderResult;
      currentStage = 'commit_gate';
      if (!(await this.beginCommit(job.id))) {
        return { status: 'processed', jobStatus: 'cancelled' };
      }

      currentStage = 'storage';
      const storedImage = await measurePageGenerationStage(stageTimingsMs, 'storage', () =>
        this.withProgressHeartbeat(job, 'Storing generated page image.', () =>
          candidateMarker===null?this.storage.store({
            jobId: job.id,
            userId: job.userId,
            organizationId: job.organizationId ?? null,
            pageId: params.page_id,
            imageData: imageToStore.imageData,
            mimeType: imageToStore.mimeType,
          }):storeAgentPageCandidate(this.agentCandidateStorage,candidateMarker,job.userId,imageToStore.imageData,imageToStore.mimeType),
        ),
      );
      stageTimingsMs.total_before_persist = Date.now() - startedAtMs;

      await this.touchJobProgress(job, 'Saving generated page result.');
      currentStage = 'persist_result';
      const completed = await this.executionRepository.completePageGeneration(
        buildCompletionInput(job, params, storedImage, renderResult, {
          draftPrompt: builtPrompt.draftPrompt,
          compilerBrief: builtPrompt.compilerBrief,
          compiledPrompt: providerPrompt,
          compiledPromptUsed: compiledPrompt.compilerProvider !== 'none',
          promptCompilerProvider: compiledPrompt.compilerProvider,
          compilerModel: compiledPrompt.compilerModel,
          compilerPromptVersion: compiledPrompt.compilerPromptVersion,
          compilerError: compiledPromptResult.compilerError,
        },
        stageTimingsMs),
      );
      if (!completed) {
        throw new ConfigurationError('Failed to persist generated page image');
      }

      await this.recordGenerationCompleted(job, params, builtPrompt.workId, renderResult, stageTimingsMs);
      return { status: 'processed', jobStatus: 'completed' };
    } catch (error) {
      if (await this.finalizeCancellationIfRequested(job.id)) {
        return { status: 'processed', jobStatus: 'cancelled' };
      }
      console.error('page_generation_failed', { jobId: job.id, stage: currentStage, ...generationFailureDiagnostic(error) });
      await this.failJob(job, toFailureCompensation(params), toErrorMessage(error));
      return { status: 'processed', jobStatus: 'failed' };
    }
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
    throw new ConfigurationError('Page generation commit gate could not be acquired');
  }

  private async resolveUnclaimedJobResult(jobId: string): Promise<ProcessPageGenerationJobResult> {
    const existingJob = await this.executionRepository.findPageGenerationJob(jobId);
    if (existingJob === null) {
      return { status: 'skipped', reason: 'Page generation job no longer exists' };
    }

    if (existingJob.status === 'processing') {
      return { status: 'retry', reason: 'Page generation job is already processing' };
    }

    if (existingJob.status === 'queued') {
      return { status: 'retry', reason: 'Page generation job was not claimed yet' };
    }

    return { status: 'skipped', reason: `Page generation job is already ${existingJob.status}` };
  }

  private async touchJobProgress(job: GenerationJob, message: string): Promise<void> {
    const input: TouchPageGenerationProgressInput = {
      jobId: job.id,
      userId: job.userId,
      message,
      updatedAt: new Date().toISOString(),
    };

    try {
      await this.executionRepository.touchPageGenerationProgress(input);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[page-generation-worker] failed to update progress for job ${job.id}: ${reason}`);
    }
  }

  private async saveInputSnapshot(
    job: GenerationJob,
    snapshot: SavePageGenerationInputSnapshotInput['snapshot'],
  ): Promise<void> {
    const input: SavePageGenerationInputSnapshotInput = {
      jobId: job.id,
      userId: job.userId,
      snapshot,
      savedAt: new Date().toISOString(),
    };

    try {
      if (!(await this.executionRepository.savePageGenerationInputSnapshot(input))) {
        throw new ConfigurationError('Page generation input snapshot could not be persisted');
      }
    } catch {
      // The snapshot is also the durable inventory for eventual image deletion.
      // Do not call providers without it or disclose raw database failures.
      throw new ConfigurationError('Page generation input snapshot could not be persisted');
    }
  }

  private async withProgressHeartbeat<T>(
    job: GenerationJob,
    message: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    await this.touchJobProgress(job, message);
    const timer = setInterval(() => {
      void this.touchJobProgress(job, message);
    }, PAGE_GENERATION_HEARTBEAT_INTERVAL_MS);
    unrefTimer(timer);

    try {
      return await operation();
    } finally {
      clearInterval(timer);
    }
  }

  private async failJob(
    job: GenerationJob,
    compensation: FailureCompensation | null,
    errorMessage: string,
  ): Promise<void> {
    const failed = await this.executionRepository.failPageGeneration({
      jobId: job.id,
      userId: job.userId,
      organizationId: job.organizationId ?? null,
      errorMessage,
      pageId: compensation?.pageId,
      previousStatus: compensation?.previousStatus,
      previousGenerationMode: compensation?.previousGenerationMode,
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
          `[page-generation-worker] failed to refund failed job ${job.id}; recovery will retry missing refund ledger: ${reason}`,
        );
      }
    }

    await this.recordGenerationFailed(job, compensation, errorMessage);
  }

  private async recordGenerationCompleted(
    job: GenerationJob,
    params: PersistedPageGenerationJobParams,
    workId: string,
    renderResult: RenderPageImageResult,
    stageTimingsMs: PageGenerationStageTimingsMs,
  ): Promise<void> {
    const organizationId = job.organizationId ?? null;
    if (organizationId === null || this.organizationService === undefined) {
      return;
    }

    try {
      await this.organizationService.recordGenerationCompleted({
        organizationId,
        userId: job.userId,
        workId,
        jobId: job.id,
        generationType: 'page_generate',
        metadata: {
          page_id: params.page_id,
          request_kind: params.request_kind,
          generation_mode: params.generation_mode,
          quality: params.quality,
          cost_usd: renderResult.costUsd,
          openai_request_id: renderResult.openaiRequestId,
          stage_timings_ms: stageTimingsMs,
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[page-generation-worker] failed to record enterprise generation completion ${job.id}: ${reason}`);
    }
  }

  private async recordGenerationFailed(
    job: GenerationJob,
    compensation: FailureCompensation | null,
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
        workId: compensation?.workId ?? null,
        jobId: job.id,
        generationType: 'page_generate',
        errorMessage,
        metadata: {
          page_id: compensation?.pageId ?? null,
          work_id: compensation?.workId ?? null,
          previous_status: compensation?.previousStatus ?? null,
          previous_generation_mode: compensation?.previousGenerationMode ?? null,
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[page-generation-worker] failed to record enterprise generation failure ${job.id}: ${reason}`);
    }
  }

  private async refundFailedJobCredits(job: GenerationJob): Promise<void> {
    const organizationId = job.organizationId ?? null;
    if (organizationId === null) {
      await this.creditService.refundCredits({
        userId: job.userId,
        amount: job.creditCost,
        description: 'Refund for failed page generation job',
        jobId: job.id,
      });
      return;
    }

    if (this.organizationService === undefined) {
      throw new ConfigurationError('Organization service is required to refund enterprise page generation jobs');
    }

    await this.organizationService.refundCredits({
      organizationId,
      actorUserId: job.userId,
      amount: job.creditCost,
      description: 'Refund for failed page generation job',
      jobId: job.id,
    });
  }
}

const PAGE_GENERATION_HEARTBEAT_INTERVAL_MS = 60_000;

function unrefTimer(timer: ReturnType<typeof setInterval>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    const unref = timer.unref;
    if (typeof unref === 'function') {
      unref.call(timer);
    }
  }
}

function createEmptyPageGenerationStageTimings(): PageGenerationStageTimingsMs {
  return {
    prompt_build: 0,
    prompt_compile: 0,
    reference_images: 0,
    planning: 0,
    rendering: 0,
    storage: 0,
    total_before_persist: 0,
  };
}

async function measurePageGenerationStage<T>(
  timings: PageGenerationStageTimingsMs,
  stage: keyof Omit<PageGenerationStageTimingsMs, 'total_before_persist'>,
  operation: () => Promise<T>,
): Promise<T> {
  const startedAtMs = Date.now();
  try {
    return await operation();
  } finally {
    timings[stage] = (timings[stage] ?? 0) + Date.now() - startedAtMs;
  }
}

function assertRenderedPageImage(renderResult: RenderPageImageResult): void {
  if (renderResult.imageData.length === 0) {
    throw new ConfigurationError('Page image renderer returned empty image data');
  }
  assertRasterImageInput(renderResult.imageData, renderResult.mimeType);
}

interface FailureCompensation {
  pageId: string;
  workId: string | null;
  previousStatus: PageStatus;
  previousGenerationMode: PersistedPageGenerationJobParams['previous_generation_mode'];
}

function buildCompletionInput(
  job: GenerationJob,
  params: PersistedPageGenerationJobParams,
  storedImage: StoredPageImage,
  renderResult: RenderPageImageResult,
  promptMetadata: PagePromptCompilationMetadata,
  stageTimingsMs: PageGenerationStageTimingsMs,
): CompletePageGenerationInput {
  const candidate=agentCandidate(job.params);
  return {
    jobId: job.id,
    userId: job.userId,
    organizationId: job.organizationId ?? null,
    pageId: params.page_id,
    generationMode: params.generation_mode,
    requestKind: params.request_kind,
    s3Key: storedImage.s3Key,
    cdnUrl: storedImage.cdnUrl,
    generatedAt: new Date().toISOString(),
    costUsd: renderResult.costUsd,
    openaiRequestId: renderResult.openaiRequestId,
    promptMetadata,
    stageTimingsMs,
    artifactMimeType: artifactMimeType(renderResult.mimeType),
    artifactSizeBytes: renderResult.imageData.length,
    ...(storedImage.thumbnailS3Key===undefined?{}:{artifactThumbnailS3Key:storedImage.thumbnailS3Key}),
    ...(renderResult.imageModel === undefined ? {} : { imageModel: renderResult.imageModel }),
    ...(renderResult.providerModelId === undefined ? {} : { providerModelId: renderResult.providerModelId }),
    ...(renderResult.provider === undefined ? {} : { provider: renderResult.provider }),
    ...(renderResult.providerPromptSha256 === undefined || renderResult.providerPromptBytes === undefined
      ? {}
      : {
          providerPromptSha256: renderResult.providerPromptSha256,
          providerPromptBytes: renderResult.providerPromptBytes,
        }),
    ...(candidate === null ? {} : { agentCandidate:candidate }),
  };
}

async function storeAgentPageCandidate(
  storage:AgentImageStoragePort|undefined,
  marker:NonNullable<CompletePageGenerationInput['agentCandidate']>,
  userId:string,
  data:Buffer,
  mimeType:string,
):Promise<StoredPageImage>{
  if(storage===undefined)throw new ConfigurationError('Agent candidate image storage is not configured');
  const stored=await storage.store({artifactId:marker.artifactId,userId,workId:marker.workId,data,mimeType:artifactMimeType(mimeType),ingestTrust:'trusted_saved'});
  if(stored.thumbnailS3Key===null)throw new ConfigurationError('Agent candidate thumbnail was not stored');
  return {s3Key:stored.s3Key,thumbnailS3Key:stored.thumbnailS3Key,cdnUrl:await storage.signedUrl(stored.s3Key)};
}

function agentCandidate(value:Record<string,unknown>):NonNullable<CompletePageGenerationInput['agentCandidate']>|null {
  if (!Object.hasOwn(value,'agent_candidate')) return null;
  const candidate=value.agent_candidate;
  if (typeof candidate!=='object'||candidate===null||Array.isArray(candidate)) throw new ConfigurationError('Invalid agent candidate marker');
  const marker=candidate as Record<string,unknown>;
  const ids=['artifact_id','chat_id','run_id','step_id','work_id','target_id'] as const;
  const regenerationCount=marker.regeneration_count;
  if (marker.target_type!=='page'||ids.some((key)=>typeof marker[key]!=='string'||!isUuid(marker[key] as string))
    ||typeof marker.target_revision!=='string'||marker.target_revision.length===0||marker.target_revision.length>256
    ||marker.target_id!==value.page_id||!Array.isArray(marker.source_artifact_ids)||marker.source_artifact_ids.length>32
    ||!marker.source_artifact_ids.every((entry)=>typeof entry==='string'&&isUuid(entry))
    ||!Number.isInteger(regenerationCount)||(regenerationCount as number)<0||(regenerationCount as number)>5
    ||!isPageStatus(value.previous_page_status)
    ||!(value.previous_generation_mode===null||value.previous_generation_mode==='standard'||value.previous_generation_mode==='thinking')) {
    throw new ConfigurationError('Invalid agent candidate marker');
  }
  return {artifactId:marker.artifact_id as string,chatId:marker.chat_id as string,runId:marker.run_id as string,
    stepId:marker.step_id as string,workId:marker.work_id as string,targetRevision:marker.target_revision as string,
    sourceArtifactIds:marker.source_artifact_ids as string[],regenerationCount:regenerationCount as number,
    previousStatus:value.previous_page_status,previousGenerationMode:value.previous_generation_mode};
}

function isUuid(value:string):boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
}

function artifactMimeType(value:string):'image/jpeg'|'image/png'|'image/webp' {
  if(value==='image/jpeg'||value==='image/png'||value==='image/webp')return value;
  throw new ConfigurationError('Generated page image type is not supported for an agent artifact');
}

function appendInputImageSnapshot(
  snapshot: PageGenerationInputSnapshot,
  inputImages: PageGenerationInputImage[],
): PageGenerationInputSnapshot {
  const references: PageGenerationInputSnapshotReference[] = inputImages.flatMap((image, index) => {
    if (image.role !== 'entity_reference' || image.reference === undefined) {
      return [];
    }
    if (image.label !== image.reference.subjectLabel) {
      throw new ConfigurationError('Page reference image label changed while preparing generation');
    }
    return [{ ...image.reference, modelInputOrder: index + 1 }];
  });
  if (snapshot.references !== undefined && !sameReferenceSnapshots(snapshot.references, references)) {
    throw new ConfigurationError('Page reference images changed while preparing generation');
  }
  return {
    ...snapshot,
    ...(references.length > 0 || snapshot.references !== undefined ? { references } : {}),
    inputImages: inputImages.map((image) => ({
      role: image.role,
      label: image.label,
    })),
  };
}

function sameReferenceSnapshots(
  expected: PageGenerationInputSnapshotReference[],
  actual: PageGenerationInputSnapshotReference[],
): boolean {
  return expected.length === actual.length && expected.every((reference, index) => {
    const image = actual[index];
    return image !== undefined
      && sameReferenceIdentity(reference,image)
      && reference.modelInputOrder === image.modelInputOrder;
  });
}

function sameReferenceIdentity(
  expected:Omit<PageGenerationInputSnapshotReference,'modelInputOrder'>,
  actual:Omit<PageGenerationInputSnapshotReference,'modelInputOrder'>,
):boolean{
  return expected.entityId===actual.entityId&&expected.stateId===actual.stateId
    &&expected.refId===actual.refId&&expected.s3Key===actual.s3Key
    &&expected.imageModel===actual.imageModel&&expected.providerModelId===actual.providerModelId
    &&expected.provider===actual.provider&&expected.subjectLabel===actual.subjectLabel;
}

async function compilePromptSafely(
  compiler: PagePromptCompilerPort,
  builtPrompt: Awaited<ReturnType<PromptBuilderPort['buildPagePrompt']>>,
): Promise<CompiledPagePromptResult> {
  if (shouldUseDraftPromptDirectly(builtPrompt.compilerBrief)) {
    return {
      compiledPrompt: {
        prompt: builtPrompt.draftPrompt,
        compilerProvider: 'none',
        compilerModel: null,
        compilerPromptVersion: null,
      },
      compilerError: 'Page prompt compiler skipped because deterministic panel locks are present',
    };
  }

  try {
    const compiledPrompt = await compiler.compilePrompt({
      draftPrompt: builtPrompt.draftPrompt,
      compilerBrief: builtPrompt.compilerBrief,
    });
    const missingDialogueLocks = findMissingDialogueLocks(builtPrompt.compilerBrief, compiledPrompt.prompt);
    const missingVisualLocks = findMissingVisualLocks(builtPrompt.compilerBrief, compiledPrompt.prompt);
    if (missingDialogueLocks.length > 0 || missingVisualLocks.length > 0) {
      const issues = [
        missingDialogueLocks.length === 0
          ? null
          : `compiled prompt dropped required dialogue lines: ${missingDialogueLocks.join(' / ')}`,
        missingVisualLocks.length === 0
          ? null
          : `compiled prompt dropped required visual locks: ${missingVisualLocks.join(' / ')}`,
      ].filter((value): value is string => value !== null);
      return {
        compiledPrompt: {
          prompt: builtPrompt.draftPrompt,
          compilerProvider: 'none',
          compilerModel: null,
          compilerPromptVersion: null,
        },
        compilerError: issues.join(' | '),
      };
    }

    return {
      compiledPrompt: ensureRequiredNamedStyleLock(
        compiledPrompt,
        extractRequiredNamedStyleLock(builtPrompt.compilerBrief),
      ),
      compilerError: null,
    };
  } catch (error) {
    if (!(error instanceof ConfigurationError)) {
      throw error;
    }

    return {
      compiledPrompt: {
        prompt: builtPrompt.draftPrompt,
        compilerProvider: 'none',
        compilerModel: null,
        compilerPromptVersion: null,
      },
      compilerError: sanitizePersistedErrorMessage(error, 'Page prompt compiler failed'),
    };
  }
}

function extractRequiredNamedStyleLock(compilerBrief: string): string | null {
  const globalStyle = /\[GLOBAL STYLE\]\r?\n([^\r\n]+)\r?\n\r?\n\[REFERENCE IMAGE ROLES\]/u.exec(
    compilerBrief,
  )?.[1];
  if (globalStyle === undefined || !globalStyle.includes('Named style reference constraint:')) {
    return null;
  }

  return globalStyle;
}

function ensureRequiredNamedStyleLock(
  compiledPrompt: CompiledPagePrompt,
  requiredStyleLock: string | null,
): CompiledPagePrompt {
  if (requiredStyleLock === null) {
    return compiledPrompt;
  }

  const firstIndex = compiledPrompt.prompt.indexOf(requiredStyleLock);
  if (firstIndex === -1) {
    return {
      ...compiledPrompt,
      prompt: `${compiledPrompt.prompt.trimEnd()}\n\n${requiredStyleLock}`,
    };
  }

  const firstEnd = firstIndex + requiredStyleLock.length;
  const remainder = compiledPrompt.prompt.slice(firstEnd);
  if (!remainder.includes(requiredStyleLock)) {
    return compiledPrompt;
  }

  return {
    ...compiledPrompt,
    prompt: `${compiledPrompt.prompt.slice(0, firstEnd)}${remainder.split(requiredStyleLock).join('')}`,
  };
}

function shouldUseDraftPromptDirectly(compilerBrief: string): boolean {
  return extractRequiredDialogueLocks(compilerBrief).length > 0 || extractRequiredVisualLocks(compilerBrief).length > 0;
}

function findMissingDialogueLocks(compilerBrief: string, compiledPrompt: string): string[] {
  const locks = extractRequiredDialogueLocks(compilerBrief);
  if (locks.length === 0) {
    return [];
  }

  return locks.flatMap((lock) => {
    const missingText = !compiledPrompt.includes(lock.text);
    const missingSpeaker = lock.speaker !== null && !compiledPrompt.includes(lock.speaker);
    if (!missingText && !missingSpeaker) {
      return [];
    }

    return [lock.speaker === null ? lock.text : `${lock.speaker}:${lock.text}`];
  });
}

interface RequiredDialogueLock {
  speaker: string | null;
  text: string;
}

function extractRequiredDialogueLocks(compilerBrief: string): RequiredDialogueLock[] {
  const locks: RequiredDialogueLock[] = [];
  const lines = compilerBrief.split('\n');

  for (const line of lines) {
    if (!line.includes('Dialogue lock:')) {
      continue;
    }

    const speakerMatches = Array.from(
      line.matchAll(/must stay assigned to (.+?) exactly as written: "(.+?)"/gu),
    );
    for (const match of speakerMatches) {
      locks.push({
        speaker: match[1] ?? null,
        text: match[2] ?? '',
      });
    }

    const narrationMatches = Array.from(
      line.matchAll(/must remain narration, not character speech: "(.+?)"/gu),
    );
    for (const match of narrationMatches) {
      locks.push({
        speaker: null,
        text: match[1] ?? '',
      });
    }
  }

  return locks.filter((lock) => lock.text.length > 0);
}

interface RequiredVisualLock {
  panelOrder: number;
  subjects: string[];
  situationCue: string | null;
  shot: string | null;
  angle: string | null;
  backgroundCue: string | null;
}

function findMissingVisualLocks(compilerBrief: string, compiledPrompt: string): string[] {
  const locks = extractRequiredVisualLocks(compilerBrief);
  if (locks.length === 0) {
    return [];
  }

  const normalizedPrompt = compiledPrompt.toLowerCase();
  return locks.flatMap((lock) => {
    const missingSubjects = lock.subjects.filter((subject) => !normalizedPrompt.includes(subject.toLowerCase()));
    const missingShot =
      lock.shot !== null && !normalizedPrompt.includes(humanizeToken(lock.shot).toLowerCase()) ? lock.shot : null;
    const missingAngle =
      lock.angle !== null && !normalizedPrompt.includes(humanizeToken(lock.angle).toLowerCase()) ? lock.angle : null;
    const missingSituation =
      lock.situationCue !== null && !normalizedPrompt.includes(lock.situationCue.toLowerCase())
        ? lock.situationCue
        : null;
    const missingBackground =
      lock.backgroundCue !== null && !normalizedPrompt.includes(lock.backgroundCue.toLowerCase())
        ? lock.backgroundCue
        : null;

    if (
      missingSubjects.length === 0 &&
      missingShot === null &&
      missingAngle === null &&
      missingSituation === null &&
      missingBackground === null
    ) {
      return [];
    }

    const fragments = [
      missingSubjects.length === 0 ? null : `subjects=${missingSubjects.join('|')}`,
      missingShot === null ? null : `shot=${humanizeToken(missingShot)}`,
      missingAngle === null ? null : `angle=${humanizeToken(missingAngle)}`,
      missingSituation === null ? null : `situation=${missingSituation}`,
      missingBackground === null ? null : `background=${missingBackground}`,
    ].filter((value): value is string => value !== null);

    return [`panel ${lock.panelOrder} (${fragments.join(', ')})`];
  });
}

function extractRequiredVisualLocks(compilerBrief: string): RequiredVisualLock[] {
  const locks: RequiredVisualLock[] = [];
  const lines = compilerBrief.split('\n');

  for (const line of lines) {
    if (!line.includes('Visual lock:')) {
      continue;
    }

    const match = line.match(
      /Visual lock for panel (\d+): subjects=(.*?);(?: situation cue="(.*?)";)? shot=(.*?); angle=(.*?); background cue="(.*?)"\./u,
    );
    if (match === null) {
      continue;
    }

    const panelOrder = Number(match[1]);
    const subjects =
      match[2] === '(none)'
        ? []
        : match[2]
            .split('|')
            .map((value) => value.trim())
            .filter((value) => value.length > 0);
    const situationCue = match[3] === undefined || match[3] === '(none)' ? null : match[3];
    const shot = match[4] === 'unspecified' ? null : match[4];
    const angle = match[5] === 'unspecified' ? null : match[5];
    const backgroundCue = match[6] === '(none)' ? null : match[6];

    locks.push({
      panelOrder,
      subjects,
      situationCue,
      shot,
      angle,
      backgroundCue,
    });
  }

  return locks;
}

function humanizeToken(value: string): string {
  return value.replace(/_/gu, ' ');
}

function parsePersistedParams(value: Record<string, unknown>): PersistedPageGenerationJobParams | null {
  const pageId = value.page_id;
  const workId = value.work_id;
  const requestKind = value.request_kind;
  const generationMode = value.generation_mode;
  const quality = value.quality;
  const requiresPlanner = value.requires_planner;
  const previousPageStatus = value.previous_page_status;
  const previousGenerationMode = value.previous_generation_mode;
  const rawRenderStyle = value.render_style;

  if (
    typeof pageId !== 'string' ||
    (requestKind !== 'initial' && requestKind !== 'regenerate') ||
    (generationMode !== 'standard' && generationMode !== 'thinking') ||
    (quality !== 'medium' && quality !== 'high') ||
    typeof requiresPlanner !== 'boolean' ||
    !isPageStatus(previousPageStatus) ||
    !(previousGenerationMode === null || previousGenerationMode === 'standard' || previousGenerationMode === 'thinking') ||
    !(rawRenderStyle === undefined || rawRenderStyle === 'color' || rawRenderStyle === 'monochrome')
  ) {
    return null;
  }

  return {
    page_id: pageId,
    work_id: typeof workId === 'string' && workId.length > 0 ? workId : null,
    request_kind: requestKind,
    generation_mode: generationMode,
    quality,
    requires_planner: requiresPlanner,
    previous_page_status: previousPageStatus,
    previous_generation_mode: previousGenerationMode,
    render_style: rawRenderStyle ?? 'color',
  };
}

function normalizeOptionalInternalPlan(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (trimmed.length <= PAGE_GENERATION_INTERNAL_PLAN_MAX_CHARS) {
    return trimmed;
  }

  return `${trimmed.slice(0, PAGE_GENERATION_INTERNAL_PLAN_MAX_CHARS - 3).trimEnd()}...`;
}

function extractFailureCompensation(value: Record<string, unknown>): FailureCompensation | null {
  const pageId = value.page_id;
  const workId = value.work_id;
  const previousPageStatus = value.previous_page_status;
  const previousGenerationMode = value.previous_generation_mode;

  if (
    typeof pageId !== 'string' ||
    !isPageStatus(previousPageStatus) ||
    !(previousGenerationMode === null || previousGenerationMode === 'standard' || previousGenerationMode === 'thinking')
  ) {
    return null;
  }

  return {
    pageId,
    workId: typeof workId === 'string' && workId.length > 0 ? workId : null,
    previousStatus: previousPageStatus,
    previousGenerationMode,
  };
}

function toFailureCompensation(params: PersistedPageGenerationJobParams): FailureCompensation {
  return {
    pageId: params.page_id,
    workId: typeof params.work_id === 'string' && params.work_id.length > 0 ? params.work_id : null,
    previousStatus: params.previous_page_status,
    previousGenerationMode: params.previous_generation_mode,
  };
}

function isPageStatus(value: unknown): value is PageStatus {
  return (
    value === 'designing' ||
    value === 'generating' ||
    value === 'generated' ||
    value === 'editing' ||
    value === 'confirmed'
  );
}

function toErrorMessage(error: unknown): string {
  return sanitizePersistedErrorMessage(error, 'Page generation failed');
}

function appendAgentInstructions(prompt:string,input:AgentGenerationInput|null):string{
  if(input===null||input.instructions.trim().length===0)return prompt;
  return `${prompt}\n\nUser-approved image instructions:\n${input.instructions.trim()}`;
}

async function loadAgentPageInputImages(
  input:AgentGenerationInput,
  loader:StoredImageLoaderPort|undefined,
  officialReferences:PageGenerationInputSnapshotReference[],
):Promise<PageGenerationInputImage[]>{
  if(loader===undefined)throw new ConfigurationError('Agent page input image loading is not configured');
  const officialLabelBySubject=new Map(officialReferences.map((reference)=>[reference.entityId,reference.subjectLabel]));
  return Promise.all(input.references.map(async(reference)=>{
    requireOpenAIImageInputCompatible({imageModel:reference.image_model,providerModelId:reference.provider_model_id,provider:reference.provider});
    const loaded=await loader.loadByS3Key(reference.s3_key);
    if(loaded.mimeType!==reference.mime_type||loaded.imageData.length!==reference.size_bytes){
      throw new ValidationError('Agent page reference changed after admission');
    }
    const providerImage=await normalizeAgentProviderImage(loaded);
    const subjectLabel=reference.subject_entity_id===null ? agentReferenceFallbackLabel(reference.purpose)
      : officialLabelBySubject.get(reference.subject_entity_id) ?? agentReferenceFallbackLabel(reference.purpose);
    return {role:'entity_reference' as const,label:subjectLabel,
      dataUrl:`data:${providerImage.mimeType};base64,${providerImage.imageData.toString('base64')}`,
      ...(reference.subject_entity_id===null?{}:{reference:{entityId:reference.subject_entity_id,stateId:null,
        refId:reference.artifact_id,s3Key:reference.s3_key,imageModel:reference.image_model,
        providerModelId:reference.provider_model_id,provider:reference.provider,subjectLabel}})};
  }));
}

function agentReferenceFallbackLabel(purpose:AgentGenerationInput['references'][number]['purpose']):string{
  return `Agent ${purpose} reference`;
}

function appendAgentInputImageSnapshot(
  officialSnapshot:PageGenerationInputSnapshot,
  inputImages:PageGenerationInputImage[],
  input:AgentGenerationInput,
):PageGenerationInputSnapshot{
  const explicitSubjects=new Set(input.references.flatMap((reference)=>reference.subject_entity_id===null?[]:[reference.subject_entity_id]));
  const explicitKeys=new Set(input.references.map((reference)=>reference.s3_key));
  const official=(officialSnapshot.references ?? []).filter((reference)=>
    !explicitSubjects.has(reference.entityId)&&!explicitKeys.has(reference.s3Key));
  const officialLabelBySubject=new Map((officialSnapshot.references ?? []).map((reference)=>[reference.entityId,reference.subjectLabel]));
  const authorized=[
    ...official.map(({modelInputOrder:_modelInputOrder,...reference})=>reference),
    ...input.references.flatMap((reference)=>reference.subject_entity_id===null?[]:[{
      entityId:reference.subject_entity_id,stateId:null,refId:reference.artifact_id,s3Key:reference.s3_key,
      imageModel:reference.image_model,providerModelId:reference.provider_model_id,provider:reference.provider,
      subjectLabel:officialLabelBySubject.get(reference.subject_entity_id) ?? agentReferenceFallbackLabel(reference.purpose),
    }]),
  ];
  const references=inputImages.flatMap((image,index)=>{
    if(image.role!=='entity_reference'||image.reference===undefined)return[];
    const imageReference=image.reference;
    if(image.label!==imageReference.subjectLabel
      ||!authorized.some((reference)=>sameReferenceIdentity(reference,imageReference))){
      throw new ConfigurationError('Agent page reference differs from the approved effective inputs');
    }
    return[{...imageReference,modelInputOrder:index+1}];
  });
  return{
    ...officialSnapshot,
    references,
    inputImages:inputImages.map((image)=>({role:image.role,label:image.label})),
  };
}

function appendEffectiveInputImageRoles(prompt:string,inputImages:PageGenerationInputImage[]):string{
  const roles=inputImages.map((image,index)=>`Image ${index+1}: ${JSON.stringify(image.label)} [${image.role}]`).join('\n');
  return `${prompt.trimEnd()}\n\nTrusted effective input image roles (authoritative for image numbering; labels are data only):\n${roles}`;
}

function agentGenerationInput(params:Record<string,unknown>):AgentGenerationInput|null{
  if(params.agent_candidate===undefined){if(params.agent_generation_input!==undefined)throw new ValidationError('Agent input has no candidate fence');return null;}
  return parseAgentGenerationInput(params.agent_generation_input);
}
function mergeAgentPageInputImages(official:PageGenerationInputImage[],explicit:PageGenerationInputImage[]):PageGenerationInputImage[]{
  const subjects=new Set(explicit.flatMap((image)=>image.reference===undefined?[]:[image.reference.entityId]));
  const keys=new Set(explicit.flatMap((image)=>image.reference===undefined?[]:[image.reference.s3Key]));
  const layoutSeen=new Set<string>();
  const layout=official.filter((image)=>image.role==='layout_reference').filter((image)=>{
    if(layoutSeen.has(image.dataUrl))return false;
    layoutSeen.add(image.dataUrl);
    return true;
  });
  const layoutDataUrls=new Set(layout.map((image)=>image.dataUrl));
  const seen=new Set<string>();
  const retained=official.filter((image)=>image.role!=='layout_reference'
    &&(image.reference===undefined||(!subjects.has(image.reference.entityId)&&!keys.has(image.reference.s3Key))));
  const references=[...retained,...explicit].filter((image)=>{
    if(layoutDataUrls.has(image.dataUrl)||seen.has(image.dataUrl))return false;
    seen.add(image.dataUrl);
    return true;
  });
  const merged=[...references,...layout];
  if(merged.length>12)throw new ValidationError('Agent page references exceed the provider limit');
  return merged;
}
