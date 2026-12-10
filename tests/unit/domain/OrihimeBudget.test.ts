import { describe, expect, it } from 'vitest';
import {
  calculateProviderCostMicroJpy,
  creditsRequiredForFullRefill,
  mintPaidCostCapMicroJpy,
  ORIHIME_STANDARD_MODEL_RATES,
  resolveModelRate,
  type OrihimeModelRateCatalog,
} from '../../../src/domain/agent/OrihimeBudget.js';

const rates: OrihimeModelRateCatalog = {
  'gpt-6.1-terra': {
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
  },
};

describe('OrihimeBudget', () => {
  it('15%粗利を残すpaid cost capをmicro JPYで切り捨てる', () => {
    expect(mintPaidCostCapMicroJpy(10_000_000n, 1_500)).toBe(8_500_000n);
    expect(mintPaidCostCapMicroJpy(1n, 3_000)).toBe(0n);
  });

  it('不足時は100%まで整数creditで補充しoverflowを保持する', () => {
    expect(creditsRequiredForFullRefill({
      availableCreditMicrounits: 357_142n,
    })).toEqual({ credits: 100, resultingAvailableCreditMicrounits: 100_357_142n });
  });

  it('full balance以上のcarryがある場合は補充しない', () => {
    expect(creditsRequiredForFullRefill({
      availableCreditMicrounits: 100_142_857n,
    })).toEqual({ credits: 0, resultingAvailableCreditMicrounits: 100_142_857n });
  });

  it('legacy runは10 creditsの100% ceilingを維持する', () => {
    expect(creditsRequiredForFullRefill({
      availableCreditMicrounits: 5_000_000n,
      fullBalanceCredits: 10,
    })).toEqual({ credits: 5, resultingAvailableCreditMicrounits: 10_000_000n });
  });

  it('272K境界でTerra rate bandを切り替える', () => {
    expect(resolveModelRate(rates, 'gpt-6.1-terra', 272_000).maximumInputTokens).toBe(272_000);
    expect(resolveModelRate(rates, 'gpt-6.1-terra', 272_001).maximumInputTokens).toBeNull();
  });

  it('cached/write/uncachedを二重計上せずUSDからJPYへ切り上げ換算する', () => {
    const result = calculateProviderCostMicroJpy({
      usage: {
        inputTokens: 1_000_000,
        cachedReadTokens: 100_000,
        cacheWrite30mTokens: 100_000,
        cacheWrite12hTokens: 100_000,
        outputTokens: 100_000,
      },
      rate: resolveModelRate(rates, 'gpt-6.1-terra', 1_000_000),
      fxMicroJpyPerUsd: 150_000_000n,
      surchargeBasisPoints: 0,
    });
    expect(result).toEqual({ costMicroUsd: 2_910_000n, costMicroJpy: 436_500_000n });
  });

  it('未登録modelとinput内訳超過を拒否する', () => {
    expect(() => resolveModelRate(rates, 'gpt-6-luna', 1)).toThrow('pricing is unavailable');
    expect(() => calculateProviderCostMicroJpy({
      usage: { inputTokens: 2, cachedReadTokens: 2, cacheWrite30mTokens: 1, cacheWrite12hTokens: 0, outputTokens: 0 },
      rate: resolveModelRate(rates, 'gpt-6.1-terra', 2),
      fxMicroJpyPerUsd: 150_000_000n,
      surchargeBasisPoints: 0,
    })).toThrow('exceed total input');
  });

  it('現行autofill modelは完全一致IDだけを公式catalogへ登録する', () => {
    expect(Object.keys(ORIHIME_STANDARD_MODEL_RATES).sort()).toEqual([
      'gpt-4o-2024-08-06', 'gpt-5', 'gpt-5.4-mini', 'gpt-5.6-luna',
      'gpt-5.6-terra', 'gpt-6-luna', 'gpt-6.1-sol', 'gpt-6.1-terra',
    ]);
    expect(resolveModelRate(ORIHIME_STANDARD_MODEL_RATES, 'gpt-6-luna', 1)).toMatchObject({
      uncachedInputMicroUsdPerMillion: 100_000n,
      outputMicroUsdPerMillion: 500_000n,
    });
  });

  it('legacy modelの未定義cache-write価格を0とみなさない', () => {
    expect(() => calculateProviderCostMicroJpy({
      usage: { inputTokens: 1, cachedReadTokens: 0, cacheWrite30mTokens: 1, cacheWrite12hTokens: 0, outputTokens: 0 },
      rate: resolveModelRate(ORIHIME_STANDARD_MODEL_RATES, 'gpt-5.4-mini', 1),
      fxMicroJpyPerUsd: 150_000_000n,
      surchargeBasisPoints: 0,
    })).toThrow('cache-write pricing is unavailable');
  });
});
