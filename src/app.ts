import {createWorkDeletionRuntime} from './infrastructure/work/WorkDeletionRuntime.js';
import { PostgresPageImageSourceAccess } from './services/storage/PageImageSourceAccess.js';
import { PostgresAgentPageImageSourceRepository } from './repositories/AgentPageImageSourceRepository.js';
import { createPageGenerationWarmupRoutes } from './routes/pageGenerationWarmup.js';
import { PageGenerationWarmupService } from './services/generation/PageGenerationWarmupService.js';
import { resolveGenerationWorkerWarmService } from './infrastructure/aws/GenerationWorkerWarmRuntime.js';
import {createWorkDeletionRoutes} from './routes/workDeletion.js';
import {createWorkDeletionAccessGuard,isDeletionGuardError} from './routes/workDeletionAccessGuard.js';
import type {WorkDeletionServicePort} from './services/work/WorkDeletionService.js';
import { TransactionalUserProvisioningService } from './services/auth/TransactionalUserProvisioningService.js';
import { BillingCreditAdjustmentService } from './services/credit/BillingCreditAdjustmentService.js';
import { resolveEpisodeOpenAIModelProfile } from './infrastructure/openai/EpisodeOpenAIModelProfile.js';
import { resolveEpisodeExportQueueConfig } from './lib/episodeExportRuntime.js';
import { PageThumbnailService, type PageThumbnailServicePort } from './services/page/PageThumbnailService.js';
import { SharpPageThumbnailRenderer } from './infrastructure/image/SharpPageThumbnailRenderer.js';
import { createPushTokenRoutes } from './routes/pushTokens.js';
import { PushTokenRegistryService, type PushTokenRegistryServicePort } from './services/notification/PushTokenRegistryService.js';
import { PostgresPushTokenRepository } from './repositories/PushTokenRepository.js';
import { AesGcmPushTokenCipher } from './infrastructure/crypto/AesGcmPushTokenCipher.js';
import { createGoogleIdentityLinkRoutes } from './routes/googleIdentityLinks.js';
import { GoogleIdentityLinkService, type GoogleIdentityLinkServicePort } from './services/auth/GoogleIdentityLinkService.js';
import { PostgresGoogleIdentityLinkRepository } from './repositories/GoogleIdentityLinkRepository.js';
import { createGoogleIdentityLinkGateway } from './infrastructure/auth/GoogleIdentityLinkGateway.js';
import { resolveGoogleIdentityLinkConfig } from './infrastructure/auth/GoogleIdentityLinkConfig.js';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type MiddlewareHandler } from 'hono';
import { organizationInvitationPreviewResponseSchema } from '../packages/api-contract/src/mobileApiSchemas.js';
import { ConfigurationError, ValidationError, ConflictError } from './domain/errors/index.js';
import type { EnterprisePlanCode, PaidPlanCode } from './domain/constants/billing.js';
import type { SubscriptionPlanCatalogEntry } from './domain/types/billing.js';
import {
  EPISODE_LONG_JOB_ACTIVE_JOB_TYPES,
  EPISODE_LONG_JOB_STALE_AFTER_MS,
} from './domain/constants/generation.js';
import {
  ENTITY_REFERENCE_UPLOAD_PRESIGN_TTL_SECONDS,
} from './domain/constants/entityReferenceUpload.js';
import { GPT_IMAGE_25_SUNBURST, resolveOpenAIImageRuntimeProvenance } from './domain/constants/openAIImageModel.js';
import { createPageImageStorageClient } from './infrastructure/aws/S3PageImageStorage.js';
import { S3FinalPageImageStorage, type FinalPageImageStoragePort } from './infrastructure/aws/S3FinalPageImageStorage.js';
import { S3EntityImageStorage, createStateReferenceCopyClient, type EntityImageStoragePort } from './infrastructure/aws/S3EntityImageStorage.js';
import {
  S3EntityReferenceUploadStorage,
} from './infrastructure/aws/S3EntityReferenceUploadStorage.js';
import { createGenerationQueueClient, SqsGenerationQueue } from './infrastructure/aws/SqsGenerationQueue.js';
import {
  createEpisodeExportQueueClient,
  SqsEpisodeExportQueue,
} from './infrastructure/aws/SqsEpisodeExportQueue.js';
import {
  S3EpisodeExportDownloadSigner,
} from './infrastructure/aws/S3EpisodeExportDownloadSigner.js';
import {
  createCognitoAccountIdentityDeletion,
} from './infrastructure/aws/CognitoAccountIdentityDeletion.js';
import {
  createS3AccountAssetDeletion,
} from './infrastructure/aws/S3AccountAssetDeletion.js';
import { S3StoredImageLoader, type StoredImageLoaderPort } from './infrastructure/aws/S3StoredImageLoader.js';
import { LocalFileFinalPageImageStorage } from './infrastructure/local/LocalFileFinalPageImageStorage.js';
import { LocalFileEntityImageStorage } from './infrastructure/local/LocalFileEntityImageStorage.js';
import { LocalFileStoredImageLoader } from './infrastructure/local/LocalFileStoredImageLoader.js';
import { DetachedWorkerProcessLauncher } from './infrastructure/local/DetachedWorkerProcessLauncher.js';
import { resolveLocalAssetConfig, type LocalAssetConfig } from './infrastructure/local/LocalAssetFiles.js';
import {
  OpenAIEntityImportAnalyzer,
  type EntityImportAnalyzerPort,
} from './infrastructure/openai/OpenAIEntityImportAnalyzer.js';
import { OpenAIPageAutofillCompiler } from './infrastructure/openai/OpenAIPageAutofillCompiler.js';
import { OpenAIEpisodeBeatPlanCompiler } from './infrastructure/openai/OpenAIEpisodeBeatPlanCompiler.js';
import { OpenAIEpisodePlanAuditCompiler } from './infrastructure/openai/OpenAIEpisodePlanAuditCompiler.js';
import { OpenAIPageEpisodePlanCompiler } from './infrastructure/openai/OpenAIPageEpisodePlanCompiler.js';
import { OpenAIClient } from './infrastructure/openai/OpenAIClient.js';
import { OpenAIStoryAiClient } from './infrastructure/openai/OpenAIStoryAiClient.js';
import { OpenAIStyleReferenceCompiler } from './infrastructure/openai/OpenAIStyleReferenceCompiler.js';
import { OpenAIStoryEpisodeImprovementPlanner } from './infrastructure/openai/OpenAIStoryEpisodeImprovementPlanner.js';
import {
  StripeBillingClient,
  type StripeBillingClientPort,
} from './infrastructure/stripe/StripeBillingClient.js';
import {
  createStripeAccountSubscriptionCancellation,
} from './infrastructure/stripe/StripeAccountSubscriptionCancellation.js';
import {
  resolveAccountDeletionConfig,
} from './infrastructure/account/AccountDeletionConfig.js';
import {
  createMobileStoreBillingIntegration,
} from './infrastructure/mobileStore/createMobileStoreBillingIntegration.js';
import type { GooglePubSubPushVerifier } from './infrastructure/google/GooglePubSubPushVerifier.js';
import { db } from './lib/db.js';
import { env } from './lib/env.js';
import { assertProductionRuntimeConfig, assertAttestedRuntimeCapabilities, isDevAuthBypassRuntimeAllowed } from './lib/runtimeGuards.js';
import { createAuthMiddleware } from './middleware/auth.js';
import type { AuthProvider, CognitoVerifierConfig } from './middleware/auth.js';
import { createCorsMiddleware, parseCorsAllowedOrigins } from './middleware/cors.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createOriginGuardMiddleware } from './middleware/originGuard.js';
import {
  createPublicIpRateLimitMiddleware,
  createRateLimitMiddleware,
  InMemoryRateLimitStore,
  type RateLimitStore,
} from './middleware/rateLimit.js';
import { createRequestContextMiddleware } from './middleware/requestContext.js';
import { createSecurityHeadersMiddleware } from './middleware/securityHeaders.js';
import { PostgresBillingRepository } from './repositories/BillingRepository.js';
import { PostgresAccountDeletionRepository } from './repositories/AccountDeletionRepository.js';
import { PostgresCompositionGalleryRepository } from './repositories/CompositionGalleryRepository.js';
import { PostgresCreditRepository } from './repositories/CreditRepository.js';
import { PostgresEntityRepository } from './repositories/EntityRepository.js';
import { PostgresCharacterAutofillRepository } from './repositories/CharacterAutofillRepository.js';
import { hasPreVariantEntitySchema } from './repositories/RepositorySchemaProfile.js';
import {
  PostgresEntityReferenceUploadTokenRepository,
} from './repositories/EntityReferenceUploadTokenRepository.js';
import { PostgresEntityGenerationExecutionRepository } from './repositories/EntityGenerationExecutionRepository.js';
import { PostgresEntityStateReferenceRepository } from './repositories/EntityStateReferenceRepository.js';
import { PostgresEntityGenerationRecoveryRepository } from './repositories/EntityGenerationRecoveryRepository.js';
import { PostgresEpisodePlanPersistenceRepository } from './repositories/EpisodePlanPersistenceRepository.js';
import { PostgresEpisodeExportJobRepository } from './repositories/EpisodeExportJobRepository.js';
import { PostgresGenerationJobRepository } from './repositories/GenerationJobRepository.js';
import { PostgresOrganizationRepository } from './repositories/OrganizationRepository.js';
import { PostgresBalloonRepository } from './repositories/BalloonRepository.js';
import { PostgresPanelEntityAssignmentRepository } from './repositories/PanelEntityAssignmentRepository.js';
import { PostgresPanelFrameRepository } from './repositories/PanelFrameRepository.js';
import { PostgresPanelRepository } from './repositories/PanelRepository.js';
import { PostgresPageLayoutRepository } from './repositories/PageLayoutRepository.js';
import { PostgresPagePanelStructureRepository } from './repositories/PagePanelStructureRepository.js';
import { PostgresPageGenerationExecutionRepository } from './repositories/PageGenerationExecutionRepository.js';
import { PostgresPageGenerationRecoveryRepository } from './repositories/PageGenerationRecoveryRepository.js';
import { PostgresPageRepository } from './repositories/PageRepository.js';
import { PostgresRateLimitStore } from './repositories/RateLimitStore.js';
import { PostgresSceneRepository } from './repositories/SceneRepository.js';
import { PostgresStoryRepository } from './repositories/StoryRepository.js';
import { PostgresWorkRepository } from './repositories/WorkRepository.js';
import { createBillingRoutes } from './routes/billing.js';
import { createAccountDeletionRoutes } from './routes/accountDeletion.js';
import { createBalloonRoutes } from './routes/balloons.js';
import { createCompositionRoutes } from './routes/compositions.js';
import { createEntityRoutes } from './routes/entities.js';
import { createEntityReferenceUploadRoutes } from './routes/entityReferenceUploads.js';
import { createEpisodeExportRoutes } from './routes/episodeExports.js';
import { createHealthRoutes, type ReadinessCheck } from './routes/health.js';
import { createJobRoutes } from './routes/jobs.js';
import { createLocalAssetRoutes } from './routes/localAssets.js';
import { createMeRoutes } from './routes/me.js';
import { createMobilePurchaseRoutes } from './routes/mobilePurchases.js';
import { createMobilePurchaseWebhookRoutes } from './routes/mobilePurchaseWebhooks.js';
import { createPanelRoutes } from './routes/panels.js';
import { createPanelEntityAssignmentRoutes } from './routes/panelEntityAssignments.js';
import { createPanelFrameRoutes } from './routes/panelFrames.js';
import { createPagePanelStructureRoutes } from './routes/pagePanelStructure.js';
import { createGenerationQuoteRoutes, type GenerationQuoteServicePort } from './routes/generationQuotes.js';
import { createAgentRoutes } from './routes/agent.js';
import type { AgentApplicationPort } from './services/agent/AgentApplicationPort.js';
import { createWorkChatAgentRuntime } from './infrastructure/agent/WorkChatAgentRuntime.js';
import type { OrihimeApplicationPort } from './services/agent/OrihimeApplicationPort.js';
import { PostgresAgentNotificationRepository } from './repositories/AgentNotificationRepository.js';
import { GenerationQuoteService } from './services/generation/GenerationQuoteService.js';
import { createGenerationBatchRoutes, type GenerationBatchServicePort } from './routes/generationBatches.js';
import { createGenerationBatchRuntime } from './infrastructure/generation/GenerationBatchRuntime.js';
import { GenerationQuoteDispatcher } from './services/generation/GenerationQuoteDispatcher.js';
import { PostgresGenerationQuotePlanResolver } from './repositories/GenerationQuotePlanResolver.js';
import { PostgresQuotedImportExecutionRepository } from './repositories/QuotedImportExecutionRepository.js';
import { createPageRoutes } from './routes/pages.js';
import { createAdminOrganizationRoutes } from './routes/adminOrganizations.js';
import { createAiContentReportRoutes } from './routes/aiContentReports.js';
import { createOrganizationSafetyReportRoutes } from './routes/organizationSafetyReports.js';
import { createOrganizationRoutes } from './routes/organizations.js';
import { createSceneRoutes } from './routes/scenes.js';
import { createStoryRoutes } from './routes/story.js';
import { createWorkBootstrapRoutes } from './routes/workBootstraps.js';
import { WorkBootstrapService, type WorkBootstrapServicePort } from './services/story/WorkBootstrapService.js';
import { PostgresWorkBootstrapRepository } from './repositories/WorkBootstrapRepository.js';
import { createRootWebhookCompatibilityRoutes, createWebhookRoutes } from './routes/webhooks.js';
import { assertMobileResponseContract } from './routes/mobileResponseContract.js';
import { type UserProvisioningPort } from './services/auth/UserProvisioningService.js';
import {
  AccountDeletionService,
  type AccountDeletionServicePort,
} from './services/account/AccountDeletionService.js';
import {
  BillingService,
  assertBillingConfig,
  type BillingServicePort,
} from './services/billing/BillingService.js';
import {
  StripeWebhookService,
  type StripeWebhookServicePort,
} from './services/billing/StripeWebhookService.js';
import type { MobileStorePurchaseServicePort } from './services/billing/MobileStorePurchaseService.js';
import {
  CompositionGalleryService,
  type CompositionGalleryServicePort,
} from './services/composition/CompositionGalleryService.js';
import {
  BillingCreditGrantService,
  type BillingCreditGrantServicePort,
} from './services/credit/BillingCreditGrantService.js';
import { CreditService, type CreditServicePort } from './services/credit/CreditService.js';
import { EntityService, type EntityServicePort } from './services/entity/EntityService.js';
import {
  EntityReferenceService,
  type EntityReferenceServicePort,
} from './services/entity/EntityReferenceService.js';
import {
  EntityReferenceUploadService,
  type EntityReferenceUploadServicePort,
} from './services/entity/EntityReferenceUploadService.js';
import {
  EntityReferenceImageExportService,
  type EntityReferenceImageExportServicePort,
} from './services/entity/EntityReferenceImageExportService.js';
import {
  EntityStateReferenceService,
  type EntityStateReferenceServicePort,
} from './services/entity/EntityStateReferenceService.js';
import {
  EpisodeExportDispatchService,
} from './services/export/EpisodeExportDispatchService.js';
import {
  EpisodeExportService,
  type EpisodeExportServicePort,
} from './services/export/EpisodeExportService.js';
import {
  InlineEntityGenerationQueueAdapter,
  SqsEntityGenerationQueueAdapter,
  UnconfiguredEntityGenerationQueue,
  type EntityGenerationQueuePort,
} from './services/entity/EntityGenerationQueue.js';
import {
  EpisodeStoryAutofillService,
  type EpisodeStoryAutofillServicePort,
} from './services/story/EpisodeStoryAutofillService.js';
import { acceptInvitationBodySchema } from './lib/validators/organization.schema.js';
import { formatZodValidationError } from './lib/validationErrorFormatter.js';
import {
  InlineEpisodeStoryAutofillQueueAdapter,
  SqsEpisodeStoryAutofillQueueAdapter,
  UnconfiguredEpisodeStoryAutofillQueue,
  type EpisodeStoryAutofillQueuePort,
} from './services/story/EpisodeStoryAutofillQueue.js';
import {
  EpisodePageSkeletonService,
  type EpisodePageSkeletonServicePort,
} from './services/story/EpisodePageSkeletonService.js';
import {
  InlineEpisodePageSkeletonQueueAdapter,
  SqsEpisodePageSkeletonQueueAdapter,
  type EpisodePageSkeletonQueuePort,
} from './services/story/EpisodePageSkeletonQueue.js';
import {
  EntityGenerationRecoveryService,
  type EntityGenerationRecoveryServicePort,
} from './services/entity/EntityGenerationRecoveryService.js';
import { JobService, type JobServicePort } from './services/job/JobService.js';
import {
  DetachedProcessPageGenerationQueueAdapter,
  SqsPageGenerationQueueAdapter,
  UnconfiguredPageGenerationQueue,
  type PageGenerationQueuePort,
} from './services/page/PageGenerationQueue.js';
import { BalloonService, type BalloonServicePort } from './services/page/BalloonService.js';
import {
  PageGenerationService,
  type PageGenerationServicePort,
} from './services/page/PageGenerationService.js';
import {
  PageGenerationRecoveryService,
  type PageGenerationRecoveryServicePort,
} from './services/page/PageGenerationRecoveryService.js';
import {
  PageFinalizeService,
  type PageFinalizeServicePort,
} from './services/page/PageFinalizeService.js';
import {
  PageExportService,
  type PageExportServicePort,
} from './services/page/PageExportService.js';
import { PageService, type PageServicePort } from './services/page/PageService.js';
import type { PageAutofillCompilerPort } from './services/page/PageAutofillCompiler.js';
import type { EpisodePagePlanCompilerPort } from './services/page/EpisodePagePlanCompiler.js';
import type { EpisodeBeatPlanCompilerPort } from './services/page/EpisodeBeatPlanCompiler.js';
import type { EpisodePlanAuditCompilerPort } from './services/page/EpisodePlanAuditCompiler.js';
import type { StyleReferenceCompilerPort } from './services/style/StyleReferenceCompiler.js';
import {
  SharpPageBalloonComposer,
  type PageBalloonComposerPort,
} from './services/page/PageBalloonComposer.js';
import { PageQueryService, type PageQueryServicePort } from './services/page/PageQueryService.js';
import { PageAtomicGenerationService, type PageAtomicGenerationServicePort } from './services/page/PageAtomicGenerationService.js';
import { ModeSelector } from './services/page/ModeSelector.js';
import {
  PanelService,
  type PanelServicePort,
} from './services/page/PanelService.js';
import {
  PageLayoutService,
  type PageLayoutServicePort,
} from './services/page/PageLayoutService.js';
import {
  PagePanelStructureService,
  type PagePanelStructureServicePort,
} from './services/page/PagePanelStructureService.js';
import {
  PanelEntityAssignmentService,
  type PanelEntityAssignmentServicePort,
} from './services/page/PanelEntityAssignmentService.js';
import { PanelFrameService, type PanelFrameServicePort } from './services/page/PanelFrameService.js';
import { SceneService, type SceneServicePort } from './services/scene/SceneService.js';
import {
  OrganizationService,
  type OrganizationServicePort,
} from './services/organization/OrganizationService.js';
import {
  OrganizationBillingService,
  assertOrganizationBillingConfig,
  type OrganizationBillingServicePort,
} from './services/organization/OrganizationBillingService.js';
import { DisabledEmailDeliveryService } from './services/email/DisabledEmailDeliveryService.js';
import type { EmailDeliveryPort } from './services/email/EmailDeliveryPort.js';
import { SesEmailDeliveryService } from './services/email/SesEmailDeliveryService.js';
import { InvitationUrlBuilder } from './services/organization/InvitationUrlBuilder.js';
import {
  OrganizationInvitationEmailService,
  type OrganizationInvitationEmailServicePort,
} from './services/organization/OrganizationInvitationEmailService.js';
import {
  PageSkeletonService,
  type PageSkeletonServicePort,
} from './services/story/PageSkeletonService.js';
import {
  StoryCollaborationService,
  type StoryCollaborationServicePort,
} from './services/story/StoryCollaborationService.js';
import {
  CharacterAutofillService,
  type CharacterAutofillServicePort,
} from './services/story/CharacterAutofillService.js';
import type { StoryAiClientPort } from './services/story/StoryAiClientPort.js';
import type { StoryEpisodeImprovementPlannerPort } from './services/story/StoryEpisodeImprovementPlanner.js';
import { StoryService, type StoryServicePort } from './services/story/StoryService.js';
import {
  AiContentReportService,
  type AiContentReportServicePort,
} from './services/moderation/AiContentReportService.js';
import { StructuredLogAiContentReportSink } from './infrastructure/moderation/StructuredLogAiContentReportSink.js';
import { StructuredLogOrganizationSafetyReportSink } from './infrastructure/moderation/StructuredLogOrganizationSafetyReportSink.js';
import {
  OrganizationSafetyReportService,
  type OrganizationSafetyReportServicePort,
} from './services/moderation/OrganizationSafetyReportService.js';
import type { AppEnv } from './types/app.js';
import type { SupabaseJwtClaims } from './domain/types/user.js';
import type { JWTVerifyGetKey } from 'jose';
import { resolveWorkerDependencies } from '../worker/dependencies.js';
import {
  createFencedStateReferenceRuntime, resolveFencedStateReferenceConfig, type FencedStateReferenceRuntime,
} from './infrastructure/state/FencedStateReferenceRuntime.js';

