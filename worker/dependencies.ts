import { resolveEpisodeOpenAIModelProfile } from '../src/infrastructure/openai/EpisodeOpenAIModelProfile.js';
import { resolveOpenAIImageRuntimeModel } from '../src/domain/constants/openAIImageModel.js';
import { resolveEpisodeExportWorkerDependencies } from './episodeExportDependencies.js';
import type { EpisodeExportWorkerPort } from './episodeExport.js';
import { db } from '../src/lib/db.js';
import { PostgresOrihimeBudgetRepository } from '../src/repositories/OrihimeBudgetRepository.js';
import { PostgresOrihimeCreativeJobRepository } from '../src/repositories/OrihimeCreativeJobRepository.js';
import { PostgresOrihimeJobProviderResultRepository } from '../src/repositories/OrihimeJobProviderResultRepository.js';
import { OrihimeBudgetService } from '../src/services/agent/OrihimeBudgetService.js';
import { OrihimeCreativeJobExecution } from '../src/services/agent/OrihimeCreativeJobExecution.js';
import { OrihimeCreativeJobRuntime } from '../src/infrastructure/agent/OrihimeCreativeJobRuntime.js';
import { createOrihimeRuntimeConfig } from '../src/infrastructure/agent/OrihimeExecutionContext.js';
import { QuotedGenerationInputs } from '../src/services/generation/QuotedGenerationInputs.js';
import { QuotedImportWorkerService } from '../src/services/generation/QuotedImportWorkerService.js';
import { OpenAIEntityImportAnalyzer } from '../src/infrastructure/openai/OpenAIEntityImportAnalyzer.js';
import { S3EntityReferenceUploadStorage } from '../src/infrastructure/aws/S3EntityReferenceUploadStorage.js';
import { ENTITY_REFERENCE_UPLOAD_PRESIGN_TTL_SECONDS } from '../src/domain/constants/entityReferenceUpload.js';
import { PostgresCreditRepository } from '../src/repositories/CreditRepository.js';
import { PostgresEntityGenerationExecutionRepository } from '../src/repositories/EntityGenerationExecutionRepository.js';
import { PostgresEntityStateReferenceRepository } from '../src/repositories/EntityStateReferenceRepository.js';
import { PostgresEpisodePageSkeletonExecutionRepository } from '../src/repositories/EpisodePageSkeletonExecutionRepository.js';
import { PostgresEpisodeStoryAutofillExecutionRepository } from '../src/repositories/EpisodeStoryAutofillExecutionRepository.js';
import { PostgresEpisodePlanPersistenceRepository } from '../src/repositories/EpisodePlanPersistenceRepository.js';
import { PostgresPageGenerationExecutionRepository } from '../src/repositories/PageGenerationExecutionRepository.js';
import { PostgresGenerationJobRepository } from '../src/repositories/GenerationJobRepository.js';
import { GenerationWorkerLaneRepository } from '../src/repositories/GenerationWorkerLaneRepository.js';
import type { AgentImageStoragePort } from '../src/services/agent/AgentArtifactService.js';
import { PostgresOrganizationRepository } from '../src/repositories/OrganizationRepository.js';
import { CreditService, type CreditServicePort } from '../src/services/credit/CreditService.js';
import {
  EntityGenerationWorkerService,
  type ProcessEntityGenerationJobResult,
} from '../src/services/entity/EntityGenerationWorkerService.js';
import {
  EntityReferencePromptBuilder,
  type EntityReferencePromptBuilderPort,
} from '../src/services/entity/EntityReferencePromptBuilder.js';
import {
  PassthroughEntityReferencePromptCompiler,
  type EntityReferencePromptCompilerPort,
} from '../src/services/entity/EntityReferencePromptCompiler.js';
import {
  PageGenerationWorkerService,
  type PageGenerationPlannerPort,
  type PageGenerationPlanInput,
  type ProcessPageGenerationJobResult,
  type PageImageRendererPort,
  type PageImageStoragePort,
  type RenderPageImageInput,
  type RenderPageImageResult,
  type StorePageImageInput,
  type StoredPageImage,
} from '../src/services/page/PageGenerationWorkerService.js';
import { PromptBuilder, type PromptBuilderPort } from '../src/services/page/PromptBuilder.js';
import {
  PassthroughPagePromptCompiler,
  type PagePromptCompilerPort,
} from '../src/services/page/PagePromptCompiler.js';
import { PostgresPageRepository } from '../src/repositories/PageRepository.js';
import { PostgresPanelRepository } from '../src/repositories/PanelRepository.js';
import { PostgresEntityRepository } from '../src/repositories/EntityRepository.js';
import { PostgresPanelEntityAssignmentRepository } from '../src/repositories/PanelEntityAssignmentRepository.js';
import { PostgresCompositionGalleryRepository } from '../src/repositories/CompositionGalleryRepository.js';
import { PostgresStoryRepository } from '../src/repositories/StoryRepository.js';
import { ConfigurationError } from '../src/domain/errors/index.js';
import { IMAGE_GENERATION_OPENAI_MAX_RETRIES, PAGE_SCENE_AUDIT_TIMEOUT_MS, PAGE_SCENE_AUDIT_MAX_RETRIES } from '../src/domain/constants/generation.js';
import { shouldUseLocalImageFallback } from '../src/domain/generation/LocalImageFallbackPolicy.js';
import { OpenAIClient } from '../src/infrastructure/openai/OpenAIClient.js';
import {
  OpenAIEntityReferenceGenerator,
  type GenerateEntityReferenceCandidatesInput,
  type GeneratedEntityReferenceCandidate,
  type EntityReferenceGeneratorPort,
} from '../src/infrastructure/openai/OpenAIEntityReferenceGenerator.js';
import { OpenAIPageGenerationPlanner } from '../src/infrastructure/openai/OpenAIPageGenerationPlanner.js';
import { OpenAIPageImageRenderer } from '../src/infrastructure/openai/OpenAIPageImageRenderer.js';
import { OpenAIPagePreRenderSceneAuditor } from '../src/infrastructure/openai/OpenAIPagePreRenderSceneAuditor.js';
import { NoopPagePreRenderSceneAuditor, type PagePreRenderSceneAuditorPort } from '../src/services/page/PagePreRenderSceneAudit.js';
import { OpenAIPagePromptCompiler } from '../src/infrastructure/openai/OpenAIPagePromptCompiler.js';
import { OpenAIEpisodeBeatPlanCompiler } from '../src/infrastructure/openai/OpenAIEpisodeBeatPlanCompiler.js';
import { OpenAIEpisodePlanAuditCompiler } from '../src/infrastructure/openai/OpenAIEpisodePlanAuditCompiler.js';
import { OpenAIEpisodeStateTransitionCompiler } from '../src/infrastructure/openai/OpenAIEpisodeStateTransitionCompiler.js';
import { OpenAIPageEpisodePlanCompiler } from '../src/infrastructure/openai/OpenAIPageEpisodePlanCompiler.js';
import { OpenAIStoryAiClient } from '../src/infrastructure/openai/OpenAIStoryAiClient.js';
import { OpenAIEntityReferencePromptCompiler } from '../src/infrastructure/openai/OpenAIEntityReferencePromptCompiler.js';
import {
  createPageImageStorageClient,
  S3PageImageStorage,
} from '../src/infrastructure/aws/S3PageImageStorage.js';
import { S3EntityImageStorage, type EntityImageStoragePort } from '../src/infrastructure/aws/S3EntityImageStorage.js';
import { S3StoredImageLoader, type StoredImageLoaderPort } from '../src/infrastructure/aws/S3StoredImageLoader.js';
import { LocalFilePageImageStorage } from '../src/infrastructure/local/LocalFilePageImageStorage.js';
import { LocalFileEntityImageStorage } from '../src/infrastructure/local/LocalFileEntityImageStorage.js';
import { LocalFileStoredImageLoader } from '../src/infrastructure/local/LocalFileStoredImageLoader.js';
import { LocalPreviewPageImageRenderer } from '../src/infrastructure/local/LocalPreviewPageImageRenderer.js';
import { LocalPreviewEntityReferenceGenerator } from '../src/infrastructure/local/LocalPreviewEntityReferenceGenerator.js';
import { resolveLocalAssetConfig } from '../src/infrastructure/local/LocalAssetFiles.js';
import { env } from '../src/lib/env.js';
import { assertProductionRuntimeConfig, assertAttestedRuntimeCapabilities } from '../src/lib/runtimeGuards.js';
import { attestRuntimeSchema, startAttestedRuntime, type AttestedRuntime } from '../src/lib/runtimeSchemaAttestation.js';
import type { RepositorySchemaProfile } from '../src/repositories/RepositorySchemaProfile.js';
import {
  PageGenerationInputImageBuilder,
  type PageGenerationInputImageBuilderPort,
} from '../src/services/page/PageGenerationInputImageBuilder.js';
import { LayoutGuideImageRenderer } from '../src/services/page/LayoutGuideImageRenderer.js';
import { PageService, type PageServicePort } from '../src/services/page/PageService.js';
import { PanelEntityAssignmentService } from '../src/services/page/PanelEntityAssignmentService.js';
import type { EpisodePagePlanCompilerPort } from '../src/services/page/EpisodePagePlanCompiler.js';
import type { EpisodeBeatPlanCompilerPort } from '../src/services/page/EpisodeBeatPlanCompiler.js';
import type { EpisodePlanAuditCompilerPort } from '../src/services/page/EpisodePlanAuditCompiler.js';
import type { EpisodeStateTransitionCompilerPort } from '../src/services/page/EpisodeStateTransitionCompiler.js';
import {
  EpisodeStoryAutofillWorkerService,
  type EpisodeStoryAutofillWorkerPort,
  type ProcessEpisodeStoryAutofillJobResult,
} from '../src/services/story/EpisodeStoryAutofillWorkerService.js';
import {
  EpisodePageSkeletonWorkerService,
  type EpisodePageSkeletonWorkerPort,
  type ProcessEpisodePageSkeletonJobResult,
} from '../src/services/story/EpisodePageSkeletonWorkerService.js';
import {
  PageSkeletonService,
  type PageSkeletonServicePort,
} from '../src/services/story/PageSkeletonService.js';
import type { StoryAiClientPort } from '../src/services/story/StoryAiClientPort.js';
import {
  OrganizationService,
  type OrganizationServicePort,
} from '../src/services/organization/OrganizationService.js';

