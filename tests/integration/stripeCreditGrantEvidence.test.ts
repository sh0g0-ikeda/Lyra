import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConflictError } from '../../src/domain/errors/index.js';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresBillingRepository } from '../../src/repositories/BillingRepository.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.APP_ENV === 'test' && databaseUrl !== undefined
  && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(databaseUrl).hostname)
  && new URL(databaseUrl).pathname === '/lyra_test';
const suite = enabled ? describe : describe.skip;

suite('Stripe credit grant evidence PostgreSQL boundary', () => {
  const schema = `stripe_grant_evidence_${randomUUID().replaceAll('-', '')}`;
  let admin: Pool;
  let pool: Pool;
  let database: DatabaseClient & TransactionRunner;
  let repository: PostgresBillingRepository;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: databaseUrl, max: 4,
      options: `-c search_path=${schema},public -c statement_timeout=30000` });
    database = testDatabase(pool);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    repository = new PostgresBillingRepository(database, database);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin !== undefined) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 120_000);

  it('personal checkoutを同じevent・payment・ledgerへ固定して同一再実行だけを許す', async () => {
    const userId = await seedUser(database);
    const eventId = `evt_${randomUUID()}`;
    const checkoutId = `cs_${randomUUID()}`;
    const exact = await seedCandidate(database, {
      userId, organizationId: null, eventId, eventType: 'checkout.session.completed',
      externalType: 'checkout', externalId: checkoutId, kind: 'credit_purchase',
      bucket: 'purchased', ledgerType: 'purchase', credits: 50, amountJpy: 1_100,
    });
    await seedPayment(database, {
      userId, organizationId: null, externalType: 'checkout', externalId: `cs_${randomUUID()}`,
      kind: 'credit_purchase', bucket: 'purchased', credits: 50, amountJpy: 9_900,
    });
    const input = { stripeEventId: eventId, externalId: { type: 'checkout' as const, id: checkoutId },
      userId, organizationId: null };
    await repository.transaction((client) => repository.recordStripeCreditGrantEvidence(input, client));
    await expect(repository.transaction((client) => repository.recordStripeCreditGrantEvidence(input, client)))
      .resolves.toBeUndefined();
    const rows = await database.query<{
      credit_ledger_id: string; payment_record_id: string; amount_jpy: number; granted_credits: number;
    }>('SELECT credit_ledger_id,payment_record_id,amount_jpy,granted_credits FROM stripe_credit_grant_evidence');
    expect(rows.rows).toEqual([{
      credit_ledger_id: exact.ledgerId, payment_record_id: exact.paymentId,
      amount_jpy: 1_100, granted_credits: 50,
    }]);
  });

  it('organization invoiceをactorとworkspaceの両scopeが一致する月次grantへ固定する', async () => {
    const userId = await seedUser(database);
    const organizationId = await seedOrganization(database, userId);
    const eventId = `evt_${randomUUID()}`;
    const invoiceId = `in_${randomUUID()}`;
    const exact = await seedCandidate(database, {
      userId, organizationId, eventId, eventType: 'invoice.paid',
      externalType: 'invoice', externalId: invoiceId, kind: 'subscription',
      bucket: 'monthly', ledgerType: 'monthly_grant', credits: 500, amountJpy: 100_000,
    });
    await repository.transaction((client) => repository.recordStripeCreditGrantEvidence({
      stripeEventId: eventId, externalId: { type: 'invoice', id: invoiceId }, userId, organizationId,
    }, client));
    const evidence = await database.query<{
      credit_ledger_id: string; payment_record_id: string; external_type: string; payment_kind: string;
    }>('SELECT credit_ledger_id,payment_record_id,external_type,payment_kind FROM stripe_credit_grant_evidence');
    expect(evidence.rows).toContainEqual({
      credit_ledger_id: exact.ledgerId, payment_record_id: exact.paymentId,
      external_type: 'invoice', payment_kind: 'subscription',
    });
  });

  it('organization purchased_grant checkoutをworkspace paymentへ固定する', async () => {
    const userId = await seedUser(database);
    const organizationId = await seedOrganization(database, userId);
    const eventId = `evt_${randomUUID()}`;
    const checkoutId = `cs_${randomUUID()}`;
    const exact = await seedCandidate(database, {
      userId, organizationId, eventId, eventType: 'checkout.session.completed',
      externalType: 'checkout', externalId: checkoutId, kind: 'credit_purchase',
      bucket: 'purchased', ledgerType: 'purchased_grant', credits: 50, amountJpy: 1_100,
    });
    await repository.transaction((client) => repository.recordStripeCreditGrantEvidence({
      stripeEventId: eventId, externalId: { type: 'checkout', id: checkoutId },
      userId, organizationId,
    }, client));
    expect((await database.query<{ credit_ledger_id: string; payment_record_id: string }>(`
      SELECT credit_ledger_id,payment_record_id FROM stripe_credit_grant_evidence
      WHERE stripe_event_id=$1`, [eventId])).rows).toEqual([{
      credit_ledger_id: exact.ledgerId,
      payment_record_id: exact.paymentId,
    }]);
  });

  it('actor不在のorganization invoiceもNULL同士のscope一致として記録する', async () => {
    const ownerId = await seedUser(database);
    const organizationId = await seedOrganization(database, ownerId);
    const eventId = `evt_${randomUUID()}`;
    const invoiceId = `in_${randomUUID()}`;
    const exact = await seedCandidate(database, {
      userId: null, organizationId, eventId, eventType: 'invoice.paid',
      externalType: 'invoice', externalId: invoiceId, kind: 'subscription',
      bucket: 'monthly', ledgerType: 'monthly_grant', credits: 500, amountJpy: 100_000,
    });
    await repository.transaction((client) => repository.recordStripeCreditGrantEvidence({
      stripeEventId: eventId, externalId: { type: 'invoice', id: invoiceId },
      userId: null, organizationId,
    }, client));
    expect((await database.query<{ payment_record_id: string }>(`
      SELECT payment_record_id FROM stripe_credit_grant_evidence WHERE stripe_event_id=$1`, [eventId])).rows)
      .toEqual([{ payment_record_id: exact.paymentId }]);
  });

  it('0円coupon grantもbilling証跡には記録する', async () => {
    const userId = await seedUser(database);
    const eventId = `evt_${randomUUID()}`;
    const checkoutId = `cs_${randomUUID()}`;
    await seedCandidate(database, {
      userId, organizationId: null, eventId, eventType: 'checkout.session.completed',
      externalType: 'checkout', externalId: checkoutId, kind: 'credit_purchase',
      bucket: 'purchased', ledgerType: 'purchase', credits: 5, amountJpy: 0,
    });
    await repository.transaction((client) => repository.recordStripeCreditGrantEvidence({
      stripeEventId: eventId, externalId: { type: 'checkout', id: checkoutId },
      userId, organizationId: null,
    }, client));
    expect((await database.query<{ amount_jpy: number }>(`
      SELECT amount_jpy FROM stripe_credit_grant_evidence WHERE stripe_event_id=$1`, [eventId])).rows)
      .toEqual([{ amount_jpy: 0 }]);
  });

  it('確定した証跡は直接UPDATEとDELETEの両方を拒否する', async () => {
    const userId = await seedUser(database);
    const eventId = `evt_${randomUUID()}`;
    const checkoutId = `cs_${randomUUID()}`;
    await seedCandidate(database, {
      userId, organizationId: null, eventId, eventType: 'checkout.session.completed',
      externalType: 'checkout', externalId: checkoutId, kind: 'credit_purchase',
      bucket: 'purchased', ledgerType: 'purchase', credits: 10, amountJpy: 500,
    });
    await repository.transaction((client) => repository.recordStripeCreditGrantEvidence({
      stripeEventId: eventId, externalId: { type: 'checkout', id: checkoutId },
      userId, organizationId: null,
    }, client));
    await expect(database.query(`UPDATE stripe_credit_grant_evidence SET amount_jpy=501
      WHERE stripe_event_id=$1`, [eventId])).rejects.toMatchObject({ code: '23514' });
    await expect(database.query('DELETE FROM stripe_credit_grant_evidence WHERE stripe_event_id=$1', [eventId]))
      .rejects.toMatchObject({ code: '23514' });
  });

  it('event・scope・amount・bucketの不一致を直接INSERTでも拒否する', async () => {
    for (const mismatch of ['event', 'amount', 'bucket'] as const) {
      const userId = await seedUser(database);
      const eventId = `evt_${randomUUID()}`;
      const checkoutId = `cs_${randomUUID()}`;
      const source = await seedCandidate(database, {
        userId, organizationId: null, eventId, eventType: 'checkout.session.completed',
        externalType: 'checkout', externalId: checkoutId, kind: 'credit_purchase',
        bucket: 'purchased', ledgerType: 'purchase', credits: 10, amountJpy: 500,
      });
      const evidenceEventId = mismatch === 'event' ? `evt_${randomUUID()}` : eventId;
      if (mismatch === 'event') {
        await database.query(`INSERT INTO processed_stripe_events(stripe_event_id,event_type)
          VALUES($1,'checkout.session.completed')`, [evidenceEventId]);
      }
      await expect(insertEvidence(database, {
        ledgerId: source.ledgerId,
        paymentId: source.paymentId,
        eventId: evidenceEventId,
        amountJpy: mismatch === 'amount' ? 501 : 500,
        credits: 10,
        bucket: mismatch === 'bucket' ? 'monthly' : 'purchased',
        kind: 'credit_purchase',
        externalType: 'checkout',
        externalId: checkoutId,
      })).rejects.toMatchObject({ code: '23514' });
    }

    const paymentUserId = await seedUser(database);
    const ledgerUserId = await seedUser(database);
    const eventId = `evt_${randomUUID()}`;
    const checkoutId = `cs_${randomUUID()}`;
    await database.query(`INSERT INTO processed_stripe_events(stripe_event_id,event_type)
      VALUES($1,'checkout.session.completed')`, [eventId]);
    const paymentId = await seedPayment(database, {
      userId: paymentUserId, organizationId: null, externalType: 'checkout', externalId: checkoutId,
      kind: 'credit_purchase', bucket: 'purchased', credits: 10, amountJpy: 500,
    });
    const ledger = await database.query<{ id: string }>(`INSERT INTO credit_ledger(
      user_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,description,stripe_event_id
    ) VALUES($1,'purchase',10,0,10,0,10,'wrong scope',$2) RETURNING id`, [ledgerUserId, eventId]);
    await expect(insertEvidence(database, {
      ledgerId: ledger.rows[0]!.id, paymentId, eventId, amountJpy: 500, credits: 10,
      bucket: 'purchased', kind: 'credit_purchase', externalType: 'checkout', externalId: checkoutId,
    })).rejects.toMatchObject({ code: '23514' });
  });

  it('ledgerとpaymentが一致しない場合は証跡だけでなくwebhook transaction全体をrollbackする', async () => {
    const userId = await seedUser(database);
    const eventId = `evt_${randomUUID()}`;
    const checkoutId = `cs_${randomUUID()}`;
    await expect(repository.transaction(async (client) => {
      await client.query(`INSERT INTO processed_stripe_events(stripe_event_id,event_type)
        VALUES($1,'checkout.session.completed')`, [eventId]);
      await seedPayment(client, {
        userId, organizationId: null, externalType: 'checkout', externalId: checkoutId,
        kind: 'credit_purchase', bucket: 'purchased', credits: 50, amountJpy: 1_100,
      });
      await client.query(`INSERT INTO credit_ledger(
        user_id,organization_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,
        description,stripe_event_id
      ) VALUES($1,NULL,'purchase',49,0,49,0,49,'mismatched grant',$2)`, [userId, eventId]);
      await repository.recordStripeCreditGrantEvidence({
        stripeEventId: eventId, externalId: { type: 'checkout', id: checkoutId },
        userId, organizationId: null,
      }, client);
    })).rejects.toBeInstanceOf(ConflictError);
    expect((await database.query('SELECT 1 FROM processed_stripe_events WHERE stripe_event_id=$1', [eventId])).rows)
      .toHaveLength(0);
    expect((await database.query('SELECT 1 FROM payment_records WHERE stripe_checkout_session_id=$1', [checkoutId])).rows)
      .toHaveLength(0);
    expect((await database.query('SELECT 1 FROM credit_ledger WHERE stripe_event_id=$1', [eventId])).rows)
      .toHaveLength(0);
  });

  it('063未導入schemaではpublic側tableを誤検出せず通常billingを継続できる', async () => {
    const legacySchema = `stripe_grant_legacy_${randomUUID().replaceAll('-', '')}`;
    const directory = await mkdtemp(join(tmpdir(), 'lyra-pre-stripe-evidence-'));
    let legacyPool: Pool | undefined;
    try {
      await admin.query(`CREATE SCHEMA ${legacySchema}`);
      for (const filename of await readdir(join(process.cwd(), 'migrations'))) {
        const migration = Number(filename.slice(0, 3));
        if (Number.isInteger(migration) && migration >= 1 && migration <= 62 && filename.endsWith('.sql')) {
          await copyFile(join(process.cwd(), 'migrations', filename), join(directory, filename));
        }
      }
      legacyPool = new Pool({ connectionString: databaseUrl, max: 2,
        options: `-c search_path=${legacySchema},public -c statement_timeout=30000` });
      const legacyDatabase = testDatabase(legacyPool);
      await withPostgresTestMigrationLock(admin, () => runPendingMigrations(legacyDatabase, { migrationsDir: directory }));
      const legacyRepository = new PostgresBillingRepository(legacyDatabase, legacyDatabase);
      await expect(legacyRepository.transaction((client) => legacyRepository.recordStripeCreditGrantEvidence({
        stripeEventId: 'evt-old-schema', externalId: { type: 'checkout', id: 'cs-old-schema' },
        userId: randomUUID(), organizationId: null,
      }, client))).resolves.toBeUndefined();
      expect((await legacyDatabase.query<{ relation: string | null }>(
        "SELECT to_regclass(quote_ident(current_schema()) || '.stripe_credit_grant_evidence')::text AS relation",
      )).rows[0]?.relation).toBeNull();
    } finally {
      await legacyPool?.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${legacySchema} CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  }, 180_000);
});

