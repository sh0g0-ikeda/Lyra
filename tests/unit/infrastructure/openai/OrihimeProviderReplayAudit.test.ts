import { describe, expect, it, vi } from 'vitest';
import { OrihimeBudgetHeldError } from '../../../../src/domain/agent/OrihimeBudget.js';
import { OrihimeJobOpenAIMeter } from '../../../../src/infrastructure/openai/OrihimeJobOpenAIMeter.js';
import { OrihimeOpenAIMeter } from '../../../../src/infrastructure/openai/OrihimeOpenAIMeter.js';
import type { OrihimeJobProviderResultStore } from '../../../../src/repositories/OrihimeJobProviderResultRepository.js';

const actorScope = { actorUserId: '11111111-1111-4111-8111-111111111111', organizationId: null };
const jobScope = { ...actorScope, runId: '22222222-2222-4222-8222-222222222222',
  jobId: '33333333-3333-4333-8333-333333333333' };
const reservation = { id: '44444444-4444-4444-8444-444444444444' };
const pricing = { fxMicroJpyPerUsd: 150_000_000n, surchargeBasisPoints: 0,
  verifiedAt: new Date('2026-12-10T00:00:00Z'), validUntil: new Date('2026-12-11T00:00:00Z'),
  version: 'audit-v1' };

describe('Orihime provider replay audit', () => {
  it.each([
    { reason: 'transport' as const, requestId: null },
    { reason: 'http' as const, status: 500, requestId: 'req-500' },
  ])('非同期jobの未知結果をholdした時点でfresh provider retryを止める (%j)', async (outcome) => {
    const budget = { reserve: vi.fn(), settle: vi.fn(), release: vi.fn(), hold: vi.fn(async () => undefined) };
    const store: OrihimeJobProviderResultStore = {
      find: vi.fn(),
      save: vi.fn(),
    };
    const meter = new OrihimeJobOpenAIMeter(budget as never, jobScope, pricing, store);

    await expect(meter.hold(reservation, outcome)).rejects.toBeInstanceOf(OrihimeBudgetHeldError);
    expect(budget.hold).toHaveBeenCalledOnce();
  });

  it('cache-write対応modelはusage詳細欠落を0円扱いせず精算を拒否する', async () => {
    const budget = { reserve: vi.fn(async () => reservation), settle: vi.fn(), release: vi.fn(), hold: vi.fn() };
    const meter = new OrihimeOpenAIMeter(budget as never, actorScope, jobScope.runId, pricing,
      () => new Date('2026-12-10T01:00:00Z'));
    await meter.reserve({ callId: 'terra', attempt: 1,
      request: { model: 'gpt-6.1-terra', service_tier: 'default', max_output_tokens: 10 },
      countInputTokens: async () => 100 });

    await expect(meter.settle(reservation, { requestId: 'req-terra', body: {
      usage: { input_tokens: 100, output_tokens: 10 },
    } })).rejects.toMatchObject({ code: 'ORIHIME_PRICING_UNAVAILABLE' });
    expect(budget.settle).not.toHaveBeenCalled();
  });

  it('cache-write料金がないlegacy modelは明示契約どおり詳細欠落を0として精算できる', async () => {
    const budget = { reserve: vi.fn(async () => reservation), settle: vi.fn(), release: vi.fn(), hold: vi.fn() };
    const meter = new OrihimeOpenAIMeter(budget as never, actorScope, jobScope.runId, pricing,
      () => new Date('2026-12-10T01:00:00Z'));
    await meter.reserve({ callId: 'legacy', attempt: 1,
      request: { model: 'gpt-4o-2024-08-06', service_tier: 'default', max_output_tokens: 10 },
      countInputTokens: async () => 100 });
    await meter.settle(reservation, { requestId: 'req-legacy', body: {
      usage: { input_tokens: 100, output_tokens: 10 },
    } });

    expect(budget.settle).toHaveBeenCalledOnce();
  });
});
