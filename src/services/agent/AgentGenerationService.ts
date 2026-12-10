import { ConflictError } from '../../domain/errors/index.js';
import type {
  AgentArtifactScope, AgentGenerationQuoteReceipt, PostgresAgentArtifactRepository,
} from '../../repositories/AgentArtifactRepository.js';
import type { AgentGenerationInputRequest } from '../../domain/agent/AgentGenerationInput.js';

export interface AgentCandidateAdmission {
  artifactId: string;
  chatId: string;
  runId: string;
  stepId: string;
  workId: string;
  targetType: 'entity' | 'page';
  targetId: string;
  targetRevision: string;
  sourceArtifactIds: string[];
  regenerationCount: number;
}

export interface AgentGenerationPort {
  issue(userId: string, request: unknown, organizationId?: string | null): Promise<{
    quote: { id: string; plan: { amountCredits: number; inputRevision: string; imageModel: string | null } };
    quoteToken: string;
  }>;
  issueAgent?(userId:string,request:unknown,organizationId:string|null,input:AgentGenerationInputRequest):Promise<{
    quote:{id:string;plan:{amountCredits:number;inputRevision:string;imageModel:string|null}};quoteToken:string;
  }>;
  /** Internal-only acceptance; the implementation persists agentCandidate in job params inside admission TX. */
  accept(input: {
    userId: string;
    quoteId: string;
    quoteToken: string;
    requestKey: string;
    organizationId: string | null;
    leaseToken: string;
    agentCandidate: AgentCandidateAdmission;
  }): Promise<{ quote: { acceptedJobId: string | null } }>;
}

export interface AgentGenerationContext extends AgentArtifactScope { runId: string; stepId: string; leaseToken: string }

const AGENT_QUOTE_ACCEPT_SAFETY_MS=10_000;

export function requiresAgentQuoteRefresh(receipt:Pick<AgentGenerationQuoteReceipt,'acceptedJobId'|'expiresAt'>,now=Date.now()):boolean{
  return receipt.acceptedJobId===null&&receipt.expiresAt.getTime()<=now+AGENT_QUOTE_ACCEPT_SAFETY_MS;
}

/** Quote tokens are persisted server-side and never exposed through the agent API. */
export class AgentGenerationService {
  public constructor(private readonly quotes: AgentGenerationPort, private readonly artifacts: PostgresAgentArtifactRepository) {}

  public async begin(context: AgentGenerationContext, request: unknown, artifactId: string, agentInput?:AgentGenerationInputRequest): Promise<{
    quoteId: string; amountCredits: number; inputRevision: string; imageModel: string | null;
  }> {
    const issued=await this.issue(context,request,artifactId,agentInput);
    await this.artifacts.saveQuoteReceipt(context,{...issued,artifactId});
    return quoteSummary(issued);
  }

  public async refreshExpired(
    context:AgentGenerationContext,
    request:unknown,
    artifactId:string,
    agentInput:AgentGenerationInputRequest|undefined,
    expected:AgentGenerationQuoteReceipt,
  ):Promise<
    {kind:'ready';quote:{quoteId:string;amountCredits:number;inputRevision:string;imageModel:string|null}}
    |{kind:'changed'}
  >{
    const current=await this.artifacts.findQuoteReceiptForArtifact(context,artifactId);
    if(current===null)throw new ConflictError('Approved generation quote is unavailable');
    if(current.quoteId!==expected.quoteId){
      return sameQuoteTerms(current,expected)?{kind:'ready',quote:quoteSummary(current)}:{kind:'changed'};
    }
    if(!requiresAgentQuoteRefresh(current))return{kind:'ready',quote:quoteSummary(current)};
    const issued=await this.issue(context,request,artifactId,agentInput);
    if(!sameQuoteTerms(issued,expected))return{kind:'changed'};
    await this.artifacts.saveQuoteReceipt(context,{...issued,artifactId});
    return{kind:'ready',quote:quoteSummary(issued)};
  }