export interface AppDependencies {
  /** Supplied by verified boot entrypoints; omitted by existing isolated test DI. */
  attestedRuntime?: import('./lib/runtimeSchemaAttestation.js').AttestedRuntime;
  aiContentReportService?: AiContentReportServicePort;
  organizationSafetyReportService?: OrganizationSafetyReportServicePort;
  accountDeletionService?: AccountDeletionServicePort;
  workDeletionService?: WorkDeletionServicePort;
  workDeletionAccessGuard?: MiddlewareHandler<AppEnv>;
  balloonService?: BalloonServicePort;
  billingCreditGrantService?: BillingCreditGrantServicePort;
  billingService?: BillingServicePort;
  compositionGalleryService?: CompositionGalleryServicePort;
  creditService?: CreditServicePort;
  entityService?: EntityServicePort;
  entityReferenceService?: EntityReferenceServicePort;
  entityReferenceUploadService?: EntityReferenceUploadServicePort;
  entityReferenceImageExportService?: EntityReferenceImageExportServicePort;
  entityStateReferenceService?: EntityStateReferenceServicePort;
  /** Trusted server DI; never sourced from request data or authorization claims. */
  fencedStateReferenceRuntime?: FencedStateReferenceRuntime;
  entityGenerationQueue?: EntityGenerationQueuePort;
  episodeExportService?: EpisodeExportServicePort;
  episodePageSkeletonQueue?: EpisodePageSkeletonQueuePort | null;
  episodePageSkeletonService?: EpisodePageSkeletonServicePort | null;
  episodeStoryAutofillQueue?: EpisodeStoryAutofillQueuePort;
  episodeStoryAutofillService?: EpisodeStoryAutofillServicePort;
  entityGenerationRecoveryService?: EntityGenerationRecoveryServicePort;
  jobService?: JobServicePort;
  mobileStorePurchaseService?: MobileStorePurchaseServicePort;
  googlePubSubPushVerifier?: Pick<GooglePubSubPushVerifier, 'verifyAuthorization'>;
  organizationService?: OrganizationServicePort;
  organizationBillingService?: OrganizationBillingServicePort;
  pageExportService?: PageExportServicePort;
  pageThumbnailService?: PageThumbnailServicePort;
  pageFinalizeService?: PageFinalizeServicePort;
  pageService?: PageServicePort;
  pageQueryService?: PageQueryServicePort;
  pageSkeletonService?: PageSkeletonServicePort;
  pageGenerationQueue?: PageGenerationQueuePort;
  pageGenerationService?: PageGenerationServicePort;
  pageAtomicGenerationService?: PageAtomicGenerationServicePort;
  pageGenerationRecoveryService?: PageGenerationRecoveryServicePort;
  pageLayoutService?: PageLayoutServicePort;
  pagePanelStructureService?: PagePanelStructureServicePort;
  generationQuoteService?: GenerationQuoteServicePort;
  generationBatchService?: GenerationBatchServicePort;
  agentService?: AgentApplicationPort;
  orihimeService?: OrihimeApplicationPort;
  pushTokenRegistryService?: PushTokenRegistryServicePort;
  googleIdentityLinkService?: GoogleIdentityLinkServicePort;
  panelService?: PanelServicePort;
  panelEntityAssignmentService?: PanelEntityAssignmentServicePort;
  panelFrameService?: PanelFrameServicePort;
  sceneService?: SceneServicePort;
  storyAiClient?: StoryAiClientPort;
  storyEpisodeImprovementPlanner?: StoryEpisodeImprovementPlannerPort;
  storyCollaborationService?: StoryCollaborationServicePort;
  characterAutofillService?: CharacterAutofillServicePort;
  stripeWebhookService?: StripeWebhookServicePort;
  storyService?: StoryServicePort;
  workBootstrapService?: WorkBootstrapServicePort;
  userProvisioningService?: UserProvisioningPort;
  rateLimitStore?: RateLimitStore;
  authProvider?: AuthProvider;
  jwtSecret?: string;
  cognito?: CognitoVerifierConfig;
  cognitoJwks?: JWTVerifyGetKey;
  enableDevAuthBypass?: boolean;
  devAuthBypassClaims?: SupabaseJwtClaims;
  webStaticDir?: string | null;
  readinessCheck?: ReadinessCheck;
}

