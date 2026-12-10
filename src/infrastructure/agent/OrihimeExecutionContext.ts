import type { OrihimeStepProviderResultStore } from '../../repositories/OrihimeStepProviderResultRepository.js';
import { OrihimeStepOpenAIMeter, withOrihimeStepReplayExecution } from '../openai/OrihimeStepOpenAIMeter.js';
import { ConfigurationError } from '../../domain/errors/index.js';
import {
  ORIHIME_DEFAULT_MARGIN_BASIS_POINTS,
  OrihimePricingUnavailableError,
} from '../../domain/agent/OrihimeBudget.js';
import type { Env } from '../../lib/env.js';
import type { AgentExecutionContextPort } from '../../services/agent/AgentRunProcessor.js';
import type { OrihimeBudgetPolicyConfig, OrihimeBudgetService } from '../../services/agent/OrihimeBudgetService.js';
import { withOpenAIMetering } from '../openai/OpenAIMetering.js';
import { OrihimeOpenAIMeter, type OrihimeProviderPricing } from '../openai/OrihimeOpenAIMeter.js';

export class OrihimeExecutionContext implements AgentExecutionContextPort {
  public constructor(private readonly budget: OrihimeBudgetService | undefined, private readonly pricing: OrihimeProviderPricing | undefined, private readonly stepResults?: OrihimeStepProviderResultStore) {}

  public async run<T>(context: Parameters<AgentExecutionContextPort['run']>[0], operation: () => Promise<T>): Promise<T> {
    if (context.protocolVersion === 1 && !context.metered && context.trustedOrigin === null) return operation();
    if (context.protocolVersion !== 2 || !context.metered || context.trustedOrigin !== 'orihime_v2'
      || this.budget === undefined || this.pricing === undefined) {
      throw new OrihimePricingUnavailableError('Orihime metering is unavailable for this run');
    }
    const scope = { actorUserId: context.actorUserId, organizationId: context.organizationId };
    const budget = this.budget; const pricing = this.pricing; const store = this.stepResults;
    return withOrihimeStepReplayExecution({
      meter: (stepId, leaseToken) => {
        if (store === undefined) throw new OrihimePricingUnavailableError('Orihime synchronous replay storage is unavailable');
        return new OrihimeStepOpenAIMeter(budget, { ...scope, runId: context.runId, stepId, leaseToken }, pricing, store);
      },
      canResume: (stepId, leaseToken) => store?.canResume({ ...scope, runId: context.runId, stepId, leaseToken }) ?? Promise.resolve(false),
    }, () => withOpenAIMetering(new OrihimeOpenAIMeter(budget, scope, context.runId, pricing), operation));
  }
}

export function createOrihimeRuntimeConfig(environment: Env): { budget: OrihimeBudgetPolicyConfig; provider: OrihimeProviderPricing } | undefined {
  if (!environment.ORIHIME_ENABLED && !environment.ORIHIME_DRAIN_ENABLED) return undefined;
  if ((!environment.WORK_CHAT_AGENT_ENABLED && !environment.WORK_CHAT_AGENT_DRAIN_ENABLED)
    || (environment.ORIHIME_ENABLED && !environment.WORK_CHAT_AGENT_ENABLED)
    || environment.ORIHIME_CREDIT_REVENUE_FLOOR_MICRO_JPY === undefined
    || environment.ORIHIME_PROVIDER_FX_MICRO_JPY_PER_USD === undefined
    || environment.ORIHIME_PRICING_VERIFIED_AT === undefined || environment.ORIHIME_PRICING_VALID_UNTIL === undefined
    || environment.ORIHIME_PRICING_VERSION === undefined) {
    throw new ConfigurationError('Orihime requires its agent runtime and verified credit, provider and FX pricing');
  }
  const verifiedAt = new Date(environment.ORIHIME_PRICING_VERIFIED_AT);
  const validUntil = new Date(environment.ORIHIME_PRICING_VALID_UNTIL);
  if (!Number.isFinite(verifiedAt.getTime()) || !Number.isFinite(validUntil.getTime()) || validUntil < verifiedAt) {
    throw new ConfigurationError('Orihime pricing verification window is invalid');
  }
  // Freshness is enforced before spending, not at application startup: expiry
  // cannot take the released mobile API or ordinary editor offline.
  return {
    budget: { verifiedRevenueFloorMicroJpyPerCredit: BigInt(environment.ORIHIME_CREDIT_REVENUE_FLOOR_MICRO_JPY),
      marginBasisPoints: ORIHIME_DEFAULT_MARGIN_BASIS_POINTS, initialPromoCredits: 50,
      pricingVersion: environment.ORIHIME_PRICING_VERSION, verifiedAt, validUntil },
    provider: { fxMicroJpyPerUsd: BigInt(environment.ORIHIME_PROVIDER_FX_MICRO_JPY_PER_USD),
      surchargeBasisPoints: environment.ORIHIME_PROVIDER_SURCHARGE_BPS,
      version: environment.ORIHIME_PRICING_VERSION, verifiedAt, validUntil },
  };
}