export interface PageGenerationWorkerPort {
  processJob(jobId: string): Promise<ProcessPageGenerationJobResult>;
}

export interface EntityGenerationWorkerPort {
  processJob(jobId: string): Promise<ProcessEntityGenerationJobResult>;
}

export interface StoryAutofillWorkerPort {
  processJob(jobId: string): Promise<ProcessEpisodeStoryAutofillJobResult>;
}

export interface StoryPageSkeletonWorkerPort {
  processJob(jobId: string): Promise<ProcessEpisodePageSkeletonJobResult>;
}

export interface WorkerDependencies {
  assertJobLane?: (jobId: string, jobType: string) => Promise<void>;
  episodeExportWorkerService?: EpisodeExportWorkerPort;
  quotedImportWorkerService?: Pick<QuotedImportWorkerService, 'processJob'>;
  pageGenerationWorkerService: PageGenerationWorkerPort;
  entityGenerationWorkerService: EntityGenerationWorkerPort;
  episodeStoryAutofillWorkerService: StoryAutofillWorkerPort;
  episodePageSkeletonWorkerService: StoryPageSkeletonWorkerPort;
}

export interface WorkerDependencyOverrides {
  agentGeneration?: { storage: AgentImageStoragePort; imageLoader: StoredImageLoaderPort };
  episodeExportWorkerService?: EpisodeExportWorkerPort;
  quotedImportWorkerService?: Pick<QuotedImportWorkerService, 'processJob'>;
  creditService?: CreditServicePort;
  promptBuilder?: PromptBuilderPort;
  pagePromptCompiler?: PagePromptCompilerPort;
  pageGenerationInputImageBuilder?: PageGenerationInputImageBuilderPort;
  pageGenerationPlanner?: PageGenerationPlannerPort;
  pagePreRenderSceneAuditor?: PagePreRenderSceneAuditorPort;
  pageImageRenderer?: PageImageRendererPort;
  pageImageStorage?: PageImageStoragePort;
  entityReferencePromptBuilder?: EntityReferencePromptBuilderPort;
  entityReferencePromptCompiler?: EntityReferencePromptCompilerPort;
  entityReferenceGenerator?: EntityReferenceGeneratorPort;
  entityImageStorage?: EntityImageStoragePort;
  pageService?: PageServicePort;
  pageSkeletonService?: PageSkeletonServicePort;
  storyAiClient?: StoryAiClientPort;
  episodePagePlanCompiler?: EpisodePagePlanCompilerPort;
  episodeBeatPlanCompiler?: EpisodeBeatPlanCompilerPort;
  episodePlanAuditCompiler?: EpisodePlanAuditCompilerPort;
  episodeStateTransitionCompiler?: EpisodeStateTransitionCompilerPort;
  organizationService?: OrganizationServicePort;
  pageGenerationWorkerService?: PageGenerationWorkerPort;
  entityGenerationWorkerService?: EntityGenerationWorkerPort;
  episodeStoryAutofillWorkerService?: EpisodeStoryAutofillWorkerPort;
  episodePageSkeletonWorkerService?: EpisodePageSkeletonWorkerPort;
}

