import { OrihimeJobOpenAIMeter } from '../openai/OrihimeJobOpenAIMeter.js';
import { withOpenAIMetering } from '../openai/OpenAIMetering.js';
import type { OrihimeProviderPricing } from '../openai/OrihimeOpenAIMeter.js';
import type { OrihimeJobProviderResultStore } from '../../repositories/OrihimeJobProviderResultRepository.js';
import type { OrihimeBudgetService } from '../../services/agent/OrihimeBudgetService.js';
import type {
  OrihimeCreativeJobContext,
  OrihimeCreativeJobRuntimePort,
} from '../../services/agent/OrihimeCreativeJobExecution.js';

export class OrihimeCreativeJobRuntime implements OrihimeCreativeJobRuntimePort {
  public constructor(
    private readonly budget: Pick<OrihimeBudgetService, 'reserve' | 'settle' | 'hold' | 'release'>,
    private readonly pricing: OrihimeProviderPricing,
    private readonly store: OrihimeJobProviderResultStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public run<T>(context: OrihimeCreativeJobContext, operation: () => Promise<T>): Promise<T> {
    const meter = new OrihimeJobOpenAIMeter(this.budget, {
      actorUserId: context.actorUserId,
      organizationId: context.organizationId,
      runId: context.runId,
      jobId: context.jobId,
    }, this.pricing, this.store, this.now);
    return withOpenAIMetering(meter, operation);
  }
}
