import { AppError, ValidationError } from '../errors/index.js';

export const ORIHIME_PERCENT_PER_LYRA_CREDIT = 1;
export const ORIHIME_FULL_BALANCE_CREDITS = 100;
export const ORIHIME_DEFAULT_MARGIN_BASIS_POINTS = 1_500;
export const ORIHIME_LEGACY_FULL_BALANCE_CREDITS = 10;
export const ORIHIME_LEGACY_INITIAL_PROMO_CREDITS = 5;
const BASIS_POINTS = 10_000n;
const ONE_MILLION = 1_000_000n;

export class OrihimeBudgetInsufficientError extends AppError {
  public constructor(message = 'Orihime balance is insufficient') {
    super('ORIHIME_BUDGET_INSUFFICIENT', message, 402);
  }
}

export const ORIHIME_BUDGET_LIMIT_MESSAGE = 'この残高では必要なAI利用費を確保できないため停止しました。残量設定画面で手動チャージを追加するか、停止して処理対象を小さくしてください。';

/** Insufficient economic capacity, distinct from a refillable empty gauge. */
export class OrihimeBudgetLimitError extends OrihimeBudgetInsufficientError {
  public readonly budgetLimit = true;
  public constructor() { super(ORIHIME_BUDGET_LIMIT_MESSAGE); }
}

export const ORIHIME_OUTPUT_INCOMPLETE_MESSAGE = 'AIの出力が上限に達したため処理を中断しました。この依頼はチャージでは再開できません。一度停止して対象を小さくした新しい依頼を送ってください。完了済みの作業と精算済みの利用費は保持されています。';

/** A settled response cannot be repaired by replenishing funds or replaying it. */
export class OrihimeOutputIncompleteError extends OrihimeBudgetInsufficientError {
  public readonly outputIncomplete = true;
  public constructor() { super(ORIHIME_OUTPUT_INCOMPLETE_MESSAGE); }
}

export interface OrihimeOutputBudget {
  inputTokens: number;
  requestedOutputTokens: number;
  minimumOutputTokens: number;
  rate: OrihimeModelRateBand;
  fxMicroJpyPerUsd: bigint;
  surchargeBasisPoints: number;
}

export function calculateOrihimeReservationCost(input: OrihimeOutputBudget, outputTokens: number): bigint {
  assertTokenCount(input.minimumOutputTokens, 'Orihime minimum output');
  assertTokenCount(input.requestedOutputTokens, 'Orihime requested output');
  if (input.minimumOutputTokens < 1 || input.requestedOutputTokens < input.minimumOutputTokens) {
    throw new ValidationError('Orihime output limits are invalid');
  }
  const maximumInputRate = [input.rate.uncachedInputMicroUsdPerMillion, input.rate.cachedReadMicroUsdPerMillion,
    input.rate.cacheWrite30mMicroUsdPerMillion ?? 0n, input.rate.cacheWrite12hMicroUsdPerMillion ?? 0n]
    .reduce((maximum, value) => value > maximum ? value : maximum, 0n);
  return calculateProviderCostMicroJpy({usage:{inputTokens:input.inputTokens,outputTokens,cachedReadTokens:0,cacheWrite30mTokens:0,cacheWrite12hTokens:0},
    rate:{...input.rate,uncachedInputMicroUsdPerMillion:maximumInputRate},fxMicroJpyPerUsd:input.fxMicroJpyPerUsd,
    surchargeBasisPoints:input.surchargeBasisPoints}).costMicroJpy;
}

/** Uses the identical rounded tariff as settlement; never rounds affordable output up. */
export function selectAffordableOrihimeOutput(input: OrihimeOutputBudget, availableMicroJpy: bigint): {maxOutputTokens:number;maximumCostMicroJpy:bigint}|null {
  if (calculateOrihimeReservationCost(input,input.minimumOutputTokens) > availableMicroJpy) return null;
  let low=input.minimumOutputTokens; let high=input.requestedOutputTokens;
  while(low<high){const middle=low+Math.ceil((high-low)/2);
    if(calculateOrihimeReservationCost(input,middle)<=availableMicroJpy)low=middle;else high=middle-1;}
  return {maxOutputTokens:low,maximumCostMicroJpy:calculateOrihimeReservationCost(input,low)};
}