export async function resolveAttestedWorkerDependencies(
  overrides: WorkerDependencyOverrides = {},
): Promise<WorkerDependencies> {
  assertProductionRuntimeConfig(env);
  return startAttestedRuntime({
    attest: () => attestRuntimeSchema(db),
    start: (runtime) => resolveWorkerDependencies(overrides, runtime),
  });
}

export function resolveWorkerDependencies(
  overrides: WorkerDependencyOverrides = {},
  attestedRuntime?: AttestedRuntime,
): WorkerDependencies {
  assertProductionRuntimeConfig(env);
  if (attestedRuntime !== undefined) assertAttestedRuntimeCapabilities(attestedRuntime, env);
  const persistenceProfile = attestedRuntime?.repositoryProfile ?? env.LYRA_PERSISTENCE_PROFILE;
  if (overrides.agentGeneration !== undefined && ((!env.WORK_CHAT_AGENT_ENABLED && !env.WORK_CHAT_AGENT_DRAIN_ENABLED) || attestedRuntime?.capabilities.workChatAgent !== true)) {
    throw new ConfigurationError('Agent generation requires the attested agent runtime');
  }
  const laneRepository = new GenerationWorkerLaneRepository(db);
  const assertJobLane = (jobId: string, jobType: string): Promise<void> =>
    laneRepository.assertLane(jobId, jobType, overrides.agentGeneration === undefined ? 'standard' : 'agent');
  const episodeExportWorkerService = overrides.episodeExportWorkerService ?? resolveConfiguredExportWorker(attestedRuntime);

  if (overrides.pageGenerationWorkerService !== undefined || overrides.episodeExportWorkerService !== undefined || overrides.quotedImportWorkerService !== undefined) {
    return {
      assertJobLane,
      episodeExportWorkerService,
      quotedImportWorkerService: overrides.quotedImportWorkerService,
      pageGenerationWorkerService: overrides.pageGenerationWorkerService ?? new UnconfiguredPageGenerationWorker(),
      entityGenerationWorkerService:
        overrides.entityGenerationWorkerService ?? new UnconfiguredEntityGenerationWorker(),
      episodeStoryAutofillWorkerService:
        overrides.episodeStoryAutofillWorkerService ?? new UnconfiguredEpisodeStoryAutofillWorker(),
      episodePageSkeletonWorkerService:
        overrides.episodePageSkeletonWorkerService ?? new UnconfiguredEpisodePageSkeletonWorker(),
    };
  }

  if (overrides.entityGenerationWorkerService !== undefined) {
    return {
      assertJobLane,
      episodeExportWorkerService,
      quotedImportWorkerService: overrides.quotedImportWorkerService,
      pageGenerationWorkerService:
        overrides.pageGenerationWorkerService ?? new UnconfiguredPageGenerationWorker(),
      entityGenerationWorkerService: overrides.entityGenerationWorkerService,
      episodeStoryAutofillWorkerService:
        overrides.episodeStoryAutofillWorkerService ?? new UnconfiguredEpisodeStoryAutofillWorker(),
      episodePageSkeletonWorkerService:
        overrides.episodePageSkeletonWorkerService ?? new UnconfiguredEpisodePageSkeletonWorker(),
    };
  }

  if (overrides.episodeStoryAutofillWorkerService !== undefined) {
    return {
      assertJobLane,
      episodeExportWorkerService,
      quotedImportWorkerService: overrides.quotedImportWorkerService,
      pageGenerationWorkerService:
        overrides.pageGenerationWorkerService ?? new UnconfiguredPageGenerationWorker(),
      entityGenerationWorkerService:
        overrides.entityGenerationWorkerService ?? new UnconfiguredEntityGenerationWorker(),
      episodeStoryAutofillWorkerService: overrides.episodeStoryAutofillWorkerService,
      episodePageSkeletonWorkerService:
        overrides.episodePageSkeletonWorkerService ?? new UnconfiguredEpisodePageSkeletonWorker(),
    };
  }

  if (overrides.episodePageSkeletonWorkerService !== undefined) {
    return {
      assertJobLane,
      episodeExportWorkerService,
      quotedImportWorkerService: overrides.quotedImportWorkerService,
      pageGenerationWorkerService:
        overrides.pageGenerationWorkerService ?? new UnconfiguredPageGenerationWorker(),
      entityGenerationWorkerService:
        overrides.entityGenerationWorkerService ?? new UnconfiguredEntityGenerationWorker(),
      episodeStoryAutofillWorkerService:
        overrides.episodeStoryAutofillWorkerService ?? new UnconfiguredEpisodeStoryAutofillWorker(),
      episodePageSkeletonWorkerService: overrides.episodePageSkeletonWorkerService,
    };
  }

  const creditService =
    overrides.creditService ?? new CreditService(new PostgresCreditRepository(db, db));
  const organizationService =
    overrides.organizationService ??
    new OrganizationService(new PostgresOrganizationRepository(db, db));
  const promptBuilder =
    overrides.promptBuilder ??
    new PromptBuilder(
      new PostgresPageRepository(db, persistenceProfile),
      new PostgresPanelRepository(db, persistenceProfile),
      new PostgresEntityRepository(db, persistenceProfile),
      new PostgresCompositionGalleryRepository(db),
    );
  const pagePromptCompiler =
    overrides.pagePromptCompiler ?? resolvePagePromptCompiler();
  const pageGenerationInputImageBuilder =
    overrides.pageGenerationInputImageBuilder ?? resolvePageGenerationInputImageBuilder(persistenceProfile);
  const pageGenerationPlanner =
    overrides.pageGenerationPlanner ?? resolvePageGenerationPlanner();
  const pageImageRenderer =
    overrides.pageImageRenderer ?? resolvePageImageRenderer();
  const pageImageStorage =
    overrides.pageImageStorage ?? resolvePageImageStorage();
  const pageGenerationExecutionRepository = new PostgresPageGenerationExecutionRepository(db, persistenceProfile);
  const entityGenerationExecutionRepository = new PostgresEntityGenerationExecutionRepository(db, persistenceProfile);
  const episodeStoryAutofillExecutionRepository =
    new PostgresEpisodeStoryAutofillExecutionRepository(db, persistenceProfile);
  const episodePageSkeletonExecutionRepository =
    new PostgresEpisodePageSkeletonExecutionRepository(db, persistenceProfile);
  const generationJobCancellationControl = new PostgresGenerationJobRepository(db, persistenceProfile);
  const entityReferencePromptBuilder =
    overrides.entityReferencePromptBuilder ?? new EntityReferencePromptBuilder();
  const entityReferencePromptCompiler =
    overrides.entityReferencePromptCompiler ?? resolveEntityReferencePromptCompiler();
  const entityReferenceGenerator =
    overrides.entityReferenceGenerator ?? resolveEntityReferenceGenerator();
  const entityImageStorage =
    overrides.entityImageStorage ?? resolveEntityImageStorage();
  const storedImageLoader = resolveStoredImageLoader();
  const pageService =
    overrides.pageService ??
    new PageService(
      new PostgresPageRepository(db, persistenceProfile),
      new PostgresPanelRepository(db, persistenceProfile),
      new PanelEntityAssignmentService(new PostgresPanelEntityAssignmentRepository(db, persistenceProfile)),
      undefined,
      overrides.episodePagePlanCompiler ?? resolveEpisodePagePlanCompiler(),
      undefined,
      overrides.episodeBeatPlanCompiler ?? resolveEpisodeBeatPlanCompiler(),
      overrides.episodePlanAuditCompiler ?? resolveEpisodePlanAuditCompiler(),
      env.EPISODE_PAGE_PLAN_CONTINUITY_V3_ENABLED,
      {
        adaptivePackingEnabled: env.EPISODE_PAGE_PLAN_ADAPTIVE_PACKING_ENABLED,
        inlineRepairEnabled: env.EPISODE_PLAN_INLINE_REPAIR_ENABLED,
        completionFirstEnabled: true,
      },
      new PostgresEpisodePlanPersistenceRepository(db, persistenceProfile),
      overrides.episodeStateTransitionCompiler ?? resolveEpisodeStateTransitionCompiler(),
    );
  const pageSkeletonService =
    overrides.pageSkeletonService ??
    new PageSkeletonService(
      new PostgresStoryRepository(db, db, persistenceProfile),
      overrides.storyAiClient ?? resolveStoryAiClient(),
    );

  const runtimeImageModel = resolveOpenAIImageRuntimeModel(env.OPENAI_IMAGE_MODEL, env.OPENAI_IMAGE_SUNBURST_ENABLED);
  const quotedInputs = new QuotedGenerationInputs(
    db, env.OPENAI_API_KEY !== undefined && (!env.LOCAL_IMAGE_FALLBACK_ENABLED || env.OPENAI_IMAGE_SUNBURST_ENABLED) ? runtimeImageModel : 'unavailable',
    storedImageLoader, new LayoutGuideImageRenderer(), persistenceProfile,
  );
  const importClient = buildOpenAIClient();
  const quotedImportWorkerService = overrides.quotedImportWorkerService
    ?? (env.S3_BUCKET_IMAGES !== undefined && importClient !== null ? new QuotedImportWorkerService(
      db,
      new S3EntityReferenceUploadStorage(createPageImageStorageClient(env.AWS_REGION), {
        bucketName: env.S3_BUCKET_IMAGES, cdnBaseUrl: resolveS3ImageStorageCdnBaseUrl(),
        uploadUrlTtlSeconds: ENTITY_REFERENCE_UPLOAD_PRESIGN_TTL_SECONDS,
      }),
      new OpenAIEntityImportAnalyzer(importClient),
      env.ENTITY_IMPORT_ANALYSIS_ENABLED,
      persistenceProfile,
    ) : undefined);
  const orihimeConfig = createOrihimeRuntimeConfig(env);
  const orihimeBudget = orihimeConfig === undefined
    ? undefined
    : new OrihimeBudgetService(new PostgresOrihimeBudgetRepository(db), orihimeConfig.budget);
  const orihimeCreativeExecution = orihimeConfig === undefined || orihimeBudget === undefined
    ? undefined
    : new OrihimeCreativeJobExecution(
      new PostgresOrihimeCreativeJobRepository(db),
      new OrihimeCreativeJobRuntime(
        orihimeBudget,
        orihimeConfig.provider,
        new PostgresOrihimeJobProviderResultRepository(db),
      ),
    );

  return {
    assertJobLane,
    episodeExportWorkerService,
    quotedImportWorkerService,
    pageGenerationWorkerService: new PageGenerationWorkerService(
      pageGenerationExecutionRepository,
      promptBuilder,
      pagePromptCompiler,
      pageGenerationInputImageBuilder,
      pageGenerationPlanner,
      pageImageRenderer,
      pageImageStorage,
      creditService,
      env.GENERATION_ENABLED && env.PAGE_GENERATION_ENABLED,
      organizationService,
      generationJobCancellationControl,
      quotedInputs,
      env.OPENAI_API_KEY !== undefined && (!env.LOCAL_IMAGE_FALLBACK_ENABLED || env.OPENAI_IMAGE_SUNBURST_ENABLED) ? runtimeImageModel : undefined,
      overrides.pagePreRenderSceneAuditor ?? resolvePagePreRenderSceneAuditor(),
      overrides.agentGeneration?.imageLoader,
      overrides.agentGeneration?.storage,
    ),
    entityGenerationWorkerService: new EntityGenerationWorkerService(
      entityGenerationExecutionRepository,
      new PostgresEntityRepository(db, persistenceProfile),
      entityReferencePromptBuilder,
      entityReferencePromptCompiler,
      entityReferenceGenerator,
      entityImageStorage,
      creditService,
      storedImageLoader,
      runtimeImageModel,
      env.GENERATION_ENABLED && env.ENTITY_GENERATION_ENABLED,
      organizationService,
      generationJobCancellationControl,
      new PostgresEntityStateReferenceRepository(db),
      quotedInputs,
      generationJobCancellationControl,
      overrides.agentGeneration?.storage,
    ),
    episodeStoryAutofillWorkerService: new EpisodeStoryAutofillWorkerService(
      episodeStoryAutofillExecutionRepository,
      pageService,
      env.EPISODE_STORY_AUTOFILL_CANCELLATION_ENABLED,
      persistenceProfile === 'legacy_2debe_v1' ? episodeStoryAutofillExecutionRepository : undefined,
      orihimeCreativeExecution,
    ),
    episodePageSkeletonWorkerService: new EpisodePageSkeletonWorkerService(
      episodePageSkeletonExecutionRepository,
      pageSkeletonService,
      pageService,
      generationJobCancellationControl,
      persistenceProfile === 'legacy_2debe_v1' ? episodePageSkeletonExecutionRepository : undefined,
      orihimeCreativeExecution,
    ),
  };
}

