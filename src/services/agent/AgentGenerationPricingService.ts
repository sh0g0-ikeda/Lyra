import type { AgentCommand } from '../../domain/agent/AgentCommand.js';
import type { AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import type { AgentProposalPricingPort } from './AgentProposalService.js';

export interface AgentGenerationPricePreviewPort {
  previewAgent(input:{operation:'page_generate'|'page_regenerate'|'entity_preview';referenceCount:number}):{amountCredits:number};
}
export interface AgentGenerationReferenceCountPort {
  count(input: {
    scope: AgentWorkScope;
    command: Extract<AgentCommand, { operation: 'generate_page' | 'generate_reference' }>;
    baseRevision: string;
    dependencies?:Array<{id:string;command:AgentCommand}>;
  }): Promise<number>;
}

/** Keeps proposal pricing on the same server policy used by exact admission. */
export class AgentGenerationPricingService implements AgentProposalPricingPort {
  public constructor(
    private readonly generation: AgentGenerationPricePreviewPort,
    private readonly references: AgentGenerationReferenceCountPort,
    private readonly other: AgentProposalPricingPort,
    private readonly imageModel: string,
    private readonly warm: { requestWarm(): Promise<void> } | null = null,
  ) {}

  public async quote(input: { scope: AgentWorkScope; command: AgentCommand; baseRevision: string; dependencies?:Array<{id:string;command:AgentCommand}> }): Promise<{
    amountCredits: number; generationTerms?: {imageModel:string;amountCredits:number};
  }> {
    if(input.command.operation!=='generate_page'&&input.command.operation!=='generate_reference')return this.other.quote(input);
    const referenceCount=await this.references.count({scope:input.scope,command:input.command,baseRevision:input.baseRevision,dependencies:input.dependencies});
    const preview=this.generation.previewAgent({operation:input.command.operation==='generate_page'?'page_generate':'entity_preview',referenceCount});
    // Do not submit any work or charge while a user considers this quote.
    try { await this.warm?.requestWarm(); } catch { console.warn('[agent-generation] prewarm unavailable'); }
    return {...preview,generationTerms:{imageModel:this.imageModel,amountCredits:preview.amountCredits}};
  }
}