export class OrihimePricingUnavailableError extends AppError {
  public constructor(message = 'Orihime pricing is unavailable') {
    super('ORIHIME_PRICING_UNAVAILABLE', message, 503);
  }
}

export class OrihimeBudgetHeldError extends AppError {
  public constructor(message = 'Orihime cost is held for reconciliation') {
    super('ORIHIME_BUDGET_HELD', message, 409);
  }
}

export interface OrihimeModelRateBand {
  maximumInputTokens: number | null;
  uncachedInputMicroUsdPerMillion: bigint;
  cachedReadMicroUsdPerMillion: bigint;
  cacheWrite30mMicroUsdPerMillion: bigint | null;
  cacheWrite12hMicroUsdPerMillion: bigint | null;
  outputMicroUsdPerMillion: bigint;
}

export interface OrihimeModelRateDefinition {
  bands: readonly OrihimeModelRateBand[];
}

export type OrihimeModelRateCatalog = Readonly<Record<string, OrihimeModelRateDefinition>>;

export interface OrihimeTokenUsage {
  inputTokens: number;
  cachedReadTokens: number;
  cacheWrite30mTokens: number;
  cacheWrite12hTokens: number;
  outputTokens: number;
}

export const GPT_6_1_TERRA_STANDARD_RATES: OrihimeModelRateDefinition = {
  bands: [
    {
      maximumInputTokens: 272_000,
      uncachedInputMicroUsdPerMillion: 1_000_000n,
      cachedReadMicroUsdPerMillion: 50_000n,
      cacheWrite30mMicroUsdPerMillion: 1_250_000n,
      cacheWrite12hMicroUsdPerMillion: 2_500_000n,
      outputMicroUsdPerMillion: 5_000_000n,
    },
    {
      maximumInputTokens: null,
      uncachedInputMicroUsdPerMillion: 2_000_000n,
      cachedReadMicroUsdPerMillion: 100_000n,
      cacheWrite30mMicroUsdPerMillion: 2_500_000n,
      cacheWrite12hMicroUsdPerMillion: 5_000_000n,
      outputMicroUsdPerMillion: 7_500_000n,
    },
  ],
};

export const ORIHIME_STANDARD_MODEL_RATES: OrihimeModelRateCatalog = {
  'gpt-6.1-terra': GPT_6_1_TERRA_STANDARD_RATES,
  'gpt-6.1-sol': twoBandRates(2, 10, 0.1, 2.5, 5, 4, 15, 0.2, 5, 10),
  'gpt-6-luna': twoBandRates(0.1, 0.5, 0.01, 0.125, 0.25, 0.2, 0.75, 0.02, 0.25, 0.5),
  'gpt-5.6-terra': twoBandRates(2, 12, 0.2, 2.5, 5, 4, 18, 0.4, 5, 10),
  'gpt-5.6-luna': twoBandRates(0.2, 1.2, 0.02, 0.25, 0.5, 0.4, 1.8, 0.04, 0.5, 1),
  'gpt-5': legacyRate(1.25, 10, 0.125),
  'gpt-5.4-mini': legacyRate(0.75, 4.5, 0.075),
  'gpt-4o-2024-08-06': legacyRate(2.5, 10, 1.25),
};

export function mintPaidCostCapMicroJpy(revenueMicroJpy: bigint, marginBasisPoints: number): bigint {
  if (revenueMicroJpy < 0n) throw new ValidationError('Orihime revenue must not be negative');
  assertBasisPoints(marginBasisPoints, 'Orihime margin');
  return revenueMicroJpy * (BASIS_POINTS - BigInt(marginBasisPoints)) / BASIS_POINTS;
}

