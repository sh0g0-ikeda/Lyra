export type OrihimeCreditProvenanceKind = 'paid' | 'free' | 'unknown_paid';

export interface OrihimeCreditPaymentEvidence {
  id: string;
  source: 'stripe_payment' | 'store_price';
  amountMicroJpy: bigint;
  grantedCredits: number;
  bucket: 'monthly' | 'purchased';
  sourceLedgerId: string | null;
  ledgerEventKey: string | null;
  createdAt: Date;
}

export interface OrihimeCreditLedgerEvidence {
  id: string;
  type: 'signup_bonus' | 'monthly_grant' | 'purchase' | 'purchased_grant' | 'purchase_reversal' | 'consume' | 'refund';
  amount: number;
  monthlyDelta: number | null;
  purchasedDelta: number | null;
  monthlyAfter: number;
  purchasedAfter: number;
  stripeEventId: string | null;
  mobileStoreEventKey: string | null;
  paymentRecordId: string | null;
  jobId: string | null;
  createdAt: Date;
}

export interface OrihimeCreditProvenanceLot {
  kind: OrihimeCreditProvenanceKind;
  credits: number;
  sourceLedgerIds: readonly string[];
  paymentEvidenceId: string | null;
  paymentEvidenceSource: OrihimeCreditPaymentEvidence['source'] | null;
  paymentAmountMicroJpy: bigint | null;
  paymentGrantedCredits: number | null;
}

export interface OrihimeCreditProvenanceReplay {
  monthly: readonly OrihimeCreditProvenanceLot[];
  purchased: readonly OrihimeCreditProvenanceLot[];
}

type Bucket = 'monthly' | 'purchased';
type MutableLot = Omit<OrihimeCreditProvenanceLot, 'sourceLedgerIds'> & { sourceLedgerIds: string[] };

export function replayOrihimeCreditProvenance(input: {
  ledger: readonly OrihimeCreditLedgerEvidence[];
  payments: readonly OrihimeCreditPaymentEvidence[];
  monthlyBalance: number;
  purchasedBalance: number;
}): OrihimeCreditProvenanceReplay {
  const lots: Record<Bucket, MutableLot[]> = { monthly: [], purchased: [] };
  const consumedByJob = new Map<string, Record<Bucket, MutableLot[]>>();
  const usedPayments = new Set<string>();
  const paymentsById = new Map(input.payments.map((payment) => [payment.id, payment]));

  for (const row of input.ledger) {
    reconcileBefore(lots.monthly, row.monthlyAfter, row.monthlyDelta, row.id);
    reconcileBefore(lots.purchased, row.purchasedAfter, row.purchasedDelta, row.id);

    if (row.type === 'monthly_grant') {
      lots.monthly = [];
      if (row.monthlyAfter > 0) {
        lots.monthly.push(classifyGrant(row, 'monthly', row.monthlyAfter, input.payments, paymentsById, usedPayments));
      }
    } else if (row.type === 'signup_bonus') {
      addGrantDeltas(lots, row, 'free', input.payments, paymentsById, usedPayments);
    } else if (row.type === 'purchase' || row.type === 'purchased_grant') {
      addGrantDeltas(lots, row, 'unknown_paid', input.payments, paymentsById, usedPayments);
    } else if (row.type === 'refund') {
      restoreRefund(lots, consumedByJob, row);
    } else {
      consumeDeltas(lots, consumedByJob, row);
    }

    reconcileAfter(lots.monthly, row.monthlyAfter, row.id);
    reconcileAfter(lots.purchased, row.purchasedAfter, row.id);
  }

  reconcileAfter(lots.monthly, input.monthlyBalance, 'balance');
  reconcileAfter(lots.purchased, input.purchasedBalance, 'balance');
  return { monthly: mergeLots(lots.monthly), purchased: mergeLots(lots.purchased) };
}

export function takeOrihimeCreditProvenance(
  lots: readonly OrihimeCreditProvenanceLot[],
  credits: number,
): readonly OrihimeCreditProvenanceLot[] {
  let remaining = credits;
  const selected: MutableLot[] = [];
  for (const lot of lots) {
    if (remaining === 0) break;
    const amount = Math.min(lot.credits, remaining);
    selected.push({ ...lot, credits: amount, sourceLedgerIds: [...lot.sourceLedgerIds] });
    remaining -= amount;
  }
  if (remaining !== 0) throw new Error('Orihime credit provenance does not cover the balance');
  return mergeLots(selected);
}

function addGrantDeltas(
  lots: Record<Bucket, MutableLot[]>,
  row: OrihimeCreditLedgerEvidence,
  fallback: OrihimeCreditProvenanceKind,
  payments: readonly OrihimeCreditPaymentEvidence[],
  paymentsById: ReadonlyMap<string, OrihimeCreditPaymentEvidence>,
  usedPayments: Set<string>,
): void {
  for (const bucket of ['monthly', 'purchased'] as const) {
    const delta = bucket === 'monthly' ? row.monthlyDelta : row.purchasedDelta;
    if (delta === null || delta <= 0) continue;
    lots[bucket].push(row.type === 'signup_bonus'
      ? createLot(fallback, delta, row.id)
      : classifyGrant(row, bucket, delta, payments, paymentsById, usedPayments));
  }
}

