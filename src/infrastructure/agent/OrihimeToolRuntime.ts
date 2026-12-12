import { createFencedStateReferenceRuntime, type FencedStateReferenceRuntime } from '../state/FencedStateReferenceRuntime.js';
import { PostgresCreditRepository } from '../../repositories/CreditRepository.js';
import { PostgresPageGenerationExecutionRepository } from '../../repositories/PageGenerationExecutionRepository.js';
import { PostgresPageGenerationRecoveryRepository } from '../../repositories/PageGenerationRecoveryRepository.js';
import { PostgresEntityGenerationExecutionRepository } from '../../repositories/EntityGenerationExecutionRepository.js';
import { PostgresEntityGenerationRecoveryRepository } from '../../repositories/EntityGenerationRecoveryRepository.js';
import { CreditService } from '../../services/credit/CreditService.js';
import { PageGenerationRecoveryService } from '../../services/page/PageGenerationRecoveryService.js';
import { EntityGenerationRecoveryService } from '../../services/entity/EntityGenerationRecoveryService.js';
import { ConfigurationError, ConflictError, NotFoundError, ValidationError } from '../../domain/errors/index.js';
import { EPISODE_LONG_JOB_ACTIVE_JOB_TYPES, EPISODE_LONG_JOB_STALE_AFTER_MS } from '../../domain/constants/generation.js';
import type { GenerationJob } from '../../domain/types/job.js';
import type { Env } from '../../lib/env.js';
import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import { resolveEpisodeExportQueueConfig } from '../../lib/episodeExportRuntime.js';
import type { RepositorySchemaProfile } from '../../repositories/RepositorySchemaProfile.js';
import type { AgentRepositoryPort } from '../../services/agent/AgentRepository.js';
import { PostgresAgentWorkRepository, snapshotRevision, type AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import { PostgresStoryRepository } from '../../repositories/StoryRepository.js';
import { PostgresWorkRepository } from '../../repositories/WorkRepository.js';
import { PostgresCharacterAutofillRepository } from '../../repositories/CharacterAutofillRepository.js';
import { PostgresPageRepository } from '../../repositories/PageRepository.js';
import { PostgresPanelRepository } from '../../repositories/PanelRepository.js';
import { PostgresPanelEntityAssignmentRepository } from '../../repositories/PanelEntityAssignmentRepository.js';
import { PostgresEpisodePlanPersistenceRepository } from '../../repositories/EpisodePlanPersistenceRepository.js';
import { PostgresGenerationJobRepository } from '../../repositories/GenerationJobRepository.js';
import { PostgresEntityRepository } from '../../repositories/EntityRepository.js';
import { PostgresEntityStateReferenceRepository } from '../../repositories/EntityStateReferenceRepository.js';
import { PostgresOrganizationRepository } from '../../repositories/OrganizationRepository.js';
import { PostgresEpisodeExportJobRepository } from '../../repositories/EpisodeExportJobRepository.js';
import { PostgresGenerationWorkerWarmRepository } from '../../repositories/GenerationWorkerWarmRepository.js';
import { PostgresQuotedImportExecutionRepository } from '../../repositories/QuotedImportExecutionRepository.js';
import { PostgresEntityReferenceUploadTokenRepository } from '../../repositories/EntityReferenceUploadTokenRepository.js';
import { PostgresGenerationQuotePlanResolver } from '../../repositories/GenerationQuotePlanResolver.js';
import { PostgresAgentContextRepository } from '../../repositories/AgentContextRepository.js';
import { CharacterAutofillService } from '../../services/story/CharacterAutofillService.js';
import { EpisodePageSkeletonService } from '../../services/story/EpisodePageSkeletonService.js';
import { EpisodeStoryAutofillService } from '../../services/story/EpisodeStoryAutofillService.js';
import { PageService } from '../../services/page/PageService.js';
import { PanelEntityAssignmentService } from '../../services/page/PanelEntityAssignmentService.js';
import { PageExportService } from '../../services/page/PageExportService.js';
import { PostgresPageImageSourceAccess } from '../../services/storage/PageImageSourceAccess.js';
import { PostgresAgentPageImageSourceRepository } from '../../repositories/AgentPageImageSourceRepository.js';
import { SharpPageBalloonComposer, type PageBalloonComposerPort } from '../../services/page/PageBalloonComposer.js';
import { EntityReferenceImageExportService } from '../../services/entity/EntityReferenceImageExportService.js';
import { EntityReferenceService } from '../../services/entity/EntityReferenceService.js';
import { EntityService } from '../../services/entity/EntityService.js';
import { isCharacterAppearanceChoice } from '../../services/entity/CharacterAppearanceReview.js';
import { EntityStateReferenceService } from '../../services/entity/EntityStateReferenceService.js';
import { StoryCollaborationService } from '../../services/story/StoryCollaborationService.js';
import { EpisodeExportService } from '../../services/export/EpisodeExportService.js';
import { EpisodeExportDispatchService } from '../../services/export/EpisodeExportDispatchService.js';
import { JobService } from '../../services/job/JobService.js';
import { toJobPresentation } from '../../services/job/JobPresentation.js';
import { OrganizationService } from '../../services/organization/OrganizationService.js';
import { GenerationWorkerWarmService } from '../../services/generation/GenerationWorkerWarmService.js';
import { GenerationQuoteService } from '../../services/generation/GenerationQuoteService.js';
import { GenerationQuoteDispatcher } from '../../services/generation/GenerationQuoteDispatcher.js';
import { AgentCreativeToolService, AgentQueuedCreativeJobAdmissionService, type AgentCreativeRevisionPort, type AgentWorkActionHandlerPort } from '../../services/agent/AgentCreativeToolService.js';
import { AgentExportJobToolService, type AgentAssistantAttachmentPort, type AgentExportJobToolDependencies } from '../../services/agent/AgentExportJobToolService.js';
import { AgentMutationService } from '../../services/agent/AgentMutationService.js';
import { readCommandSnapshot, type AgentProposalPricingPort } from '../../services/agent/AgentProposalService.js';
import type { AgentArtifactService } from '../../services/agent/AgentArtifactService.js';
import type { AgentCreativeJobRedispatchPort } from '../../services/agent/AgentRunWorkerService.js';
import { SqsGenerationQueue, createGenerationQueueClient } from '../aws/SqsGenerationQueue.js';
import { SqsEpisodeExportQueue, createEpisodeExportQueueClient } from '../aws/SqsEpisodeExportQueue.js';
import { S3EpisodeExportDownloadSigner } from '../aws/S3EpisodeExportDownloadSigner.js';
import { S3FinalPageImageStorage, type FinalPageImageStoragePort } from '../aws/S3FinalPageImageStorage.js';
import { createPageImageStorageClient } from '../aws/S3PageImageStorage.js';
import { S3EntityImageStorage } from '../aws/S3EntityImageStorage.js';
import type { EntityImageStoragePort } from '../aws/S3EntityImageStorage.js';
import type { StoredImageLoaderPort } from '../aws/S3StoredImageLoader.js';
import { AwsGenerationWorkerFloor, createWorkerScalingClient } from '../aws/AwsGenerationWorkerFloor.js';
import type { OpenAIClient } from '../openai/OpenAIClient.js';
import { OpenAIStoryAiClient } from '../openai/OpenAIStoryAiClient.js';
import { OpenAIEntityImportAnalyzer } from '../openai/OpenAIEntityImportAnalyzer.js';
import { OpenAIPageAutofillCompiler } from '../openai/OpenAIPageAutofillCompiler.js';
import { OpenAIPageEpisodePlanCompiler } from '../openai/OpenAIPageEpisodePlanCompiler.js';
import { OpenAIEpisodeBeatPlanCompiler } from '../openai/OpenAIEpisodeBeatPlanCompiler.js';
import { OpenAIEpisodePlanAuditCompiler } from '../openai/OpenAIEpisodePlanAuditCompiler.js';
import { OpenAIStyleReferenceCompiler } from '../openai/OpenAIStyleReferenceCompiler.js';
import { resolveEpisodeOpenAIModelProfile } from '../openai/EpisodeOpenAIModelProfile.js';
import { createAgentCrudToolService } from './AgentCreativeRuntime.js';
import { createAgentWorkManagementToolService } from './AgentWorkManagementRuntime.js';
import { createAgentReferenceStoryActions } from './AgentReferenceStoryRuntime.js';
import { AgentReferenceImportService } from '../../services/agent/AgentReferenceImportService.js';
import { AgentEpisodeExportAdmissionService } from '../../services/agent/AgentEpisodeExportAdmissionService.js';
import { resolveOpenAIImageRuntimeProvenance } from '../../domain/constants/openAIImageModel.js';
import { ENTITY_REFERENCE_UPLOAD_PRESIGN_TTL_SECONDS } from '../../domain/constants/entityReferenceUpload.js';
import { S3EntityReferenceUploadStorage } from '../aws/S3EntityReferenceUploadStorage.js';
import type { EntityReferenceUploadStoragePort } from '../../services/entity/EntityReferenceUploadStorage.js';
import { bindTransaction } from '../../repositories/TransactionBoundDatabase.js';
import { validateOrihimeStorySetup } from '../../services/agent/OrihimeStorySetup.js';

export interface OrihimeAdditionalAction { handler: AgentWorkActionHandlerPort; pricing?: AgentProposalPricingPort }

export interface OrihimeToolRuntimeDependencies {
  environment: Env;
  database: DatabaseClient & TransactionRunner;
  profile: RepositorySchemaProfile;
  client: OpenAIClient;
  repository: AgentRepositoryPort;
  artifacts: Pick<AgentArtifactService, 'get' | 'upload' | 'saveTrustedImage' | 'prepareUploadedReference' | 'commitUploadedReference'>;
  imageLoader: StoredImageLoaderPort;
  entityImageStorage?: EntityImageStoragePort;
  messages: AgentAssistantAttachmentPort;
  stateReferences?: FencedStateReferenceRuntime;
  generationQueue?: Pick<SqsGenerationQueue, 'enqueueJob'>;
  finalPageImageStorage?: FinalPageImageStoragePort;
  pageBalloonComposer?: PageBalloonComposerPort;
  additionalActions?: readonly OrihimeAdditionalAction[];
  additionalActionFactory?: (revisions: AgentCreativeRevisionPort) => readonly OrihimeAdditionalAction[];
  referenceUploadStorage?:EntityReferenceUploadStoragePort;
}
export interface OrihimeToolRuntime {
  actions: AgentCreativeToolService;
  creativeDispatcher: AgentCreativeJobRedispatchPort;
  pricing: AgentProposalPricingPort;
}

/** Same production compilers and services as ordinary editor autofill. Every
 * database, environment, queue and warm dependency comes from this invocation;
 * worker composition never falls back to the API process's global singleton. */
export function createOrihimeToolRuntime(dependencies: OrihimeToolRuntimeDependencies): OrihimeToolRuntime {
  const { environment, database, profile, client, repository } = dependencies;
  const exportConfig = resolveEpisodeExportQueueConfig(environment);
  const warm = createWarm(dependencies, exportConfig?.shared === true);
  const queue = dependencies.generationQueue ?? createQueue(environment, warm);
  const jobs = new PostgresGenerationJobRepository(database, profile);
  const story = new PostgresStoryRepository(database, database, profile);
  const entities = new PostgresEntityRepository(database, profile);
  const pages = new PostgresPageRepository(database, profile);
  const organizations = new OrganizationService(new PostgresOrganizationRepository(database, database));
  const style = environment.ENTERPRISE_STYLE_REFERENCES_ENABLED ? new OpenAIStyleReferenceCompiler(client) : undefined;
  const mutation = new AgentMutationService(style, profile);
  const revisions: AgentCreativeRevisionPort = {
    read: async (scope, command, transactionClient) => snapshotRevision(await readCommandSnapshot(
      transactionClient ?? database, scope, command, mutation, transactionClient !== undefined,
    )),
    readEpisodeVersion: async (scope, episodeId) => {
      await new PostgresAgentWorkRepository(database).snapshot(scope, 'episode', episodeId);
      const episode = await story.findEpisodeByIdAndUserId(episodeId, scope.actorUserId, scope.organizationId);
      if (episode === null) throw new NotFoundError('Episode not found');
      return episode.version;
    },
  };
  const textProfile = resolveEpisodeOpenAIModelProfile(environment.OPENAI_EPISODE_TEXT_PROFILE);
  const page = new PageService(pages, new PostgresPanelRepository(database, profile),
    new PanelEntityAssignmentService(new PostgresPanelEntityAssignmentRepository(database, profile)),
    new OpenAIPageAutofillCompiler(client),
    new OpenAIPageEpisodePlanCompiler(client, textProfile.detail.model, textProfile.detail.reasoningEffort),
    style, new OpenAIEpisodeBeatPlanCompiler(client, textProfile.beat.model, textProfile.beat.reasoningEffort),
    new OpenAIEpisodePlanAuditCompiler(client, textProfile.audit.model, textProfile.audit.reasoningEffort),
    environment.EPISODE_PAGE_PLAN_CONTINUITY_V3_ENABLED,
    { adaptivePackingEnabled: environment.EPISODE_PAGE_PLAN_ADAPTIVE_PACKING_ENABLED, inlineRepairEnabled: environment.EPISODE_PLAN_INLINE_REPAIR_ENABLED },
    new PostgresEpisodePlanPersistenceRepository(database, profile));
  const capacity = { perUser: environment.EPISODE_LONG_JOB_USER_ACTIVE_JOB_LIMIT,
    global: environment.EPISODE_LONG_JOB_GLOBAL_ACTIVE_JOB_LIMIT, jobTypes: EPISODE_LONG_JOB_ACTIVE_JOB_TYPES };
  const stateAutofillEnabled = environment.EPISODE_STATE_AUTOFILL_V1_ENABLED
    && environment.EPISODE_PAGE_PLAN_CONTINUITY_V3_ENABLED && environment.EPISODE_PLAN_INLINE_REPAIR_ENABLED;
  const storyAutofill = new EpisodeStoryAutofillService(jobs,
    { enqueue: ({jobId}) => queue.enqueueJob({jobId,jobType:'episode_story_autofill'}) }, undefined, undefined, capacity,
    stateAutofillEnabled, environment.EPISODE_STATE_AUTOFILL_DEFAULT_ENABLED && stateAutofillEnabled);
  const pageSkeleton = new EpisodePageSkeletonService(jobs,
    { enqueue: ({jobId}) => queue.enqueueJob({jobId,jobType:'episode_page_skeleton'}) }, undefined, undefined, capacity);
  const characterAutofill = new CharacterAutofillService(story, new OpenAIStoryAiClient(client), new PostgresCharacterAutofillRepository(database, profile));
  const admission = new AgentQueuedCreativeJobAdmissionService(repository);
  const credits = new CreditService(new PostgresCreditRepository(database, database));
  const pageRecovery = new PageGenerationRecoveryService(new PostgresPageGenerationRecoveryRepository(database),
    new PostgresPageGenerationExecutionRepository(database, profile), credits, undefined, undefined, organizations, jobs);
  const entityRecovery = new EntityGenerationRecoveryService(new PostgresEntityGenerationRecoveryRepository(database),
    new PostgresEntityGenerationExecutionRepository(database, profile), credits, undefined, undefined, organizations, jobs);
  const jobService = new JobService(jobs, pageRecovery, entityRecovery, EPISODE_LONG_JOB_STALE_AFTER_MS, () => Date.now(),
    environment.EPISODE_STORY_AUTOFILL_CANCELLATION_ENABLED, environment.GENERATION_JOB_CANCELLATION_ENABLED,
    new PostgresQuotedImportExecutionRepository(database, profile));
  const entityCapacity = { perUser: environment.GENERATION_USER_ACTIVE_JOB_LIMIT,
    global: environment.GENERATION_GLOBAL_ACTIVE_JOB_LIMIT };
  const entityImageStorage = dependencies.entityImageStorage ?? createEntityImageStorage(environment);
  const referenceImportEnabled=environment.ENTITY_IMPORT_ANALYSIS_ENABLED
    && (dependencies.referenceUploadStorage!==undefined||environment.S3_BUCKET_IMAGES!==undefined);
  const referenceUploadStorage=dependencies.referenceUploadStorage
    ?? (environment.S3_BUCKET_IMAGES===undefined ? unavailableReferenceUploadStorage()
      : new S3EntityReferenceUploadStorage(createPageImageStorageClient(environment.AWS_REGION),{
        bucketName:environment.S3_BUCKET_IMAGES,uploadUrlTtlSeconds:ENTITY_REFERENCE_UPLOAD_PRESIGN_TTL_SECONDS,
      }));
  const imageProvenance = resolveOpenAIImageRuntimeProvenance(environment.OPENAI_IMAGE_MODEL, true);
  const entityQueue = { enqueue: (payload: { jobId: string }) => queue.enqueueJob({ jobId: payload.jobId, jobType: 'entity_generate' as const }) };
  const references = new EntityReferenceService(entities, jobs, credits, new OpenAIEntityImportAnalyzer(client),
    entityImageStorage, entityQueue, entityCapacity,
    environment.GENERATION_ENABLED && environment.ENTITY_GENERATION_ENABLED, entityRecovery,
    environment.GENERATION_ENABLED && environment.ENTITY_IMPORT_ANALYSIS_ENABLED, organizations, imageProvenance);
  const referenceTokens=new PostgresEntityReferenceUploadTokenRepository(database,profile);
  const referenceImportQuotes=new GenerationQuoteService({database,persistenceProfile:profile,
    enabled:referenceImportEnabled,agentEnabled:true,capacityLimits:entityCapacity,
    dispatcher:new GenerationQuoteDispatcher(database,queue),resolver:new PostgresGenerationQuotePlanResolver({
      persistenceProfile:profile,imageModel:environment.OPENAI_IMAGE_MODEL,sunburstEnabled:true,
      generationEnabled:environment.GENERATION_ENABLED,stateGenerationEnabled:false,pageGenerationEnabled:false,
      entityGenerationEnabled:false,importEnabled:referenceImportEnabled,
      uploadStorage:referenceUploadStorage,candidateImageLoader:dependencies.imageLoader,
    })});
  const fencedStateReferences = dependencies.stateReferences ?? createFencedStateReferenceRuntime(environment, database);
  const stateReferences = new EntityStateReferenceService({
    fencedConfirmationService: fencedStateReferences,
    stateRepository: new PostgresEntityStateReferenceRepository(database), generationJobRepository: jobs,
    creditService: credits, imageStorage: entityImageStorage, storedImageLoader: dependencies.imageLoader,
    generationQueue: entityQueue, imageModel: imageProvenance.imageModel,
    providerModelId: imageProvenance.providerModelId,
    generationEnabled: environment.GENERATION_ENABLED && environment.ENTITY_GENERATION_ENABLED
      && environment.ENTITY_STATE_REFERENCE_GENERATION_ENABLED,
    recoveryService: entityRecovery, capacityLimits: entityCapacity, organizationService: organizations,
  });
  const savedImages = new EntityReferenceImageExportService(entities, dependencies.imageLoader, jobs);
  const episodeExports=createEpisodeExports(dependencies,warm);
  const exportAdmission=new AgentEpisodeExportAdmissionService(repository,(client,transactionTime)=>new EpisodeExportService(
    new PostgresEpisodeExportJobRepository(client,bindTransaction(client)),
    {dispatchJob:async()=>undefined},
    {sign:async()=>{throw new ConfigurationError('Episode export admission does not create downloads');}},
    {now:()=>transactionTime},
  ));
  const exportTools = new AgentExportJobToolService({
    episodeExports,
    createLinkedExport:async(context,input)=>{
      const accepted=await exportAdmission.create(context,input);
      await episodeExports.getExport(context.scope.actorUserId,accepted.jobId,context.scope.organizationId,'mobile');
      return accepted;
    },
    pageExports: new PageExportService(pages, dependencies.imageLoader, organizations,
      new PostgresPageImageSourceAccess(new PostgresAgentPageImageSourceRepository(database), true)),
    savedEntityImages: { read: async (scope, entityId) => {
      await new PostgresAgentWorkRepository(database).snapshot(scope, 'entity', entityId);
      const entity = await entities.findReferenceContextByIdAndUserId(entityId, scope.actorUserId, scope.organizationId);
      if (entity === null) throw new NotFoundError('Entity not found');
      const result: Awaited<ReturnType<AgentExportJobToolDependencies['savedEntityImages']['read']>> = [];
      for (const image of entity.referenceSet.images) result.push({ id: image.refId,
        ...await savedImages.exportReferenceImage(scope.actorUserId, entityId, image.refId, scope.organizationId, 'mobile') });
      return result;
    } },
    jobs: jobService, artifacts: dependencies.artifacts, messages: dependencies.messages,
    assertJobInWork:async(scope,jobId)=>{await new PostgresAgentContextRepository(database,profile).job(scope,jobId);},
    retries: { retry: async ({scope,sourceJob,context}) => {
      await assertStoryRetry(database, scope, sourceJob);
      const result = await storyAutofill.retryEpisodeStoryAutofill(scope.actorUserId, sourceJob, {
        reservedJobId: context.step.id,
        onJobPersisted: (jobId) => admission.persist(context, jobId, {workflow:'retry_job',job_id:jobId,source_job_id:sourceJob.id}),
      });
      return {...result,durablyLinked:true};
    } },
  });
  const crud = createAgentCrudToolService({ database, schemaProfile: profile, revisions,
    storedImageLoader: dependencies.imageLoader, pageBalloonComposer: dependencies.pageBalloonComposer ?? new SharpPageBalloonComposer(),
    finalPageImageStorage: dependencies.finalPageImageStorage ?? createFinalStorage(environment) });
  const management = createAgentWorkManagementToolService({ database, environment, revisions, schemaProfile: profile,
    generationWarm: warm, agentImageStorageSchemaAvailable: true,
    stateReferences: fencedStateReferences });
  const referenceImports=new AgentReferenceImportService({artifacts:dependencies.artifacts,images:dependencies.imageLoader,
    uploads:referenceUploadStorage,tokens:referenceTokens,entities,quotes:referenceImportQuotes,admission});
  const appearances={
    read:async(scope:import('../../repositories/AgentWorkRepository.js').AgentWorkScope,entityId:string)=>{
      const entity=await new EntityService(entities,new PostgresWorkRepository(database)).getEntity(scope.actorUserId,entityId,scope.organizationId);
      return{updatedAt:entity.updatedAt.toISOString()};
    },
    apply:async(transactionClient:DatabaseClient,scope:import('../../repositories/AgentWorkRepository.js').AgentWorkScope,
      entityId:string,input:{field:string;value:string|string[];expectedUpdatedAt:string})=>{
      const bound=bindTransaction(transactionClient);
      const service=new EntityService(new PostgresEntityRepository(bound,profile),new PostgresWorkRepository(bound));
      if(typeof input.value==='string'&&isCharacterAppearanceChoice(input.field,input.value)){
        await service.updateEntity(scope.actorUserId,entityId,{expectedUpdatedAt:input.expectedUpdatedAt,
          appearanceReview:{field:input.field,value:input.value}},scope.organizationId);
        return;
      }
      const current=await service.getEntity(scope.actorUserId,entityId,scope.organizationId);
      await service.updateEntity(scope.actorUserId,entityId,{expectedUpdatedAt:input.expectedUpdatedAt,
        structuredFields:withCanonicalAppearanceField(current.structuredFields,input.field,input.value)},scope.organizationId);
    },
  };
  const builtInReferenceStory = createAgentReferenceStoryActions({
    references, stateReferences, jobs: jobService, artifacts: dependencies.artifacts,
    messages: dependencies.messages, admission, imports:referenceImports,appearances,
    story: new StoryCollaborationService(story, new OpenAIStoryAiClient(client)),
    repository: story,
    pageCountApply: { readRevision: async ({ scope, episodeId }) => snapshotRevision(await readCommandSnapshot(database, scope, {
      operation: 'update_story', target_id: episodeId, payload: { layer: 'episode', fields: { estimated_pages: 1 } },
    }, mutation)), apply: async (transactionClient, input) => {
      const receipt = await mutation.execute(transactionClient, input.scope, {
        operation: 'update_story', target_id: input.episodeId,
        payload: { layer: 'episode', fields: { estimated_pages: input.estimatedPages } },
      }, input.expectedRevision);
      return { afterRevision: receipt.afterRevision, result: receipt.result };
    } },
  }, revisions);
  const additionalActions = [...(dependencies.additionalActions ?? []),
    ...(dependencies.additionalActionFactory?.(revisions) ?? []), ...builtInReferenceStory];
  const handlers: AgentWorkActionHandlerPort[] = [...additionalActions.map((entry) => entry.handler), crud, management, exportTools];
  const existingActions: AgentWorkActionHandlerPort = {
    supports: (action) => handlers.some((handler) => handler.supports(action)),
    canResumePreparation: (context) => handlers.find((handler) => handler.supports(context.command.payload.action))?.canResumePreparation?.(context) ?? Promise.resolve(false),
    restorePrepared: (context, payload) => {
      const restored = handlers.find((handler) => handler.supports(context.command.payload.action))?.restorePrepared?.(context, payload);
      if (restored === undefined) throw new ValidationError('Prepared action restoration is unavailable');
      return restored;
    },
    execute: (context) => {
      const handler = handlers.find((candidate) => candidate.supports(context.command.payload.action));
      if (handler === undefined) throw new ValidationError('Orihime action is unavailable');
      return handler.execute(context);
    },
  };
  const actions = new AgentCreativeToolService({ characterAutofill, page, pageSkeleton, storyAutofill, revisions, admission, existingActions,
    characterSetup: { verify: async (scope, episodeId, setup) => {
      await new PostgresAgentWorkRepository(database).snapshot(scope, 'episode', episodeId);
      const episode = await story.findEpisodeByIdAndUserId(episodeId, scope.actorUserId, scope.organizationId);
      if (episode === null) throw new NotFoundError('Episode not found');
      validateOrihimeStorySetup(episode, setup);
      return episode.version;
    } },
    jobs: { read: async (scope, jobId) => {
      const job = await jobs.findByIdAndUserId(jobId, scope.actorUserId, scope.organizationId);
      if (job === null || (job.jobType !== 'episode_story_autofill' && job.jobType !== 'episode_page_skeleton')) throw new NotFoundError('Creative job not found');
      const episodeId = requiredUuid(job.params.episode_id);
      await new PostgresAgentWorkRepository(database).snapshot(scope, 'episode', episodeId);
      return {status:job.status,errorCode:job.status==='failed'?'CREATIVE_JOB_FAILED':null,
        result: projectCreativeResult(job)};
    } },
  });
  return { actions,
    creativeDispatcher: { recoverMissing: async (limit) => {
      const missing = await repository.listMissingCreativeDispatches(limit); let dispatched = 0;
      for (const job of missing) {
        try {
          const accepted = await queue.enqueueJob({jobId:job.jobId,jobType:job.jobType});
          if (accepted.messageId !== null) await jobs.attachQueueMessageId(job.jobId, accepted.messageId);
          dispatched += 1;
        } catch { console.warn('orihime_creative_dispatch_deferred',{jobId:job.jobId}); }
      }
      return dispatched;
    } },
    pricing: { quote: async (input) => {
      const command = input.command;
      if (command.operation !== 'execute_work_action') return {amountCredits:0};
      const extra = additionalActions.find((entry) => entry.handler.supports(command.payload.action));
      if (extra !== undefined) return extra.pricing?.quote(input) ?? {amountCredits:0};
      if (management.supports(command.payload.action)) return management.quoteForApproval(input.scope,command);
      if (command.payload.action === 'retry_job') {
        const job = await jobs.findByIdAndUserId(command.payload.job_id,input.scope.actorUserId,input.scope.organizationId);
        if (job === null) throw new NotFoundError('Job not found');
        await assertStoryRetry(database,input.scope,job);
      }
      return {amountCredits:0};
    } },
  };
}

function withCanonicalAppearanceField(
  current:Record<string,unknown>,field:string,value:string|string[],
):Record<string,unknown>{
  const segments=field.split('.');
  if(segments.length<1||segments.length>2||segments.some((segment)=>!/^[a-z][a-z0-9_]*$/u.test(segment))){
    throw new ValidationError('Invalid character appearance field');
  }
  if(segments.length===1)return{...current,[segments[0]!]:Array.isArray(value)?[...value]:value};
  const group=current[segments[0]!];
  const siblings=typeof group==='object'&&group!==null&&!Array.isArray(group)?group as Record<string,unknown>:{};
  return{...current,[segments[0]!]:{...siblings,[segments[1]!]:Array.isArray(value)?[...value]:value}};
}

function unavailableReferenceUploadStorage():EntityReferenceUploadStoragePort{
  const unavailable=async():Promise<never>=>{throw new ConfigurationError('Orihime reference imports require image storage');};
  return{createPresignedPutUrl:unavailable,loadUploadedImage:unavailable,stabilizeUploadedImage:unavailable};
}

function createWarm(dependencies: OrihimeToolRuntimeDependencies, includeEpisodeExports: boolean): GenerationWorkerWarmService | null {
  const {environment,database}=dependencies;
  if (!environment.GENERATION_WORKER_WARM_ENABLED) return null;
  if (environment.AWS_REGION === undefined || environment.GENERATION_WORKER_SCALABLE_RESOURCE_ID === undefined) throw new ConfigurationError('Generation worker warm configuration is incomplete');
  return new GenerationWorkerWarmService(new PostgresGenerationWorkerWarmRepository(database,{includeEpisodeExports}),
    new AwsGenerationWorkerFloor(createWorkerScalingClient(environment.AWS_REGION)),environment.GENERATION_WORKER_SCALABLE_RESOURCE_ID);
}
function createQueue(environment: Env, warm: GenerationWorkerWarmService | null): Pick<SqsGenerationQueue,'enqueueJob'> {
  if (environment.SQS_QUEUE_URL_GENERATION === undefined) return {enqueueJob:async()=>{throw new ConfigurationError('Creative generation queue is not configured');}};
  return new SqsGenerationQueue(createGenerationQueueClient(environment.AWS_REGION),environment.SQS_QUEUE_URL_GENERATION,warm);
}
function createFinalStorage(environment: Env): FinalPageImageStoragePort {
  if (environment.S3_BUCKET_IMAGES === undefined) throw new ConfigurationError('Orihime image storage is not configured');
  return new S3FinalPageImageStorage(createPageImageStorageClient(environment.AWS_REGION),{
    bucketName:environment.S3_BUCKET_IMAGES,cdnBaseUrl:environment.IMAGE_DELIVERY_MODE==='cloudfront_signed'?environment.IMAGES_CDN_BASE_URL:undefined,
  });
}
function createEntityImageStorage(environment: Env): EntityImageStoragePort {
  if (environment.S3_BUCKET_IMAGES === undefined) throw new ConfigurationError('Orihime entity image storage is not configured');
  return new S3EntityImageStorage(createPageImageStorageClient(environment.AWS_REGION),
    { bucketName: environment.S3_BUCKET_IMAGES });
}
function createEpisodeExports(dependencies: OrihimeToolRuntimeDependencies, warm: GenerationWorkerWarmService | null): AgentExportJobToolDependencies['episodeExports'] {
  const {environment,database}=dependencies; const config=resolveEpisodeExportQueueConfig(environment);
  if (config===null) {
    const unavailable=async():Promise<never>=>{throw new ConflictError('Episode export is disabled');};
    return {createExport:unavailable,getExport:unavailable,createDownload:unavailable};
  }
  if (environment.S3_BUCKET_IMAGES===undefined) throw new ConfigurationError('Episode export storage is not configured');
  const repository=new PostgresEpisodeExportJobRepository(database,database);
  return new EpisodeExportService(repository,new EpisodeExportDispatchService(repository,
    new SqsEpisodeExportQueue(createEpisodeExportQueueClient(environment.AWS_REGION),config.queueUrl,config.shared?'deployed':'v1',config.shared?warm:null)),
    new S3EpisodeExportDownloadSigner(createPageImageStorageClient(environment.AWS_REGION),{bucketName:environment.S3_BUCKET_IMAGES}));
}
async function assertStoryRetry(database: DatabaseClient, scope: AgentWorkScope, job: GenerationJob): Promise<void> {
  if (job.jobType!=='episode_story_autofill') throw new ValidationError('Image jobs require a new generate_page or generate_reference proposal and its credit approval');
  await new PostgresAgentWorkRepository(database).snapshot(scope,'episode',requiredUuid(job.params.episode_id));
  if (job.status!=='failed' || toJobPresentation(job,false).retryable!==true) throw new ConflictError('Story autofill job cannot be retried');
}
function requiredUuid(value: unknown): string {
  if (typeof value!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) throw new ValidationError('Creative job target is invalid');
  return value;
}
function projectCreativeResult(job: GenerationJob): Record<string,unknown> {
  const source=job.result??{}; const result:Record<string,unknown>={job_id:job.id,workflow:job.jobType,status:job.status};
  for(const key of ['pagesCreated','panelsCreated','updatedPageCount','updatedPanelCount','filledFieldCount','pages_created','panels_created','updated_page_count','updated_panel_count','filled_field_count']) {
    const value=source[key];if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)result[key]=value;
  }
  for(const key of ['createdPageIds','updatedPageIds','created_page_ids','updated_page_ids']) {
    const value=source[key];if(Array.isArray(value)&&value.length<=512&&value.every((id)=>typeof id==='string'&&/^[0-9a-f-]{36}$/iu.test(id)))result[key]=value;
  }
  if(typeof source.compilerUsed==='boolean')result.compilerUsed=source.compilerUsed;
  return result;
}