export function createApp(dependencies: AppDependencies = {}): Hono<AppEnv> {
  assertProductionRuntimeConfig(env);
  if (dependencies.attestedRuntime !== undefined) assertAttestedRuntimeCapabilities(dependencies.attestedRuntime, env);
  if (env.GOOGLE_LINK_SOURCE_RECOVERY_ENABLED && dependencies.attestedRuntime?.capabilities.googleIdentityRecovery !== true)
    throw new ConfigurationError('Google source recovery requires an attested identity recovery schema');
  resolveFencedStateReferenceConfig(env);

  const resolvedDependencies = resolveDependencies(dependencies);
  const app = new Hono<AppEnv>();
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  const requestedDevAuthBypass =
    dependencies.enableDevAuthBypass ?? (process.env.NODE_ENV === 'test' ? false : env.DEV_AUTH_BYPASS);
  if (requestedDevAuthBypass && !isDevAuthBypassRuntimeAllowed(env.APP_ENV, process.env.NODE_ENV)) {
    throw new ConfigurationError('DEV_AUTH_BYPASS is only allowed in explicit development or test runtimes');
  }
  const enableDevAuthBypass = requestedDevAuthBypass;
  const baseAuthMiddleware = createAuthMiddleware(resolvedDependencies.userProvisioningService, {
    authProvider: dependencies.authProvider,
    jwtSecret: dependencies.jwtSecret,
    cognito: dependencies.cognito,
    cognitoJwks: dependencies.cognitoJwks,
    enableDevBypass: enableDevAuthBypass,
    devBypassClaims: dependencies.devAuthBypassClaims,
  });
  const deletionGuard=resolvedDependencies.workDeletionAccessGuard;
  const authMiddleware:MiddlewareHandler<AppEnv>=(c,next)=>baseAuthMiddleware(c,async()=>{await deletionGuard(c,next);});
  const rateLimitMiddleware: MiddlewareHandler<AppEnv> = enableDevAuthBypass
    ? (async (_c, next) => {
        await next();
      })
    : createRateLimitMiddleware(resolvedDependencies.rateLimitStore);
  const webhookRateLimitMiddleware: MiddlewareHandler<AppEnv> = enableDevAuthBypass
    ? (async (_c, next) => {
        await next();
      })
    : createPublicIpRateLimitMiddleware(resolvedDependencies.rateLimitStore, 'webhook', { headerName: env.ORIGIN_GUARD_HEADER_NAME, headerValue: env.ORIGIN_GUARD_HEADER_VALUE });
  const publicReadRateLimitMiddleware: MiddlewareHandler<AppEnv> = enableDevAuthBypass
    ? (async (_c, next) => {
        await next();
      })
    : createPublicIpRateLimitMiddleware(resolvedDependencies.rateLimitStore, 'read', { headerName: env.ORIGIN_GUARD_HEADER_NAME, headerValue: env.ORIGIN_GUARD_HEADER_VALUE });

  app.onError((error,c)=>errorHandler(isDeletionGuardError(error)?new ConflictError('Work deletion is pending'):error,c));
  app.use('*', createSecurityHeadersMiddleware());
  app.use('*', createCorsMiddleware(parseCorsAllowedOrigins(env.CORS_ALLOWED_ORIGINS)));
  app.use('*', createRequestContextMiddleware());
  app.use(
    '*',
    createOriginGuardMiddleware({
      headerName: env.ORIGIN_GUARD_HEADER_NAME,
      headerValue: env.ORIGIN_GUARD_HEADER_VALUE,
    }),
  );
  app.route(
    '/',
    createRootWebhookCompatibilityRoutes({
      rateLimitMiddleware: webhookRateLimitMiddleware,
      stripeWebhookService: resolvedDependencies.stripeWebhookService,
    }),
  );
  app.route(
    '/',
    createHealthRoutes({
      readinessCheck:
        dependencies.readinessCheck ??
        (async () => {
          await db.query('SELECT 1');
        }),
    }),
  );
  if (resolvedDependencies.pushTokenRegistryService !== undefined) {
    app.route('/api', createPushTokenRoutes({ authMiddleware, rateLimitMiddleware,
      pushTokenRegistryService: resolvedDependencies.pushTokenRegistryService }));
  }
  app.route('/api/auth', createGoogleIdentityLinkRoutes({
    service: resolvedDependencies.googleIdentityLinkService,
    signInEnabled: env.GOOGLE_SIGN_IN_ENABLED,
    iosEnabled: env.GOOGLE_IOS_ENABLED,
    authMiddleware, rateLimitMiddleware, publicRateLimitMiddleware: publicReadRateLimitMiddleware,
  }));
  if (localAssetConfig !== null) {
    app.route('/', createLocalAssetRoutes(localAssetConfig.rootDir));
  }
  app.route(
    '/api/billing',
    createBillingRoutes({
      authMiddleware,
      rateLimitMiddleware,
      billingService: resolvedDependencies.billingService,
      creditService: resolvedDependencies.creditService,
      mobileStorePurchaseService: resolvedDependencies.mobileStorePurchaseService,
    }),
  );
  app.route(
    '/api/webhooks',
    createWebhookRoutes({
      rateLimitMiddleware: webhookRateLimitMiddleware,
      stripeWebhookService: resolvedDependencies.stripeWebhookService,
    }),
  );
  if (
    resolvedDependencies.mobileStorePurchaseService !== undefined &&
    resolvedDependencies.googlePubSubPushVerifier !== undefined
  ) {
    app.route(
      '/api/mobile-purchases',
      createMobilePurchaseRoutes({
        authMiddleware,
        rateLimitMiddleware,
        mobileStorePurchaseService:
          resolvedDependencies.mobileStorePurchaseService,
      }),
    );
    app.route(
      '/api/webhooks/mobile-purchases',
      createMobilePurchaseWebhookRoutes({
        rateLimitMiddleware: webhookRateLimitMiddleware,
        mobileStorePurchaseService:
          resolvedDependencies.mobileStorePurchaseService,
        googlePubSubPushVerifier:
          resolvedDependencies.googlePubSubPushVerifier,
      }),
    );
  }
  if (env.ENTERPRISE_FEATURES_ENABLED) {
    // Keep invitation preview public. It must be registered before authenticated
    // /api sub-apps, whose middleware would otherwise turn the preview into 401.
    app.get('/api/organization-invitations/:token', publicReadRateLimitMiddleware, async (c) => {
      const token = c.req.param('token').trim();
      const body = acceptInvitationBodySchema.safeParse({ token });
      if (!body.success) {
        throw new ValidationError(formatZodValidationError(body.error));
      }

      const preview = await resolvedDependencies.organizationService.previewInvitation(body.data.token);
      const payload = {
        organization: preview.organization,
        invitation: {
          email: preview.invitation.email,
          role: preview.invitation.role,
          status: preview.invitation.status,
          expires_at: preview.invitation.expiresAt.toISOString(),
        },
      };
      return c.json(
        assertMobileResponseContract(
          organizationInvitationPreviewResponseSchema,
          payload,
        ),
      );
    });
  }
  app.route(
    '/api',
    createAiContentReportRoutes({
      authMiddleware,
      rateLimitMiddleware,
      aiContentReportService: resolvedDependencies.aiContentReportService,
    }),
  );
  app.route(
    '/api',
    createOrganizationSafetyReportRoutes({
      authMiddleware,
      rateLimitMiddleware,
      organizationService: resolvedDependencies.organizationService,
      organizationSafetyReportService: resolvedDependencies.organizationSafetyReportService,
    }),
  );
  app.route(
    '/api',
    createBalloonRoutes({
      authMiddleware,
      rateLimitMiddleware,
      balloonService: resolvedDependencies.balloonService,
      organizationService: resolvedDependencies.organizationService,
    }),
  );
  app.route(
    '/api',
    createCompositionRoutes({
      authMiddleware,
      rateLimitMiddleware,
      compositionGalleryService: resolvedDependencies.compositionGalleryService,
    }),
  );
  app.route(
    '/api',
    createEntityRoutes({
      authMiddleware,
      rateLimitMiddleware,
      entityService: resolvedDependencies.entityService,
      entityReferenceService: resolvedDependencies.entityReferenceService,
      entityReferenceUploadService: resolvedDependencies.entityReferenceUploadService,
      entityReferenceImageExportService: resolvedDependencies.entityReferenceImageExportService,
      entityStateReferenceService: resolvedDependencies.entityStateReferenceService,
      organizationService: resolvedDependencies.organizationService,
    }),
  );
  app.route('/api', createGenerationQuoteRoutes({
    authMiddleware, rateLimitMiddleware,
    generationQuoteService: resolvedDependencies.generationQuoteService,
    organizationService: resolvedDependencies.organizationService,
  }));
  if (resolvedDependencies.generationBatchService !== undefined) {
    app.route('/api', createGenerationBatchRoutes({
      authMiddleware, rateLimitMiddleware,
      service: resolvedDependencies.generationBatchService,
      organizationService: resolvedDependencies.organizationService,
      jobCancellation: resolvedDependencies.jobService,
    }));
  }
  app.route('/api/agent', createAgentRoutes({authMiddleware,rateLimitMiddleware,
    service:resolvedDependencies.agentService,orihime:resolvedDependencies.orihimeService,organizationService:resolvedDependencies.organizationService}));
  if (resolvedDependencies.entityReferenceUploadService !== undefined) {
    app.route(
      '/api',
      createEntityReferenceUploadRoutes({
        authMiddleware,
        rateLimitMiddleware,
        entityReferenceUploadService: resolvedDependencies.entityReferenceUploadService,
        organizationService: resolvedDependencies.organizationService,
      }),
    );
  }
  if (resolvedDependencies.episodeExportService !== undefined) {
    app.route(
      '/api',
      createEpisodeExportRoutes({
        authMiddleware,
        rateLimitMiddleware,
        episodeExportService: resolvedDependencies.episodeExportService,
        organizationService: resolvedDependencies.organizationService,
      }),
    );
  }
  app.route('/api',createWorkDeletionRoutes({authMiddleware,rateLimitMiddleware,workDeletionService:resolvedDependencies.workDeletionService,admissionEnabled:env.WORK_DELETION_ENABLED}));
  if (resolvedDependencies.accountDeletionService !== undefined) {
    app.route(
      '/api',
      createAccountDeletionRoutes({
        authMiddleware,
        rateLimitMiddleware,
        accountDeletionService: resolvedDependencies.accountDeletionService,
      }),
    );
  }
  app.route(
    '/api',
    createJobRoutes({
      authMiddleware,
      rateLimitMiddleware,
      jobService: resolvedDependencies.jobService,
      episodeStoryAutofillService: resolvedDependencies.episodeStoryAutofillService,
      organizationService: resolvedDependencies.organizationService,
    }),
  );
  app.route(
    '/api',
    createMeRoutes({
      generationQuotesEnabled: env.GENERATION_QUOTES_ENABLED,
      pushNotificationsEnabled: resolvedDependencies.pushTokenRegistryService !== undefined,
      authMiddleware,
      rateLimitMiddleware,
      stateCapabilities: {
        referenceGeneration: env.ENTITY_STATE_REFERENCE_GENERATION_ENABLED,
        storyAutofill: env.EPISODE_STATE_AUTOFILL_V1_ENABLED,
      },
      creditService: resolvedDependencies.creditService,
      organizationService: env.ENTERPRISE_FEATURES_ENABLED ? resolvedDependencies.organizationService : undefined,
    }),
  );
  if (env.ENTERPRISE_FEATURES_ENABLED) {
    app.route(
      '/api',
      createOrganizationRoutes({
        authMiddleware,
        rateLimitMiddleware,
        publicRateLimitMiddleware: publicReadRateLimitMiddleware,
        organizationService: resolvedDependencies.organizationService,
        organizationBillingService: resolvedDependencies.organizationBillingService,
      }),
    );
    app.route(
      '/api',
      createAdminOrganizationRoutes({
        authMiddleware,
        rateLimitMiddleware,
        organizationService: resolvedDependencies.organizationService,
        adminEmails: parseAdminEmails(env.ADMIN_USER_EMAILS),
      }),
    );
  }
  app.route('/api', createPageGenerationWarmupRoutes({
    authMiddleware,
    rateLimitMiddleware,
    warmupService: new PageGenerationWarmupService({
      assertReadyForWarmup: async (userId, pageId, organizationId) => {
        const service = resolvedDependencies.pageGenerationService;
        if (service.assertReadyForWarmup === undefined) throw new ConfigurationError('Generation warmup readiness is not configured');
        await service.assertReadyForWarmup(userId, pageId, organizationId);
      },
    }, resolveGenerationWorkerWarmService()),
  }));
  app.route(
    '/api',
    createPageRoutes({
      authMiddleware,
      rateLimitMiddleware,
      pageExportService: resolvedDependencies.pageExportService,
      pageThumbnailService: resolvedDependencies.pageThumbnailService,
      pageFinalizeService: resolvedDependencies.pageFinalizeService,
      pageService: resolvedDependencies.pageService,
      episodeStoryAutofillService: resolvedDependencies.episodeStoryAutofillService,
      pageQueryService: resolvedDependencies.pageQueryService,
      pageGenerationService: resolvedDependencies.pageGenerationService,
      pageAtomicGenerationService: resolvedDependencies.pageAtomicGenerationService,
      pageLayoutService: resolvedDependencies.pageLayoutService,
      organizationService: resolvedDependencies.organizationService,
    }),
  );
  if (dependencies.workBootstrapService !== undefined
    || dependencies.attestedRuntime?.capabilities.workBootstrap === true
    || process.env.NODE_ENV === 'test') {
    app.route(
      '/api',
      createWorkBootstrapRoutes({
        authMiddleware,
        rateLimitMiddleware,
        organizationService: resolvedDependencies.organizationService,
        workBootstrapService: resolvedDependencies.workBootstrapService,
      }),
    );
  }
  app.route(
    '/api',
    createStoryRoutes({
      productionNotesAvailable: dependencies.attestedRuntime?.capabilities.productionNotes === true || process.env.NODE_ENV === 'test',
      authMiddleware,
      rateLimitMiddleware,
      pageSkeletonService: resolvedDependencies.pageSkeletonService,
      episodePageSkeletonService: resolvedDependencies.episodePageSkeletonService,
      pageService: resolvedDependencies.pageService,
      episodeStoryAutofillService: resolvedDependencies.episodeStoryAutofillService,
      organizationService: resolvedDependencies.organizationService,
      storyCollaborationService: resolvedDependencies.storyCollaborationService,
      characterAutofillService: resolvedDependencies.characterAutofillService,
      storyService: resolvedDependencies.storyService,
    }),
  );
  app.route(
    '/api',
    createPanelRoutes({
      authMiddleware,
      rateLimitMiddleware,
      panelService: resolvedDependencies.panelService,
      organizationService: resolvedDependencies.organizationService,
    }),
  );
  app.route(
    '/api',
    createPagePanelStructureRoutes({
      authMiddleware,
      rateLimitMiddleware,
      pagePanelStructureService: resolvedDependencies.pagePanelStructureService,
      organizationService: resolvedDependencies.organizationService,
    }),
  );
  app.route(
    '/api',
    createPanelEntityAssignmentRoutes({
      authMiddleware,
      rateLimitMiddleware,
      panelEntityAssignmentService: resolvedDependencies.panelEntityAssignmentService,
      organizationService: resolvedDependencies.organizationService,
    }),
  );
  app.route(
    '/api',
    createPanelFrameRoutes({
      authMiddleware,
      rateLimitMiddleware,
      panelFrameService: resolvedDependencies.panelFrameService,
      organizationService: resolvedDependencies.organizationService,
    }),
  );
  app.route(
    '/api',
    createSceneRoutes({
      authMiddleware,
      rateLimitMiddleware,
      sceneService: resolvedDependencies.sceneService,
      organizationService: resolvedDependencies.organizationService,
    }),
  );
  const webStaticDir = dependencies.webStaticDir !== undefined ? dependencies.webStaticDir : env.WEB_STATIC_DIR ?? null;
  if (webStaticDir !== null) {
    mountWebStaticRoutes(app, webStaticDir);
  }

  return app;
}