export function creditsRequiredForFullRefill(input: {
  availableCreditMicrounits: bigint;
  fullBalanceCredits?: number;
}): { credits: number; resultingAvailableCreditMicrounits: bigint } {
  assertNonnegative(input.availableCreditMicrounits, 'Orihime available credit basis');
  const fullBalanceCredits = input.fullBalanceCredits ?? ORIHIME_FULL_BALANCE_CREDITS;
  if (!Number.isSafeInteger(fullBalanceCredits) || fullBalanceCredits < 1
    || fullBalanceCredits > ORIHIME_FULL_BALANCE_CREDITS) {
    throw new ValidationError('Orihime full balance credit count is invalid');
  }
  const full = BigInt(fullBalanceCredits) * ONE_MILLION;
  if (input.availableCreditMicrounits >= full) {
    return { credits: 0, resultingAvailableCreditMicrounits: input.availableCreditMicrounits };
  }
  const credits = Number(ceilDiv(full - input.availableCreditMicrounits, ONE_MILLION));
  if (!Number.isSafeInteger(credits) || credits < 1 || credits > fullBalanceCredits) {
    throw new ValidationError('Orihime refill credit count is invalid');
  }
  return {
    credits,
    resultingAvailableCreditMicrounits: input.availableCreditMicrounits + BigInt(credits) * ONE_MILLION,
  };
}

export function resolveModelRate(
  catalog: OrihimeModelRateCatalog,
  model: string,
  inputTokens: number,
): OrihimeModelRateBand {
  assertTokenCount(inputTokens, 'Orihime input tokens');
  const definition = catalog[model];
  if (definition === undefined || definition.bands.length === 0) {
    throw new OrihimePricingUnavailableError(`Orihime pricing is unavailable for model ${model}`);
  }
  validateRateBands(definition.bands);
  const rate = definition.bands.find((band) => band.maximumInputTokens === null || inputTokens <= band.maximumInputTokens);
  if (rate === undefined) throw new OrihimePricingUnavailableError(`Orihime pricing is unavailable for model ${model}`);
  return rate;
}

export function calculateProviderCostMicroJpy(input: {
  usage: OrihimeTokenUsage;
  rate: OrihimeModelRateBand;
  fxMicroJpyPerUsd: bigint;
  surchargeBasisPoints: number;
}): { costMicroUsd: bigint; costMicroJpy: bigint } {
  validateUsage(input.usage);
  validateRate(input.rate);
  if (input.fxMicroJpyPerUsd <= 0n) throw new ValidationError('Orihime FX rate must be positive');
  if (!Number.isSafeInteger(input.surchargeBasisPoints) || input.surchargeBasisPoints < 0) {
    throw new ValidationError('Orihime pricing surcharge is invalid');
  }
  const categorized = input.usage.cachedReadTokens
    + input.usage.cacheWrite30mTokens
    + input.usage.cacheWrite12hTokens;
  if (categorized > input.usage.inputTokens) {
    throw new ValidationError('Orihime categorized input tokens exceed total input');
  }
  const uncached = input.usage.inputTokens - categorized;
  const rawMicroUsd =
    tokenCost(uncached, input.rate.uncachedInputMicroUsdPerMillion)
    + tokenCost(input.usage.cachedReadTokens, input.rate.cachedReadMicroUsdPerMillion)
    + cacheWriteCost(input.usage.cacheWrite30mTokens, input.rate.cacheWrite30mMicroUsdPerMillion, '30-minute')
    + cacheWriteCost(input.usage.cacheWrite12hTokens, input.rate.cacheWrite12hMicroUsdPerMillion, '12-hour')
    + tokenCost(input.usage.outputTokens, input.rate.outputMicroUsdPerMillion);
  const costMicroUsd = ceilDiv(
    rawMicroUsd * (BASIS_POINTS + BigInt(input.surchargeBasisPoints)),
    BASIS_POINTS,
  );
  const costMicroJpy = ceilDiv(costMicroUsd * input.fxMicroJpyPerUsd, ONE_MILLION);
  return { costMicroUsd, costMicroJpy };
}

function tokenCost(tokens: number, rateMicroUsdPerMillion: bigint): bigint {
  return ceilDiv(BigInt(tokens) * rateMicroUsdPerMillion, ONE_MILLION);
}