function resolvePagePromptCompiler(): PagePromptCompilerPort {
  if (!env.LLM_PAGE_PROMPT_COMPILER_ENABLED) {
    return new PassthroughPagePromptCompiler();
  }

  const client = buildOpenAIClient();
  if (client === null) {
    return new PassthroughPagePromptCompiler();
  }

  return new OpenAIPagePromptCompiler(client);
}

function resolvePageGenerationInputImageBuilder(persistenceProfile: RepositorySchemaProfile): PageGenerationInputImageBuilderPort {
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  if (localAssetConfig !== null) {
    return new PageGenerationInputImageBuilder(
      new PostgresPageRepository(db, persistenceProfile),
      new PostgresEntityRepository(db, persistenceProfile),
      new LocalFileStoredImageLoader(localAssetConfig),
      new LayoutGuideImageRenderer(),
    );
  }

  if (env.S3_BUCKET_IMAGES === undefined) {
    return new UnconfiguredPageGenerationInputImageBuilder();
  }

  return new PageGenerationInputImageBuilder(
    new PostgresPageRepository(db, persistenceProfile),
    new PostgresEntityRepository(db, persistenceProfile),
    new S3StoredImageLoader(createPageImageStorageClient(env.AWS_REGION), env.S3_BUCKET_IMAGES),
    new LayoutGuideImageRenderer(),
  );
}

