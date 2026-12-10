import { describe, expect, it, vi } from 'vitest';
import { OpenAIClient } from '../../../../src/infrastructure/openai/OpenAIClient.js';
import { withOpenAIMetering, type OpenAIMeteringPort } from '../../../../src/infrastructure/openai/OpenAIMetering.js';

function meter() {
  return {
    reserve: vi.fn(async ({ callId, attempt }: Parameters<OpenAIMeteringPort['reserve']>[0]) => ({ id: `${callId}:${attempt}` })),
    settle: vi.fn(async () => undefined), release: vi.fn(async () => undefined),
    hold: vi.fn(async () => undefined),
  } satisfies OpenAIMeteringPort;
}
function client(fetchFn: typeof fetch): OpenAIClient {
  return new OpenAIClient({ apiKey: 'test-key', baseUrl: 'https://api.openai.test/v1', timeoutMs: 1000, fetchFn });
}
const request = { model: 'gpt-6.1-terra', input: 'hello', max_output_tokens: 100 };
const usage = { input_tokens: 11, output_tokens: 7, input_tokens_details: { cached_tokens: 0 } };
function success(): Response {
  return new Response(JSON.stringify({ id: 'resp-1', usage }), { headers: { 'x-request-id': 'req-1' } });
}

describe('OrihimeのOpenAI呼び出し計測', () => {
  it('通常の呼び出しの場合に計測や事前トークン計数が追加されない', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(success());
    await client(fetchFn).postJson('/responses', request);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('エージェントの場合に予約してから送信し実際のusageを一度だけ精算する', async () => {
    const budget = meter();
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => {
      expect(budget.reserve).toHaveBeenCalledTimes(1);
      return success();
    });
    const result = await withOpenAIMetering(budget, () => client(fetchFn).postJson('/responses', request));
    expect(result.requestId).toBe('req-1');
    expect(budget.settle).toHaveBeenCalledWith(expect.objectContaining({ id: expect.any(String) }), {
      body: { id: 'resp-1', usage }, requestId: 'req-1',
    });
    expect(budget.release).not.toHaveBeenCalled();
    expect(budget.hold).not.toHaveBeenCalled();
    expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).toMatchObject({ service_tier: 'default' });
  });

  it('予約が拒否された場合に有料リクエストを送らない', async () => {
    const budget = meter();
    budget.reserve.mockRejectedValue(new Error('insufficient budget'));
    const fetchFn = vi.fn<typeof fetch>();
    await expect(withOpenAIMetering(budget, () => client(fetchFn).postJson('/responses', request))).rejects.toThrow('insufficient budget');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('トークン計数を要求した場合に画像とツールを含む入力を計数してから予約できる', async () => {
    const budget = meter();
    const countedRequest = { ...request, input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' }] }], tools: [] };
    budget.reserve.mockImplementation(async (input) => {
      expect(await input.countInputTokens()).toBe(1234);
      return { id: 'reservation-1' };
    });
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ object: 'response.input_tokens', input_tokens: 1234 })))
      .mockResolvedValueOnce(success());
    await withOpenAIMetering(budget, () => client(fetchFn).postJson('/responses', countedRequest));
    expect(String(fetchFn.mock.calls[0]?.[0])).toBe('https://api.openai.test/v1/responses/input_tokens');
    const payload: unknown = JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body));
    expect(payload).toEqual({ model: request.model, input: countedRequest.input, tools: [] });
    expect(budget.reserve).toHaveBeenCalledTimes(1);
  });

  it('429の再試行の場合に拒否分を解放して次の試行を別に予約する', async () => {
    const budget = meter();
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'rate limit' } }), { status: 429 }))
      .mockResolvedValueOnce(success());
    await withOpenAIMetering(budget, () => client(fetchFn).postJson('/responses', request));
    expect(budget.reserve).toHaveBeenCalledTimes(2);
    expect(budget.release).toHaveBeenCalledTimes(1);
    expect(budget.hold).not.toHaveBeenCalled();
    expect(budget.settle).toHaveBeenCalledTimes(1);
  });

  it('5xxの再試行の場合に原価不明の予約を保持して次の試行を別に予約する', async () => {
    const budget = meter();
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'server error' } }), { status: 500 }))
      .mockResolvedValueOnce(success());
    await withOpenAIMetering(budget, () => client(fetchFn).postJson('/responses', request));
    expect(budget.reserve).toHaveBeenCalledTimes(2);
    expect(budget.hold).toHaveBeenCalledTimes(1);
    expect(budget.release).not.toHaveBeenCalled();
    expect(budget.settle).toHaveBeenCalledTimes(1);
  });

  it('応答後の精算失敗の場合にモデルを再実行せず予約を保持する', async () => {
    const budget = meter();
    budget.settle.mockRejectedValue(new Error('settlement unavailable'));
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => success());
    await expect(withOpenAIMetering(budget, () => client(fetchFn).postJson('/responses', request))).rejects.toThrow('settlement unavailable');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(budget.hold).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reason: 'settlement' }));
  });

  it('画像生成の場合に既存画像課金と重ねてゲージを消費しない', async () => {
    const budget = meter();
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(success());
    await withOpenAIMetering(budget, () => client(fetchFn).postJson('/images/generations', { model: 'gpt-image-2' }));
    expect(budget.reserve).not.toHaveBeenCalled();
  });

  it('成功応答のJSONが壊れている場合に再送せず予約を保持する', async () => {
    const budget = meter();
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{broken', { headers: { 'x-request-id': 'req-broken' } }));
    await expect(withOpenAIMetering(budget, () => client(fetchFn).postJson('/responses', request))).rejects.toThrow('invalid response');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(budget.hold).toHaveBeenCalledWith(expect.anything(), { reason: 'invalid_response', requestId: 'req-broken' });
    expect(budget.settle).not.toHaveBeenCalled();
  });

  it('タイムアウトの場合に原価不明の予約を保持し自動再送しない', async () => {
    const budget = meter();
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { const error = new Error('aborted'); error.name = 'AbortError'; reject(error); });
    }));
    const provider = new OpenAIClient({ apiKey: 'test-key', baseUrl: 'https://api.openai.test/v1', timeoutMs: 5, fetchFn });
    await expect(withOpenAIMetering(budget, () => provider.postJson('/responses', request))).rejects.toThrow('timed out');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(budget.hold).toHaveBeenCalledTimes(1);
    expect(budget.release).not.toHaveBeenCalled();
  });

  it('並行する要求の場合に他利用者や通常呼び出しへ計測対象が漏れない', async () => {
    const first = meter(); const second = meter();
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => success());
    const provider = client(fetchFn);
    await Promise.all([
      withOpenAIMetering(first, () => provider.postJson('/responses', request)),
      withOpenAIMetering(second, () => provider.postJson('/responses', request)),
      provider.postJson('/responses', request),
    ]);
    expect(first.reserve).toHaveBeenCalledTimes(1);
    expect(second.reserve).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });
});