export function isWebStaticFallbackPath(path: string): boolean {
  return !(
    path === '/healthz' ||
    path === '/readyz' ||
    path.startsWith('/api/') ||
    path === '/api' ||
    path.startsWith('/local-assets/')
  );
}

const WEB_STATIC_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'sha256-m7ViBh063Idnmu3GIO3JLKhQAvcEYJ2KFhL39okn8ss='",
  "worker-src blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.amazoncognito.com https://cognito-idp.ap-northeast-1.amazonaws.com",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function mountWebStaticRoutes(app: Hono<AppEnv>, root: string): void {
  const staticFileMiddleware = serveStatic<AppEnv>({
    root,
    index: '__lyra_disabled_directory_index__',
  });
  const indexFallbackMiddleware = serveStatic<AppEnv>({
    root,
    path: '/index.html',
  });

  app.use('*', async (c, next) => {
    if (!isWebStaticFallbackPath(c.req.path)) {
      await next();
      return;
    }

    c.header(
      'Cache-Control',
      c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
    );
    c.header('Content-Security-Policy', WEB_STATIC_CONTENT_SECURITY_POLICY);
    return staticFileMiddleware(c, next);
  });

  app.get('*', async (c, next) => {
    if (!isWebStaticFallbackPath(c.req.path)) {
      await next();
      return;
    }

    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', WEB_STATIC_CONTENT_SECURITY_POLICY);
    return indexFallbackMiddleware(c, next);
  });
}

function resolveDependencies(
  dependencies: AppDependencies,
): Omit<
  Required<
    Omit<
      AppDependencies,
      | 'authProvider'
      | 'jwtSecret'
      | 'cognito'
      | 'cognitoJwks'
      | 'enableDevAuthBypass'
      | 'devAuthBypassClaims'
      | 'episodePageSkeletonQueue'
      | 'episodePageSkeletonService'
      | 'entityReferenceUploadService'
      | 'episodeExportService'
      | 'accountDeletionService'
      | 'workDeletionService'
      | 'workDeletionAccessGuard'
      | 'mobileStorePurchaseService'
      | 'googlePubSubPushVerifier'
      | 'pushTokenRegistryService'
      | 'webStaticDir'
      | 'readinessCheck'
      | 'fencedStateReferenceRuntime'
      | 'attestedRuntime'
      | 'characterAutofillService'
      | 'generationBatchService'
      | 'agentService'
      | 'orihimeService'
    >
  >,
  'storyEpisodeImprovementPlanner'