function resolvePageGenerationPlanner(): PageGenerationPlannerPort {
  if (!env.LLM_PAGE_GENERATION_PLANNER_ENABLED) {
    return new NoopPageGenerationPlanner();
  }

  const client = buildOpenAIClient();
  if (client === null) {
    return new NoopPageGenerationPlanner();
  }

  return new OpenAIPageGenerationPlanner(client);
}

function resolvePagePreRenderSceneAuditor(): PagePreRenderSceneAuditorPort {
  if (!env.LLM_PAGE_SCENE_AUDIT_ENABLED || env.LOCAL_IMAGE_FALLBACK_ENABLED) {
    return new NoopPagePreRenderSceneAuditor();
  }
  const client = buildOpenAIClient({
    maxRetries: PAGE_SCENE_AUDIT_MAX_RETRIES,
    timeoutMs: Math.min(env.OPENAI_TIMEOUT_MS, PAGE_SCENE_AUDIT_TIMEOUT_MS),
  });
  return client === null ? new NoopPagePreRenderSceneAuditor() : new OpenAIPagePreRenderSceneAuditor(client);
}

function resolvePageImageRenderer(): PageImageRendererPort {
  const client = buildOpenAIClient({ maxRetries: IMAGE_GENERATION_OPENAI_MAX_RETRIES });
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  const localFallbackEnabled = shouldUseLocalImageFallback({
    localAssetStorageConfigured: localAssetConfig !== null,
    localImageFallbackEnabled: env.LOCAL_IMAGE_FALLBACK_ENABLED && !env.OPENAI_IMAGE_SUNBURST_ENABLED,
  });

  if (client === null) {
    return localFallbackEnabled
      ? new LocalPreviewPageImageRenderer()
      : new UnconfiguredPageImageRenderer();
  }

  const primaryRenderer = new OpenAIPageImageRenderer(client, resolveOpenAIImageRuntimeModel(env.OPENAI_IMAGE_MODEL, env.OPENAI_IMAGE_SUNBURST_ENABLED));
  if (localFallbackEnabled) {
    return new LocalResilientPageImageRenderer(primaryRenderer, new LocalPreviewPageImageRenderer());
  }

  return primaryRenderer;
}

