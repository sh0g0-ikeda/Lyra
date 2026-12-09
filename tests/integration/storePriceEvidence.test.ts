import {randomUUID} from 'node:crypto';
import {Pool,type QueryResultRow} from 'pg';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import type {DatabaseClient,TransactionRunner} from '../../src/lib/db.js';
import {runPendingMigrations} from '../../src/lib/migrations.js';
import {PostgresStorePurchaseRepository} from '../../src/repositories/StorePurchaseRepository.js';
import {PostgresCreditRepository} from '../../src/repositories/CreditRepository.js';
import {PostgresStorePriceEvidenceRepository} from '../../src/repositories/StorePriceEvidenceRepository.js';
import {MobileStorePurchaseService} from '../../src/services/billing/MobileStorePurchaseService.js';
import {createGooglePlayObfuscatedAccountId,createStoreProductCatalog,type VerifiedStorePurchase,type VerifiedStorePriceEvidence} from '../../src/domain/storePurchase.js';
import {withPostgresTestMigrationLock} from './postgresTestMigrationLock.js';
const dbDescribe=process.env.APP_ENV==='test'&&process.env.DATABASE_URL?describe:describe.skip;
const secret='unit-test-price-evidence-hmac-secret';
const evidence:VerifiedStorePriceEvidence={source:'google_order',currency:'JPY',grossAmountNanos:'1000000000000',taxAmountNanos:'90909090909',developerRevenueNanos:'772727272727',quantity:1,offerDiscountType:null};
dbDescribe('store価格証跡の既存購入互換性',()=>{
  let admin:Pool,pool:Pool,database:DatabaseClient&TransactionRunner;
  const schema=`store_price_${process.pid}_${Date.now()}`;
  beforeAll(async()=>{admin=new Pool({connectionString:process.env.DATABASE_URL});await admin.query(`CREATE SCHEMA ${schema}`);
    pool=new Pool({connectionString:process.env.DATABASE_URL,options:`-c search_path=${schema},public`,max:8});database=testDatabase(pool);
    await withPostgresTestMigrationLock(admin,()=>runPendingMigrations(database));},120000);
  afterAll(async()=>{await pool?.end();if(admin){await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}});
  async function fixture(priceEvidence:VerifiedStorePriceEvidence|undefined=evidence){
    const id=randomUUID();await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1,$2,$3)',[id,id,`${id}@example.invalid`]);
    let purchase:VerifiedStorePurchase={store:'google',environment:'production',productId:'standard',externalPurchaseId:`private-token-${id}`,linkedExternalPurchaseId:null,
      transactionId:`private-order-${id}`,eventId:null,state:'active',observedAt:new Date('2026-12-09T00:00:00Z'),expiresAt:new Date('2027-01-09T00:00:00Z'),autoRenewEnabled:true,
      accountBinding:createGooglePlayObfuscatedAccountId(secret,id),isTestPurchase:false,providerEventType:'google.play.subscription',providerCompletion:'none',priceEvidence};
    const service=new MobileStorePurchaseService({storePurchaseRepository:new PostgresStorePurchaseRepository(database,database),creditRepository:new PostgresCreditRepository(database,database),
      productCatalog:createStoreProductCatalog([{store:'google',productId:'standard',kind:'subscription',planCode:'standard'}]),
      appleVerifier:{verifyTransaction:async()=>{throw Error('unused');},verifyNotification:async()=>null},googleVerifier:{verifyPurchase:async()=>({...purchase}),completePurchase:async()=>{}},
      identifierSecret:secret,allowAppleSandbox:false,allowGoogleTestPurchases:false,googlePackageName:'test.app',clock:()=>new Date('2026-12-09T01:00:00Z')});
    return {id,service,get:()=>({...purchase}),set:(value:Partial<VerifiedStorePurchase>)=>{purchase={...purchase,...value};}};
  }
  async function read(id:string){return (await pool.query(`SELECT event.metadata,ledger.mobile_store_event_key
    FROM mobile_store_purchase_events event JOIN mobile_store_purchases purchase ON purchase.id=event.purchase_id
    JOIN credit_ledger ledger ON ledger.user_id=purchase.user_id
      AND (NOT(event.metadata ? 'price_evidence_v1') OR event.metadata#>>'{price_evidence_v1,ledger_event_key}'=ledger.mobile_store_event_key)
    WHERE purchase.user_id=$1 AND event.operation='grant' ORDER BY event.created_at,event.id`,[id])).rows;}
  it('priceとgrantを同一TXへ保存し重複purchaseは二重付与しない',async()=>{
    const f=await fixture();const first=await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'not-stored'});
    const again=await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'not-stored'});
    expect(first.creditsChanged).toBe(100);expect(again.creditsChanged).toBe(0);
    const rows=await read(f.id);expect(rows).toHaveLength(1);
    expect(rows[0].metadata.price_evidence_v1).toMatchObject({version:1,status:'verified',currency:'JPY',gross_amount_nanos:evidence.grossAmountNanos,ledger_event_key:rows[0].mobile_store_event_key});
    expect(JSON.stringify(rows)).not.toContain('private');expect(JSON.stringify(first)).not.toContain('price_evidence');
  });
  it('最初に価格不明でも後の再検証で証跡だけを補完しcreditを再付与しない',async()=>{
    const f=await fixture();f.set({priceEvidence:undefined});await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'token'});
    f.set({priceEvidence:evidence});expect((await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'token'})).creditsChanged).toBe(0);
    expect((await read(f.id))[0].metadata.price_evidence_v1?.status).toBe('verified');
  });
  it('同じ取引の矛盾する価格を上書きせずconflictにして購入付与は維持する',async()=>{
    const f=await fixture();await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'token'});
    f.set({priceEvidence:{...evidence,grossAmountNanos:'2000000000000'}});
    expect((await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'token'})).creditsChanged).toBe(0);
    expect((await read(f.id))[0].metadata.price_evidence_v1).toMatchObject({status:'conflict',gross_amount_nanos:evidence.grossAmountNanos});
  });
  it('価格保存SQLが失敗してもsavepointへ戻し既存購入をcommitする',async()=>{
    const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});const f=await fixture();
    await pool.query(`ALTER TABLE mobile_store_purchase_events ADD CONSTRAINT test_price_failure CHECK(NOT(metadata ? 'price_evidence_v1')) NOT VALID`);
    try{expect((await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'token'})).creditsChanged).toBe(100);
      expect((await read(f.id))[0].metadata).toEqual({});expect(warning).toHaveBeenCalledWith('STORE_PRICE_EVIDENCE_PERSISTENCE_UNAVAILABLE',{store:'google'});
    }finally{await pool.query('ALTER TABLE mobile_store_purchase_events DROP CONSTRAINT test_price_failure');warning.mockRestore();}
  });
  it('古い取引のrestore価格を最新subscriptionの価格へ付け替えない',async()=>{
    const f=await fixture();const first=f.get();await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'token'});
    f.set({transactionId:`next-${f.id}`,observedAt:new Date('2026-12-10T00:00:00Z'),
      priceEvidence:{...evidence,grossAmountNanos:'2000000000000'}});
    expect((await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'token'})).creditsChanged).toBe(100);
    f.set(first);expect((await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'token'})).creditsChanged).toBe(0);
    const rows=await read(f.id);expect(rows).toHaveLength(2);
    expect(rows.map(row=>row.metadata.price_evidence_v1.gross_amount_nanos).sort()).toEqual(['1000000000000','2000000000000']);
    expect(rows.every(row=>row.metadata.price_evidence_v1.status==='verified')).toBe(true);
  });
  it('別actorまたは別transactionのprice evidenceを既存grantへ保存しない',async()=>{
    const f=await fixture();await f.service.verifyGooglePurchase({userId:f.id,purchaseToken:'token'});
    const row=(await pool.query(`SELECT purchase.id,event.transaction_key,event.metadata#>>'{price_evidence_v1,ledger_event_key}' ledger_key
      FROM mobile_store_purchases purchase JOIN mobile_store_purchase_events event ON event.purchase_id=purchase.id
      WHERE purchase.user_id=$1 AND event.operation='grant'`,[f.id])).rows[0];
    const capture=new PostgresStorePriceEvidenceRepository();
    const input={purchaseId:row.id,userId:randomUUID(),store:'google' as const,environment:'production' as const,
      transactionKey:row.transaction_key,ledgerEventKey:row.ledger_key,evidence:{...evidence,grossAmountNanos:'3000000000000'},verifiedAt:new Date()};
    await expect(database.transaction(client=>capture.capture(input,client))).resolves.toBe('unavailable');
    await expect(database.transaction(client=>capture.capture({...input,userId:f.id,transactionKey:'a'.repeat(43)},client))).resolves.toBe('unavailable');
    expect((await read(f.id))[0].metadata.price_evidence_v1).toMatchObject({status:'verified',gross_amount_nanos:evidence.grossAmountNanos});
  });
});
function testDatabase(pool:Pool):DatabaseClient&TransactionRunner{return {
  query:async<Row extends QueryResultRow=QueryResultRow>(text:string,values?:readonly unknown[])=>pool.query<Row>(text,values?[...values]:undefined),
  transaction:async<T>(fn:(db:DatabaseClient)=>Promise<T>)=>{const client=await pool.connect();try{await client.query('BEGIN');const result=await fn({query:async<Row extends QueryResultRow=QueryResultRow>(text:string,values?:readonly unknown[])=>client.query<Row>(text,values?[...values]:undefined)});await client.query('COMMIT');return result;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
};}
