import { describe, expect, it } from 'vitest';
import {
  replayOrihimeCreditProvenance,
  takeOrihimeCreditProvenance,
  type OrihimeCreditLedgerEvidence,
} from '../../../../src/domain/agent/OrihimeCreditProvenance.js';

const at = new Date('2026-12-10T00:00:00.000Z');

describe('Orihime credit provenance replay', () => {
  it('月次更新で前期間の消費を新期間paidから差し引かない', () => {
    const replay = replayOrihimeCreditProvenance({
      ledger: [
        row('old', 'monthly_grant', 10, 10, 0, 10, 0, { stripeEventId: 'evt-old', paymentRecordId: 'pay-old' }),
        row('spent', 'consume', -10, -10, 0, 0, 0),
        row('new', 'monthly_grant', 10, 10, 0, 10, 0, { stripeEventId: 'evt-new', paymentRecordId: 'pay-new' }),
      ],
      payments: [payment('pay-old', 'old', 'monthly', 10, 100), payment('pay-new', 'new', 'monthly', 10, 100)],
      monthlyBalance: 10, purchasedBalance: 0,
    });
    expect(replay.monthly).toMatchObject([{ kind: 'paid', credits: 10, paymentEvidenceId: 'pay-new' }]);
  });

  it('消費済みの古い低単価paid lotを残高provenanceに残さない', () => {
    const replay = replayOrihimeCreditProvenance({
      ledger: [
        row('cheap', 'purchase', 10, 0, 10, 0, 10, { stripeEventId: 'evt-cheap', paymentRecordId: 'pay-cheap' }),
        row('spent', 'consume', -10, 0, -10, 0, 0),
        row('free', 'signup_bonus', 3, 0, 3, 0, 3),
      ],
      payments: [payment('pay-cheap', 'cheap', 'purchased', 10, 1)], monthlyBalance: 0, purchasedBalance: 3,
    });
    expect(replay.purchased).toMatchObject([{ kind: 'free', credits: 3 }]);
  });

  it('store購入をfreeへ分類せず未知paidにする', () => {
    const replay = replayOrihimeCreditProvenance({
      ledger: [row('store', 'purchase', 5, 0, 5, 0, 5, { mobileStoreEventKey: 'store-key' })],
      payments: [], monthlyBalance: 0, purchasedBalance: 5,
    });
    expect(takeOrihimeCreditProvenance(replay.purchased, 1)).toMatchObject([{ kind: 'unknown_paid', credits: 1 }]);
  });

  it('期限切れmonthly refundをpurchasedへ移しても元paid証拠を継承する', () => {
    const jobId = 'job';
    const replay = replayOrihimeCreditProvenance({
      ledger: [
        row('grant', 'monthly_grant', 5, 5, 0, 5, 0, { stripeEventId: 'evt', paymentRecordId: 'pay' }),
        row('consume', 'consume', -5, -5, 0, 0, 0, { jobId }),
        row('refund', 'refund', 5, 0, 5, 0, 5, { jobId }),
      ],
      payments: [payment('pay', 'grant', 'monthly', 5, 100)], monthlyBalance: 0, purchasedBalance: 5,
    });
    expect(replay.purchased).toMatchObject([{ kind: 'paid', credits: 5, paymentEvidenceId: 'pay' }]);
  });

  it('同額同bucketでも別ledgerへ結ばれたStripe入金を誤採用しない', () => {
    const replay = replayOrihimeCreditProvenance({
      ledger: [row('grant', 'purchase', 10, 0, 10, 0, 10,
        { stripeEventId: 'evt-grant', paymentRecordId: 'pay-same-price' })],
      payments: [payment('pay-same-price', 'different-grant', 'purchased', 10, 2_000)],
      monthlyBalance: 0, purchasedBalance: 10,
    });
    expect(replay.purchased).toMatchObject([{ kind: 'unknown_paid', credits: 10, paymentEvidenceId: null }]);
  });

  it('Stripe入金に明示ledger linkがなければ同額でもunknown paidにする', () => {
    const replay = replayOrihimeCreditProvenance({
      ledger: [row('grant', 'purchase', 10, 0, 10, 0, 10, { stripeEventId: 'evt-grant' })],
      payments: [payment('pay-unlinked', null, 'purchased', 10, 2_000)],
      monthlyBalance: 0, purchasedBalance: 10,
    });
    expect(replay.purchased).toMatchObject([{ kind: 'unknown_paid', credits: 10, paymentEvidenceId: null }]);
  });

  it('store grantは同ledgerへ結ばれたStripe入金ではなく完全一致するstore keyだけを採用する', () => {
    const replay = replayOrihimeCreditProvenance({
      ledger: [row('store-grant', 'purchase', 10, 0, 10, 0, 10,
        { mobileStoreEventKey: 'store-exact', paymentRecordId: 'stripe-payment' })],
      payments: [payment('stripe-payment', 'store-grant', 'purchased', 10, 2_000)],
      monthlyBalance: 0, purchasedBalance: 10,
    });
    expect(replay.purchased).toMatchObject([{ kind: 'unknown_paid', credits: 10, paymentEvidenceId: null }]);
  });
});

function row(
  id: string,
  type: OrihimeCreditLedgerEvidence['type'],
  amount: number,
  monthlyDelta: number,
  purchasedDelta: number,
  monthlyAfter: number,
  purchasedAfter: number,
  optional: Partial<OrihimeCreditLedgerEvidence> = {},
): OrihimeCreditLedgerEvidence {
  return { id, type, amount, monthlyDelta, purchasedDelta, monthlyAfter, purchasedAfter,
    stripeEventId: null, mobileStoreEventKey: null, paymentRecordId: null, jobId: null, createdAt: at, ...optional };
}

function payment(
  id: string,
  sourceLedgerId: string | null,
  bucket: 'monthly' | 'purchased',
  credits: number,
  amountJpy: number,
) {
  return { id, source: 'stripe_payment', bucket, grantedCredits: credits,
    amountMicroJpy: BigInt(amountJpy) * 1_000_000n, sourceLedgerId, ledgerEventKey: null, createdAt: at } as const;
}