function buildOpenAIClient(options: { maxRetries?: number; timeoutMs?: number } = {}): OpenAIClient | null {
  if (env.OPENAI_API_KEY === undefined) {
    return null;
  }

  return new OpenAIClient({
    apiKey: env.OPENAI_API_KEY,
    baseUrl: env.OPENAI_BASE_URL,
    timeoutMs: options.timeoutMs ?? env.OPENAI_TIMEOUT_MS,
    maxRetries: options.maxRetries,
  });
}

function resolvePageImageStorage(): PageImageStoragePort {
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  if (localAssetConfig !== null) {
    return new LocalFilePageImageStorage(localAssetConfig);
  }

  if (env.S3_BUCKET_IMAGES === undefined) {
    return new UnconfiguredPageImageStorage();
  }

  return new S3PageImageStorage(createPageImageStorageClient(env.AWS_REGION), {
    bucketName: env.S3_BUCKET_IMAGES,
    cdnBaseUrl: resolveS3ImageStorageCdnBaseUrl(),
  });
}

function resolveEntityReferenceGenerator(): EntityReferenceGeneratorPort {
  const client = buildOpenAIClient({ maxRetries: IMAGE_GENERATION_OPENAI_MAX_RETRIES });
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  const localFallbackEnabled = shouldUseLocalImageFallback({
    localAssetStorageConfigured: localAssetConfig !== null,
    localImageFallbackEnabled: env.LOCAL_IMAGE_FALLBACK_ENABLED && !env.OPENAI_IMAGE_SUNBURST_ENABLED,
  });

  if (client === null) {
    return localFallbackEnabled
      ? new LocalPreviewEntityReferenceGenerator()
      : new UnconfiguredEntityReferenceGenerator();
  }

  const primaryGenerator = new OpenAIEntityReferenceGenerator(client, resolveOpenAIImageRuntimeModel(env.OPENAI_IMAGE_MODEL, env.OPENAI_IMAGE_SUNBURST_ENABLED));
  if (localFallbackEnabled) {
    return new LocalResilientEntityReferenceGenerator(
      primaryGenerator,
      new LocalPreviewEntityReferenceGenerator(),
    );
  }

  return primaryGenerator;
}