> & {
  workDeletionService: WorkDeletionServicePort;
  workDeletionAccessGuard: MiddlewareHandler<AppEnv>;
  episodePageSkeletonQueue?: EpisodePageSkeletonQueuePort;
  episodePageSkeletonService?: EpisodePageSkeletonServicePort;
  entityReferenceUploadService?: EntityReferenceUploadServicePort;
  episodeExportService?: EpisodeExportServicePort;
  accountDeletionService?: AccountDeletionServicePort;
  mobileStorePurchaseService?: MobileStorePurchaseServicePort;
  googlePubSubPushVerifier?: Pick<GooglePubSubPushVerifier, 'verifyAuthorization'>;
  pushTokenRegistryService?: PushTokenRegistryServicePort;
  storyEpisodeImprovementPlanner?: StoryEpisodeImprovementPlannerPort;
  characterAutofillService?: CharacterAutofillServicePort;
  generationBatchService?: GenerationBatchServicePort;
  agentService?: AgentApplicationPort;
  orihimeService?: OrihimeApplicationPort;
} {
  const fencedStateReferenceRuntime = dependencies.fencedStateReferenceRuntime ?? createFencedStateReferenceRuntime(env, db);
  const persistenceProfile = dependencies.attestedRuntime?.repositoryProfile ?? env.LYRA_PERSISTENCE_PROFILE;
  const generationBatchService = dependencies.generationBatchService ?? createGenerationBatchRuntime(env, db, persistenceProfile);
  const agentRuntime = dependencies.agentService === undefined ? createWorkChatAgentRuntime(env,db,persistenceProfile,
    { budgetPolicyV2Available: dependencies.attestedRuntime?.capabilities.orihimeBudgetPolicyV2 === true }) : undefined;
  const agentService = dependencies.agentService ?? agentRuntime?.application;
  const orihimeService = dependencies.orihimeService ?? agentRuntime?.orihime;
  const creditRepository = new PostgresCreditRepository(db, db);
  const aiContentReportService =
    dependencies.aiContentReportService ?? new AiContentReportService(new StructuredLogAiContentReportSink());
  const organizationSafetyReportService =
    dependencies.organizationSafetyReportService ??
    new OrganizationSafetyReportService(new StructuredLogOrganizationSafetyReportSink());
  const agentImageStorageSchemaAvailable = dependencies.attestedRuntime?.capabilities.workChatAgent === true;
  const pageImageSourceAccess = new PostgresPageImageSourceAccess(new PostgresAgentPageImageSourceRepository(db), agentImageStorageSchemaAvailable);
  const accountDeletionRepository = new PostgresAccountDeletionRepository(db, db, persistenceProfile, { agentImageStorageSchemaAvailable });
  const accountDeletionConfig = resolveAccountDeletionConfig(env);
  const accountDeletionService =
    dependencies.accountDeletionService
    ?? (accountDeletionConfig === null
      ? undefined
      : new AccountDeletionService(
          accountDeletionRepository,
          createStripeAccountSubscriptionCancellation(
            accountDeletionConfig.stripeSecretKey,
          ),
          createCognitoAccountIdentityDeletion({
            region: accountDeletionConfig.region,
            userPoolId: accountDeletionConfig.userPoolId,
          }),
          createS3AccountAssetDeletion({
            region: accountDeletionConfig.region,
            bucket: accountDeletionConfig.bucket,
          }),
          accountDeletionConfig.identityHashSecret,
          { stateReferenceFencing: fencedStateReferenceRuntime },
        ));
  const creditService = dependencies.creditService ?? new CreditService(creditRepository);
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  const generationQueue = resolveGenerationQueue();
  if (env.GENERATION_QUOTES_ENABLED && dependencies.generationQuoteService === undefined
    && (generationQueue === null || env.OPENAI_API_KEY === undefined || env.S3_BUCKET_IMAGES === undefined || env.LOCAL_IMAGE_FALLBACK_ENABLED)) {
    throw new ConfigurationError('Generation quotes require configured GPT, durable queue and image storage without local fallback');
  }
  const pushTokenRegistryService = dependencies.pushTokenRegistryService ?? resolveConfiguredPushTokenRegistryService();
  const googleLinkConfig = resolveGoogleIdentityLinkConfig(env);
  const googleIdentityLinkService = dependencies.googleIdentityLinkService ?? new GoogleIdentityLinkService({
    repository: new PostgresGoogleIdentityLinkRepository(db, env.ACCOUNT_DELETION_IDENTITY_HASH_SECRET), config: googleLinkConfig,
    gateway: googleLinkConfig === null ? {
      getGoogleProfile: async () => { throw new ConfigurationError('Google identity linking is disabled'); },
      deleteGoogleProfile: async () => { throw new ConfigurationError('Google identity linking is disabled'); },
      getNativeIdentity: async () => { throw new ConfigurationError('Google identity linking is disabled'); },
      exchangeCode: async () => { throw new ConfigurationError('Google identity linking is disabled'); },
      linkGoogleIdentity: async () => { throw new ConfigurationError('Google identity linking is disabled'); },
    } : createGoogleIdentityLinkGateway({ ...googleLinkConfig, clientSecret: env.GOOGLE_LINK_CLIENT_SECRET!,
      userPoolId: env.COGNITO_USER_POOL_ID!, region: env.AWS_REGION! }),
  });
  const generationQuoteService = dependencies.generationQuoteService ?? new GenerationQuoteService({
    database: db,
    persistenceProfile,
    enabled: env.GENERATION_QUOTES_ENABLED,
    requiredImageModel: env.OPENAI_IMAGE_SUNBURST_ENABLED ? GPT_IMAGE_25_SUNBURST : undefined,
    resolver: new PostgresGenerationQuotePlanResolver({
      persistenceProfile,
      imageModel: env.OPENAI_IMAGE_MODEL,
      sunburstEnabled: env.OPENAI_IMAGE_SUNBURST_ENABLED,
      generationEnabled: env.GENERATION_ENABLED,
      pageGenerationEnabled: env.PAGE_GENERATION_ENABLED,
      entityGenerationEnabled: env.ENTITY_GENERATION_ENABLED,
      stateGenerationEnabled: env.ENTITY_STATE_REFERENCE_GENERATION_ENABLED,
      importEnabled: env.ENTITY_IMPORT_ANALYSIS_ENABLED,
      candidateImageLoader: resolveStoredPageImageLoader(),
      uploadStorage: env.S3_BUCKET_IMAGES === undefined ? undefined : new S3EntityReferenceUploadStorage(
        createPageImageStorageClient(env.AWS_REGION), {
          bucketName: env.S3_BUCKET_IMAGES,
          cdnBaseUrl: resolveS3ImageStorageCdnBaseUrl(),
          uploadUrlTtlSeconds: ENTITY_REFERENCE_UPLOAD_PRESIGN_TTL_SECONDS,
        },
      ),
    }),
    dispatcher: generationQueue === null ? undefined : new GenerationQuoteDispatcher(db, generationQueue, {
      batchCancellationFenceEnabled: env.GENERATION_BATCHES_ENABLED,
    }),
    capacityLimits: { perUser: env.GENERATION_USER_ACTIVE_JOB_LIMIT, global: env.GENERATION_GLOBAL_ACTIVE_JOB_LIMIT },
  });
  const inlineWorkerDependencies =
    localAssetConfig !== null ? resolveWorkerDependencies({}, dependencies.attestedRuntime) : null;
  const billingCreditGrantService =
    dependencies.billingCreditGrantService ?? new BillingCreditGrantService(creditRepository);
  const compositionGalleryService =
    dependencies.compositionGalleryService ??
    new CompositionGalleryService(new PostgresCompositionGalleryRepository(db));
  const entityRepository = new PostgresEntityRepository(db, persistenceProfile);
  const entityStateReferenceRepository = new PostgresEntityStateReferenceRepository(db);
  const entityGenerationQueue =
    dependencies.entityGenerationQueue ??
    (inlineWorkerDependencies !== null
      ? new InlineEntityGenerationQueueAdapter(inlineWorkerDependencies.entityGenerationWorkerService)
      : generationQueue !== null
        ? new SqsEntityGenerationQueueAdapter(generationQueue)
        : new UnconfiguredEntityGenerationQueue());
  const billingRepository = new PostgresBillingRepository(db, db, persistenceProfile);
  if (
    (dependencies.mobileStorePurchaseService === undefined) !==
    (dependencies.googlePubSubPushVerifier === undefined)
  ) {
    throw new ConfigurationError(
      'Mobile store billing service and Pub/Sub verifier must be configured together',
    );
  }
  const configuredMobileStoreBilling =
    dependencies.mobileStorePurchaseService === undefined
      ? createMobileStoreBillingIntegration(
          env,
          db,
          process.env.NODE_ENV === 'production' || env.APP_ENV === 'production',
          persistenceProfile,
        )
      : null;
  const mobileStorePurchaseService =
    dependencies.mobileStorePurchaseService ??
    configuredMobileStoreBilling?.mobileStorePurchaseService;
  const googlePubSubPushVerifier =
    dependencies.googlePubSubPushVerifier ??
    configuredMobileStoreBilling?.googlePubSubPushVerifier;
  const organizationRepository = new PostgresOrganizationRepository(db, db);
  const organizationInvitationEmailService = resolveOrganizationInvitationEmailService(organizationRepository);
  const organizationService =
    dependencies.organizationService ??
    new OrganizationService(
      organizationRepository,
      organizationInvitationEmailService,
      new InvitationUrlBuilder(env.APP_PUBLIC_URL),
    );
  const pageRepository = new PostgresPageRepository(db, persistenceProfile);
  const generationJobRepository = new PostgresGenerationJobRepository(db, persistenceProfile);
  const episodeStoryAutofillQueue =
    dependencies.episodeStoryAutofillQueue ??
    (inlineWorkerDependencies !== null
      ? new InlineEpisodeStoryAutofillQueueAdapter(
          inlineWorkerDependencies.episodeStoryAutofillWorkerService,
        )
      : generationQueue !== null
        ? new SqsEpisodeStoryAutofillQueueAdapter(generationQueue)
        : new UnconfiguredEpisodeStoryAutofillQueue());
  const episodeStoryAutofillService =
    dependencies.episodeStoryAutofillService ??
    new EpisodeStoryAutofillService(
      generationJobRepository,
      episodeStoryAutofillQueue,
      undefined,
      undefined,
      {
        perUser: env.EPISODE_LONG_JOB_USER_ACTIVE_JOB_LIMIT,
        global: env.EPISODE_LONG_JOB_GLOBAL_ACTIVE_JOB_LIMIT,
        jobTypes: EPISODE_LONG_JOB_ACTIVE_JOB_TYPES,
      },
      env.EPISODE_STATE_AUTOFILL_V1_ENABLED
        && env.EPISODE_PAGE_PLAN_CONTINUITY_V3_ENABLED
        && env.EPISODE_PLAN_INLINE_REPAIR_ENABLED,
      env.EPISODE_STATE_AUTOFILL_DEFAULT_ENABLED
        && env.EPISODE_STATE_AUTOFILL_V1_ENABLED
        && env.EPISODE_PAGE_PLAN_CONTINUITY_V3_ENABLED
        && env.EPISODE_PLAN_INLINE_REPAIR_ENABLED,
    );
  const episodePageSkeletonQueue =
    dependencies.episodePageSkeletonQueue === null
      ? undefined
      : dependencies.episodePageSkeletonQueue ??
        (inlineWorkerDependencies !== null
          ? new InlineEpisodePageSkeletonQueueAdapter(
              inlineWorkerDependencies.episodePageSkeletonWorkerService,
            )
          : generationQueue !== null
            ? new SqsEpisodePageSkeletonQueueAdapter(generationQueue)
            : undefined);
  const episodePageSkeletonService =
    dependencies.episodePageSkeletonService === null
      ? undefined
      : dependencies.episodePageSkeletonService ??
        (episodePageSkeletonQueue === undefined
          ? undefined
          : new EpisodePageSkeletonService(
              generationJobRepository,
              episodePageSkeletonQueue,
              undefined,
              undefined,
              {
                perUser: env.EPISODE_LONG_JOB_USER_ACTIVE_JOB_LIMIT,
                global: env.EPISODE_LONG_JOB_GLOBAL_ACTIVE_JOB_LIMIT,
                jobTypes: EPISODE_LONG_JOB_ACTIVE_JOB_TYPES,
              },
            ));
  const entityGenerationExecutionRepository = new PostgresEntityGenerationExecutionRepository(db, persistenceProfile);
  const entityGenerationRecoveryService =
    dependencies.entityGenerationRecoveryService ??
    new EntityGenerationRecoveryService(
      new PostgresEntityGenerationRecoveryRepository(db),
      entityGenerationExecutionRepository,
      creditService,
      undefined,
      undefined,
      organizationService,
      generationJobRepository,
    );
  const pageGenerationExecutionRepository = new PostgresPageGenerationExecutionRepository(db, persistenceProfile);
  const pageGenerationRecoveryService =
    dependencies.pageGenerationRecoveryService ??
    new PageGenerationRecoveryService(
      new PostgresPageGenerationRecoveryRepository(db),
      pageGenerationExecutionRepository,
      creditService,
      undefined,
      undefined,
      organizationService,
      generationJobRepository,
    );
  const pageGenerationQueue =
    dependencies.pageGenerationQueue ??
    (inlineWorkerDependencies !== null
      ? new DetachedProcessPageGenerationQueueAdapter(
          new DetachedWorkerProcessLauncher('scripts/runPageWorker.ts'),
        )
      : generationQueue !== null
        ? new SqsPageGenerationQueueAdapter(generationQueue)
        : new UnconfiguredPageGenerationQueue());
  const stripeBillingClient = resolveStripeBillingClient();
  const billingService =
    dependencies.billingService ??
    resolveBillingService(billingRepository, stripeBillingClient);
  const organizationBillingService =
    dependencies.organizationBillingService ??
    resolveOrganizationBillingService(
      organizationService,
      organizationRepository,
      billingRepository,
      stripeBillingClient,
    );
  const stripeWebhookService =
    dependencies.stripeWebhookService ??
    resolveStripeWebhookService(
      billingRepository,
      billingCreditGrantService,
      organizationService,
      organizationRepository,
      stripeBillingClient,
      new BillingCreditAdjustmentService(billingRepository, creditRepository, organizationRepository),
    );
  const storyAiClient = dependencies.storyAiClient ?? resolveStoryAiClient();
  const entityService =
    dependencies.entityService ??
    new EntityService(entityRepository, new PostgresWorkRepository(db), resolveStyleReferenceCompiler());
  const imageRuntimeProvenance = resolveOpenAIImageRuntimeProvenance(
    env.OPENAI_IMAGE_MODEL,
    env.OPENAI_IMAGE_SUNBURST_ENABLED,
  );
  const entityReferenceService =
    dependencies.entityReferenceService ??
    new EntityReferenceService(
      entityRepository,
      generationJobRepository,
      creditService,
      resolveEntityImportAnalyzer(),
      resolveEntityImageStorage(),
      entityGenerationQueue,
      {
        perUser: env.GENERATION_USER_ACTIVE_JOB_LIMIT,
        global: env.GENERATION_GLOBAL_ACTIVE_JOB_LIMIT,
      },
      env.GENERATION_ENABLED && env.ENTITY_GENERATION_ENABLED,
      entityGenerationRecoveryService,
      env.GENERATION_ENABLED && env.ENTITY_IMPORT_ANALYSIS_ENABLED,
      organizationService,
      imageRuntimeProvenance,
    );
  const entityStateReferenceService =
    dependencies.entityStateReferenceService ??
    new EntityStateReferenceService({
      fencedConfirmationService: fencedStateReferenceRuntime,
      stateRepository: entityStateReferenceRepository,
      generationJobRepository,
      creditService,
      imageStorage: resolveEntityImageStorage(),
      storedImageLoader: resolveStoredPageImageLoader(),
      generationQueue: entityGenerationQueue,
      imageModel: imageRuntimeProvenance.imageModel,
      providerModelId: imageRuntimeProvenance.providerModelId,
      generationEnabled:
        env.GENERATION_ENABLED
        && env.ENTITY_GENERATION_ENABLED
        && env.ENTITY_STATE_REFERENCE_GENERATION_ENABLED,
      recoveryService: entityGenerationRecoveryService,
      capacityLimits: {
        perUser: env.GENERATION_USER_ACTIVE_JOB_LIMIT,
        global: env.GENERATION_GLOBAL_ACTIVE_JOB_LIMIT,
      },
      organizationService,
    });
  const entityReferenceUploadService =
    dependencies.entityReferenceUploadService
    ?? resolveConfiguredEntityReferenceUploadService(
      persistenceProfile,
      entityRepository,
      entityReferenceService,
      organizationService,
    );
  const episodeExportService =
    dependencies.episodeExportService ?? resolveConfiguredEpisodeExportService();
  const entityReferenceImageExportService =
    dependencies.entityReferenceImageExportService ??
    new EntityReferenceImageExportService(entityRepository, resolveStoredPageImageLoader(), generationJobRepository);
  const panelRepository = new PostgresPanelRepository(db, persistenceProfile);
  const panelFrameRepository = new PostgresPanelFrameRepository(db, persistenceProfile);
  const balloonRepository = new PostgresBalloonRepository(db);
  const balloonService =
    dependencies.balloonService ??
    new BalloonService(balloonRepository, entityRepository, panelRepository, panelFrameRepository);
  const pageAtomicGenerationService = dependencies.pageAtomicGenerationService ?? new PageAtomicGenerationService({
    database: db,
    persistenceProfile,
    // The public quote flag is intentionally irrelevant to the shipped direct endpoint.
    // A durable queue is still required before any paid job can be admitted.
    generationEnabled: env.GENERATION_ENABLED && env.PAGE_GENERATION_ENABLED && env.OPENAI_IMAGE_MODEL === 'gpt-image-2' && generationQueue !== null,
    resolver: new PostgresGenerationQuotePlanResolver({
      persistenceProfile,
      imageModel: env.OPENAI_IMAGE_MODEL,
      sunburstEnabled: env.OPENAI_IMAGE_SUNBURST_ENABLED,
      generationEnabled: env.GENERATION_ENABLED,
      pageGenerationEnabled: env.PAGE_GENERATION_ENABLED,
      stateGenerationEnabled: env.ENTITY_STATE_REFERENCE_GENERATION_ENABLED,
      importEnabled: false,
    }),
    capacityLimits: { perUser: env.GENERATION_USER_ACTIVE_JOB_LIMIT, global: env.GENERATION_GLOBAL_ACTIVE_JOB_LIMIT },
    dispatcher: generationQueue === null ? undefined : new GenerationQuoteDispatcher(db, generationQueue, {
      batchCancellationFenceEnabled: env.GENERATION_BATCHES_ENABLED,
    }),
    styleCompiler: resolveStyleReferenceCompiler(),
  });
  const pageGenerationService =
    dependencies.pageGenerationService ??
    new PageGenerationService(
      pageRepository,
      entityRepository,
      generationJobRepository,
      creditService,
      pageGenerationQueue,
      new ModeSelector(),
      pageGenerationRecoveryService,
      {
        perUser: env.GENERATION_USER_ACTIVE_JOB_LIMIT,
        global: env.GENERATION_GLOBAL_ACTIVE_JOB_LIMIT,
      },
      env.GENERATION_ENABLED && env.PAGE_GENERATION_ENABLED,
      organizationService,
      imageRuntimeProvenance,
    );
  const pageFinalizeService =
    dependencies.pageFinalizeService ??
    new PageFinalizeService(
      pageRepository,
      balloonRepository,
      resolveStoredPageImageLoader(),
      resolvePageBalloonComposer(),
      resolveFinalPageImageStorage(),
      pageImageSourceAccess,
    );
  const pageExportService =
    dependencies.pageExportService ??
    new PageExportService(pageRepository, resolveStoredPageImageLoader(), organizationService, pageImageSourceAccess);
  const pageThumbnailService = dependencies.pageThumbnailService ?? new PageThumbnailService(
    pageRepository, resolveStoredPageImageLoader(), new SharpPageThumbnailRenderer(), pageImageSourceAccess,
  );
  const pageQueryService =
    dependencies.pageQueryService ?? new PageQueryService(
      pageRepository,
      new PostgresStoryRepository(db, db, persistenceProfile),
    );
  const panelEntityAssignmentService =
    dependencies.panelEntityAssignmentService ??
    new PanelEntityAssignmentService(new PostgresPanelEntityAssignmentRepository(db, persistenceProfile));
  const storyEpisodeImprovementPlanner =
    dependencies.storyEpisodeImprovementPlanner ?? resolveStoryEpisodeImprovementPlanner();
  const pageService =
    dependencies.pageService ??
    new PageService(
      pageRepository,
      panelRepository,
      panelEntityAssignmentService,
      resolvePageAutofillCompiler(),
      resolveEpisodePagePlanCompiler(),
      resolveStyleReferenceCompiler(),
      resolveEpisodeBeatPlanCompiler(),
      resolveEpisodePlanAuditCompiler(),
      env.EPISODE_PAGE_PLAN_CONTINUITY_V3_ENABLED,
      {
        adaptivePackingEnabled: env.EPISODE_PAGE_PLAN_ADAPTIVE_PACKING_ENABLED,
        inlineRepairEnabled: env.EPISODE_PLAN_INLINE_REPAIR_ENABLED,
      },
      new PostgresEpisodePlanPersistenceRepository(db, persistenceProfile),
    );
  const jobService =
    dependencies.jobService ??
    new JobService(
      generationJobRepository,
      pageGenerationRecoveryService,
      entityGenerationRecoveryService,
      EPISODE_LONG_JOB_STALE_AFTER_MS,
      () => Date.now(),
      env.EPISODE_STORY_AUTOFILL_CANCELLATION_ENABLED,
      env.GENERATION_JOB_CANCELLATION_ENABLED,
      new PostgresQuotedImportExecutionRepository(db,persistenceProfile),
    );
  const storyCollaborationService =
    dependencies.storyCollaborationService ??
    new StoryCollaborationService(
      new PostgresStoryRepository(db, db, persistenceProfile),
      storyAiClient,
      storyEpisodeImprovementPlanner,
    );
  const characterAutofillService = dependencies.characterAutofillService
    ?? (hasPreVariantEntitySchema(persistenceProfile)
      ? undefined
      : new CharacterAutofillService(
          new PostgresStoryRepository(db, db, persistenceProfile),
          storyAiClient,
          new PostgresCharacterAutofillRepository(db, persistenceProfile),
        ));
  const pageSkeletonService =
    dependencies.pageSkeletonService ??
    new PageSkeletonService(new PostgresStoryRepository(db, db, persistenceProfile), storyAiClient);
  const storyService =
    dependencies.storyService ?? new StoryService(
      new PostgresStoryRepository(db, db, persistenceProfile),
      entityRepository,
    );
  const workBootstrapService = dependencies.workBootstrapService
    ?? new WorkBootstrapService(new PostgresWorkBootstrapRepository(db));
  const panelService =
    dependencies.panelService ??
    new PanelService(
      panelRepository,
      entityRepository,
      panelFrameRepository,
      new PostgresCompositionGalleryRepository(db),
    );
  const panelFrameService =
    dependencies.panelFrameService ?? new PanelFrameService(panelFrameRepository);
  const pageLayoutService =
    dependencies.pageLayoutService ??
    new PageLayoutService(new PostgresPageLayoutRepository(db, persistenceProfile));
  const pagePanelStructureService =
    dependencies.pagePanelStructureService ??
    new PagePanelStructureService(new PostgresPagePanelStructureRepository(db));
  const sceneService =
    dependencies.sceneService ?? new SceneService(new PostgresSceneRepository(db, persistenceProfile), entityRepository);
  const userProvisioningService =
    dependencies.userProvisioningService ??
    new TransactionalUserProvisioningService(
      db,
      env.ACCOUNT_DELETION_IDENTITY_HASH_SECRET,
      persistenceProfile,
      dependencies.attestedRuntime?.capabilities.googleIdentityRecovery === true,
    );
  const rateLimitStore = dependencies.rateLimitStore ?? resolveRateLimitStore();

  return {
    aiContentReportService,
    organizationSafetyReportService,
    workDeletionAccessGuard: dependencies.workDeletionAccessGuard ?? (process.env.NODE_ENV === 'test' && dependencies.attestedRuntime === undefined
      ? (async (_c, next) => { await next(); }) as MiddlewareHandler<AppEnv>
      : createWorkDeletionAccessGuard(db, persistenceProfile)),
    workDeletionService: dependencies.workDeletionService ?? createWorkDeletionRuntime(env,db,fencedStateReferenceRuntime,persistenceProfile,agentImageStorageSchemaAvailable).service,
    accountDeletionService,
    balloonService,
    billingCreditGrantService,
    billingService,
    compositionGalleryService,
    creditService,
    entityService,
    entityReferenceService,
    entityReferenceUploadService,
    episodeExportService,
    entityReferenceImageExportService,
    entityStateReferenceService,
    entityGenerationQueue,
    episodePageSkeletonQueue,
    episodePageSkeletonService,
    episodeStoryAutofillQueue,
    episodeStoryAutofillService,
    entityGenerationRecoveryService,
    jobService,
    mobileStorePurchaseService,
    googlePubSubPushVerifier,
    organizationService,
    organizationBillingService,
    pageExportService,
    pageThumbnailService,
    pageFinalizeService,
    pageService,
    pageQueryService,
    pageSkeletonService,
    pageGenerationQueue,
    pageGenerationRecoveryService,
    pageGenerationService,
    pageAtomicGenerationService,
    pageLayoutService,
    pagePanelStructureService,
    generationQuoteService,
    generationBatchService,
    agentService,
    orihimeService,
    googleIdentityLinkService,
    pushTokenRegistryService,
    panelService,
    panelEntityAssignmentService,
    panelFrameService,
    sceneService,
    storyAiClient,
    storyEpisodeImprovementPlanner,
    storyCollaborationService,
    characterAutofillService,
    stripeWebhookService,
    storyService,
    workBootstrapService,
    userProvisioningService,
    rateLimitStore,
  };
}