interface CandidateInput {
  userId: string | null;
  organizationId: string | null;
  eventId: string;
  eventType: 'checkout.session.completed' | 'invoice.paid';
  externalType: 'checkout' | 'invoice';
  externalId: string;
  kind: 'subscription' | 'credit_purchase';
  bucket: 'monthly' | 'purchased';
  ledgerType: 'monthly_grant' | 'purchase' | 'purchased_grant';
  credits: number;
  amountJpy: number;
}

async function seedCandidate(database: DatabaseClient, input: CandidateInput): Promise<{
  paymentId: string;
  ledgerId: string;
}> {
  await database.query('INSERT INTO processed_stripe_events(stripe_event_id,event_type) VALUES($1,$2)',
    [input.eventId, input.eventType]);
  const paymentId = await seedPayment(database, input);
  const ledger = await database.query<{ id: string }>(`INSERT INTO credit_ledger(
    user_id,organization_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,
    description,stripe_event_id
  ) VALUES($1,$2,$3,$4,$5,$6,$5,$6,'verified Stripe grant',$7) RETURNING id`, [
    input.userId, input.organizationId, input.ledgerType, input.credits,
    input.bucket === 'monthly' ? input.credits : 0,
    input.bucket === 'purchased' ? input.credits : 0,
    input.eventId,
  ]);
  return { paymentId, ledgerId: ledger.rows[0]!.id };
}