function cacheWriteCost(tokens: number, rateMicroUsdPerMillion: bigint | null, label: string): bigint {
  if (tokens === 0) return 0n;
  if (rateMicroUsdPerMillion === null) {
    throw new OrihimePricingUnavailableError(`Orihime ${label} cache-write pricing is unavailable for this model`);
  }
  return tokenCost(tokens, rateMicroUsdPerMillion);
}

function validateUsage(usage: OrihimeTokenUsage): void {
  assertTokenCount(usage.inputTokens, 'Orihime input tokens');
  assertTokenCount(usage.cachedReadTokens, 'Orihime cached read tokens');
  assertTokenCount(usage.cacheWrite30mTokens, 'Orihime 30-minute cache write tokens');
  assertTokenCount(usage.cacheWrite12hTokens, 'Orihime 12-hour cache write tokens');
  assertTokenCount(usage.outputTokens, 'Orihime output tokens');
}

function validateRateBands(bands: readonly OrihimeModelRateBand[]): void {
  let previous = 0;
  for (const [index, band] of bands.entries()) {
    validateRate(band);
    if (band.maximumInputTokens === null) {
      if (index !== bands.length - 1) throw new ValidationError('Orihime unbounded pricing band must be last');
      continue;
    }
    if (!Number.isSafeInteger(band.maximumInputTokens) || band.maximumInputTokens <= previous) {
      throw new ValidationError('Orihime pricing bands are invalid');
    }
    previous = band.maximumInputTokens;
  }
}

function validateRate(rate: OrihimeModelRateBand): void {
  for (const value of [
    rate.uncachedInputMicroUsdPerMillion,
    rate.cachedReadMicroUsdPerMillion,
    rate.cacheWrite30mMicroUsdPerMillion,
    rate.cacheWrite12hMicroUsdPerMillion,
    rate.outputMicroUsdPerMillion,
  ]) {
    if (value !== null && value < 0n) throw new ValidationError('Orihime model pricing must not be negative');
  }
}

function twoBandRates(
  shortInput: number, shortOutput: number, shortCached: number, shortWrite30m: number, shortWrite12h: number,
  longInput: number, longOutput: number, longCached: number, longWrite30m: number, longWrite12h: number,
): OrihimeModelRateDefinition {
  return { bands: [
    rateBand(272_000, shortInput, shortOutput, shortCached, shortWrite30m, shortWrite12h),
    rateBand(null, longInput, longOutput, longCached, longWrite30m, longWrite12h),
  ] };
}

function legacyRate(input: number, output: number, cached: number): OrihimeModelRateDefinition {
  return { bands: [rateBand(null, input, output, cached, null, null)] };
}

function rateBand(
  maximumInputTokens: number | null,
  input: number,
  output: number,
  cached: number,
  write30m: number | null,
  write12h: number | null,
): OrihimeModelRateBand {
  return {
    maximumInputTokens,
    uncachedInputMicroUsdPerMillion: dollarsToMicroUsd(input),
    cachedReadMicroUsdPerMillion: dollarsToMicroUsd(cached),
    cacheWrite30mMicroUsdPerMillion: write30m === null ? null : dollarsToMicroUsd(write30m),
    cacheWrite12hMicroUsdPerMillion: write12h === null ? null : dollarsToMicroUsd(write12h),
    outputMicroUsdPerMillion: dollarsToMicroUsd(output),
  };
}

function dollarsToMicroUsd(value: number): bigint {
  const scaled = value * 1_000_000;
  if (!Number.isSafeInteger(scaled) || scaled < 0) throw new ValidationError('Orihime model pricing is invalid');
  return BigInt(scaled);
}

function assertTokenCount(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new ValidationError(`${label} is invalid`);
}

function assertBasisPoints(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > Number(BASIS_POINTS)) {
    throw new ValidationError(`${label} basis points are invalid`);
  }
}

function assertNonnegative(value: bigint, label: string): void {
  if (value < 0n) throw new ValidationError(`${label} must not be negative`);
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) throw new ValidationError('Orihime division inputs are invalid');
  return numerator === 0n ? 0n : (numerator + denominator - 1n) / denominator;
}
