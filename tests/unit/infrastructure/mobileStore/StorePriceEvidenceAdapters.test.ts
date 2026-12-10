import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppStoreServerClient } from '../../../../src/infrastructure/apple/AppStoreServerClient.js';
import { GooglePlayDeveloperClient } from '../../../../src/infrastructure/google/GooglePlayDeveloperClient.js';

function apple(extra: Record<string, unknown>) {
  return new AppStoreServerClient({bundleId:'test.app',appAppleId:1,rootCertificates:[],allowSandbox:false,allowProduction:true,timeoutMs:100}, {
    create:()=>({verifyAndDecodeTransaction:async()=>({originalTransactionId:'original',transactionId:'transaction',productId:'pack',
      purchaseDate:Date.parse('2026-12-09T00:00:00Z'),...extra}),verifyAndDecodeNotification:async()=>({}),verifyAndDecodeRenewalInfo:async()=>({})}),
  });
}
function google(order: unknown, reject = false) {
  const getOrder=vi.fn(async()=>{if(reject)throw Object.assign(new Error('sensitive provider text'),{response:{status:403}});return order;});
  const client=new GooglePlayDeveloperClient({getSubscriptionPurchase:async()=>({subscriptionState:'SUBSCRIPTION_STATE_ACTIVE',
    lineItems:[{productId:'standard',latestSuccessfulOrderId:'GPA.order',expiryTime:'2027-01-09T00:00:00Z'}]}),
    getOneTimeProductPurchase:vi.fn(),acknowledgeSubscription:vi.fn(),consumeProduct:vi.fn(),getOrder});
  return {client,getOrder};
}
function validOrder() {
  return {orderId:'GPA.order',purchaseToken:'private-token',state:'PROCESSED',lineItems:[{productId:'standard'}],
    total:{currencyCode:'JPY',units:'1000',nanos:0},tax:{currencyCode:'JPY',units:'90',nanos:909090909},
    developerRevenueInBuyerCurrency:{currencyCode:'JPY',units:'772',nanos:727272727}};
}

describe('検証済みstore価格の任意内部証跡',()=>{
  afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});
  it('Apple署名のmilliunit価格と数量を整数nano単位で保持する',async()=>{
    const result=await apple({price:220000,currency:'JPY',quantity:2}).verifyTransaction({signedTransaction:'private-jws',environment:'production'});
    expect(result.priceEvidence).toEqual({source:'apple_signed_transaction',currency:'JPY',grossAmountNanos:'220000000000',
      taxAmountNanos:null,developerRevenueNanos:null,quantity:2,offerDiscountType:null});
    expect(JSON.stringify(result.priceEvidence)).not.toContain('private');
  });
  it('Appleの署名済み無料offerと価格0を正確に保持する',async()=>{
    const result=await apple({price:0,currency:'JPY',offerDiscountType:'FREE_TRIAL'}).verifyTransaction({signedTransaction:'jws',environment:'production'});
    expect(result.priceEvidence).toMatchObject({currency:'JPY',grossAmountNanos:'0',offerDiscountType:'FREE_TRIAL'});
  });
  it.each([{price:-1,currency:'JPY'},{price:1.2,currency:'JPY'},{price:1000},{price:220000,currency:'USD'},{price:Number.MAX_SAFE_INTEGER+1,currency:'JPY'}])(
    'Apple価格が不明または不正でも旧購入検証を維持する %j',async(extra)=>{
      const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
      const result=await apple(extra).verifyTransaction({signedTransaction:'jws',environment:'production'});
      expect(result.state).toBe('active');expect(result.priceEvidence).toBeUndefined();
      expect(warning).toHaveBeenCalledWith('STORE_PRICE_EVIDENCE_UNAVAILABLE',{store:'apple'});
    });
  it('Googleは同一order/token/productの検証済みJPY実額と税を保存候補にする',async()=>{
    const f=google(validOrder());const result=await f.client.verifyPurchase({purchaseToken:'private-token'});
    expect(f.getOrder).toHaveBeenCalledWith('GPA.order');
    expect(result.priceEvidence).toEqual({source:'google_order',currency:'JPY',grossAmountNanos:'1000000000000',
      taxAmountNanos:'90909090909',developerRevenueNanos:'772727272727',quantity:1,offerDiscountType:null});
  });
  it.each(['order','token','product','currency','negative','state'] as const)('Google不整合%sは価格不明とし購入承認は維持する',async(kind)=>{
    const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});const order=validOrder();
    if(kind==='order')order.orderId='another';if(kind==='token')order.purchaseToken='another';if(kind==='product')order.lineItems[0]!.productId='another';
    if(kind==='currency')order.tax.currencyCode='USD';if(kind==='negative')order.total.units='-1';if(kind==='state')order.state='REFUNDED';
    const result=await google(order).client.verifyPurchase({purchaseToken:'private-token'});
    expect(result.state).toBe('active');expect(result.priceEvidence).toBeUndefined();
    expect(warning).toHaveBeenCalledWith('STORE_PRICE_EVIDENCE_UNAVAILABLE',{store:'google'});
  });
  it('Google注文照会の403権限拒否でも旧購入を壊さずraw errorをログしない',async()=>{
    const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
    const result=await google(null,true).client.verifyPurchase({purchaseToken:'private-token'});
    expect(result.state).toBe('active');expect(result.priceEvidence).toBeUndefined();
    expect(JSON.stringify(warning.mock.calls)).not.toContain('sensitive');
  });
  it('Google注文照会が応答しなくても3秒で購入結果を返し再試行しない',async()=>{
    vi.useFakeTimers();vi.spyOn(console,'warn').mockImplementation(()=>{});
    const getOrder=vi.fn(()=>new Promise<unknown>(()=>{}));
    const client=new GooglePlayDeveloperClient({getSubscriptionPurchase:async()=>({subscriptionState:'SUBSCRIPTION_STATE_ACTIVE',
      lineItems:[{productId:'standard',latestSuccessfulOrderId:'GPA.order',expiryTime:'2027-01-09T00:00:00Z'}]}),
      getOneTimeProductPurchase:vi.fn(),acknowledgeSubscription:vi.fn(),consumeProduct:vi.fn(),getOrder});
    const result=client.verifyPurchase({purchaseToken:'private-token'});
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(3001);
    await Promise.resolve();
    await Promise.resolve();
    expect((await result).state).toBe('active');expect(getOrder).toHaveBeenCalledTimes(1);
  });
});
