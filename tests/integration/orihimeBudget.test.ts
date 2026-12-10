import { calculateOrihimeReservationCost, GPT_6_1_TERRA_STANDARD_RATES, ORIHIME_STANDARD_MODEL_RATES } from '../../src/domain/agent/OrihimeBudget.js';
import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresOrihimeBudgetRepository } from '../../src/repositories/OrihimeBudgetRepository.js';
import { PostgresAccountDeletionRepository } from '../../src/repositories/AccountDeletionRepository.js';
import { AccountDeletionService } from '../../src/services/account/AccountDeletionService.js';
import { OrihimeBudgetService } from '../../src/services/agent/OrihimeBudgetService.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';
import { checkDeploymentDataInvariants } from '../../scripts/checkDeploymentDataInvariants.js';

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.APP_ENV === 'test' && databaseUrl !== undefined
  && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(databaseUrl).hostname)
  && new URL(databaseUrl).pathname === '/lyra_test';
const suite = enabled ? describe : describe.skip;
const now = new Date('2026-12-10T00:00:00.000Z');

suite('Orihime budget repository', () => {
  const schema = `orihime_budget_${randomUUID().replaceAll('-', '')}`;
  let admin: Pool;
  let pool: Pool;
  let database: DatabaseClient & TransactionRunner;
  let service: OrihimeBudgetService;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({
      connectionString: databaseUrl,
      max: 8,
      options: `-c search_path=${schema},public -c statement_timeout=30000`,
    });
    database = testDatabase(pool);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    service = new OrihimeBudgetService(new PostgresOrihimeBudgetRepository(database, () => now), {
      verifiedRevenueFloorMicroJpyPerCredit: 10_000_000n,
      marginBasisPoints: 3_000,
      initialPromoCredits: 5,
      verifiedAt: now,
      validUntil: new Date('2026-12-11T00:00:00.000Z'),
      pricingVersion: 'integration-v1',
    }, () => now);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin !== undefined) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await database.query('TRUNCATE TABLE stripe_credit_grant_evidence');
    await database.query('DELETE FROM orihime_budget_accounts');
    await database.query('DELETE FROM agent_chats');
    await database.query('DELETE FROM generation_jobs');
    await database.query('DELETE FROM account_deletion_requests');
    await database.query('DELETE FROM mobile_store_purchase_events');
    await database.query('DELETE FROM mobile_store_purchases');
    await database.query('DELETE FROM stripe_payment_adjustment_objects');
    await database.query('DELETE FROM stripe_unresolved_payment_adjustments');
    await database.query('DELETE FROM credit_ledger');
    await database.query('DELETE FROM stripe_payment_recoveries');
    await database.query('DELETE FROM payment_records');
    await database.query('DELETE FROM organization_members');
    await database.query('DELETE FROM organizations');
    await database.query('DELETE FROM credit_balances');
    await database.query('DELETE FROM users');
  });

  it('initial 50%をscopeごとに一度だけ付与する', async () => {
    const userId = await seedUser();
    const first = await service.ensure({ actorUserId: userId, organizationId: null });
    const replay = await service.ensure({ actorUserId: userId, organizationId: null });
    expect(first.promotionalAvailableMicroJpy).toBe(35_000_000n);
    expect(replay.promotionalAvailableMicroJpy).toBe(35_000_000n);
    expect((await database.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM orihime_budget_funding_lots WHERE funding_kind='promo_initial'",
    )).rows[0]?.count).toBe('1');
  });

  it('Lyra debitとpromo_unknown funding lotを同じtransactionで一度だけ記録する', async () => {
    const userId = await seedUser();
    await seedPurchasedBalance(userId, 3);
    await service.ensure({ actorUserId: userId, organizationId: null });
    const key = randomUUID();
    const first = await service.charge({ actorUserId: userId, organizationId: null },
      { credits: 2, idempotencyKey: key, reason: 'manual' });
    const replay = await service.charge({ actorUserId: userId, organizationId: null },
      { credits: 2, idempotencyKey: key, reason: 'manual' });
    expect(first.availableMicroJpy).toBe(49_000_000n);
    expect(replay.availableMicroJpy).toBe(49_000_000n);
    expect((await database.query<{ purchased_credits: number }>(
      'SELECT purchased_credits FROM credit_balances WHERE user_id=$1', [userId],
    )).rows[0]?.purchased_credits).toBe(1);
    expect((await database.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM credit_ledger WHERE user_id=$1 AND type='consume' AND description='OrihimeAI budget refill'",
      [userId],
    )).rows[0]?.count).toBe('1');
    expect((await database.query<{ funding_kind: string }>(
      "SELECT funding_kind FROM orihime_budget_funding_lots WHERE source_credit_ledger_id IS NOT NULL",
    )).rows[0]?.funding_kind).toBe('promo_unknown');
  });

  it('unknown paidも由来を保持したまま基準単価でrefillへ使う', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await database.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,3)', [userId]);
    await database.query(`INSERT INTO credit_ledger(
      user_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,description,created_at
    ) VALUES
      ($1,'purchase',2,0,2,0,2,'historical manual grant','2026-12-01T00:00:00Z'),
      ($1,'signup_bonus',1,0,1,0,3,'known free grant','2026-12-01T00:00:01Z')`, [userId]);
    await service.ensure(scope);

    await expect(service.charge(scope, {
      credits: 2, idempotencyKey: randomUUID(), reason: 'manual',
    })).resolves.toMatchObject({ promotionalAvailableMicroJpy: 49_000_000n });
    expect((await database.query<{ purchased_credits: number }>(
      'SELECT purchased_credits FROM credit_balances WHERE user_id=$1', [userId],
    )).rows[0]?.purchased_credits).toBe(1);
    const funded = (await database.query<{ snapshot: Record<string, unknown> }>(`
      SELECT source_snapshot AS snapshot FROM orihime_budget_funding_lots
      WHERE source_credit_ledger_id IS NOT NULL`)).rows[0]?.snapshot;
    expect(funded).toMatchObject({ classification: 'unknown_paid' });
  });

  it('known paidの実売額に関係なく設定済み基準原価率でcapを作る', async () => {
    const userId = await seedUser();
    await seedStripePurchasedBalance(userId, 10, 90);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await service.charge({ actorUserId: userId, organizationId: null },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    expect((await database.query<{ purchased_credits: number }>(
      'SELECT purchased_credits FROM credit_balances WHERE user_id=$1', [userId],
    )).rows[0]?.purchased_credits).toBe(9);
    expect((await database.query<{ minted: string }>(
      `SELECT minted_cost_cap_micro_jpy::text AS minted FROM orihime_budget_funding_lots
       WHERE funding_kind='paid_credit'`,
    )).rows[0]?.minted).toBe('7000000');
    expect(await service.readBalance({ actorUserId: userId, organizationId: null }))
      .toMatchObject({ availableMicroJpy: 42_000_000n, availableCreditMicrounits: 6_000_000n });
  });

  it('paid lotも実売額ではなく基準原価率でcredit比率を高精度維持する', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await seedStripePurchasedBalance(userId, 1, 9);
    await service.ensure(scope);
    const initial = await service.reserve(scope, {
      runId: await seedRun(userId, null), callId: 'consume-initial', attempt: 1,
      maximumCostMicroJpy: 35_000_000n, model: 'gpt-6.1-terra', rateMetadata: {},
    });
    await service.settle(scope, initial.id, {
      actualCostMicroJpy: 35_000_000n, usage: { input_tokens: 1 }, requestId: 'req-initial',
    });
    await service.charge(scope, { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    const partial = await service.reserve(scope, {
      runId: await seedRun(userId, null), callId: 'partial-cheap', attempt: 1,
      maximumCostMicroJpy: 3_500_000n, model: 'gpt-6.1-terra', rateMetadata: {},
    });
    expect(await service.readBalance(scope)).toMatchObject({ availableCreditMicrounits: 500_000n });
    await service.hold(scope, partial.id, { reason: 'transport', requestId: null });
    expect(await service.readBalance(scope)).toMatchObject({
      availableCreditMicrounits: 500_000n, heldMicroJpy: 3_500_000n,
    });
    await service.release(scope, partial.id, { reason: 'audited_not_incurred' });
    expect(await service.readBalance(scope)).toMatchObject({ availableCreditMicrounits: 1_000_000n });
  });

  it('予約はoverflowを保持しsettle時に未使用分だけ戻す', async () => {
    const userId = await seedUser();
    await seedPurchasedBalance(userId, 10);
    await service.ensure({ actorUserId: userId, organizationId: null });
    const runId = await seedRun(userId, null);
    const reservation = await service.reserve({ actorUserId: userId, organizationId: null }, {
      runId, callId: 'call-1', attempt: 1, maximumCostMicroJpy: 40_000_000n,
      model: 'gpt-6.1-terra', rateMetadata: { pricing_version: 'integration-v1' },
    });
    const during = await service.readBalance({ actorUserId: userId, organizationId: null });
    expect(during.reservedMicroJpy).toBe(40_000_000n);
    expect(during.availableMicroJpy).toBe(30_000_000n);
    await service.settle({ actorUserId: userId, organizationId: null }, reservation.id, {
      actualCostMicroJpy: 10_000_000n, usage: { input_tokens: 1 }, requestId: 'req-1',
    });
    const after = await service.readBalance({ actorUserId: userId, organizationId: null });
    expect(after.reservedMicroJpy).toBe(0n);
    expect(after.availableMicroJpy).toBe(60_000_000n);
  });

  it('並列reservationはaccount lockでover-allocateしない', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    await service.updateAutoCharge(scope, false, randomUUID());
    const leftRunId = await seedRun(userId, null);
    const rightRunId = await seedRun(userId, null);
    const results = await Promise.allSettled([
      service.reserve(scope, { runId: leftRunId, callId: 'left', attempt: 1,
        maximumCostMicroJpy: 30_000_000n, model: 'gpt-6.1-terra', rateMetadata: {} }),
      service.reserve(scope, { runId: rightRunId, callId: 'right', attempt: 1,
        maximumCostMicroJpy: 30_000_000n, model: 'gpt-6.1-terra', rateMetadata: {} }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  });

  it('auto chargeはcost額でなくcredit比率から100%までの不足5creditを補う', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await seedPurchasedBalance(userId, 5);
    await service.ensure(scope);
    await service.reserve(scope, {
      runId: await seedRun(userId, null), callId: 'auto-percent-refill', attempt: 1,
      maximumCostMicroJpy: 40_000_000n, model: 'gpt-6.1-terra', rateMetadata: {},
    });
    const event = (await database.query<{ metadata: Record<string, unknown> }>(`
      SELECT metadata FROM orihime_budget_events WHERE event_type='auto_refill'`)).rows[0];
    expect(event?.metadata).toMatchObject({
      credits: 5,
      gauge_credit_microunits_before: '5000000',
      gauge_credit_microunits_after: '10000000',
    });
  });

  it('v2 runは初期50%から100credit fullまで不足50creditだけ自動補充する', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await seedPurchasedBalance(userId, 50);
    const current = new OrihimeBudgetService(new PostgresOrihimeBudgetRepository(database, () => now), {
      verifiedRevenueFloorMicroJpyPerCredit: 10_000_000n,
      marginBasisPoints: 1_500,
      initialPromoCredits: 50,
      verifiedAt: now,
      validUntil: new Date('2026-12-11T00:00:00.000Z'),
      pricingVersion: 'integration-v2',
    }, () => now);
    await expect(current.ensure(scope, 2)).resolves.toMatchObject({
      promotionalAvailableMicroJpy: 425_000_000n,
      availableCreditMicrounits: 50_000_000n,
    });

    await current.reserve(scope, {
      runId: await seedRun(userId, null, 'running', 2), callId: 'v2-auto-percent-refill', attempt: 1,
      maximumCostMicroJpy: 500_000_000n, model: 'gpt-6.1-terra', rateMetadata: {},
    });
    const event = (await database.query<{ metadata: Record<string, unknown> }>(`
      SELECT metadata FROM orihime_budget_events WHERE event_type='auto_refill'`)).rows[0];
    expect(event?.metadata).toMatchObject({
      credits: 50,
      gauge_credit_microunits_before: '50000000',
      gauge_credit_microunits_after: '100000000',
    });
    expect((await database.query<{ purchased_credits: number }>(
      'SELECT purchased_credits FROM credit_balances WHERE user_id=$1', [userId],
    )).rows[0]?.purchased_credits).toBe(0);
  });

  it('actualがreservationを超えた場合はheldにしてreleaseを拒否する', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    const runId = await seedRun(userId, null);
    const reservation = await service.reserve(scope, {
      runId, callId: 'overrun', attempt: 1, maximumCostMicroJpy: 10_000_000n,
      model: 'gpt-6.1-terra', rateMetadata: {},
    });
    await expect(service.settle(scope, reservation.id, {
      actualCostMicroJpy: 10_000_001n, usage: { input_tokens: 1 }, requestId: 'req-overrun',
    })).rejects.toMatchObject({ code: 'ORIHIME_BUDGET_HELD' });
    expect(await service.readBalance(scope)).toMatchObject({ heldMicroJpy: 10_000_000n });
    await expect(service.release(scope, reservation.id, { reason: 'cancelled' }))
      .rejects.toThrow('Incurred Orihime cost cannot be released');
  });

  it('transport不明はheldのままにし監査releaseだけが残高へ戻す', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    const runId = await seedRun(userId, null);
    const reservation = await service.reserve(scope, {
      runId, callId: 'transport', attempt: 1, maximumCostMicroJpy: 5_000_000n,
      model: 'gpt-6.1-terra', rateMetadata: {},
    });
    await service.hold(scope, reservation.id, { reason: 'transport', requestId: null });
    expect(await service.readBalance(scope)).toMatchObject({ availableMicroJpy: 30_000_000n, heldMicroJpy: 5_000_000n });
    await service.release(scope, reservation.id, { reason: 'audited_no_usage' });
    expect(await service.readBalance(scope)).toMatchObject({ availableMicroJpy: 35_000_000n, heldMicroJpy: 0n });
  });

  it('reserveはrunning runのactorとbilling scopeを同じtransactionで束縛する', async () => {
    const userId = await seedUser();
    const otherId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    const otherRun = await seedRun(otherId, null);
    await expect(service.reserve(scope, {
      runId: otherRun, callId: 'wrong-actor', attempt: 1, maximumCostMicroJpy: 1_000_000n,
      model: 'gpt-6.1-terra', rateMetadata: {},
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const stoppedRun = await seedRun(userId, null, 'failed');
    await expect(service.reserve(scope, {
      runId: stoppedRun, callId: 'stopped', attempt: 1, maximumCostMicroJpy: 1_000_000n,
      model: 'gpt-6.1-terra', rateMetadata: {},
    })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('waiting_job runはtrusted execution jobが同じrunとscopeに紐づく場合だけreserveできる', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    const runId = await seedRun(userId, null, 'waiting_job');
    await expect(service.reserve(scope, {
      runId, callId: 'missing-job', attempt: 1, maximumCostMicroJpy: 1_000_000n,
      model: 'gpt-6.1-terra', rateMetadata: {},
    })).rejects.toMatchObject({ code: 'CONFLICT' });
    const executionJobId = await seedExecutionJob(runId, userId, null);
    await expect(service.reserve(scope, {
      runId, executionJobId, callId: 'linked-job', attempt: 1, maximumCostMicroJpy: 1_000_000n,
      model: 'gpt-6.1-terra', rateMetadata: {},
    })).resolves.toMatchObject({ runId, status: 'reserved' });
    await expect(service.reserve(scope, {
      runId, executionJobId: randomUUID(), callId: 'foreign-job', attempt: 1,
      maximumCostMicroJpy: 1_000_000n, model: 'gpt-6.1-terra', rateMetadata: {},
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('settle後の二次holdは精算結果を上書きせずnoopになる', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    const reservation = await service.reserve(scope, {
      runId: await seedRun(userId, null), callId: 'settled-then-hold', attempt: 1,
      maximumCostMicroJpy: 2_000_000n, model: 'gpt-6.1-terra', rateMetadata: {},
    });
    const settled = await service.settle(scope, reservation.id, {
      actualCostMicroJpy: 1_000_000n, usage: { input_tokens: 1 }, requestId: 'req-settled',
    });
    const replay = await service.hold(scope, reservation.id, {
      reason: 'settlement', requestId: 'req-settled',
    });
    expect(replay).toEqual(settled);
  });

  it('verified paid provenanceだけを30% cost cap lotにする', async () => {
    const userId = await seedUser();
    await seedStripePurchasedBalance(userId, 10, 100);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await service.charge({ actorUserId: userId, organizationId: null },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    const lot = (await database.query<{
      funding_kind: string; verified_revenue_micro_jpy: string; minted_cost_cap_micro_jpy: string;
    }>(`SELECT funding_kind,verified_revenue_micro_jpy::text,minted_cost_cap_micro_jpy::text
      FROM orihime_budget_funding_lots WHERE source_credit_ledger_id IS NOT NULL`)).rows[0];
    expect(lot).toEqual({ funding_kind: 'paid_credit', verified_revenue_micro_jpy: '10000000', minted_cost_cap_micro_jpy: '7000000' });
  });

  it('payment rowの金額が後から変わってもimmutable evidence snapshotだけでpaid capを算出する', async () => {
    const userId = await seedUser();
    const paymentId = await seedStripePurchasedBalance(userId, 10, 100);
    await database.query('UPDATE payment_records SET amount_jpy=900 WHERE id=$1', [paymentId]);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await service.charge({ actorUserId: userId, organizationId: null },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    expect((await database.query<{ verified_revenue_micro_jpy: string }>(`
      SELECT verified_revenue_micro_jpy::text FROM orihime_budget_funding_lots
      WHERE source_credit_ledger_id IS NOT NULL`)).rows[0]?.verified_revenue_micro_jpy).toBe('10000000');
  });

  it('同creditsのStripe paymentがあっても063のledger linkがなければpaid原資にしない', async () => {
    const userId = await seedUser();
    await database.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,2)', [userId]);
    await seedStripePayment(userId, 'purchased', 2, 100);
    await database.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,
      monthly_after,purchased_after,description,stripe_event_id)
      VALUES($1,'purchase',2,0,2,0,2,'unlinked Stripe grant',$2)`, [userId, `evt_${randomUUID()}`]);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await expect(service.charge({ actorUserId: userId, organizationId: null },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' })).resolves.toBeDefined();
    expect((await database.query<{ classification: string }>(`
      SELECT source_snapshot->>'classification' AS classification
      FROM orihime_budget_funding_lots WHERE source_credit_ledger_id IS NOT NULL`)).rows[0]?.classification)
      .toBe('unknown_paid');
  });

  it('月をまたいだmonthly paidは現期間lotだけを残高として使う', async () => {
    const userId = await seedUser();
    await database.query(`INSERT INTO credit_balances(user_id,monthly_credits,monthly_expires_at)
      VALUES($1,10,$2)`, [userId, new Date('2027-01-01T00:00:00.000Z')]);
    const oldPaymentId = await seedStripePayment(userId, 'monthly', 10, 100);
    const oldEventId = `evt_${randomUUID()}`;
    await database.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,
      monthly_after,purchased_after,description,stripe_event_id,created_at)
      VALUES($1,'monthly_grant',10,10,0,10,0,'old month',$2,'2026-11-01T00:00:01Z'),
        ($1,'consume',-10,-10,0,0,0,'old spend',NULL,'2026-11-02T00:00:00Z')`, [userId, oldEventId]);
    await seedStripeEvidence(oldPaymentId, oldEventId);
    const newPaymentId = await seedStripePayment(userId, 'monthly', 10, 100);
    const newEventId = `evt_${randomUUID()}`;
    await database.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,
      monthly_after,purchased_after,description,stripe_event_id,created_at)
      VALUES($1,'monthly_grant',10,10,0,10,0,'new month',$2,'2026-12-01T00:00:01Z')`,
    [userId, newEventId]);
    await seedStripeEvidence(newPaymentId, newEventId);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await expect(service.charge({ actorUserId: userId, organizationId: null },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' })).resolves.toBeDefined();
  });

  it('消費済みの古い低単価paidは残存freeの利用を妨げない', async () => {
    const userId = await seedUser();
    await database.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,2)', [userId]);
    await seedStripePayment(userId, 'purchased', 2, 1);
    await database.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,
      monthly_after,purchased_after,description,stripe_event_id,created_at)
      VALUES($1,'purchase',2,0,2,0,2,'cheap',$2,'2026-12-01T00:00:00Z'),
        ($1,'consume',-2,0,-2,0,0,'spent cheap',NULL,'2026-12-01T00:00:01Z'),
        ($1,'signup_bonus',2,0,2,0,2,'free',NULL,'2026-12-01T00:00:02Z')`, [userId, `evt_${randomUUID()}`]);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await service.charge({ actorUserId: userId, organizationId: null },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    expect((await database.query<{ funding_kind: string }>(`SELECT funding_kind
      FROM orihime_budget_funding_lots WHERE source_credit_ledger_id IS NOT NULL`)).rows[0]?.funding_kind)
      .toBe('promo_unknown');
  });

  it('freeとpaid混在は由来別lotを作る', async () => {
    const userId = await seedUser();
    await database.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,2)', [userId]);
    await database.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,
      monthly_after,purchased_after,description) VALUES($1,'signup_bonus',1,0,1,0,1,'free')`, [userId]);
    const paymentId = await seedStripePayment(userId, 'purchased', 1, 20);
    const eventId = `evt_${randomUUID()}`;
    await database.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,
      monthly_after,purchased_after,description,stripe_event_id)
      VALUES($1,'purchase',1,0,1,0,2,'paid',$2)`, [userId, eventId]);
    await seedStripeEvidence(paymentId, eventId);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await service.charge({ actorUserId: userId, organizationId: null },
      { credits: 2, idempotencyKey: randomUUID(), reason: 'manual' });
    const kinds = (await database.query<{ funding_kind: string }>(`SELECT funding_kind
      FROM orihime_budget_funding_lots WHERE source_credit_ledger_id IS NOT NULL ORDER BY funding_kind`))
      .rows.map((row) => row.funding_kind);
    expect(kinds).toEqual(['paid_credit', 'promo_unknown']);
  });

  it('storeまたは証拠不明のpaidもfreeへ偽分類せず基準単価で使う', async () => {
    const userId = await seedUser();
    await database.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,2)', [userId]);
    await database.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,
      monthly_after,purchased_after,description,mobile_store_event_key)
      VALUES($1,'purchase',2,0,2,0,2,'store',$2)`, [userId, 'a'.repeat(43)]);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await expect(service.charge({ actorUserId: userId, organizationId: null },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' })).resolves.toBeDefined();
    expect((await database.query<{ purchased_credits: number }>(
      'SELECT purchased_credits FROM credit_balances WHERE user_id=$1', [userId])).rows[0]?.purchased_credits).toBe(1);
    expect((await database.query<{ classification: string }>(`
      SELECT source_snapshot->>'classification' AS classification
      FROM orihime_budget_funding_lots WHERE source_credit_ledger_id IS NOT NULL`)).rows[0]?.classification)
      .toBe('unknown_paid');
  });

  it('検証済みstore実額はpaidになり後発revocationで未使用capを隔離する', async () => {
    const userId = await seedUser();
    const ledgerKey = 'l'.repeat(43);
    const purchaseId = randomUUID();
    await database.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,10)', [userId]);
    await database.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,
      monthly_after,purchased_after,description,mobile_store_event_key)
      VALUES($1,'purchase',10,0,10,0,10,'verified store',$2)`, [userId, ledgerKey]);
    await database.query(`INSERT INTO mobile_store_purchases(id,user_id,store,environment,external_purchase_key,
      product_id,kind,credit_package_code,state,transaction_key,granted_credits,last_observed_at)
      VALUES($1,$2,'google','production',$3,'credits_200','credit_pack','credits_200','active',$4,10,NOW())`,
    [purchaseId, userId, 'e'.repeat(43), 't'.repeat(43)]);
    await database.query(`INSERT INTO mobile_store_purchase_events(purchase_id,store,event_key,transaction_key,
      operation,provider_event_type,state,occurred_at,metadata)
      VALUES($1,'google',$2,$3,'grant','test','active',NOW(),$4::jsonb)`, [purchaseId, 'v'.repeat(43),
      't'.repeat(43), JSON.stringify({ price_evidence_v1: {
        version: 1, status: 'verified', source: 'google_order', currency: 'JPY',
        gross_amount_nanos: '100000000000', tax_amount_nanos: '10000000000',
        developer_revenue_nanos: '70000000000', quantity: 1, offer_discount_type: null,
        verified_at: now.toISOString(), ledger_event_key: ledgerKey,
      } })]);
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    await service.charge(scope, { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    expect(await service.readBalance(scope)).toMatchObject({
      paidAvailableMicroJpy: 7_000_000n, availableCreditMicrounits: 6_000_000n,
    });
    await database.query("UPDATE mobile_store_purchases SET state='revoked',reversed_credits=10 WHERE id=$1", [purchaseId]);
    expect(await service.readBalance(scope)).toMatchObject({
      paidAvailableMicroJpy: 0n, availableCreditMicrounits: 5_000_000n,
    });
  });

  it('Stripe pending refundはcapを隔離しfailed確定時に復元する', async () => {
    const userId = await seedUser();
    const paymentId = await seedStripePurchasedBalance(userId, 10, 100);
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    await service.charge(scope, { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    await database.query(`INSERT INTO stripe_unresolved_payment_adjustments(payment_record_id,
      stripe_payment_intent_id,stripe_charge_id,provider_type,provider_object_id,status,amount_jpy,
      observed_refunded_amount_jpy,last_stripe_event_id)
      VALUES($1,$2,$3,'refund',$4,'pending',100,0,$5)`, [paymentId, `pi_${randomUUID()}`,
      `ch_${randomUUID()}`, `re_${randomUUID()}`, `evt_${randomUUID()}`]);
    expect(await service.readBalance(scope)).toMatchObject({ paidAvailableMicroJpy: 0n });
    await database.query(`UPDATE stripe_unresolved_payment_adjustments
      SET status='failed',resolved_at=NOW() WHERE payment_record_id=$1`, [paymentId]);
    expect(await service.readBalance(scope)).toMatchObject({ paidAvailableMicroJpy: 7_000_000n });
  });

  it('Stripe確定refundは未使用capを止め既発生token超過だけloss集計する', async () => {
    const userId = await seedUser();
    const paymentId = await seedStripePurchasedBalance(userId, 10, 100);
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    await service.charge(scope, { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    const reservation = await service.reserve(scope, {
      runId: await seedRun(userId, null), callId: 'pre-refund-cost', attempt: 1,
      maximumCostMicroJpy: 37_000_000n, model: 'gpt-6.1-terra', rateMetadata: {},
    });
    await service.settle(scope, reservation.id, {
      actualCostMicroJpy: 37_000_000n, usage: { input_tokens: 1 }, requestId: 'req-pre-refund',
    });
    await database.query(`INSERT INTO stripe_payment_recoveries(payment_record_id,stripe_payment_intent_id,
      currency,credit_bucket,granted_credits,observed_refunded_amount_jpy,target_reversal_credits,
      reversed_credits,unrecovered_credits)
      VALUES($1,$2,'jpy','purchased',10,80,8,0,8)`, [paymentId, `pi_${randomUUID()}`]);
    expect(await service.readBalance(scope)).toMatchObject({
      availableMicroJpy: 0n, paidAvailableMicroJpy: 0n, availableCreditMicrounits: 0n,
    });
    const provenance = (await database.query<{ snapshot: Record<string, unknown> }>(`
      SELECT source_snapshot AS snapshot FROM orihime_budget_funding_lots WHERE funding_kind='paid_credit'`)).rows[0];
    expect(provenance?.snapshot).toMatchObject({
      provenance_withheld_micro_jpy: '5000000',
      provenance_loss_micro_jpy: '600000',
      provenance_effective_revenue_micro_jpy: '20000000',
    });
  });

  it('期限切れmonthlyのjob refundをpurchasedへ移してもpaid provenanceを継承する', async () => {
    const userId = await seedUser();
    const jobId = randomUUID();
    await database.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,5)', [userId]);
    const paymentId = await seedStripePayment(userId, 'monthly', 5, 100);
    const eventId = `evt_${randomUUID()}`;
    await database.query(`INSERT INTO credit_ledger(user_id,type,amount,monthly_delta,purchased_delta,
      monthly_after,purchased_after,description,stripe_event_id,job_id,created_at)
      VALUES($1,'monthly_grant',5,5,0,5,0,'grant',$2,NULL,'2026-12-01T00:00:00Z'),
        ($1,'consume',-5,-5,0,0,0,'consume',NULL,$3,'2026-12-01T00:00:01Z'),
        ($1,'refund',5,0,5,0,5,'expired refund',NULL,$3,'2026-12-01T00:00:02Z')`, [userId, eventId, jobId]);
    await seedStripeEvidence(paymentId, eventId);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await service.charge({ actorUserId: userId, organizationId: null },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    expect((await database.query<{ funding_kind: string }>(`SELECT funding_kind
      FROM orihime_budget_funding_lots WHERE source_credit_ledger_id IS NOT NULL`)).rows[0]?.funding_kind)
      .toBe('paid_credit');
  });

  it('同じcharge idempotency keyの並列実行でもdebitは一度だけ', async () => {
    const userId = await seedUser();
    await seedPurchasedBalance(userId, 2);
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    const key = randomUUID();
    await Promise.all([
      service.charge(scope, { credits: 1, idempotencyKey: key, reason: 'manual' }),
      service.charge(scope, { credits: 1, idempotencyKey: key, reason: 'manual' }),
    ]);
    expect((await database.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM credit_ledger
      WHERE user_id=$1 AND description='OrihimeAI budget refill'`, [userId])).rows[0]?.count).toBe('1');
  });

  it('期限切れmonthly creditsを使わずpurchasedだけをdebitする', async () => {
    const userId = await seedUser();
    await database.query(`INSERT INTO credit_balances (
      user_id,monthly_credits,purchased_credits,monthly_expires_at
    ) VALUES ($1,5,1,$2)`, [userId, new Date('2026-12-09T00:00:00.000Z')]);
    await database.query(`INSERT INTO credit_ledger (
      user_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,description
    ) VALUES ($1,'signup_bonus',6,5,1,5,1,'expired fixture')`, [userId]);
    await service.ensure({ actorUserId: userId, organizationId: null });
    await service.charge({ actorUserId: userId, organizationId: null },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    expect((await database.query<{ monthly_credits: number; purchased_credits: number; monthly_expires_at: Date | null }>(
      'SELECT monthly_credits,purchased_credits,monthly_expires_at FROM credit_balances WHERE user_id=$1', [userId],
    )).rows[0]).toEqual({ monthly_credits: 0, purchased_credits: 0, monthly_expires_at: null });
  });

  it('organization settingsはmanage_billing、refillはgenerateを要求する', async () => {
    const ownerId = await seedUser();
    const editorId = await seedUser();
    const billingId = await seedUser();
    const organizationId = randomUUID();
    await database.query(`INSERT INTO organizations (
      id,name,plan_key,created_by_user_id
    ) VALUES ($1,'Budget Org','enterprise_a',$2)`, [organizationId, ownerId]);
    for (const [userId, role] of [[ownerId, 'owner'], [editorId, 'editor'], [billingId, 'billing']] as const) {
      await database.query(`INSERT INTO organization_members (
        organization_id,user_id,role,status,joined_at
      ) VALUES ($1,$2,$3,'active',NOW())`, [organizationId, userId, role]);
    }
    await database.query('INSERT INTO organization_credit_balances (organization_id,purchased_credits) VALUES ($1,2)', [organizationId]);
    await expect(service.updateAutoCharge({ actorUserId: billingId, organizationId }, false, randomUUID()))
      .resolves.toMatchObject({ autoCharge: false, promotionalAvailableMicroJpy: 35_000_000n });
    await expect(service.updateAutoCharge({ actorUserId: editorId, organizationId }, false, randomUUID()))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(service.updateAutoCharge({ actorUserId: ownerId, organizationId }, false, randomUUID()))
      .resolves.toMatchObject({ autoCharge: false });
    await expect(service.charge({ actorUserId: billingId, organizationId },
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('期限切れpricingでも既存settings更新は許可するが新規mintは出所を問わず拒否する', async () => {
    const existingUserId = await seedUser();
    const existingScope = { actorUserId: existingUserId, organizationId: null } as const;
    await service.ensure(existingScope);
    const staleService = new OrihimeBudgetService(new PostgresOrihimeBudgetRepository(database, () => now), {
      verifiedRevenueFloorMicroJpyPerCredit: 10_000_000n,
      marginBasisPoints: 3_000,
      initialPromoCredits: 5,
      verifiedAt: new Date('2026-12-08T00:00:00.000Z'),
      validUntil: new Date('2026-12-09T00:00:00.000Z'),
      pricingVersion: 'expired-integration-v1',
    }, () => now);
    await expect(staleService.updateAutoCharge(existingScope, false, randomUUID()))
      .resolves.toMatchObject({ autoCharge: false });
    await seedPurchasedBalance(existingUserId, 1);
    await expect(staleService.charge(existingScope,
      { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' }))
      .rejects.toMatchObject({ code: 'ORIHIME_PRICING_UNAVAILABLE' });
    expect((await database.query<{ purchased_credits: number }>(
      'SELECT purchased_credits FROM credit_balances WHERE user_id=$1', [existingUserId],
    )).rows[0]?.purchased_credits).toBe(1);

    const absentUserId = await seedUser();
    await expect(staleService.updateAutoCharge(
      { actorUserId: absentUserId, organizationId: null }, true, randomUUID(),
    )).rejects.toMatchObject({ code: 'ORIHIME_PRICING_UNAVAILABLE' });
  });

  it('新しいbudget FKは既存userとorganization削除を妨げない', async () => {
    const personalId = await seedUser();
    await service.ensure({ actorUserId: personalId, organizationId: null });
    await expect(database.query('DELETE FROM users WHERE id=$1', [personalId])).resolves.toBeDefined();

    const ownerId = await seedUser();
    const organizationId = randomUUID();
    await database.query(`INSERT INTO organizations (id,name,plan_key,created_by_user_id)
      VALUES ($1,'Disposable Org','enterprise_a',$2)`, [organizationId, ownerId]);
    await database.query(`INSERT INTO organization_members (
      organization_id,user_id,role,status,joined_at
    ) VALUES ($1,$2,'owner','active',NOW())`, [organizationId, ownerId]);
    await service.ensure({ actorUserId: ownerId, organizationId });
    await expect(database.query('DELETE FROM organizations WHERE id=$1', [organizationId])).resolves.toBeDefined();
    expect((await database.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM orihime_budget_accounts',
    )).rows[0]?.count).toBe('0');
  });

  it('既存account deletion serviceをbudget provenance付きでも完了できる', async () => {
    const userId = await seedUser();
    await seedPurchasedBalance(userId, 1);
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    await service.charge(scope, { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    const deletion = new AccountDeletionService(
      new PostgresAccountDeletionRepository(database, database),
      { cancelPersonalSubscription: async () => undefined },
      { disableIdentity: async () => undefined, deleteIdentity: async () => undefined },
      { deleteExactObject: async () => undefined },
      'orihime-budget-account-deletion-test-secret',
    );

    await expect(deletion.requestDeletion({
      userId,
      identityId: userId,
      confirmation: 'DELETE',
      acknowledgePersonalSubscriptions: true,
      acknowledgeStoreBilling: true,
      acknowledgePersonalAssets: true,
    })).resolves.toEqual({ status: 'completed', blockers: [] });
    expect((await database.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM orihime_budget_accounts WHERE user_id=$1', [userId],
    )).rows[0]?.count).toBe('1');
  });

  it('provenance ledger削除後もsnapshotを保持してSET NULLできる', async () => {
    const userId = await seedUser();
    await seedPurchasedBalance(userId, 1);
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    await service.charge(scope, { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    const lot = (await database.query<{ id: string; ledger_id: string }>(`
      SELECT id,source_credit_ledger_id AS ledger_id FROM orihime_budget_funding_lots
      WHERE source_credit_ledger_id IS NOT NULL`)).rows[0];
    if (lot === undefined) throw new Error('Missing provenance lot');
    await expect(database.query('DELETE FROM credit_ledger WHERE id=$1', [lot.ledger_id])).resolves.toBeDefined();
    expect((await database.query<{ source_credit_ledger_id: string | null; snapshot_id: string }>(`
      SELECT source_credit_ledger_id,source_snapshot->>'source_credit_ledger_id' AS snapshot_id
      FROM orihime_budget_funding_lots WHERE id=$1`, [lot.id])).rows[0]).toEqual({
      source_credit_ledger_id: null,
      snapshot_id: lot.ledger_id,
    });
  });

  const adaptiveOutput = {inputTokens:4000,requestedOutputTokens:24000,minimumOutputTokens:4096,
    rate:GPT_6_1_TERRA_STANDARD_RATES.bands[0]!,fxMicroJpyPerUsd:180000000n,surchargeBasisPoints:2100};
  async function consumeInitial(userId: string, runId: string): Promise<void> {
    const scope={actorUserId:userId,organizationId:null};await service.ensure(scope);
    const reservation=await service.reserve(scope,{runId,callId:'drain-initial',attempt:1,maximumCostMicroJpy:35000000n,model:'gpt-6.1-terra',rateMetadata:{}});
    await service.settle(scope,reservation.id,{actualCostMicroJpy:35000000n,usage:{},requestId:null});
  }
  it('低単価Stripe由来でも基準原価率で要求出力を確保し追加Lyra debitしない',async()=>{
    const userId=await seedUser();const runId=await seedRun(userId,null);const scope={actorUserId:userId,organizationId:null};
    await consumeInitial(userId,runId);await seedStripePurchasedBalance(userId,20,20);
    await service.charge(scope,{credits:10,idempotencyKey:randomUUID(),reason:'manual'});
    const input={runId,callId:'affordable',attempt:1,maximumCostMicroJpy:calculateOrihimeReservationCost(adaptiveOutput,24000),model:'gpt-6.1-terra',rateMetadata:{},outputBudget:adaptiveOutput};
    const reservation=await service.reserve(scope,input);
    expect(reservation.effectiveMaxOutputTokens).toBe(24000);
    expect(reservation.maximumCostMicroJpy).toBe(input.maximumCostMicroJpy);
    expect((await service.reserve(scope,input)).id).toBe(reservation.id);
    expect((await database.query('SELECT purchased_credits FROM credit_balances WHERE user_id=$1',[userId])).rows[0].purchased_credits).toBe(10);
    const row=(await database.query('SELECT rate_metadata FROM orihime_budget_reservations WHERE id=$1',[reservation.id])).rows[0];
    expect(row.rate_metadata).toMatchObject({requested_max_output_tokens:24000,effective_max_output_tokens:reservation.effectiveMaxOutputTokens});
  });
  it('実売単価が低くても個別売上でcapを減額せず同一予約を再利用する',async()=>{
    const userId=await seedUser();const runId=await seedRun(userId,null);const scope={actorUserId:userId,organizationId:null};
    await consumeInitial(userId,runId);await seedStripePurchasedBalance(userId,100,10);
    await service.charge(scope,{credits:10,idempotencyKey:randomUUID(),reason:'manual'});
    const input={runId,callId:'baseline-cap',attempt:1,
      maximumCostMicroJpy:calculateOrihimeReservationCost(adaptiveOutput,24000),model:'gpt-6.1-terra',rateMetadata:{},outputBudget:adaptiveOutput};
    const reservation=await service.reserve(scope,input);
    expect(reservation.effectiveMaxOutputTokens).toBe(24000);
    expect((await service.reserve(scope,input)).id).toBe(reservation.id);
    expect((await database.query('SELECT purchased_credits FROM credit_balances WHERE user_id=$1',[userId])).rows[0].purchased_credits).toBe(90);
    expect((await service.readBalance(scope)).availableCreditMicrounits).toBeGreaterThan(0n);
  });
  it('auto補充も個別売上で減額せず基準原価率のlotを一度だけ作る',async()=>{
    const userId=await seedUser();const runId=await seedRun(userId,null);const scope={actorUserId:userId,organizationId:null};
    await consumeInitial(userId,runId);await seedStripePurchasedBalance(userId,10,1);
    const reservation=await service.reserve(scope,{runId,callId:'auto-baseline-cap',attempt:1,
      maximumCostMicroJpy:calculateOrihimeReservationCost(adaptiveOutput,24000),model:'gpt-6.1-terra',rateMetadata:{},outputBudget:adaptiveOutput});
    expect(reservation.effectiveMaxOutputTokens).toBe(24000);
    expect((await database.query('SELECT purchased_credits FROM credit_balances WHERE user_id=$1',[userId])).rows[0].purchased_credits).toBe(0);
    expect((await database.query("SELECT id FROM orihime_budget_events WHERE event_type='auto_refill'")).rows).toHaveLength(1);
  });
  it('初期無料50%で8千入力の相談から通常編集の連続予約をLyra残高なしで行える',async()=>{
    const userId=await seedUser();const runId=await seedRun(userId,null);const scope={actorUserId:userId,organizationId:null};
    await service.ensure(scope);const outputBudget={...adaptiveOutput,inputTokens:8000};
    for(let index=0;index<4;index++){
      const reservation=await service.reserve(scope,{runId,callId:'free-step-'+index,attempt:1,
        maximumCostMicroJpy:calculateOrihimeReservationCost(outputBudget,24000),model:'gpt-6.1-terra',rateMetadata:{},outputBudget});
      expect(reservation.effectiveMaxOutputTokens).toBeGreaterThanOrEqual(4096);
      await service.settle(scope,reservation.id,{actualCostMicroJpy:2069100n,usage:{input_tokens:8000,output_tokens:300},requestId:null});
    }
    expect((await service.readBalance(scope)).availableMicroJpy).toBe(26723600n);
    expect((await database.query('SELECT id FROM credit_ledger WHERE user_id=$1',[userId])).rows).toHaveLength(0);
  });

  it('手動150%のcarryで既存32k補完の品質を保ち予約精算しauto追加引落しない',async()=>{
    const userId=await seedUser();const runId=await seedRun(userId,null);const scope={actorUserId:userId,organizationId:null};
    await consumeInitial(userId,runId);await seedStripePurchasedBalance(userId,20,200);
    await service.charge(scope,{credits:10,idempotencyKey:randomUUID(),reason:'manual'});
    const outputBudget={...adaptiveOutput,inputTokens:10000,requestedOutputTokens:32000,minimumOutputTokens:32000,
      rate:ORIHIME_STANDARD_MODEL_RATES['gpt-5.6-terra']!.bands[0]!};
    const request={runId,callId:'nested-full-quality',attempt:1,model:'gpt-5.6-terra',rateMetadata:{},outputBudget,
      maximumCostMicroJpy:calculateOrihimeReservationCost(outputBudget,32000)};
    expect(request.maximumCostMicroJpy).toBe(94525200n);
    await expect(service.reserve(scope,request)).rejects.toMatchObject({budgetLimit:true});
    expect((await database.query('SELECT purchased_credits FROM credit_balances WHERE user_id=$1',[userId])).rows[0].purchased_credits).toBe(10);
    await service.charge(scope,{credits:5,idempotencyKey:randomUUID(),reason:'manual'});
    expect((await service.readBalance(scope)).availableCreditMicrounits).toBe(15000000n);
    const reservation=await service.reserve(scope,request);
    expect(reservation.effectiveMaxOutputTokens).toBe(32000);
    await service.settle(scope,reservation.id,{actualCostMicroJpy:14810400n,usage:{input_tokens:10000,output_tokens:4000},requestId:null});
    const balance=await service.readBalance(scope);
    expect(balance.availableMicroJpy).toBe(90189600n);
    expect(balance.availableCreditMicrounits).toBeGreaterThan(10000000n);
    expect(balance.availableCreditMicrounits).toBeLessThan(15000000n);
    expect((await database.query('SELECT purchased_credits FROM credit_balances WHERE user_id=$1',[userId])).rows[0].purchased_credits).toBe(5);
    expect((await database.query("SELECT id FROM orihime_budget_events WHERE event_type='auto_refill'")).rows).toHaveLength(0);
  });

  it('価格期限切れはadaptive新規予約を止め既存予約の精算を妨げない',async()=>{
    const userId=await seedUser();const scope={actorUserId:userId,organizationId:null};const runId=await seedRun(userId,null);
    await service.ensure(scope);const reservation=await service.reserve(scope,{runId,callId:'before-expiry',attempt:1,model:'gpt-6.1-terra',
      maximumCostMicroJpy:calculateOrihimeReservationCost(adaptiveOutput,24000),outputBudget:adaptiveOutput,rateMetadata:{}});
    const expired=new OrihimeBudgetService(new PostgresOrihimeBudgetRepository(database,()=>now),{
      verifiedRevenueFloorMicroJpyPerCredit:10000000n,marginBasisPoints:3000,initialPromoCredits:5,
      verifiedAt:new Date('2026-12-08'),validUntil:new Date('2026-12-09'),pricingVersion:'expired'},()=>now);
    await expect(expired.reserve(scope,{runId,callId:'after-expiry',attempt:1,model:'gpt-6.1-terra',
      maximumCostMicroJpy:calculateOrihimeReservationCost(adaptiveOutput,24000),outputBudget:adaptiveOutput,rateMetadata:{}}))
      .rejects.toMatchObject({code:'ORIHIME_PRICING_UNAVAILABLE'});
    await expect(expired.settle(scope,reservation.id,{actualCostMicroJpy:1000000n,usage:{},requestId:null})).resolves.toMatchObject({status:'settled'});
    expect((await database.query('SELECT id FROM orihime_budget_reservations WHERE run_id=$1',[runId])).rows).toHaveLength(1);
  });

  it('062導入後のbudget data invariantsを満たす', async () => {
    const userId = await seedUser();
    const scope = { actorUserId: userId, organizationId: null } as const;
    await service.ensure(scope);
    const reservation = await service.reserve(scope, {
      runId: await seedRun(userId, null), callId: 'invariant', attempt: 1,
      maximumCostMicroJpy: 2_000_000n, model: 'gpt-6.1-terra', rateMetadata: {},
    });
    await service.settle(scope, reservation.id, {
      actualCostMicroJpy: 1_000_000n, usage: { input_tokens: 1 }, requestId: 'req-invariant',
    });

    // Invalid-index checks inspect all schemas, including another suite's concurrent index build.
    const invariants = await withPostgresTestMigrationLock(admin, () => checkDeploymentDataInvariants(database));
    expect(invariants, JSON.stringify(invariants)).toMatchObject({ ok: true });
  });

  async function seedUser(): Promise<string> {
    const id = randomUUID();
    await database.query('INSERT INTO users (id,supabase_id,email) VALUES ($1,$2,$3)',
      [id, id, `${id}@example.invalid`]);
    return id;
  }

  async function seedPurchasedBalance(userId: string, credits: number): Promise<void> {
    await database.query('INSERT INTO credit_balances (user_id,purchased_credits) VALUES ($1,$2)', [userId, credits]);
    await database.query(`INSERT INTO credit_ledger (
      user_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,description
    ) VALUES ($1,'signup_bonus',$2,0,$2,0,$2,'test funding')`, [userId, credits]);
  }

  async function seedStripePayment(
    userId: string,
    bucket: 'monthly' | 'purchased',
    credits: number,
    amountJpy: number,
  ): Promise<string> {
    const paymentId = randomUUID();
    await database.query(`INSERT INTO payment_records (
      id,user_id,stripe_checkout_session_id,kind,amount_jpy,status,granted_credits,credit_bucket,
      grant_expires_at
    ) VALUES ($1,$2,$3,$4,$5,'paid',$6,$7,$8)`, [paymentId, userId, `cs_test_${randomUUID()}`,
      bucket === 'monthly' ? 'subscription' : 'credit_purchase', amountJpy, credits, bucket,
      bucket === 'monthly' ? new Date('2027-01-01T00:00:00.000Z') : null]);
    return paymentId;
  }

  async function seedStripeEvidence(paymentId: string, eventId: string): Promise<void> {
    const payment = await database.query<{
      stripe_checkout_session_id: string;
      amount_jpy: number;
      granted_credits: number;
      credit_bucket: 'monthly' | 'purchased';
      kind: 'subscription' | 'credit_purchase';
    }>(`SELECT stripe_checkout_session_id,amount_jpy,granted_credits,credit_bucket,kind
      FROM payment_records WHERE id=$1`, [paymentId]);
    const ledger = await database.query<{ id: string }>(
      'SELECT id FROM credit_ledger WHERE stripe_event_id=$1', [eventId]);
    await database.query(`INSERT INTO processed_stripe_events(stripe_event_id,event_type)
      VALUES($1,'checkout.session.completed')`, [eventId]);
    const row = payment.rows[0]!;
    await database.query(`INSERT INTO stripe_credit_grant_evidence(
      credit_ledger_id,payment_record_id,stripe_event_id,amount_jpy,granted_credits,
      credit_bucket,payment_kind,external_type,external_id
    ) VALUES($1,$2,$3,$4,$5,$6,$7,'checkout',$8)`, [
      ledger.rows[0]!.id, paymentId, eventId, row.amount_jpy, row.granted_credits,
      row.credit_bucket, row.kind, row.stripe_checkout_session_id,
    ]);
  }

  async function seedStripePurchasedBalance(userId: string, credits: number, amountJpy: number): Promise<string> {
    await database.query('INSERT INTO credit_balances (user_id,purchased_credits) VALUES ($1,$2)', [userId, credits]);
    const paymentId = await seedStripePayment(userId, 'purchased', credits, amountJpy);
    const eventId = `evt_${randomUUID()}`;
    await database.query(`INSERT INTO processed_stripe_events(stripe_event_id,event_type)
      VALUES($1,'checkout.session.completed')`, [eventId]);
    const ledger = await database.query<{ id: string }>(`INSERT INTO credit_ledger (
      user_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,description,stripe_event_id
    ) VALUES ($1,'purchase',$2,0,$2,0,$2,'Stripe paid funding',$3) RETURNING id`,
    [userId, credits, eventId]);
    const payment = await database.query<{ stripe_checkout_session_id: string }>(`
      SELECT stripe_checkout_session_id FROM payment_records WHERE id=$1`, [paymentId]);
    await database.query(`INSERT INTO stripe_credit_grant_evidence(
      credit_ledger_id,payment_record_id,stripe_event_id,amount_jpy,granted_credits,
      credit_bucket,payment_kind,external_type,external_id
    ) VALUES($1,$2,$3,$4,$5,'purchased','credit_purchase','checkout',$6)`, [
      ledger.rows[0]!.id, paymentId, eventId, amountJpy, credits,
      payment.rows[0]!.stripe_checkout_session_id,
    ]);
    return paymentId;
  }

  async function seedRun(
    actorUserId: string,
    organizationId: string | null,
    status: 'running' | 'waiting_job' | 'failed' = 'running',
    policyVersion: 1 | 2 = 1,
  ): Promise<string> {
    const workId = randomUUID();
    const chatId = randomUUID();
    const messageId = randomUUID();
    const runId = randomUUID();
    await database.query("INSERT INTO works(id,user_id,organization_id,title) VALUES($1,$2,$3,'Orihime budget run')",
      [workId, actorUserId, organizationId]);
    await database.query(`INSERT INTO agent_chats(id,work_id,scope_type,created_by_user_id)
      VALUES($1,$2,'work',$3)`, [chatId, workId, actorUserId]);
    await database.query(`INSERT INTO agent_chat_messages(
      id,chat_id,sequence,role,actor_user_id,text,client_request_id,request_hash
    ) VALUES($1,$2,1,'user',$3,'budget test',$4,$5)`,
    [messageId, chatId, actorUserId, randomUUID(), 'a'.repeat(64)]);
    await database.query(`INSERT INTO agent_runs(
      id,chat_id,request_message_id,actor_user_id,organization_id,status,completed_at,orihime_budget_policy_version
    ) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [runId, chatId, messageId, actorUserId, organizationId, status, status === 'failed' ? now : null, policyVersion]);
    return runId;
  }

  async function seedExecutionJob(
    runId: string,
    actorUserId: string,
    organizationId: string | null,
  ): Promise<string> {
    const run = await database.query<{ chat_id: string }>('SELECT chat_id FROM agent_runs WHERE id=$1', [runId]);
    const chatId = run.rows[0]?.chat_id;
    if (chatId === undefined) throw new Error('Missing run fixture');
    const proposalId = randomUUID();
    const itemId = randomUUID();
    const stepId = randomUUID();
    const jobId = randomUUID();
    await database.query(`INSERT INTO agent_proposals(
      id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at
    ) VALUES($1,$2,1,$3,'approved','execution fixture','',false,0,NOW()+INTERVAL '1 hour')`,
    [proposalId, runId, 'b'.repeat(64)]);
    await database.query(`INSERT INTO agent_proposal_items(
      id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,
      before_summary,after_summary,amount_credits,command
    ) VALUES($1,$2,0,'update_settings','chat',$3,'1','execution fixture','','',0,'{}'::jsonb)`,
    [itemId, proposalId, chatId]);
    await database.query(`INSERT INTO agent_run_steps(
      id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,idempotency_key,status
    ) VALUES($1,$2,$3,0,'execution fixture','update_settings','chat',$4,$5,'waiting_job')`,
    [stepId, runId, itemId, chatId, randomUUID()]);
    await database.query(`INSERT INTO generation_jobs(
      id,user_id,organization_id,job_type,status,credit_cost,params,started_at
    ) VALUES($1,$2,$3,'episode_story_autofill','processing',0,$4::jsonb,NOW())`,
    [jobId, actorUserId, organizationId, JSON.stringify({ episode_id: randomUUID() })]);
    await database.query(`INSERT INTO agent_step_generation_jobs(step_id,job_id,attempt_number,purpose)
      VALUES($1,$2,0,'initial')`, [stepId, jobId]);
    return jobId;
  }
});

function testDatabase(pool: Pool): DatabaseClient & TransactionRunner {
  return {
    query: async <Row extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) =>
      pool.query<Row>(text, values === undefined ? undefined : [...values]),
    transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({
          query: async <Row extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) =>
            client.query<Row>(text, values === undefined ? undefined : [...values]),
        });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
