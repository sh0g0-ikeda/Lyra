import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ConflictError, ValidationError } from '../../domain/errors/index.js';
import { assertQuoteMatchesRequiredImageModel, calculateQuotePrice, fingerprintQuoteInput, GENERATION_QUOTE_MAX_SNAPSHOT_BYTES, GENERATION_QUOTE_TTL_MS, requireExplicitQuoteImageModel } from '../../domain/generation/GenerationQuotePolicy.js';
import type { GenerationQuote, GenerationQuotePlan, GenerationQuoteReceipt, GenerationQuoteRequest, PreparedGenerationQuoteSource } from '../../domain/types/generationQuote.js';
import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import { PostgresGenerationQuoteRepository } from '../../repositories/GenerationQuoteRepository.js';
import { PostgresGenerationJobRepository, isUniqueViolation } from '../../repositories/GenerationJobRepository.js';
import { PostgresCreditRepository } from '../../repositories/CreditRepository.js';
import { PostgresOrganizationRepository } from '../../repositories/OrganizationRepository.js';
import { PostgresQuotedImportExecutionRepository } from '../../repositories/QuotedImportExecutionRepository.js';
import { bindTransaction } from '../../repositories/TransactionBoundDatabase.js';
import type { GenerationQuotePlanResolver } from '../../repositories/GenerationQuotePlanResolver.js';
import { CreditService } from '../credit/CreditService.js';
import { OrganizationService } from '../organization/OrganizationService.js';
import { DEFAULT_GENERATION_CAPACITY_LIMITS, type GenerationCapacityLimits } from './GenerationCapacityGuard.js';
import { CANONICAL_REPOSITORY_SCHEMA_PROFILE, type RepositorySchemaProfile } from '../../repositories/RepositorySchemaProfile.js';
import { AgentGenerationAdmissionRepository, toCandidateMarker, validateAgentCandidate } from '../../repositories/AgentGenerationAdmissionRepository.js';
import type { AgentCandidateAdmission } from '../agent/AgentGenerationService.js';
import { countAgentGenerationReferences, type AgentGenerationInput, type AgentGenerationInputRequest } from '../../domain/agent/AgentGenerationInput.js';

export interface GenerationQuoteDispatcherPort { dispatchQuote(quoteId: string): Promise<void> }
export interface GenerationQuoteServiceDependencies {
  persistenceProfile?: RepositorySchemaProfile;
  database: DatabaseClient & TransactionRunner;
  resolver: GenerationQuotePlanResolver;
  enabled: boolean;
  capacityLimits?: GenerationCapacityLimits;
  dispatcher?: GenerationQuoteDispatcherPort;
  requiredImageModel?: string;
  agentEnabled?: boolean;
  agentDispatcher?: GenerationQuoteDispatcherPort;
}

interface AgentAcceptanceContext { candidate: AgentCandidateAdmission; leaseToken: string }
interface LinkedAgentAcceptanceContext {
  onJobPersisted(client: DatabaseClient, jobId: string): Promise<void>;
}