function resolveRateLimitStore(): RateLimitStore {
  if (process.env.NODE_ENV === 'test') {
    return new InMemoryRateLimitStore();
  }

  return new PostgresRateLimitStore(db);
}

function resolveOrganizationInvitationEmailService(
  organizationRepository: PostgresOrganizationRepository,
): OrganizationInvitationEmailServicePort {
  return new OrganizationInvitationEmailService(
    organizationRepository,
    resolveEmailDeliveryService(),
    env.INVITATION_EMAIL_ENABLED,
  );
}

function resolveEmailDeliveryService(): EmailDeliveryPort {
  if (env.EMAIL_PROVIDER === 'ses') {
    if (env.SES_FROM_EMAIL === undefined || env.AWS_REGION === undefined) {
      if (env.APP_ENV === 'production' || process.env.NODE_ENV === 'production' || env.INVITATION_EMAIL_ENABLED) {
        throw new ConfigurationError(
          'EMAIL_PROVIDER=ses requires SES_FROM_EMAIL and AWS_REGION when invitation email delivery is enabled',
        );
      }
      console.warn(
        '[email] EMAIL_PROVIDER=ses but SES_FROM_EMAIL or AWS_REGION is not configured; invitation email delivery is disabled',
      );
      return new DisabledEmailDeliveryService();
    }
    return new SesEmailDeliveryService({
      region: env.AWS_REGION,
      fromEmail: env.SES_FROM_EMAIL,
      configurationSet: env.SES_CONFIGURATION_SET,
    });
  }

  if (env.INVITATION_EMAIL_ENABLED && (env.APP_ENV === 'production' || process.env.NODE_ENV === 'production')) {
    throw new ConfigurationError('INVITATION_EMAIL_ENABLED=true requires EMAIL_PROVIDER=ses in production');
  }

  return new DisabledEmailDeliveryService();
}