function resolveEntityReferencePromptCompiler(): EntityReferencePromptCompilerPort {
  if (!env.LLM_ENTITY_REFERENCE_PROMPT_COMPILER_ENABLED) {
    return new PassthroughEntityReferencePromptCompiler();
  }

  const openAiClient = buildOpenAIClient();
  if (openAiClient !== null) {
    return new OpenAIEntityReferencePromptCompiler(openAiClient);
  }

  return new PassthroughEntityReferencePromptCompiler();
}

function resolveEpisodePagePlanCompiler(): EpisodePagePlanCompilerPort {
  const client = buildOpenAIClient();
  if (client === null) {
    return {
      async compilePlan(): Promise<never> {
        throw new ConfigurationError('OpenAI episode page plan compiler is not configured');
      },
    };
  }

  const profile = resolveEpisodeOpenAIModelProfile(env.OPENAI_EPISODE_TEXT_PROFILE).detail;
  return new OpenAIPageEpisodePlanCompiler(client, profile.model, profile.reasoningEffort);
}

function resolveEpisodeBeatPlanCompiler(): EpisodeBeatPlanCompilerPort {
  const client = buildOpenAIClient();
  if (client === null) {
    return {
      async compileBeatPlan(): Promise<never> {
        throw new ConfigurationError('OpenAI episode beat plan compiler is not configured');
      },
    };
  }

  const profile = resolveEpisodeOpenAIModelProfile(env.OPENAI_EPISODE_TEXT_PROFILE).beat;
  return new OpenAIEpisodeBeatPlanCompiler(client, profile.model, profile.reasoningEffort);
}

function resolveEpisodePlanAuditCompiler(): EpisodePlanAuditCompilerPort {
  const client = buildOpenAIClient();
  if (client === null) {
    return {
      async auditPlan(): Promise<never> {
        throw new ConfigurationError('OpenAI episode plan audit compiler is not configured');
      },
    };
  }

  const profile = resolveEpisodeOpenAIModelProfile(env.OPENAI_EPISODE_TEXT_PROFILE).audit;
  return new OpenAIEpisodePlanAuditCompiler(client, profile.model, profile.reasoningEffort);
}

function resolveEpisodeStateTransitionCompiler(): EpisodeStateTransitionCompilerPort {
  const client = buildOpenAIClient();
  if (client === null) {
    return {
      async compileStateTransitions(): Promise<never> {
        throw new ConfigurationError('OpenAI episode state transition compiler is not configured');
      },
    };
  }
  const profile = resolveEpisodeOpenAIModelProfile(env.OPENAI_EPISODE_TEXT_PROFILE).state;
  return new OpenAIEpisodeStateTransitionCompiler(client, profile.model, profile.reasoningEffort);
}

function resolveStoryAiClient(): StoryAiClientPort {
  const client = buildOpenAIClient();
  if (client === null) {
    return new UnconfiguredStoryAiClient();
  }

  return new OpenAIStoryAiClient(client);
}

function resolveEntityImageStorage(): EntityImageStoragePort {
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  if (localAssetConfig !== null) {
    return new LocalFileEntityImageStorage(localAssetConfig);
  }

  if (env.S3_BUCKET_IMAGES === undefined) {
    return new UnconfiguredEntityImageStorage();
  }

  return new S3EntityImageStorage(createPageImageStorageClient(env.AWS_REGION), {
    bucketName: env.S3_BUCKET_IMAGES,
    cdnBaseUrl: resolveS3ImageStorageCdnBaseUrl(),
  });
}

function resolveStoredImageLoader(): StoredImageLoaderPort {
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  if (localAssetConfig !== null) {
    return new LocalFileStoredImageLoader(localAssetConfig);
  }

  if (env.S3_BUCKET_IMAGES === undefined) {
    return new UnconfiguredStoredImageLoader();
  }

  return new S3StoredImageLoader(createPageImageStorageClient(env.AWS_REGION), env.S3_BUCKET_IMAGES);
}

