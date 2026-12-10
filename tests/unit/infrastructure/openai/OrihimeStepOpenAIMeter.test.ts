import { describe, expect, it, vi } from 'vitest';
import { OrihimeStepOpenAIMeter } from '../../../../src/infrastructure/openai/OrihimeStepOpenAIMeter.js';
import type { OrihimeStepProviderResultStore, SavedOrihimeStepProviderResult } from '../../../../src/repositories/OrihimeStepProviderResultRepository.js';
import { OrihimeBudgetHeldError } from '../../../../src/domain/agent/OrihimeBudget.js';

const context = { actorUserId: '11111111-1111-4111-8111-111111111111', organizationId: null,
  runId: '22222222-2222-4222-8222-222222222222', stepId: '33333333-3333-4333-8333-333333333333', leaseToken: '55555555-5555-4555-8555-555555555555' };
const request = { model: 'gpt-6.1-terra', service_tier: 'default', max_output_tokens: 100, input: 'saved story' };
const response = { body: { usage: { input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } }, status: 'completed', output_text: '{}' }, requestId: 'req-1' };
const pricing = { fxMicroJpyPerUsd: 150000000n, surchargeBasisPoints: 0,
  verifiedAt: new Date('2026-12-01'), validUntil: new Date('2027-12-31'), version: 'test' };
function fixture() {
  let saved: SavedOrihimeStepProviderResult | null = null;
  const events: string[] = [];
  const budget = { reserve: vi.fn().mockResolvedValue({ id: '44444444-4444-4444-8444-444444444444' }),
    settle: vi.fn().mockImplementation(async () => { events.push('settle'); }), hold: vi.fn(), release: vi.fn() };
  const store = {
    canResume: vi.fn(async () => true),
    find: vi.fn(async () => ({ result: saved, maximumAttempt: 0, uncertain: false })),
    save: vi.fn(async (_scope, input) => { events.push('save'); saved = { response: input.response,
      reservationId: input.reservationId, settlement: input.settlement }; }),
  } satisfies OrihimeStepProviderResultStore;
  return { budget, store, events, meter: () => new OrihimeStepOpenAIMeter(budget as never, context, pricing, store) };
}
describe('Orihime同期自動入力のprovider再開', () => {
  it('応答を永続化してから精算し再開時は同じ結果を追加AI消費なしで返す', async () => {
    const f = fixture(); const meter = f.meter();
    expect(await meter.replay({ callId: 'volatile-1', request })).toBeNull();
    const reservation = await meter.reserve({ callId: 'volatile-1', attempt: 1, request, countInputTokens: async () => 100 });
    await meter.settle(reservation, response);
    expect(f.events).toEqual(['save', 'settle']);
    expect(await f.meter().replay({ callId: 'volatile-2', request })).toEqual(response);
    expect(f.budget.reserve).toHaveBeenCalledOnce();
    expect(f.budget.settle).toHaveBeenCalledTimes(2);
    expect(f.budget.reserve.mock.calls[0]?.[1]).not.toHaveProperty('executionJobId');
    expect(f.budget.reserve.mock.calls[0]?.[1]).toMatchObject({executionStepId:context.stepId,executionLeaseToken:context.leaseToken});
  });
  it('応答保存前に停止した不明予約がある場合に新しいprovider呼び出しを禁止する', async () => {
    const f = fixture(); f.store.find.mockResolvedValue({ result: null, maximumAttempt: 1, uncertain: true });
    await expect(f.meter().replay({ callId: 'new', request })).rejects.toBeInstanceOf(OrihimeBudgetHeldError);
    expect(f.budget.reserve).not.toHaveBeenCalled();
  });
  it('既知の拒否後の再開は同じreleased予約を再利用せず次のattemptを確保する', async () => {
    const f = fixture(); f.store.find.mockResolvedValue({ result: null, maximumAttempt: 3, uncertain: false });
    const meter = f.meter(); await meter.replay({ callId: 'new', request });
    await meter.reserve({ callId: 'new', attempt: 1, request, countInputTokens: async () => 100 });
    expect(f.budget.reserve.mock.calls[0]?.[1]).toMatchObject({ attempt: 4 });
  });
  it('応答保存失敗の場合に精算へ進まず調停が必要な保留として停止する', async () => {
    const f = fixture(); f.store.save.mockRejectedValue(new Error('database unavailable'));
    const meter = f.meter(); await meter.replay({ callId: 'call', request });
    const reservation = await meter.reserve({ callId: 'call', attempt: 1, request, countInputTokens: async () => 100 });
    await expect(meter.settle(reservation, response)).rejects.toBeInstanceOf(OrihimeBudgetHeldError);
    expect(f.budget.settle).not.toHaveBeenCalled();
  });
});
