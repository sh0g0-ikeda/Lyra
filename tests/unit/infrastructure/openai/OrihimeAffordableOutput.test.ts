import { describe, expect, it, vi } from 'vitest';
import { selectAffordableOrihimeOutput, calculateOrihimeReservationCost, GPT_6_1_TERRA_STANDARD_RATES } from '../../../../src/domain/agent/OrihimeBudget.js';
import { OpenAIClient } from '../../../../src/infrastructure/openai/OpenAIClient.js';
import { withOpenAIMetering, type OpenAIMeteringPort } from '../../../../src/infrastructure/openai/OpenAIMetering.js';
const outputBudget = { inputTokens: 4000, requestedOutputTokens: 24000, minimumOutputTokens: 4096,
  rate: GPT_6_1_TERRA_STANDARD_RATES.bands[0]!, fxMicroJpyPerUsd: 180000000n, surchargeBasisPoints: 2100 };
const request = { model:'gpt-6.1-terra', input:'短い相談', max_output_tokens:24000 };
function response(body: unknown) { return new Response(JSON.stringify(body), {headers:{'Content-Type':'application/json'}}); }
function fixture() {
  const meter = {replay:vi.fn<NonNullable<OpenAIMeteringPort['replay']>>(async()=>null), reserve:vi.fn(async()=>({id:'reservation',effectiveMaxOutputTokens:4096})),
    settle:vi.fn(async()=>{}),release:vi.fn(async()=>{}),hold:vi.fn(async()=>{})} satisfies OpenAIMeteringPort;
  const fetchFn=vi.fn<typeof fetch>(async()=>response({status:'completed',output_text:'回答'}));
  const client=new OpenAIClient({apiKey:'test-only',baseUrl:'https://example.invalid',timeoutMs:1000,fetchFn});
  return {meter,fetchFn,client};
}
describe('Orihimeの実行可能な出力予約',()=>{
  it('低単価100%の7円では4096以上の最大出力を丸め誤差なく選ぶ',()=>{
    const result=selectAffordableOrihimeOutput(outputBudget,7000000n)!;
    expect(result.maxOutputTokens).toBeGreaterThanOrEqual(4096);expect(result.maxOutputTokens).toBeLessThan(24000);
    expect(result.maximumCostMicroJpy).toBeLessThanOrEqual(7000000n);
    expect(calculateOrihimeReservationCost(outputBudget,result.maxOutputTokens+1)).toBeGreaterThan(7000000n);
  });
  it('最低実用出力の費用を満たさない場合は出力をさらに削らない',()=>{
    expect(selectAffordableOrihimeOutput(outputBudget,1000000n)).toBeNull();
    expect(selectAffordableOrihimeOutput({...outputBudget,minimumOutputTokens:24000},7000000n)).toBeNull();
  });
  it('元requestのreplay identityを保ち実送信だけ確保済みcapへ下げる',async()=>{
    const f=fixture();await withOpenAIMetering(f.meter,()=>f.client.postJson('/responses',request,{minimumOutputTokens:4096}));
    expect(f.meter.replay).toHaveBeenCalledWith(expect.objectContaining({request:{...request,service_tier:'default'}}));
    expect(f.meter.reserve).toHaveBeenCalledWith(expect.objectContaining({minimumOutputTokens:4096,request:{...request,service_tier:'default'}}));
    expect(JSON.parse(String(f.fetchFn.mock.calls[0]?.[1]?.body))).toEqual({...request,service_tier:'default',max_output_tokens:4096});
    expect(request.max_output_tokens).toBe(24000);
  });
  it('縮小capでincompleteの場合は精算してから明確停止し追加課金retryしない',async()=>{
    const f=fixture();f.fetchFn.mockImplementation(async()=>response({status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}));
    await expect(withOpenAIMetering(f.meter,()=>f.client.postJson('/responses',request,{minimumOutputTokens:4096})))
      .rejects.toMatchObject({code:'ORIHIME_BUDGET_INSUFFICIENT',outputIncomplete:true});
    expect(f.fetchFn).toHaveBeenCalledOnce();expect(f.meter.settle).toHaveBeenCalledOnce();expect(f.meter.hold).not.toHaveBeenCalled();
  });
  it('保存済みincomplete応答も無料再利用して停止し新しい予約を作らない',async()=>{
    const f=fixture();f.meter.replay.mockResolvedValue({body:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}},requestId:'saved'});
    await expect(withOpenAIMetering(f.meter,()=>f.client.postJson('/responses',request,{minimumOutputTokens:4096})))
      .rejects.toMatchObject({code:'ORIHIME_BUDGET_INSUFFICIENT',outputIncomplete:true});
    expect(f.meter.reserve).not.toHaveBeenCalled();expect(f.fetchFn).not.toHaveBeenCalled();
  });
  it('通常editorではminimum設定による出力や通信の変更がない',async()=>{
    const f=fixture();await f.client.postJson('/responses',request,{minimumOutputTokens:4096});
    expect(JSON.parse(String(f.fetchFn.mock.calls[0]?.[1]?.body))).toEqual(request);expect(f.fetchFn).toHaveBeenCalledOnce();
  });
});