function resolveConfiguredLocalAssetConfig() {
  return resolveLocalAssetConfig(env.LOCAL_FILE_STORAGE_DIR, env.LOCAL_ASSET_BASE_URL, env.PORT);
}

function resolveS3ImageStorageCdnBaseUrl(): string | undefined {
  return env.IMAGE_DELIVERY_MODE === 'cloudfront_signed' ? env.IMAGES_CDN_BASE_URL : undefined;
}

class UnconfiguredPageGenerationInputImageBuilder implements PageGenerationInputImageBuilderPort {
  public async assertRenderableState(): Promise<void> {
    return;
  }

  public async buildInputImages(): Promise<[]> {
    return [];
  }
}

class NoopPageGenerationPlanner implements PageGenerationPlannerPort {
  public async buildPlan(_input: PageGenerationPlanInput): Promise<string> {
    return '';
  }
}

class UnconfiguredPageImageRenderer implements PageImageRendererPort {
  public async render(_input: RenderPageImageInput): Promise<RenderPageImageResult> {
    throw new ConfigurationError('Page image renderer is not configured');
  }
}

class UnconfiguredPageImageStorage implements PageImageStoragePort {
  public async store(_input: StorePageImageInput): Promise<StoredPageImage> {
    throw new ConfigurationError('Page image storage is not configured');
  }
}

class UnconfiguredPageGenerationWorker implements PageGenerationWorkerPort {
  public async processJob(): Promise<never> {
    throw new ConfigurationError('Page generation worker is not configured');
  }
}

class UnconfiguredEntityGenerationWorker implements EntityGenerationWorkerPort {
  public async processJob(): Promise<never> {
    throw new ConfigurationError('Entity generation worker is not configured');
  }
}

class UnconfiguredEpisodeStoryAutofillWorker implements StoryAutofillWorkerPort {
  public async processJob(): Promise<never> {
    throw new ConfigurationError('Episode story autofill worker is not configured');
  }
}

class UnconfiguredEpisodePageSkeletonWorker implements StoryPageSkeletonWorkerPort {
  public async processJob(): Promise<never> {
    throw new ConfigurationError('Episode page skeleton worker is not configured');
  }
}

class UnconfiguredStoryAiClient implements StoryAiClientPort {
  public async *streamCollaboration(): AsyncGenerator<string, void, void> {
    throw new ConfigurationError('OpenAI story AI is not configured');
  }

  public async generatePageSkeleton(): Promise<never> {
    throw new ConfigurationError('OpenAI story AI is not configured');
  }

  public async improveEpisodeDraft(): Promise<never> {
    throw new ConfigurationError('OpenAI story AI is not configured');
  }
}

class UnconfiguredEntityReferenceGenerator implements EntityReferenceGeneratorPort {
  public async generateCandidates(): Promise<never> {
    throw new ConfigurationError('Entity reference generator is not configured');
  }
}

class LocalResilientPageImageRenderer implements PageImageRendererPort {
  public constructor(
    private readonly primary: PageImageRendererPort,
    private readonly fallback: PageImageRendererPort,
  ) {}

  public async render(input: RenderPageImageInput): Promise<RenderPageImageResult> {
    try {
      return await this.primary.render(input);
    } catch (error) {
      if (error instanceof ConfigurationError) {
        return this.fallback.render(input);
      }
      throw error;
    }
  }
}

class LocalResilientEntityReferenceGenerator implements EntityReferenceGeneratorPort {
  public constructor(
    private readonly primary: EntityReferenceGeneratorPort,
    private readonly fallback: EntityReferenceGeneratorPort,
  ) {}

  public async generateCandidates(input: GenerateEntityReferenceCandidatesInput): Promise<{
    candidates: GeneratedEntityReferenceCandidate[];
    openaiRequestId: string | null;
    costUsd: number | null;
  }> {
    try {
      return await this.primary.generateCandidates(input);
    } catch (error) {
      if (error instanceof ConfigurationError) {
        return this.fallback.generateCandidates(input);
      }
      throw error;
    }
  }
}

class UnconfiguredEntityImageStorage implements EntityImageStoragePort {
  public async storeImportedImage(): Promise<never> {
    throw new ConfigurationError('Entity image storage is not configured');
  }

  public async storeGeneratedCandidate(): Promise<never> {
    throw new ConfigurationError('Entity image storage is not configured');
  }

  public async finalizeReferenceImage(): Promise<never> {
    throw new ConfigurationError('Entity image storage is not configured');
  }
}

class UnconfiguredStoredImageLoader implements StoredImageLoaderPort {
  public async loadByS3Key(): Promise<never> {
    throw new ConfigurationError('Stored image loader is not configured');
  }
}

function resolveConfiguredExportWorker(runtime?: AttestedRuntime): EpisodeExportWorkerPort | undefined {
  if (!env.EPISODE_EXPORT_ENABLED) return undefined;
  try { return resolveEpisodeExportWorkerDependencies({}, runtime).episodeExportWorkerService; }
  catch { return undefined; } // Known export envelopes stay retryable until configuration recovers.
}
