import {
  calculateOrihimeReservationCost, calculateProviderCostMicroJpy, ORIHIME_STANDARD_MODEL_RATES, resolveModelRate,
  OrihimePricingUnavailableError, type OrihimeTokenUsage,
} from '../../domain/agent/OrihimeBudget.js';
import type { OrihimeBudgetScope } from '../../repositories/OrihimeBudgetRepository.js';
import type { OrihimeBudgetService } from '../../services/agent/OrihimeBudgetService.js';
import type { OpenAIMeteringPort, OpenAIMeteringReservation } from './OpenAIMetering.js';

export interface OrihimeProviderPricing {
  fxMicroJpyPerUsd: bigint;
  surchargeBasisPoints: number;
  verifiedAt: Date;
  validUntil: Date;
  version: string;
}

interface ReservedCall { model: string; }
export interface OrihimeProviderSettlement {
  actualCostMicroJpy: bigint;
  usage: Readonly<Record<string, unknown>>;
  requestId: string | null;
}
export interface OrihimeMeterPersistence {
  executionJobId?: string;
  executionStepId?: string;
  executionLeaseToken?: string;
  beforeSettle?: (reservation: OpenAIMeteringReservation, response: Parameters<OpenAIMeteringPort['settle']>[1], settlement: OrihimeProviderSettlement) => Promise<void>;
}

/** Only the trusted v2 run context installs this adapter. The ordinary editor
 * and image-generation endpoints retain their existing accounting behavior. */
export class OrihimeOpenAIMeter implements OpenAIMeteringPort {
  private readonly calls = new Map<string, ReservedCall>();

  public constructor(
    private readonly budget: Pick<OrihimeBudgetService, 'reserve' | 'settle' | 'hold' | 'release'>,
    private readonly scope: OrihimeBudgetScope,
    private readonly runId: string,
    private readonly pricing: OrihimeProviderPricing,
    private readonly now: () => Date = () => new Date(),
    private readonly persistence: OrihimeMeterPersistence = {},
  ) {}

  public async reserve(input: Parameters<OpenAIMeteringPort['reserve']>[0]): Promise<OpenAIMeteringReservation> {
    this.requirePricing();
    const request = input.request;
    if (typeof request.model !== 'string' || request.service_tier !== 'default') unavailable();
    const model = request.model as string;
    const outputTokens = count(request.max_output_tokens);
    if (outputTokens < 1) unavailable();
    // Hosted tools have separate fees; the manga harness only exposes its own
    // function tools, whose token usage is covered by this reservation.
    if (request.tools !== undefined && (!Array.isArray(request.tools)
      || request.tools.some((tool: unknown) => record(tool)?.type !== 'function'))) unavailable();
    resolveModelRate(ORIHIME_STANDARD_MODEL_RATES, model, 0);
    const inputTokens = count(await input.countInputTokens());
    const rate = resolveModelRate(ORIHIME_STANDARD_MODEL_RATES, model, inputTokens);
    const outputBudget = {inputTokens,requestedOutputTokens:outputTokens,
      minimumOutputTokens:input.minimumOutputTokens ?? outputTokens,rate,
      fxMicroJpyPerUsd:this.pricing.fxMicroJpyPerUsd,surchargeBasisPoints:this.pricing.surchargeBasisPoints};
    const maximumCostMicroJpy = calculateOrihimeReservationCost(outputBudget,outputTokens);
    const result = await this.budget.reserve(this.scope, {
      runId: this.runId, callId: input.callId, attempt: input.attempt,
      ...(this.persistence.executionJobId === undefined ? {} : { executionJobId: this.persistence.executionJobId }),
      ...(this.persistence.executionStepId === undefined ? {} : { executionStepId: this.persistence.executionStepId, executionLeaseToken: this.persistence.executionLeaseToken }),
      maximumCostMicroJpy, outputBudget, model,
      rateMetadata: { version: this.pricing.version, model, service_tier: 'default', input_tokens: inputTokens,
        max_output_tokens: outputTokens, fx_micro_jpy_per_usd: this.pricing.fxMicroJpyPerUsd.toString(),
        surcharge_basis_points: this.pricing.surchargeBasisPoints,
        verified_at: this.pricing.verifiedAt.toISOString(), valid_until: this.pricing.validUntil.toISOString(),
        rate: Object.fromEntries(Object.entries(rate).map(([key, value]) => [key, typeof value === 'bigint' ? value.toString() : value])) },
    });
    this.calls.set(result.id, { model });
    return { id: result.id, ...(result.effectiveMaxOutputTokens === undefined ? {} : {effectiveMaxOutputTokens:result.effectiveMaxOutputTokens}) };
  }

