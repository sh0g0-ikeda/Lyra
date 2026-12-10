import { z } from 'zod';
import type { DatabaseClient } from '../lib/db.js';
import type { StorePurchaseEnvironment, StorePurchaseStore, VerifiedStorePriceEvidence } from '../domain/storePurchase.js';

const amount = z.string().regex(/^(0|[1-9][0-9]{0,24})$/u);
const keyedIdentifier = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export const storedStorePriceEvidenceSchema = z.object({
  version: z.literal(1), status: z.enum(['verified', 'conflict']),
  source: z.enum(['apple_signed_transaction', 'google_order']), currency: z.literal('JPY'),
  gross_amount_nanos: amount, tax_amount_nanos: amount.nullable(), developer_revenue_nanos: amount.nullable(),
  quantity: z.number().int().min(1).max(1_000_000),
  offer_discount_type: z.enum(['FREE_TRIAL', 'PAY_AS_YOU_GO', 'PAY_UP_FRONT']).nullable(),
  verified_at: z.string().datetime({ offset: true }), ledger_event_key: keyedIdentifier,
}).strict();
export type StoredStorePriceEvidence = z.infer<typeof storedStorePriceEvidenceSchema>;
export interface CaptureStorePriceEvidenceInput {
  purchaseId: string; userId: string; store: StorePurchaseStore; environment: StorePurchaseEnvironment;
  transactionKey: string; ledgerEventKey: string; evidence: VerifiedStorePriceEvidence; verifiedAt: Date;
}
export type CaptureStorePriceEvidenceResult = 'saved' | 'conflict' | 'unavailable';

/** Additive accounting evidence in the already deployed 029 event metadata.
 * The grant, verified transaction HMAC and actor must all match. Evidence
 * outages roll back only this savepoint, never an otherwise valid purchase. */
export class PostgresStorePriceEvidenceRepository {
  public async capture(input: CaptureStorePriceEvidenceInput, client: DatabaseClient): Promise<CaptureStorePriceEvidenceResult> {
    const evidence = input.evidence;
    const candidate = storedStorePriceEvidenceSchema.safeParse({version:1,status:'verified',source:evidence.source,currency:evidence.currency,
      gross_amount_nanos:evidence.grossAmountNanos,tax_amount_nanos:evidence.taxAmountNanos,developer_revenue_nanos:evidence.developerRevenueNanos,
      quantity:evidence.quantity,offer_discount_type:evidence.offerDiscountType,verified_at:input.verifiedAt.toISOString(),ledger_event_key:input.ledgerEventKey});
    if (!candidate.success || !keyedIdentifier.safeParse(input.transactionKey).success
      || (input.store === 'apple' ? evidence.source !== 'apple_signed_transaction' : evidence.source !== 'google_order')) return 'unavailable';
    const gross = BigInt(candidate.data.gross_amount_nanos);
    if ((candidate.data.tax_amount_nanos !== null && BigInt(candidate.data.tax_amount_nanos) > gross)
      || (candidate.data.developer_revenue_nanos !== null && BigInt(candidate.data.developer_revenue_nanos) > gross)) return 'unavailable';
    await client.query('SAVEPOINT store_price_evidence');
    try {
      const result = await client.query<{ status: string }>(`UPDATE mobile_store_purchase_events event
        SET metadata=jsonb_set(event.metadata,'{price_evidence_v1}',
          CASE WHEN event.metadata->'price_evidence_v1' IS NULL THEN $7::jsonb
            WHEN (event.metadata->'price_evidence_v1')-'verified_at' = $7::jsonb-'verified_at'
              THEN event.metadata->'price_evidence_v1'
            ELSE (event.metadata->'price_evidence_v1') || '{"status":"conflict"}'::jsonb END)
        WHERE event.purchase_id=$1::uuid AND event.store=$2 AND event.transaction_key=$3 AND event.operation='grant'
          AND EXISTS(SELECT 1 FROM mobile_store_purchases purchase WHERE purchase.id=event.purchase_id
            AND purchase.user_id=$4::uuid AND purchase.store=$2 AND purchase.environment=$5)
          AND EXISTS(SELECT 1 FROM credit_ledger ledger WHERE ledger.user_id=$4::uuid
            AND ledger.organization_id IS NULL AND ledger.mobile_store_event_key=$6
            AND ledger.type IN ('purchase','monthly_grant'))
        RETURNING metadata->'price_evidence_v1'->>'status' AS status`,
      [input.purchaseId,input.store,input.transactionKey,input.userId,input.environment,input.ledgerEventKey,JSON.stringify(candidate.data)]);
      await client.query('RELEASE SAVEPOINT store_price_evidence');
      if (result.rowCount !== 1) return 'unavailable';
      return result.rows[0]?.status === 'verified' ? 'saved' : 'conflict';
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT store_price_evidence');
      await client.query('RELEASE SAVEPOINT store_price_evidence');
      return 'unavailable';
    }
  }
}