  private async issue(context:AgentGenerationContext,request:unknown,artifactId:string,agentInput?:AgentGenerationInputRequest):Promise<{
    quoteId:string;quoteToken:string;amountCredits:number;inputRevision:string;imageModel:string|null;
  }>{
    const artifact = await this.artifacts.findScoped(context,artifactId);
    if (artifact.runId !== context.runId || artifact.stepId !== context.stepId || artifact.targetRevision === null) {
      throw new ConflictError('Image candidate does not match the generation step');
    }
    if(agentInput!==undefined&&this.quotes.issueAgent===undefined)throw new ConflictError('Agent generation quote input is not configured');
    const issued = agentInput===undefined
      ? await this.quotes.issue(context.actorUserId,request,context.organizationId)
      : await this.quotes.issueAgent!(context.actorUserId,request,context.organizationId,agentInput);
    return{quoteId:issued.quote.id,quoteToken:issued.quoteToken,amountCredits:issued.quote.plan.amountCredits,
      inputRevision:issued.quote.plan.inputRevision,imageModel:issued.quote.plan.imageModel};
  }

  public async accept(context: AgentGenerationContext, input: {
    quoteId: string; requestKey: string; artifactId: string;
  }): Promise<{ jobId: string }> {
    const [receipt,artifact] = await Promise.all([
      this.artifacts.findQuoteReceipt(context,input.quoteId),
      this.artifacts.findScoped(context,input.artifactId),
    ]);
    if (receipt.artifactId !== input.artifactId || artifact.runId !== context.runId || artifact.stepId !== context.stepId
      || artifact.targetType === null || artifact.targetId === null || artifact.generationInputRevision !== receipt.inputRevision) {
      throw new ConflictError('Approved generation quote does not match its candidate');
    }
    if (artifact.targetRevision === null) throw new ConflictError('Image candidate has no adoption revision');
    if (receipt.acceptedJobId !== null) {
      if (receipt.requestKey !== input.requestKey) throw new ConflictError('Generation quote was accepted by another request');
      return { jobId:receipt.acceptedJobId };
    }
    if(requiresAgentQuoteRefresh(receipt))throw new ConflictError('Approved generation quote expired before acceptance');
    const accepted = await this.quotes.accept({
      userId:context.actorUserId,quoteId:input.quoteId,quoteToken:receipt.quoteToken,requestKey:input.requestKey,
      organizationId:context.organizationId,leaseToken:context.leaseToken,
      agentCandidate:{
        artifactId:artifact.id,chatId:context.chatId,runId:context.runId,stepId:context.stepId,workId:context.workId,
        targetType:artifact.targetType,targetId:artifact.targetId,targetRevision:artifact.targetRevision,
        sourceArtifactIds:artifact.sourceArtifactIds,regenerationCount:artifact.regenerationCount,
      },
    });
    if (accepted.quote.acceptedJobId === null) throw new ConflictError('Generation admission did not create a job');
    await this.artifacts.bindAcceptedGeneration(context,{
      quoteId:input.quoteId,requestKey:input.requestKey,artifactId:input.artifactId,jobId:accepted.quote.acceptedJobId,
    });
    return { jobId:accepted.quote.acceptedJobId };
  }

  public async poll(context: AgentArtifactScope, artifactId: string) {
    return this.artifacts.findScoped(context,artifactId);
  }
}

function quoteSummary(input:Pick<AgentGenerationQuoteReceipt,'quoteId'|'amountCredits'|'inputRevision'|'imageModel'>):{
  quoteId:string;amountCredits:number;inputRevision:string;imageModel:string|null;
}{
  return{quoteId:input.quoteId,amountCredits:input.amountCredits,inputRevision:input.inputRevision,imageModel:input.imageModel};
}

function sameQuoteTerms(
  left:Pick<AgentGenerationQuoteReceipt,'amountCredits'|'inputRevision'|'imageModel'>,
  right:Pick<AgentGenerationQuoteReceipt,'amountCredits'|'inputRevision'|'imageModel'>,
):boolean{
  return left.amountCredits===right.amountCredits&&left.inputRevision===right.inputRevision&&left.imageModel===right.imageModel;
}