function resolveFinalPageImageStorage(): FinalPageImageStoragePort {
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  if (localAssetConfig !== null) {
    return new LocalFileFinalPageImageStorage(localAssetConfig);
  }

  if (env.S3_BUCKET_IMAGES === undefined) {
    return {
      async finalizePageImage(): Promise<never> {
        throw new ConfigurationError('Final page image storage is not configured');
      },
      async storeFinalPageImage(): Promise<never> {
        throw new ConfigurationError('Final page image storage is not configured');
      },
    };
  }

  return new S3FinalPageImageStorage(createPageImageStorageClient(env.AWS_REGION), {
    bucketName: env.S3_BUCKET_IMAGES,
    cdnBaseUrl: resolveS3ImageStorageCdnBaseUrl(),
  });
}

function resolveStripeBillingClient(): StripeBillingClientPort {
  if (env.STRIPE_SECRET_KEY === undefined || env.STRIPE_WEBHOOK_SECRET === undefined) {
    return new StripeBillingClientStub();
  }

  return new StripeBillingClient(env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET);
}

function resolveStoredPageImageLoader(): StoredImageLoaderPort {
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  if (localAssetConfig !== null) {
    return new LocalFileStoredImageLoader(localAssetConfig);
  }

  if (env.S3_BUCKET_IMAGES === undefined) {
    return new StoredPageImageLoaderStub();
  }

  return new S3StoredImageLoader(createPageImageStorageClient(env.AWS_REGION), env.S3_BUCKET_IMAGES);
}

function resolvePageBalloonComposer(): PageBalloonComposerPort {
  return new SharpPageBalloonComposer();
}

function resolveGenerationQueue(): SqsGenerationQueue | null {
  if (env.SQS_QUEUE_URL_GENERATION === undefined) {
    return null;
  }

  return new SqsGenerationQueue(
    createGenerationQueueClient(env.AWS_REGION),
    env.SQS_QUEUE_URL_GENERATION,
    resolveGenerationWorkerWarmService(),
  );
}

function resolveEntityImageStorage(): EntityImageStoragePort {
  const localAssetConfig = resolveConfiguredLocalAssetConfig();
  if (localAssetConfig !== null) {
    return new LocalFileEntityImageStorage(localAssetConfig);
  }

  if (env.S3_BUCKET_IMAGES === undefined) {
    return new EntityImageStorageStub();
  }

  return new S3EntityImageStorage(createPageImageStorageClient(env.AWS_REGION), {
    bucketName: env.S3_BUCKET_IMAGES,
    cdnBaseUrl: resolveS3ImageStorageCdnBaseUrl(),
  }, createStateReferenceCopyClient(env.AWS_REGION));
}

function resolveConfiguredEntityReferenceUploadService(
  persistenceProfile: import('./repositories/RepositorySchemaProfile.js').RepositorySchemaProfile,
  entityRepository: PostgresEntityRepository,
  entityReferenceService: EntityReferenceServicePort,
  organizationService: OrganizationServicePort,
): EntityReferenceUploadServicePort | undefined {
  if (!env.ENTITY_REFERENCE_DIRECT_UPLOAD_ENABLED) {
    return undefined;
  }
  if (env.S3_BUCKET_IMAGES === undefined) {
    throw new ConfigurationError(
      'ENTITY_REFERENCE_DIRECT_UPLOAD_ENABLED=true requires S3_BUCKET_IMAGES',
    );
  }

  return new EntityReferenceUploadService({
    persistenceProfile,
    uploadTokenRepository: new PostgresEntityReferenceUploadTokenRepository(db, persistenceProfile),
    uploadStorage: new S3EntityReferenceUploadStorage(
      createPageImageStorageClient(env.AWS_REGION),
      {
        bucketName: env.S3_BUCKET_IMAGES,
        cdnBaseUrl: resolveS3ImageStorageCdnBaseUrl(),
        uploadUrlTtlSeconds: ENTITY_REFERENCE_UPLOAD_PRESIGN_TTL_SECONDS,
      },
    ),
    entityReferenceRepository: entityRepository,
    entityReferenceService,
    organizationService,
  });
}

function resolveConfiguredEpisodeExportService():
  | EpisodeExportServicePort
  | undefined {
  const queue = resolveEpisodeExportQueueConfig(env);
  if (queue === null) return undefined;
  if (
    env.S3_BUCKET_IMAGES === undefined
  ) {
    throw new ConfigurationError(
      'EPISODE_EXPORT_ENABLED=true requires queue and artifact storage',
    );
  }

  const repository = new PostgresEpisodeExportJobRepository(db, db);
  const dispatcher = new EpisodeExportDispatchService(
    repository,
    new SqsEpisodeExportQueue(
      createEpisodeExportQueueClient(env.AWS_REGION),
      queue.queueUrl,
      queue.shared ? 'deployed' : 'v1',
      queue.shared ? resolveGenerationWorkerWarmService() : null,
    ),
  );
  return new EpisodeExportService(
    repository,
    dispatcher,
    new S3EpisodeExportDownloadSigner(
      createPageImageStorageClient(env.AWS_REGION),
      { bucketName: env.S3_BUCKET_IMAGES },
    ),
  );
}

function resolveS3ImageStorageCdnBaseUrl(): string | undefined {
  return env.IMAGE_DELIVERY_MODE === 'cloudfront_signed' ? env.IMAGES_CDN_BASE_URL : undefined;
}

