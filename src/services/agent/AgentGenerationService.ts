import { ConflictError } from '../../domain/errors/index.js';
import type { AgentArtifactScope, PostgresAgentArtifactRepository } from '../../repositories/AgentArtifactRepository.js';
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

/** Quote tokens are persisted server-side and never exposed through the agent API. */
export class AgentGenerationService {
  public constructor(private readonly quotes: AgentGenerationPort, private readonly artifacts: PostgresAgentArtifactRepository) {}

  public async begin(context: AgentGenerationContext, request: unknown, artifactId: string, agentInput?:AgentGenerationInputRequest): Promise<{
    quoteId: string; amountCredits: number; inputRevision: string; imageModel: string | null;
  }> {
    const artifact = await this.artifacts.findScoped(context,artifactId);
    if (artifact.runId !== context.runId || artifact.stepId !== context.stepId || artifact.targetRevision === null) {
      throw new ConflictError('Image candidate does not match the generation step');
    }
    if(agentInput!==undefined&&this.quotes.issueAgent===undefined)throw new ConflictError('Agent generation quote input is not configured');
    const issued = agentInput===undefined
      ? await this.quotes.issue(context.actorUserId,request,context.organizationId)
      : await this.quotes.issueAgent!(context.actorUserId,request,context.organizationId,agentInput);
    await this.artifacts.saveQuoteReceipt(context,{
      quoteId:issued.quote.id,quoteToken:issued.quoteToken,artifactId,
      amountCredits:issued.quote.plan.amountCredits,inputRevision:issued.quote.plan.inputRevision,imageModel:issued.quote.plan.imageModel,
    });
    return { quoteId:issued.quote.id,amountCredits:issued.quote.plan.amountCredits,
      inputRevision:issued.quote.plan.inputRevision,imageModel:issued.quote.plan.imageModel };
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
