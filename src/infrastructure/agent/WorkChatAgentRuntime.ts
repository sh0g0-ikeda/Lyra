import { createAgentImageWake } from './AgentImageWake.js';
import { SQSClient } from '@aws-sdk/client-sqs';
import { z } from 'zod';
import type { Env } from '../../lib/env.js';
import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import { assertWorkChatAgentRuntimeConfig } from '../../lib/runtimeGuards.js';
import { ConfigurationError, ForbiddenError, NotFoundError, ValidationError } from '../../domain/errors/index.js';
import { GPT_IMAGE_25_SUNBURST, resolveOpenAIImageRuntimeProvenance } from '../../domain/constants/openAIImageModel.js';
import type { GenerationQuote } from '../../domain/types/generationQuote.js';
import type { RepositorySchemaProfile } from '../../repositories/RepositorySchemaProfile.js';
import { PostgresAgentRepository } from '../../repositories/AgentRepository.js';
import { PostgresAgentArtifactRepository } from '../../repositories/AgentArtifactRepository.js';
import { PostgresAgentHumanActionRepository } from '../../repositories/AgentHumanActionRepository.js';
import { AgentProposalContextRepository } from '../../repositories/AgentProposalContextRepository.js';
import { PostgresAgentNotificationRepository } from '../../repositories/AgentNotificationRepository.js';
import { PostgresGenerationQuotePlanResolver } from '../../repositories/GenerationQuotePlanResolver.js';
import { PostgresGenerationQuoteRepository } from '../../repositories/GenerationQuoteRepository.js';
import { PostgresGenerationJobRepository } from '../../repositories/GenerationJobRepository.js';
import { PostgresEntityRepository } from '../../repositories/EntityRepository.js';
import { PostgresCreditRepository } from '../../repositories/CreditRepository.js';
import { PostgresOrganizationRepository } from '../../repositories/OrganizationRepository.js';
import { AgentArtifactService, type AgentImageStoragePort } from '../../services/agent/AgentArtifactService.js';
import { AgentApplicationService } from '../../services/agent/AgentApplicationService.js';
import { AgentMutationService } from '../../services/agent/AgentMutationService.js';
import { AgentContextService } from '../../services/agent/AgentContextService.js';
import { assessSavedPageGeneration } from '../../services/page/PageGenerationReadiness.js';
import { AgentProposalService } from '../../services/agent/AgentProposalService.js';
import { AgentOperationService } from '../../services/agent/AgentOperationService.js';
import { AgentRunProcessor } from '../../services/agent/AgentRunProcessor.js';
import { AgentGenerationService } from '../../services/agent/AgentGenerationService.js';
import { AgentGenerationExecutionService } from '../../services/agent/AgentGenerationExecutionService.js';
import { AgentGenerationPricingService } from '../../services/agent/AgentGenerationPricingService.js';
import { AgentGenerationDispatcher } from '../../services/agent/AgentGenerationDispatcher.js';
import { AgentCancellationRecoveryService, AgentPrivilegedJobCancellationAdapter } from '../../services/agent/AgentCancellationRecoveryService.js';
import { AgentHumanActionService } from '../../services/agent/AgentHumanActionService.js';
import { AgentUndoService } from '../../services/agent/AgentUndoService.js';
import type { AgentPlannerPort } from '../../services/agent/AgentPlanner.js';
import { EntityReferenceService } from '../../services/entity/EntityReferenceService.js';
import { CreditService } from '../../services/credit/CreditService.js';
import { OrganizationService } from '../../services/organization/OrganizationService.js';
import { GenerationQuoteService } from '../../services/generation/GenerationQuoteService.js';
import type { QuotedJobQueuePort } from '../../services/generation/GenerationQuoteDispatcher.js';
import { assertQuotedJobMatches } from '../../services/generation/QuotedGenerationInputs.js';
import { S3AgentImageStorage } from '../aws/S3AgentImageStorage.js';
import { S3EntityImageStorage } from '../aws/S3EntityImageStorage.js';
import { S3StoredImageLoader } from '../aws/S3StoredImageLoader.js';
import { createPageImageStorageClient } from '../aws/S3PageImageStorage.js';
import { SqsGenerationQueue } from '../aws/SqsGenerationQueue.js';
import { CloudFrontImageUrlSigner, S3PresignedImageUrlSigner, type AsyncImageUrlSigner } from '../aws/CloudFrontImageUrlSigner.js';
import { OpenAIClient } from '../openai/OpenAIClient.js';
import { OpenAIAgentPlanner } from '../openai/OpenAIAgentPlanner.js';
import { OpenAIEntityImportAnalyzer } from '../openai/OpenAIEntityImportAnalyzer.js';
import { OpenAIStyleReferenceCompiler } from '../openai/OpenAIStyleReferenceCompiler.js';
import { currentOpenAIMetering } from '../openai/OpenAIMetering.js';
import { OrihimeExecutionContext, createOrihimeRuntimeConfig } from './OrihimeExecutionContext.js';
import { OrihimeBudgetService } from '../../services/agent/OrihimeBudgetService.js';
import { OrihimePricingRecoveryService } from '../../services/agent/OrihimePricingRecoveryService.js';
import { PostgresOrihimeBudgetRepository } from '../../repositories/OrihimeBudgetRepository.js';
import { AgentChoiceService } from '../../services/agent/AgentChoiceService.js';
import { OrihimeApplicationService } from '../../services/agent/OrihimeApplicationService.js';
import { mintPaidCostCapMicroJpy } from '../../domain/agent/OrihimeBudget.js';
import { createOrihimeToolRuntime } from './OrihimeToolRuntime.js';
import { PostgresAgentAssistantAttachmentRepository } from '../../repositories/AgentAssistantAttachmentRepository.js';
import { PostgresOrihimeStepProviderResultRepository } from '../../repositories/OrihimeStepProviderResultRepository.js';
import type { AgentCreativeJobRedispatchPort, AgentPricingRecoveryPort } from '../../services/agent/AgentRunWorkerService.js';