function classifyGrant(
  row: OrihimeCreditLedgerEvidence,
  bucket: Bucket,
  credits: number,
  payments: readonly OrihimeCreditPaymentEvidence[],
  paymentsById: ReadonlyMap<string, OrihimeCreditPaymentEvidence>,
  usedPayments: Set<string>,
): MutableLot {
  let payment: OrihimeCreditPaymentEvidence | undefined;
  if (row.mobileStoreEventKey !== null) {
    payment = payments.find((candidate) => candidate.source === 'store_price'
      && candidate.ledgerEventKey === row.mobileStoreEventKey
      && candidate.bucket === bucket && candidate.grantedCredits === row.amount);
  } else if (row.stripeEventId !== null && row.paymentRecordId !== null) {
    const candidate = paymentsById.get(row.paymentRecordId);
    payment = candidate?.source === 'stripe_payment' && candidate.sourceLedgerId === row.id
      ? candidate : undefined;
  }
  if (payment === undefined || usedPayments.has(payment.id)
    || payment.bucket !== bucket || payment.grantedCredits !== row.amount) {
    return createLot('unknown_paid', credits, row.id);
  }
  usedPayments.add(payment.id);
  return {
    kind: 'paid', credits, sourceLedgerIds: [row.id], paymentEvidenceId: payment.id,
    paymentEvidenceSource: payment.source,
    paymentAmountMicroJpy: payment.amountMicroJpy, paymentGrantedCredits: payment.grantedCredits,
  };
}

function consumeDeltas(
  lots: Record<Bucket, MutableLot[]>,
  consumedByJob: Map<string, Record<Bucket, MutableLot[]>>,
  row: OrihimeCreditLedgerEvidence,
): void {
  for (const bucket of ['monthly', 'purchased'] as const) {
    const delta = bucket === 'monthly' ? row.monthlyDelta : row.purchasedDelta;
    if (delta === null || delta >= 0) continue;
    const removed = removeCredits(lots[bucket], -delta);
    if (row.jobId !== null) {
      const consumed = consumedByJob.get(row.jobId) ?? { monthly: [], purchased: [] };
      consumed[bucket].push(...removed);
      consumedByJob.set(row.jobId, consumed);
    }
  }
}

function restoreRefund(
  lots: Record<Bucket, MutableLot[]>,
  consumedByJob: Map<string, Record<Bucket, MutableLot[]>>,
  row: OrihimeCreditLedgerEvidence,
): void {
  for (const bucket of ['monthly', 'purchased'] as const) {
    const delta = bucket === 'monthly' ? row.monthlyDelta : row.purchasedDelta;
    if (delta === null || delta <= 0) continue;
    let remaining = delta;
    const restored: MutableLot[] = [];
    const consumed = row.jobId === null ? undefined : consumedByJob.get(row.jobId);
    if (consumed !== undefined) {
      for (const sourceBucket of bucket === 'monthly' ? ['monthly', 'purchased'] as const : ['purchased', 'monthly'] as const) {
        if (remaining === 0) break;
        const amount = Math.min(remaining, totalCredits(consumed[sourceBucket]));
        if (amount > 0) restored.push(...removeCredits(consumed[sourceBucket], amount));
        remaining -= amount;
      }
    }
    for (const lot of restored) lots[bucket].push({ ...lot, sourceLedgerIds: [...lot.sourceLedgerIds, row.id] });
    if (remaining > 0) lots[bucket].push(createLot('unknown_paid', remaining, row.id));
  }
}

function reconcileBefore(lots: MutableLot[], after: number, delta: number | null, sourceId: string): void {
  if (delta === null) return;
  reconcileAfter(lots, after - delta, sourceId);
}

function reconcileAfter(lots: MutableLot[], target: number, sourceId: string): void {
  const current = totalCredits(lots);
  if (current > target) removeCredits(lots, current - target);
  if (current < target) lots.push(createLot('unknown_paid', target - current, sourceId));
}

function removeCredits(lots: MutableLot[], credits: number): MutableLot[] {
  let remaining = credits;
  const removed: MutableLot[] = [];
  while (remaining > 0) {
    const lot = lots[0];
    if (lot === undefined) {
      removed.push(createLot('unknown_paid', remaining, 'unreconciled'));
      break;
    }
    const amount = Math.min(lot.credits, remaining);
    removed.push({ ...lot, credits: amount, sourceLedgerIds: [...lot.sourceLedgerIds] });
    lot.credits -= amount;
    remaining -= amount;
    if (lot.credits === 0) lots.shift();
  }
  return removed;
}

function createLot(kind: OrihimeCreditProvenanceKind, credits: number, sourceId: string): MutableLot {
  return { kind, credits, sourceLedgerIds: [sourceId], paymentEvidenceId: null,
    paymentEvidenceSource: null, paymentAmountMicroJpy: null, paymentGrantedCredits: null };
}

function mergeLots(lots: readonly MutableLot[]): OrihimeCreditProvenanceLot[] {
  const merged: MutableLot[] = [];
  for (const lot of lots) {
    if (lot.credits <= 0) continue;
    const previous = merged.at(-1);
    if (previous !== undefined && previous.kind === lot.kind
      && previous.paymentEvidenceId === lot.paymentEvidenceId
      && previous.paymentEvidenceSource === lot.paymentEvidenceSource
      && previous.paymentAmountMicroJpy === lot.paymentAmountMicroJpy
      && previous.paymentGrantedCredits === lot.paymentGrantedCredits) {
      previous.credits += lot.credits;
      previous.sourceLedgerIds.push(...lot.sourceLedgerIds);
    } else {
      merged.push({ ...lot, sourceLedgerIds: [...lot.sourceLedgerIds] });
    }
  }
  return merged;
}

function totalCredits(lots: readonly MutableLot[]): number {
  return lots.reduce((sum, lot) => sum + lot.credits, 0);
}