/** A quote check and legacy enqueue are NOT atomic; all accepted writes share one client here. */
export class GenerationQuoteService {
  private readonly repository: PostgresGenerationQuoteRepository;
  public constructor(private readonly dependencies: GenerationQuoteServiceDependencies) {
    this.repository=new PostgresGenerationQuoteRepository(dependencies.database);
  }
  public async issue(userId: string, request: GenerationQuoteRequest, organizationId: string | null = null): Promise<{quote: GenerationQuote; quoteToken: string}> {
    return this.issueInternal(userId,request,organizationId);
  }
  public async issueAgent(userId: string, request: GenerationQuoteRequest, organizationId: string | null, input: AgentGenerationInputRequest): Promise<{quote: GenerationQuote; quoteToken: string}> {
    if (this.dependencies.agentEnabled !== true) throw new ConflictError('Work chat generation is disabled');
    return this.issueInternal(userId,request,organizationId,input);
  }
  public previewAgent(input: { operation: 'page_generate' | 'page_regenerate' | 'entity_preview'; referenceCount: number }): { amountCredits: number } {
    if (this.dependencies.agentEnabled !== true) throw new ConflictError('Work chat generation is disabled');
    this.ensureEnabled();
    return {amountCredits:calculateQuotePrice(input.operation,input.referenceCount)};
  }
  private async issueInternal(userId: string, request: GenerationQuoteRequest, organizationId: string | null, agentInput?: AgentGenerationInputRequest): Promise<{quote: GenerationQuote; quoteToken: string}> {
    this.ensureEnabled();
    requireExplicitQuoteImageModel(request, this.dependencies.requiredImageModel);
    await this.requireScope(this.dependencies.database,userId,organizationId);
    const prepared=await this.dependencies.resolver.prepare(this.dependencies.database,userId,organizationId,request);
    const quoteToken=randomBytes(32).toString('base64url');
    const quote=await this.dependencies.database.transaction(async(client)=>{
      await this.repository.lockActor(client,userId);
      let plan=await this.dependencies.resolver.resolve(client,userId,organizationId,request,prepared);
      if (agentInput !== undefined) {
        if (plan.workId === null || !['page_generate','page_regenerate','entity_preview'].includes(plan.operation)) throw new ValidationError('Unsupported agent quote operation');
        plan=withAgentInput(plan,await new AgentGenerationAdmissionRepository(bindTransaction(client)).readInputs(client,{workId:plan.workId,organizationId},agentInput));
      }
      if(request.expectedRevision !== undefined && request.expectedRevision !== plan.inputRevision) throw new ConflictError('Generation inputs changed; request a new quote');
      if(Buffer.byteLength(JSON.stringify(plan),'utf8')>GENERATION_QUOTE_MAX_SNAPSHOT_BYTES) throw new ValidationError('Generation quote snapshot is too large');
      const {expectedRevision: _expectedRevision,...storedRequest}=request;
      return this.repository.create(client,{id:randomUUID(),tokenHash:hashQuoteToken(quoteToken),userId,organizationId,
        request:storedRequest,plan,expiresAt:new Date(Math.min(Date.now()+GENERATION_QUOTE_TTL_MS,plan.snapshot.kind==='entity' && plan.snapshot.sourceImage!==undefined ? plan.snapshot.sourceImage.expiresAt : Infinity))});
    });
    return {quote,quoteToken};
  }
  public async accept(userId: string, quoteId: string, quoteToken: string, requestKey: string, organizationId: string | null = null): Promise<GenerationQuoteReceipt> {
    return this.acceptInternal(userId,quoteId,quoteToken,requestKey,organizationId);
  }
  /** Internal typed entry point; never exposed by the historical quote routes. */
  public async acceptAgent(input: { userId: string; quoteId: string; quoteToken: string; requestKey: string;
    organizationId: string | null; agentCandidate: AgentCandidateAdmission; leaseToken: string }): Promise<GenerationQuoteReceipt> {
    if (this.dependencies.agentEnabled !== true) throw new ConflictError('Work chat generation is disabled');
    const candidate = validateAgentCandidate(input.agentCandidate);
    return this.acceptInternal(input.userId,input.quoteId,input.quoteToken,input.requestKey,input.organizationId,
      {candidate,leaseToken:input.leaseToken});
  }
  /** Server-only import admission. The approved agent step link is committed in
   * the same transaction as the quote, job and credit ledger. */
  public async acceptLinkedImport(input: { userId: string; quoteId: string; quoteToken: string; requestKey: string;
    organizationId: string | null; onJobPersisted(client: DatabaseClient, jobId: string): Promise<void> }): Promise<GenerationQuoteReceipt> {
    if (this.dependencies.agentEnabled !== true) throw new ConflictError('Work chat generation is disabled');
    return this.acceptInternal(input.userId,input.quoteId,input.quoteToken,input.requestKey,input.organizationId,
      undefined,{onJobPersisted:input.onJobPersisted});
  }
  private async acceptInternal(userId: string, quoteId: string, quoteToken: string, requestKey: string,
    organizationId: string | null, agent?: AgentAcceptanceContext, linked?: LinkedAgentAcceptanceContext): Promise<GenerationQuoteReceipt> {
    const initial=await this.repository.find(this.dependencies.database,userId,organizationId,quoteId,{tokenHash:hashQuoteToken(quoteToken)});
    if (agent === undefined && initial.plan.snapshot.agentInput !== undefined) throw new ConflictError('Agent quotes require an approved agent execution');
    if (linked !== undefined && initial.plan.operation !== 'entity_import_analysis') throw new ConflictError('Only import analysis supports linked agent admission');
    let prepared:PreparedGenerationQuoteSource=null;
    if(initial.acceptedJobId===null){
      this.ensureEnabled();
      assertQuoteMatchesRequiredImageModel(initial.plan, this.dependencies.requiredImageModel);
      if(initial.expiresAt.getTime()<=Date.now()) throw new ConflictError('Generation quote expired; request a new quote');
      try{
        prepared=await this.dependencies.resolver.prepare(this.dependencies.database,userId,organizationId,initial.request);
      }catch(error){
        const current=await this.repository.find(this.dependencies.database,userId,organizationId,quoteId,{tokenHash:hashQuoteToken(quoteToken)});
        if(current.acceptedJobId===null || current.requestKey!==requestKey) throw error;
      }
    }
    let result: GenerationQuoteReceipt;
    try {
      result=await this.dependencies.database.transaction(async(client)=>{
        await this.repository.lockActor(client,userId);
        const quote=await this.repository.find(client,userId,organizationId,quoteId,{lock:true,tokenHash:hashQuoteToken(quoteToken)});
        await this.requireScope(client,userId,organizationId);
        if(quote.acceptedJobId !== null){
          if(quote.requestKey !== requestKey) throw new ConflictError('Quote already accepted; reconcile its existing receipt');
          if(agent !== undefined) await new AgentGenerationAdmissionRepository(bindTransaction(client)).assertReplay(client,quote,agent.candidate);
          if(linked !== undefined)await linked.onJobPersisted(client,quote.acceptedJobId);
          return this.repository.receipt(client,userId,organizationId,quoteId);
        }
        this.ensureEnabled();
        assertQuoteMatchesRequiredImageModel(quote.plan, this.dependencies.requiredImageModel);
        if(quote.expiresAt.getTime()<=Date.now()) throw new ConflictError('Generation quote expired; request a new quote');
        await this.repository.assertUnusedRequestKey(client,quote,requestKey);
        const jobId=await this.admit(client,quote,prepared,requestKey,agent);
        if(linked !== undefined)await linked.onJobPersisted(client,jobId);
        return this.repository.receipt(client,userId,organizationId,quoteId);
      });
    } catch(error) {
      if(isUniqueViolation(error)) throw new ConflictError('Generation request is already admitted');
      throw error;
    }
    if (agent === undefined) await this.dispatchSafely(quoteId);
    else { try { await this.dependencies.agentDispatcher?.dispatchQuote(quoteId); } catch { /* Dedicated durable outbox retries the same job ID. */ } }
    return result;
  }
  public async receipt(userId: string, quoteId: string, organizationId: string | null = null): Promise<GenerationQuoteReceipt> {
    let result=await this.dependencies.database.transaction(async(client)=>{
      await this.requireScope(client,userId,organizationId);
      return this.repository.receipt(client,userId,organizationId,quoteId);
    });
    if(result.quote.plan.operation==='entity_import_analysis' && result.quote.acceptedJobId!==null){
      await new PostgresQuotedImportExecutionRepository(this.dependencies.database,this.dependencies.persistenceProfile ?? 'canonical').recoverExpired(1,result.quote.acceptedJobId);
      result=await this.repository.receipt(this.dependencies.database,userId,organizationId,quoteId);
    }
    if(result.quote.acceptedJobId !== null) await this.dispatchSafely(quoteId);
    return result;
  }
  private async admit(client: DatabaseClient, quote: GenerationQuote, prepared: PreparedGenerationQuoteSource, requestKey: string, agent?: AgentAcceptanceContext): Promise<string> {
    const bound=bindTransaction(client);
    const plan=quote.plan;
    const approvedInput=agent === undefined ? undefined : await new AgentGenerationAdmissionRepository(bound).approvedInputs(client,quote,agent.candidate,agent.leaseToken);
    if (approvedInput !== undefined && plan.snapshot.agentInput !== undefined && fingerprintQuoteInput(approvedInput)!==fingerprintQuoteInput(plan.snapshot.agentInput)) throw new ConflictError('Agent image instructions or references changed after the quote');
    if (approvedInput !== undefined && calculateQuotePrice(plan.operation,countAgentGenerationReferences(plan.snapshot,approvedInput))!==plan.amountCredits) throw new ConflictError('Agent reference price differs from the approved quote');
    const jobType=plan.operation === 'entity_import_analysis' ? 'entity_import_analysis'
      : plan.operation === 'page_generate' || plan.operation === 'page_regenerate' ? 'page_generate' : 'entity_generate';
    const job=await new PostgresGenerationJobRepository(bound,this.dependencies.persistenceProfile ?? CANONICAL_REPOSITORY_SCHEMA_PROFILE).createWithAdmission({
      id:randomUUID(),userId:quote.userId,organizationId:quote.organizationId,jobType,
      generationMode:plan.generationMode,creditCost:plan.amountCredits,
      capacityLimits:this.dependencies.capacityLimits ?? DEFAULT_GENERATION_CAPACITY_LIMITS,
      params:{...plan.jobParams,quote_id:quote.id,image_model:plan.imageModel,provider_model_id:plan.providerModelId,
        ...(agent === undefined ? {} : {agent_candidate:toCandidateMarker(agent.candidate),agent_generation_input:approvedInput}),
        ...(plan.imageModel === null ? {} : {provider:'openai'}),
        pricing_version:plan.pricingVersion,quoted_input_revision:plan.inputRevision},
    },async(transactionClient)=>{
      if(agent !== undefined) await new AgentGenerationAdmissionRepository(bound).assertPending(transactionClient,quote,agent.candidate,agent.leaseToken);
      let current=await this.dependencies.resolver.resolve(transactionClient,quote.userId,quote.organizationId,quote.request,prepared);
      if (approvedInput !== undefined && plan.snapshot.agentInput !== undefined) current=withAgentInput(current,approvedInput);
      if(quote.expiresAt.getTime()<=Date.now()) throw new ConflictError('Generation quote expired; request a new quote');
      if(fingerprintQuoteInput(current)!==fingerprintQuoteInput(plan)) throw new ConflictError('Generation inputs or price changed; request a new quote');
    });
    const description=`Quoted ${plan.operation}`;
    if(quote.organizationId === null){
      await new CreditService(new PostgresCreditRepository(bound,bound)).consumeCredits({userId:quote.userId,cost:plan.amountCredits,description,jobId:job.id});
    }else{
      await new OrganizationService(new PostgresOrganizationRepository(bound,bound)).consumeCredits({userId:quote.userId,organizationId:quote.organizationId,
        workId:plan.workId,cost:plan.amountCredits,description,jobId:job.id,eventType:plan.operation==='entity_import_analysis' ? 'entity_import.started' : jobType==='page_generate' ? 'generation.started' : 'entity_generation.started'});
    }
    await this.dependencies.resolver.persistAdmission(client,quote,job.id);
    // Hand off the legacy dispatch obligation atomically; old dispatchers cannot
    // observe a pending agent quote and send it to an official-image worker.
    await this.repository.markAccepted(client,quote.id,job.id,requestKey,agent !== undefined);
    if(agent !== undefined) await new AgentGenerationAdmissionRepository(bound).bindAccepted(client,quote,agent.candidate,job.id,requestKey);
    return job.id;
  }
  private async requireScope(client: DatabaseClient,userId: string,organizationId: string|null): Promise<void> {
    if(organizationId!==null){const bound=bindTransaction(client);await new OrganizationService(new PostgresOrganizationRepository(bound,bound)).requireMembership(organizationId,userId,'generate',client);}
  }
  private ensureEnabled():void {if(!this.dependencies.enabled) throw new ConflictError('Generation quotes are temporarily disabled');}
  private async dispatchSafely(quoteId:string):Promise<void>{
    try{await this.dependencies.dispatcher?.dispatchQuote(quoteId);}catch{/* Durable intent is retried; never roll back or refund a committed acceptance on queue uncertainty. */}
  }
}
function withAgentInput(plan: GenerationQuotePlan, input: AgentGenerationInput): GenerationQuotePlan {
  const referenceCount=countAgentGenerationReferences(plan.snapshot,input);
  const snapshot={...plan.snapshot,agentInput:input};
  return {...plan,snapshot,inputRevision:fingerprintQuoteInput(snapshot),referenceCount,
    amountCredits:calculateQuotePrice(plan.operation,referenceCount),jobParams:{...plan.jobParams,agent_generation_input:input}};
}
export function hashQuoteToken(token:string):string{return createHash('sha256').update(token).digest('hex');}