const agentQuoteRequest = z.object({operation:z.enum(['page_generate','page_regenerate','entity_preview']),targetId:z.string().uuid(),
  imageModel:z.string().min(1),renderStyle:z.enum(['color','monochrome']).optional()}).strict();

export interface WorkChatAgentRuntime {
  application: AgentApplicationService;
  orihime?: OrihimeApplicationService;
  processor: AgentRunProcessor;
  repository: PostgresAgentRepository;
  dispatcher: AgentGenerationDispatcher;
  notifications: PostgresAgentNotificationRepository;
  images: AgentImageStoragePort;
  imageLoader: S3StoredImageLoader;
  creativeDispatcher?: AgentCreativeJobRedispatchPort;
  pricingRecovery?: AgentPricingRecoveryPort;
}

/** API and dedicated worker share this exact graph. Feature-off construction
 * exits before DB access or provider/client setup and supports the old schema. */
export function createWorkChatAgentRuntime(
  environment: Env, database: DatabaseClient & TransactionRunner, profile: RepositorySchemaProfile,
  overrides: {planner?:AgentPlannerPort;images?:AgentImageStoragePort;queue?:QuotedJobQueuePort;budgetPolicyV2Available?:boolean} = {},
): WorkChatAgentRuntime | undefined {
  const orihimeConfig = createOrihimeRuntimeConfig(environment);
  if (!environment.WORK_CHAT_AGENT_ENABLED && !environment.WORK_CHAT_AGENT_DRAIN_ENABLED) return undefined;
  assertWorkChatAgentRuntimeConfig(environment);
  const client = new OpenAIClient({apiKey:environment.OPENAI_API_KEY!,baseUrl:environment.OPENAI_BASE_URL,
    timeoutMs:Math.min(environment.OPENAI_TIMEOUT_MS,120_000)});
  const s3 = createPageImageStorageClient(environment.AWS_REGION);
  const images = overrides.images ?? new S3AgentImageStorage(s3,{bucketName:environment.S3_BUCKET_IMAGES!},imageSigner(environment,s3));
  const imageLoader = new S3StoredImageLoader(s3,environment.S3_BUCKET_IMAGES!);
  const wake = environment.APP_ENV === 'production' ? createAgentImageWake(environment.WORK_CHAT_AGENT_QUEUE_URL!) : null;
  const queue = overrides.queue ?? new SqsGenerationQueue(new SQSClient({region:environment.AWS_REGION}),environment.WORK_CHAT_AGENT_QUEUE_URL!,wake);
  const dispatcher = new AgentGenerationDispatcher(database,queue);
  const repository = new PostgresAgentRepository(database);
  const artifactRepository = new PostgresAgentArtifactRepository(database);
  const artifacts = new AgentArtifactService(artifactRepository,images);
  const jobs = new PostgresGenerationJobRepository(database,profile);
  const capacityLimits = {perUser:environment.GENERATION_USER_ACTIVE_JOB_LIMIT,global:environment.GENERATION_GLOBAL_ACTIVE_JOB_LIMIT};
  const quotes = new GenerationQuoteService({database,persistenceProfile:profile,enabled:true,agentEnabled:true,agentDispatcher:dispatcher,
    requiredImageModel:GPT_IMAGE_25_SUNBURST,capacityLimits,resolver:new PostgresGenerationQuotePlanResolver({
      persistenceProfile:profile,imageModel:environment.OPENAI_IMAGE_MODEL,sunburstEnabled:true,generationEnabled:true,
      pageGenerationEnabled:true,entityGenerationEnabled:true,stateGenerationEnabled:false,importEnabled:false,candidateImageLoader:imageLoader,
    })});
  const references = new EntityReferenceService(new PostgresEntityRepository(database,profile),jobs,
    new CreditService(new PostgresCreditRepository(database,database)),new OpenAIEntityImportAnalyzer(client),
    new S3EntityImageStorage(s3,{bucketName:environment.S3_BUCKET_IMAGES!}),
    { enqueue: (payload) => queue.enqueueJob({ jobId: payload.jobId, jobType: 'entity_generate' }) },
    capacityLimits,false,undefined,false,new OrganizationService(new PostgresOrganizationRepository(database,database)),
    resolveOpenAIImageRuntimeProvenance(environment.OPENAI_IMAGE_MODEL,true));
  const mutation = new AgentMutationService(new OpenAIStyleReferenceCompiler(client),profile);
  const creative = orihimeConfig === undefined ? undefined : createOrihimeToolRuntime({
    environment, database, profile, client, repository, artifacts, imageLoader,
    messages: new PostgresAgentAssistantAttachmentRepository(repository),
  });
  const proposalContext = new AgentProposalContextRepository(database,profile);
  const pricing = new AgentGenerationPricingService(quotes,proposalContext,creative?.pricing ?? {quote:async () => ({amountCredits:0})},GPT_IMAGE_25_SUNBURST,wake);
  const proposals = new AgentProposalService(repository,database,mutation,pricing,proposalContext,proposalContext);
  const legacyPlanner = new OpenAIAgentPlanner(client, undefined, false);
  const orihimePlanner = new OpenAIAgentPlanner(client, 'gpt-6.1-terra');
  const selectedPlanner = (): OpenAIAgentPlanner => currentOpenAIMetering() === undefined ? legacyPlanner : orihimePlanner;
  const planner: AgentPlannerPort = overrides.planner ?? {
    plan: (input) => selectedPlanner().plan(input),
    next: (input) => selectedPlanner().next(input),
    review: (input) => selectedPlanner().review(input),
  };
  const context = new AgentContextService(database,{signedUrl:(key) => images.signedUrl(key),artifact:async(scope,id) => {
    const artifact = await artifactRepository.findForActor(scope,id);
    if (artifact.workId !== scope.workId) throw new NotFoundError('Agent image not found');
    const view = await artifacts.get({...scope,chatId:artifact.chatId},id);
    if (view.imageUrl === null) throw new NotFoundError('Agent image is not ready');
    return {id:view.id,imageUrl:view.imageUrl,label:view.purpose};
  }},profile, () => currentOpenAIMetering() !== undefined, {
    page: (scope, pageId) => assessSavedPageGeneration(database, scope.actorUserId, pageId, scope.organizationId, true, true, profile),
  });
  const generation = new AgentGenerationService({
    issue:(userId,request,organizationId=null) => quotes.issue(userId,parseQuoteRequest(request),organizationId),
    issueAgent:(userId,request,organizationId,input) => quotes.issueAgent(userId,parseQuoteRequest(request),organizationId,input),
    accept:(input) => quotes.acceptAgent(input),
  },artifactRepository);
  const reviewQuoteRepository = new PostgresGenerationQuoteRepository(database);
  const execution = new AgentGenerationExecutionService(artifactRepository,artifacts,generation,jobs,{
    findAcceptedPlan:async(job)=>{
      let quote:GenerationQuote;
      try{quote=await reviewQuoteRepository.findAcceptedJob(job.id);}
      catch(error){if(error instanceof NotFoundError)return null;throw error;}
      assertQuotedJobMatches(job,quote,environment.OPENAI_IMAGE_MODEL);
      return quote.plan;
    },
    signedUrl:(s3Key)=>images.signedUrl(s3Key),
  },planner,{
    page:(scope,pageId,chatId) => artifactRepository.readPageGenerationTarget({...scope,chatId},pageId),
    entity:(scope,entityId) => references.readAdoptionTargetRevision(scope.actorUserId,entityId,scope.organizationId),
    approved:(scope,command,resolvedTargetId) => proposalContext.readGenerationBase({scope,command,resolvedTargetId}),
    dependencyReferenceRevisions:(scope,runId,stepIds) => proposalContext.dependencyReferenceRevisions({scope,runId,stepIds}),
  },GPT_IMAGE_25_SUNBURST);
  const operations = new AgentOperationService(repository,mutation,execution,creative?.actions);
  const choices = new AgentChoiceService(repository);
  const budget = orihimeConfig === undefined ? undefined
    : new OrihimeBudgetService(new PostgresOrihimeBudgetRepository(database), orihimeConfig.budget);
  const processor = new AgentRunProcessor(repository,planner,context,proposals,operations,
    new AgentCancellationRecoveryService(database,new AgentPrivilegedJobCancellationAdapter(jobs)),
    new OrihimeExecutionContext(budget, orihimeConfig?.provider,
      orihimeConfig === undefined ? undefined : new PostgresOrihimeStepProviderResultRepository(database)), choices);
  const humanRepository = new PostgresAgentHumanActionRepository();
  const undo = new AgentUndoService({database,repository,humanRepository,mutationService:mutation});
  const humanActions = new AgentHumanActionService({repository:humanRepository,artifacts,artifactRepository,references,undo});
  const application = new AgentApplicationService({enabled:environment.WORK_CHAT_AGENT_ENABLED,
    drainEnabled:environment.WORK_CHAT_AGENT_DRAIN_ENABLED,database,repository,artifacts,proposals,humanActions});
  const creditService = new CreditService(new PostgresCreditRepository(database, database));
  const organizations = new OrganizationService(new PostgresOrganizationRepository(database, database));
  const orihime = budget === undefined || orihimeConfig === undefined ? undefined : new OrihimeApplicationService({
    legacy: application, budget, choices,
    wallet: {
      availableLyraCredits: async (scope) => {
        if (scope.organizationId === null) return (await creditService.getBalance(scope.actorUserId)).totalCredits;
        const balance = await organizations.getCreditBalance(scope.actorUserId, scope.organizationId);
        const monthly = balance.monthlyExpiresAt !== null && balance.monthlyExpiresAt.getTime() <= Date.now() ? 0 : balance.monthlyCredits;
        return monthly + balance.purchasedCredits;
      },
      permissions: async (scope) => {
        if (scope.organizationId === null) return { canManageSettings: true, canCharge: true };
        const can = async (capability: 'manage_billing' | 'generate'): Promise<boolean> => {
          try { await organizations.requireMembership(scope.organizationId!, scope.actorUserId, capability); return true; }
          catch (error) { if (error instanceof ForbiddenError) return false; throw error; }
        };
        const [canManageSettings, canCharge] = await Promise.all([can('manage_billing'), can('generate')]);
        return { canManageSettings, canCharge };
      },
    },
    resumeBudgetWaits: async (scope, options) => {
      const includeBudgetLimit = options?.includeBudgetLimit === true;
      const runIds = await repository.listOrihimeBudgetWaits({ ...scope, limit: 100, includeBudgetLimit });
      if (runIds.length > 0) await repository.resumeOrihimeBudgetWaits({ ...scope, runIds, includeBudgetLimit });
    },
  }, { enabled: environment.ORIHIME_ENABLED, drainEnabled: environment.ORIHIME_DRAIN_ENABLED,
    budgetPolicyV2Available: overrides.budgetPolicyV2Available === true,
    costCapPerCreditMicroJpy: mintPaidCostCapMicroJpy(orihimeConfig.budget.verifiedRevenueFloorMicroJpyPerCredit, orihimeConfig.budget.marginBasisPoints) });
  return {application,orihime,processor,repository,dispatcher,images,imageLoader,
    creativeDispatcher: creative?.creativeDispatcher,
    pricingRecovery: orihimeConfig === undefined ? undefined : new OrihimePricingRecoveryService(repository,orihimeConfig),
    notifications:new PostgresAgentNotificationRepository(database)};
}