async function seedPayment(database: DatabaseClient, input: {
  userId: string | null;
  organizationId: string | null;
  externalType: 'checkout' | 'invoice';
  externalId: string;
  kind: 'subscription' | 'credit_purchase';
  bucket: 'monthly' | 'purchased';
  credits: number;
  amountJpy: number;
}): Promise<string> {
  const paymentId = randomUUID();
  await database.query(`INSERT INTO payment_records(
    id,user_id,organization_id,stripe_checkout_session_id,stripe_invoice_id,kind,amount_jpy,status,
    granted_credits,credit_bucket,grant_expires_at
  ) VALUES($1,$2,$3,$4,$5,$6,$7,'paid',$8,$9,$10)`, [
    paymentId, input.userId, input.organizationId,
    input.externalType === 'checkout' ? input.externalId : null,
    input.externalType === 'invoice' ? input.externalId : null,
    input.kind, input.amountJpy, input.credits, input.bucket,
    input.bucket === 'monthly' ? new Date('2027-01-01T00:00:00.000Z') : null,
  ]);
  return paymentId;
}

async function insertEvidence(database: DatabaseClient, input: {
  ledgerId: string;
  paymentId: string;
  eventId: string;
  amountJpy: number;
  credits: number;
  bucket: 'monthly' | 'purchased';
  kind: 'subscription' | 'credit_purchase';
  externalType: 'checkout' | 'invoice';
  externalId: string;
}): Promise<void> {
  await database.query(`INSERT INTO stripe_credit_grant_evidence(
    credit_ledger_id,payment_record_id,stripe_event_id,amount_jpy,granted_credits,
    credit_bucket,payment_kind,external_type,external_id
  ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
    input.ledgerId, input.paymentId, input.eventId, input.amountJpy, input.credits,
    input.bucket, input.kind, input.externalType, input.externalId,
  ]);
}

async function seedUser(database: DatabaseClient): Promise<string> {
  const userId = randomUUID();
  await database.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$2,$3)',
    [userId, userId, `${userId}@example.invalid`]);
  return userId;
}

async function seedOrganization(database: DatabaseClient, userId: string): Promise<string> {
  const organizationId = randomUUID();
  await database.query(`INSERT INTO organizations(id,name,created_by_user_id)
    VALUES($1,'Stripe evidence workspace',$2)`, [organizationId, userId]);
  return organizationId;
}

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
