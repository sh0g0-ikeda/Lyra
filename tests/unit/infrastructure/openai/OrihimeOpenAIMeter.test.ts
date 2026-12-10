import { describe, expect, it, vi } from 'vitest';
import { OrihimeOpenAIMeter } from '../../../../src/infrastructure/openai/OrihimeOpenAIMeter.js';
import type { OrihimeBudgetService } from '../../../../src/services/agent/OrihimeBudgetService.js';

const scope = { actorUserId: '11111111-1111-4111-8111-111111111111', organizationId: null };
const runId = '22222222-2222-4222-8222-222222222222';
const reservation = { id: '33333333-3333-4333-8333-333333333333' };
function fixture() {
  const budget = { reserve: vi.fn().mockResolvedValue(reservation), settle: vi.fn(), release: vi.fn(), hold: vi.fn() };
  const meter = new OrihimeOpenAIMeter(budget as unknown as OrihimeBudgetService, scope, runId, {
    fxMicroJpyPerUsd: 150_000_000n, surchargeBasisPoints: 0,
    verifiedAt: new Date('2026-12-10T00:00:00Z'), validUntil: new Date('2026-12-11T00:00:00Z'),
    version: 'test-standard',
  }, () => new Date('2026-12-10T01:00:00Z'));
  return { budget, meter };
}
function request(overrides: Record<string, unknown> = {}) {
  return { callId: 'call-1', attempt: 1, request: { model: 'gpt-6.1-terra', service_tier: 'default', max_output_tokens: 1000, ...overrides }, countInputTokens: vi.fn().mockResolvedValue(10_000) };
}
describe('OrihimeOpenAIMeter', () => {
  it('通常会話だけ任意minimumを渡しnested既定は要求出力量を維持する', async () => {
    const {meter,budget}=fixture();budget.reserve.mockResolvedValue({...reservation,effectiveMaxOutputTokens:4096});
    const input={...request({max_output_tokens:24000}),minimumOutputTokens:4096};
    expect(await meter.reserve(input)).toMatchObject({effectiveMaxOutputTokens:4096});
    expect(budget.reserve.mock.calls[0]?.[1].outputBudget).toMatchObject({requestedOutputTokens:24000,minimumOutputTokens:4096,inputTokens:10000});
    await meter.reserve(request({max_output_tokens:12000}));
    expect(budget.reserve.mock.calls[1]?.[1].outputBudget).toMatchObject({requestedOutputTokens:12000,minimumOutputTokens:12000});
  });
  it('画像とツールを含む実測入力と最大出力から送信前の上限を予約する', async () => {
    const { meter, budget } = fixture(); const input = request();
    await meter.reserve(input);
    expect(input.countInputTokens).toHaveBeenCalledOnce();
    expect(budget.reserve).toHaveBeenCalledWith(scope, expect.objectContaining({ runId, maximumCostMicroJpy: 4_500_000n, model: 'gpt-6.1-terra' }));
    const metadata = budget.reserve.mock.calls[0]?.[1].rateMetadata;
    expect(metadata).toMatchObject({ input_tokens: 10_000, max_output_tokens: 1000, fx_micro_jpy_per_usd: '150000000' });
  });
  it('実際のキャッシュ読取とTTL別書込を精算しreasoningを二重加算しない', async () => {
    const { meter, budget } = fixture(); await meter.reserve(request());
    await meter.settle(reservation, { requestId: 'req-1', body: { service_tier: 'default', usage: {
      input_tokens: 12_000, output_tokens: 1000,
      input_tokens_details: { cached_tokens: 4000, cache_write_tokens: 7000, cache_write_tokens_details: { ttl_30m_tokens: 3000, ttl_12h_tokens: 4000 } },
      output_tokens_details: { reasoning_tokens: 700 },
    } } });
    expect(budget.settle).toHaveBeenCalledWith(scope, reservation.id, expect.objectContaining({ actualCostMicroJpy: 2_992_500n, requestId: 'req-1' }));
  });
  it('長い入力には長文用料金を予約する', async () => {
    const { meter, budget } = fixture(); const input = request(); input.countInputTokens.mockResolvedValue(300_000);
    await meter.reserve(input);
    expect(budget.reserve).toHaveBeenCalledWith(scope, expect.objectContaining({ maximumCostMicroJpy: 226_125_000n }));
  });
  it.each([
    { model: 'unknown-model' }, { service_tier: 'auto' }, { max_output_tokens: undefined }, { tools: [{ type: 'web_search' }] },
  ])('料金上限が定義できない要求の場合に送信前に拒否する (%j)', async (overrides) => {
    const { meter, budget } = fixture(); await expect(meter.reserve(request(overrides))).rejects.toMatchObject({ code: 'ORIHIME_PRICING_UNAVAILABLE' });
    expect(budget.reserve).not.toHaveBeenCalled();
  });
  it('usageやキャッシュ内訳が不明な場合に無料精算しない', async () => {
    const { meter, budget } = fixture(); await meter.reserve(request());
    await expect(meter.settle(reservation, { requestId: 'req-2', body: {} })).rejects.toMatchObject({ code: 'ORIHIME_PRICING_UNAVAILABLE' });
    await expect(meter.settle(reservation, { requestId: 'req-2', body: { usage: { input_tokens: 100, output_tokens: 1, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 5 } } } })).rejects.toMatchObject({ code: 'ORIHIME_PRICING_UNAVAILABLE' });
    expect(budget.settle).not.toHaveBeenCalled();
  });
  it('料金検証の有効期限を過ぎた場合に新規予約を拒否する', async () => {
    const { budget } = fixture(); const meter = new OrihimeOpenAIMeter(budget as unknown as OrihimeBudgetService, scope, runId, {
      fxMicroJpyPerUsd: 150_000_000n, surchargeBasisPoints: 0, version: 'expired',
      verifiedAt: new Date('2026-12-01'), validUntil: new Date('2026-12-02'),
    }, () => new Date('2026-12-10'));
    await expect(meter.reserve(request())).rejects.toMatchObject({ code: 'ORIHIME_PRICING_UNAVAILABLE' });
    expect(budget.reserve).not.toHaveBeenCalled();
  });
  it('通信不明と既知の拒否は台帳の保留と解放にそれぞれ渡す', async () => {
    const { meter, budget } = fixture();
    await meter.hold(reservation, { reason: 'transport', requestId: null });
    await meter.release(reservation, { status: 429 });
    expect(budget.hold).toHaveBeenCalledWith(scope, reservation.id, { reason: 'transport', requestId: null });
    expect(budget.release).toHaveBeenCalledWith(scope, reservation.id, { reason: 'provider_rejected', status: 429 });
  });
});