function resolveEntityImportAnalyzer(): EntityImportAnalyzerPort {
  const client = buildOpenAIClient();
  if (client === null) {
    return new EntityImportAnalyzerStub();
  }

  return new OpenAIEntityImportAnalyzer(client);
}

function resolvePageAutofillCompiler(): PageAutofillCompilerPort {
  const client = buildOpenAIClient();
  if (client === null) {
    return {
      async compileSuggestions(): Promise<never> {
        throw new ConfigurationError('OpenAI page autofill compiler is not configured');
      },
    };
  }

  return new OpenAIPageAutofillCompiler(client);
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

function resolveStyleReferenceCompiler(): StyleReferenceCompilerPort | undefined {
  if (!env.ENTERPRISE_STYLE_REFERENCES_ENABLED) {
    return undefined;
  }

  const client = buildOpenAIClient();
  if (client === null) {
    return undefined;
  }

  return new OpenAIStyleReferenceCompiler(client);
}

function resolveConfiguredLocalAssetConfig(): LocalAssetConfig | null {
  return resolveLocalAssetConfig(env.LOCAL_FILE_STORAGE_DIR, env.LOCAL_ASSET_BASE_URL, env.PORT);
}

function parseAdminEmails(value: string): string[] {
  return value
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
}

function buildOpenAIClient(): OpenAIClient | null {
  if (env.OPENAI_API_KEY === undefined) {
    return null;
  }

  return new OpenAIClient({
    apiKey: env.OPENAI_API_KEY,
    baseUrl: env.OPENAI_BASE_URL,
    timeoutMs: env.OPENAI_TIMEOUT_MS,
  });
}

function resolveStoryAiClient(): StoryAiClientPort {
  const client = buildOpenAIClient();
  if (client === null) {
    return new StoryAiClientStub();
  }

  return new OpenAIStoryAiClient(client);
}

function resolveStoryEpisodeImprovementPlanner(): StoryEpisodeImprovementPlannerPort | undefined {
  const client = buildOpenAIClient();
  if (client === null) {
    return undefined;
  }

  return new OpenAIStoryEpisodeImprovementPlanner(client);
}

class StripeBillingClientStub {
  public async createCustomer(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }

  public async createCheckoutSession(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }

  public async createCustomerPortalSession(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }

  public async createSubscriptionUpdatePortalSession(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }

  public async constructWebhookEvent(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }

  public async retrieveSubscription(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }
}

function resolveBillingService(
  billingRepository: PostgresBillingRepository,
  stripeBillingClient: StripeBillingClientPort,
): BillingServicePort {
  if (!hasStripeBillingConfig()) {
    return new BillingServiceStub();
  }

  return new BillingService(
    billingRepository,
    stripeBillingClient,
    assertBillingConfig({
      successUrl: env.STRIPE_CHECKOUT_SUCCESS_URL ?? '',
      cancelUrl: env.STRIPE_CHECKOUT_CANCEL_URL ?? '',
      portalReturnUrl: env.STRIPE_PORTAL_RETURN_URL ?? '',
      subscriptionPriceIds: {
        standard: env.STRIPE_PRICE_STANDARD_MONTHLY ?? '',
        premium: env.STRIPE_PRICE_PREMIUM_MONTHLY ?? '',
        enterprise_a: resolveEnterpriseStripePriceId('enterprise_a'),
        enterprise_b: resolveEnterpriseStripePriceId('enterprise_b'),
        enterprise_c: resolveEnterpriseStripePriceId('enterprise_c'),
      },
      creditPackagePriceIds: {
        credits_200: env.STRIPE_PRICE_CREDITS_200 ?? '',
        credits_1000: env.STRIPE_PRICE_CREDITS_1000 ?? '',
        credits_3000: env.STRIPE_PRICE_CREDITS_3000 ?? '',
      },
    }),
  );
}

function resolveOrganizationBillingService(
  organizationService: OrganizationServicePort,
  organizationRepository: PostgresOrganizationRepository,
  billingRepository: PostgresBillingRepository,
  stripeBillingClient: StripeBillingClientPort,
): OrganizationBillingServicePort {
  if (!hasStripeBillingConfig()) {
    return new OrganizationBillingServiceStub();
  }

  return new OrganizationBillingService(
    organizationService,
    organizationRepository,
    billingRepository,
    stripeBillingClient,
    assertOrganizationBillingConfig({
      successUrl: env.STRIPE_CHECKOUT_SUCCESS_URL ?? '',
      cancelUrl: env.STRIPE_CHECKOUT_CANCEL_URL ?? '',
      portalReturnUrl: env.STRIPE_PORTAL_RETURN_URL ?? '',
      subscriptionPriceIds: {
        enterprise_a: resolveEnterpriseStripePriceId('enterprise_a'),
        enterprise_b: resolveEnterpriseStripePriceId('enterprise_b'),
        enterprise_c: resolveEnterpriseStripePriceId('enterprise_c'),
      },
      creditPackagePriceIds: {
        credits_200: env.STRIPE_PRICE_CREDITS_200 ?? '',
        credits_1000: env.STRIPE_PRICE_CREDITS_1000 ?? '',
        credits_3000: env.STRIPE_PRICE_CREDITS_3000 ?? '',
      },
    }),
  );
}

function resolveEnterpriseStripePriceId(planCode: EnterprisePlanCode): string | undefined {
  if (planCode === 'enterprise_a') {
    return env.STRIPE_PRICE_ENTERPRISE_A_MONTHLY ?? env.STRIPE_ENTERPRISE_A_PRICE_ID;
  }
  if (planCode === 'enterprise_b') {
    return env.STRIPE_PRICE_ENTERPRISE_B_MONTHLY ?? env.STRIPE_ENTERPRISE_B_PRICE_ID;
  }
  return env.STRIPE_PRICE_ENTERPRISE_C_MONTHLY ?? env.STRIPE_ENTERPRISE_C_PRICE_ID;
}

function resolveStripeWebhookService(
  billingRepository: PostgresBillingRepository,
  billingCreditGrantService: BillingCreditGrantServicePort,
  organizationService: OrganizationServicePort,
  organizationRepository: PostgresOrganizationRepository,
  stripeBillingClient: StripeBillingClientPort,
  billingCreditAdjustmentService: BillingCreditAdjustmentService,
): StripeWebhookServicePort {
  if (!hasStripeBillingConfig()) {
    return new StripeWebhookServiceStub();
  }

  return new StripeWebhookService(
    billingRepository,
    billingCreditGrantService,
    organizationService,
    organizationRepository,
    stripeBillingClient,
    {
      subscriptionPlanByPriceId: buildSubscriptionPlanByPriceId(),
    },
    billingCreditAdjustmentService,
  );
}

function buildSubscriptionPlanByPriceId(): Record<string, PaidPlanCode> {
  return Object.fromEntries(
    [
      [env.STRIPE_PRICE_STANDARD_MONTHLY, 'standard'],
      [env.STRIPE_PRICE_PREMIUM_MONTHLY, 'premium'],
      [env.STRIPE_PRICE_ENTERPRISE_A_MONTHLY, 'enterprise_a'],
      [env.STRIPE_PRICE_ENTERPRISE_B_MONTHLY, 'enterprise_b'],
      [env.STRIPE_PRICE_ENTERPRISE_C_MONTHLY, 'enterprise_c'],
    ].filter((entry): entry is [string, PaidPlanCode] => typeof entry[0] === 'string' && entry[0].trim().length > 0),
  );
}

function hasStripeBillingConfig(): boolean {
  return (
    env.STRIPE_SECRET_KEY !== undefined &&
    env.STRIPE_WEBHOOK_SECRET !== undefined &&
    env.STRIPE_PRICE_STANDARD_MONTHLY !== undefined &&
    env.STRIPE_PRICE_PREMIUM_MONTHLY !== undefined &&
    env.STRIPE_PRICE_CREDITS_200 !== undefined &&
    env.STRIPE_PRICE_CREDITS_1000 !== undefined &&
    env.STRIPE_PRICE_CREDITS_3000 !== undefined &&
    env.STRIPE_CHECKOUT_SUCCESS_URL !== undefined &&
    env.STRIPE_CHECKOUT_CANCEL_URL !== undefined &&
    env.STRIPE_PORTAL_RETURN_URL !== undefined
  );
}

class BillingServiceStub {
  public async createSubscriptionCheckoutSession(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }

  public async createCreditCheckoutSession(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }

  public async createCustomerPortalSession(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }

  public async getPersonalSubscriptionSummary(): Promise<null> {
    return null;
  }

  public getSubscriptionPlanCatalog(): SubscriptionPlanCatalogEntry[] {
    return [];
  }
}

class OrganizationBillingServiceStub {
  public async createSubscriptionCheckoutSession(): Promise<never> {
    throw new ConfigurationError('Stripe organization billing is not configured');
  }

  public async createCreditCheckoutSession(): Promise<never> {
    throw new ConfigurationError('Stripe organization billing is not configured');
  }

  public async createCustomerPortalSession(): Promise<never> {
    throw new ConfigurationError('Stripe organization billing is not configured');
  }

  public async getOrganizationSubscriptionSummary(): Promise<never> {
    throw new ConfigurationError('Stripe organization billing is not configured');
  }

  public async listOrganizationInvoices(): Promise<never> {
    throw new ConfigurationError('Stripe organization billing is not configured');
  }

  public getEnterprisePlanCatalog(): SubscriptionPlanCatalogEntry[] {
    return [];
  }
}

class StripeWebhookServiceStub {
  public async handleWebhook(): Promise<never> {
    throw new ConfigurationError('Stripe billing is not configured');
  }
}

class StoryAiClientStub {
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

class EntityImageStorageStub {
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

class EntityImportAnalyzerStub {
  public async analyze(): Promise<never> {
    throw new ConfigurationError('Entity import analyzer is not configured');
  }
}

class StoredPageImageLoaderStub {
  public async loadByS3Key(): Promise<never> {
    throw new ConfigurationError('Stored page image loader is not configured');
  }
}

function resolveConfiguredPushTokenRegistryService(): PushTokenRegistryServicePort | undefined {
  if (!env.PUSH_NOTIFICATIONS_ENABLED) return undefined;
  if (!env.PUSH_TOKEN_ENCRYPTION_KEY_BASE64 || !env.PUSH_TOKEN_HASH_KEY_BASE64 || !env.PUSH_TOKEN_ENCRYPTION_KEY_ID)
    throw new ConfigurationError('Push notifications require the existing encryption key, hash key, and key ID');
  return new PushTokenRegistryService(new PostgresPushTokenRepository(db), new AesGcmPushTokenCipher({
    encryptionKeyBase64: env.PUSH_TOKEN_ENCRYPTION_KEY_BASE64,
    hashKeyBase64: env.PUSH_TOKEN_HASH_KEY_BASE64, keyId: env.PUSH_TOKEN_ENCRYPTION_KEY_ID,
  }), (env.WORK_CHAT_AGENT_ENABLED || env.WORK_CHAT_AGENT_DRAIN_ENABLED) ? new PostgresAgentNotificationRepository(db) : undefined);
}