  public async settle(reservation: OpenAIMeteringReservation, input: Parameters<OpenAIMeteringPort['settle']>[1]): Promise<void> {
    const call = this.calls.get(reservation.id);
    if (call === undefined) unavailable();
    const body = record(input.body);
    if (body === null || (body.service_tier !== undefined && body.service_tier !== 'default')) unavailable();
    const rate = resolveModelRate(ORIHIME_STANDARD_MODEL_RATES, call!.model, count(record(body.usage)?.input_tokens));
    const usage = parseOrihimeProviderUsage(body.usage,
      rate.cacheWrite30mMicroUsdPerMillion !== null || rate.cacheWrite12hMicroUsdPerMillion !== null);
    const actual = calculateProviderCostMicroJpy({ usage, rate,
      fxMicroJpyPerUsd: this.pricing.fxMicroJpyPerUsd, surchargeBasisPoints: this.pricing.surchargeBasisPoints });
    const settlement: OrihimeProviderSettlement = { actualCostMicroJpy: actual.costMicroJpy,
      usage: { ...usage, provider_model: typeof body.model === 'string' ? body.model.slice(0, 256) : call!.model,
        cost_micro_usd: actual.costMicroUsd.toString(), pricing_version: this.pricing.version }, requestId: input.requestId };
    await this.persistence.beforeSettle?.(reservation, input, settlement);
    await this.budget.settle(this.scope, reservation.id, settlement);
  }

  public async release(reservation: OpenAIMeteringReservation, input: Parameters<OpenAIMeteringPort['release']>[1]): Promise<void> {
    await this.budget.release(this.scope, reservation.id, { reason: 'provider_rejected', status: input.status });
  }

  public async hold(reservation: OpenAIMeteringReservation, input: Parameters<OpenAIMeteringPort['hold']>[1]): Promise<void> {
    await this.budget.hold(this.scope, reservation.id, input);
  }

  private requirePricing(): void {
    const now = this.now().getTime();
    if (!Number.isFinite(now) || !Number.isFinite(this.pricing.verifiedAt.getTime())
      || !Number.isFinite(this.pricing.validUntil.getTime()) || now < this.pricing.verifiedAt.getTime()
      || now > this.pricing.validUntil.getTime() || this.pricing.fxMicroJpyPerUsd <= 0n
      || !Number.isSafeInteger(this.pricing.surchargeBasisPoints) || this.pricing.surchargeBasisPoints < 0
      || this.pricing.version.trim().length === 0) unavailable();
  }
}

export function parseOrihimeProviderUsage(value: unknown, requireCacheDetails = false): OrihimeTokenUsage {
  const usage = record(value);
  if (usage === null) unavailable();
  const details = usage!.input_tokens_details === undefined ? {} : record(usage!.input_tokens_details);
  if (details === null) unavailable();
  if (requireCacheDetails && (details.cached_tokens === undefined || details.cache_write_tokens === undefined)) unavailable();
  const writes = details!.cache_write_tokens_details === undefined ? {} : record(details!.cache_write_tokens_details);
  if (writes === null) unavailable();
  const inputTokens = count(usage!.input_tokens);
  const outputTokens = count(usage!.output_tokens);
  const cachedReadTokens = count(details!.cached_tokens ?? 0);
  const cacheWriteTokens = count(details!.cache_write_tokens ?? 0);
  const cacheWrite30mTokens = count(writes!.ttl_30m_tokens ?? 0);
  const cacheWrite12hTokens = count(writes!.ttl_12h_tokens ?? 0);
  if (cacheWriteTokens !== cacheWrite30mTokens + cacheWrite12hTokens
    || cachedReadTokens + cacheWriteTokens > inputTokens) unavailable();
  return { inputTokens, outputTokens, cachedReadTokens, cacheWrite30mTokens, cacheWrite12hTokens };
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) unavailable();
  return value as number;
}

function unavailable(): never { throw new OrihimePricingUnavailableError('Orihime provider cost cannot be verified'); }