function parseQuoteRequest(value:unknown): z.infer<typeof agentQuoteRequest> {
  const parsed=agentQuoteRequest.safeParse(value);
  if (!parsed.success) throw new ValidationError('Invalid internal agent quote request');
  return parsed.data;
}

function imageSigner(environment:Env,s3:ReturnType<typeof createPageImageStorageClient>): AsyncImageUrlSigner {
  if (environment.IMAGE_DELIVERY_MODE === 's3_presigned') return new S3PresignedImageUrlSigner({client:s3,
    bucketName:environment.S3_BUCKET_IMAGES!,ttlSeconds:environment.S3_PRESIGNED_URL_TTL_SECONDS});
  if (!environment.IMAGE_CDN_SIGNING_ENABLED || !environment.IMAGES_CDN_BASE_URL || !environment.CLOUDFRONT_KEY_PAIR_ID || !environment.CLOUDFRONT_PRIVATE_KEY) {
    throw new ConfigurationError('Work chat images require signed private image delivery');
  }
  const base=environment.IMAGES_CDN_BASE_URL.replace(/\/+$/u,'')+'/';
  const signer=new CloudFrontImageUrlSigner({cdnBaseUrl:base,keyPairId:environment.CLOUDFRONT_KEY_PAIR_ID,
    privateKey:environment.CLOUDFRONT_PRIVATE_KEY,ttlSeconds:environment.CLOUDFRONT_SIGNED_URL_TTL_SECONDS});
  return {sign:async(target) => {
    const key=target.s3Key;
    if (!key || key.includes('\\') || key.includes('\0') || key.split('/').some((part) => part === '' || part === '.' || part === '..')) throw new ConfigurationError('Invalid agent image storage key');
    return signer.sign(new URL(key,base).toString());
  }};
}
