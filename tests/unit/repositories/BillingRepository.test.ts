import type { QueryResult, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';
import type { DatabaseClient } from '../../../src/lib/db.js';
import { PostgresBillingRepository } from '../../../src/repositories/BillingRepository.js';
import { ConflictError } from '../../../src/domain/errors/index.js';

class QueryCapturingClient implements DatabaseClient {
  public queries: string[] = [];
  public values: Array<readonly unknown[] | undefined> = [];
  public rowCount = 1;
  public rows: QueryResultRow[] = [];
  public results: Array<{ rows: QueryResultRow[]; rowCount?: number }> = [];

  public async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<T>> {
    this.queries.push(text);
    this.values.push(values);

    const scripted = this.results.shift();
    return {
      command: 'SELECT',
      rowCount: scripted?.rowCount ?? this.rowCount,
      oid: 0,
      fields: [],
      rows: (scripted?.rows ?? this.rows) as T[],
    };
  }

  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    return work(this);
  }
}

describe('PostgresBillingRepository', () => {
  it('billing user profile を取得する', async () => {
    const client = new QueryCapturingClient();
    client.rows = [
      {
        id: 'user-1',
        email: 'user@example.com',
        stripe_customer_id: 'cus_123',
        plan_code: 'standard',
      },
    ];
    const repository = new PostgresBillingRepository(client, client);

    const result = await repository.findBillingUserProfile('user-1');

    expect(client.queries[0]).toContain('FROM users');
    expect(client.values[0]).toEqual(['user-1']);
    expect(result).toEqual({
      userId: 'user-1',
      email: 'user@example.com',
      stripeCustomerId: 'cus_123',
      planCode: 'standard',
    });
  });

  it('account deletion開始済みuserは外部課金eventから変更できないprofileになる', async () => {
    const client = new QueryCapturingClient();
    client.rows = [
      {
        id: 'user-1',
        email: 'user@example.com',
        stripe_customer_id: 'cus_123',
        plan_code: 'free',
        account_deletion_started_at: new Date('2026-07-31T00:00:00.000Z'),
        account_deleted_at: null,
      },
    ];
    const repository = new PostgresBillingRepository(client, client);

    const result = await repository.findBillingUserProfile('user-1', client, true);

    expect(client.queries[0]).toContain('account_deletion_started_at');
    expect(client.queries[0]).toContain('FOR UPDATE');
    expect(result).toMatchObject({ accountDeleted: true });
  });

  it('recovery sourceはscope previewではlockせず確定readだけをlockする', async () => {
    const client = new QueryCapturingClient();
    client.rows = [{
      id: 'payment-1',
      user_id: 'user-1',
      organization_id: null,
      stripe_checkout_session_id: 'checkout-1',
      stripe_invoice_id: null,
      invoice_url: null,
      kind: 'credit_purchase',
      amount_jpy: 2000,
      status: 'paid',
      granted_credits: 200,
      credit_bucket: 'purchased',
      grant_expires_at: null,
      created_at: new Date('2026-10-08T00:00:00.000Z'),
    }];
    const repository = new PostgresBillingRepository(client, client);

    await repository.findStripePaymentRecoverySource(
      { type: 'checkout', id: 'checkout-1' },
      client,
      false,
    );
    await repository.findStripePaymentRecoverySource(
      { type: 'checkout', id: 'checkout-1' },
      client,
      true,
    );

    expect(client.queries[0]).not.toContain('FOR UPDATE');
    expect(client.queries[1]).toContain('FOR UPDATE');
  });

  it('personal recovery mutationはusers rowをFOR UPDATEする', async () => {
    const client = new QueryCapturingClient();
    const repository = new PostgresBillingRepository(client, client);

    await expect(repository.lockPersonalStripeRecoveryUser('user-1', client))
      .resolves.toBe(true);

    expect(client.queries[0]).toContain('FROM users');
    expect(client.queries[0]).toContain('FOR UPDATE');
    expect(client.values[0]).toEqual(['user-1']);
  });

  it('processed event は ON CONFLICT DO NOTHING で冪等化する', async () => {
    const client = new QueryCapturingClient();
    const repository = new PostgresBillingRepository(client, client);

    const result = await repository.markStripeEventProcessed('evt_1', 'invoice.paid', client);

    expect(result).toBe(true);
    expect(client.queries[0]).toContain('processed_stripe_events');
    expect(client.queries[0]).toContain('ON CONFLICT');
    expect(client.values[0]).toEqual(['evt_1', 'invoice.paid']);
  });

  it('subscription を upsert する', async () => {
    const client = new QueryCapturingClient();
    const repository = new PostgresBillingRepository(client, client);

    await repository.upsertSubscription(
      {
        userId: 'user-1',
        organizationId: null,
        stripeSubscriptionId: 'sub_123',
        planCode: 'premium',
        status: 'active',
        currentPeriodStart: new Date('2026-04-01T00:00:00.000Z'),
        currentPeriodEnd: new Date('2026-05-01T00:00:00.000Z'),
        cancelAtPeriodEnd: false,
      },
      client,
    );

    expect(client.queries[0]).toContain('INSERT INTO subscriptions');
    expect(client.queries[0]).toContain('ON CONFLICT (stripe_subscription_id)');
    expect(client.values[0]).toEqual([
      'user-1',
      null,
      'sub_123',
      'premium',
      'active',
      new Date('2026-04-01T00:00:00.000Z'),
      new Date('2026-05-01T00:00:00.000Z'),
      false,
    ]);
  });

  it('payment record を保存する', async () => {
    const client = new QueryCapturingClient();
    const repository = new PostgresBillingRepository(client, client);

    const inserted = await repository.insertPaymentRecord(
      {
        userId: 'user-1',
        organizationId: null,
        stripeCheckoutSessionId: 'cs_123',
        stripeInvoiceId: null,
        kind: 'credit_purchase',
        amountJpy: 2000,
        status: 'paid',
      },
      client,
    );

    expect(inserted).toBe(true);
    expect(client.queries[0]).toContain('INSERT INTO payment_records');
    expect(client.queries[0]).toContain('ON CONFLICT DO NOTHING');
    expect(client.values[0]).toEqual([
      'user-1', null, 'cs_123', null, null, 'credit_purchase', 2000, 'paid', null, null, null,
    ]);
  });

  it('指定subscription以外の最上位有効subscription planを取得する', async () => {
    const client = new QueryCapturingClient();
    client.rows = [{ plan_code: 'premium' }];
    const repository = new PostgresBillingRepository(client, client);

    const result = await repository.findHighestActiveSubscriptionPlanForUserExcluding(
      'user-1',
      'sub_old',
      client,
    );

    expect(result).toBe('premium');
    expect(client.queries[0]).toContain('FROM subscriptions');
    expect(client.queries[0]).toContain('user_id = $1');
    expect(client.queries[0]).toContain('stripe_subscription_id <> $2');
    expect(client.queries[0]).toContain("status IN ('active', 'trialing')");
    expect(client.queries[0]).toContain("WHEN 'premium' THEN 2");
    expect(client.queries[0]).toContain("WHEN 'standard' THEN 1");
    expect(client.values[0]).toEqual(['user-1', 'sub_old']);
  });

  it('invoice 由来の payment record を保存する', async () => {
    const client = new QueryCapturingClient();
    const repository = new PostgresBillingRepository(client, client);

    const inserted = await repository.insertPaymentRecord(
      {
        userId: 'user-1',
        organizationId: null,
        stripeCheckoutSessionId: null,
        stripeInvoiceId: 'in_123',
        kind: 'subscription',
        amountJpy: 1980,
        status: 'paid',
      },
      client,
    );

    expect(inserted).toBe(true);
    expect(client.queries[0]).toContain('INSERT INTO payment_records');
    expect(client.queries[0]).toContain('ON CONFLICT DO NOTHING');
    expect(client.values[0]).toEqual([
      'user-1', null, null, 'in_123', null, 'subscription', 1980, 'paid', null, null, null,
    ]);
  });

  it('法人subscription summaryはStripe subscription idを返さない', async () => {
    const client = new QueryCapturingClient();
    client.rows = [
      {
        user_id: 'user-1',
        organization_id: 'org-1',
        stripe_subscription_id: 'sub_123',
        plan_code: 'enterprise_b',
        status: 'active',
        current_period_start: new Date('2026-07-01T00:00:00.000Z'),
        current_period_end: new Date('2026-08-01T00:00:00.000Z'),
        cancel_at_period_end: false,
      },
    ];
    const repository = new PostgresBillingRepository(client, client);

    const result = await repository.findLatestSubscriptionForOrganization('org-1');

    expect(client.queries[0]).toContain('FROM subscriptions');
    expect(client.queries[0]).toContain('organization_id = $1');
    expect(client.values[0]).toEqual(['org-1']);
    expect(result).toEqual({
      organizationId: 'org-1',
      planCode: 'enterprise_b',
      status: 'active',
      currentPeriodStart: new Date('2026-07-01T00:00:00.000Z'),
      currentPeriodEnd: new Date('2026-08-01T00:00:00.000Z'),
      cancelAtPeriodEnd: false,
    });
  });

  it('重複 payment record は false を返す', async () => {
    const client = new QueryCapturingClient();
    client.rowCount = 0;
    const repository = new PostgresBillingRepository(client, client);

    const inserted = await repository.insertPaymentRecord(
      {
        userId: 'user-1',
        organizationId: null,
        stripeCheckoutSessionId: 'cs_123',
        stripeInvoiceId: null,
        kind: 'credit_purchase',
        amountJpy: 2000,
        status: 'paid',
      },
      client,
    );

    expect(inserted).toBe(false);
  });

  it('063証跡tableがない旧schemaではStripe grant記録を安全に省略する', async () => {
    const client = new QueryCapturingClient();
    client.results = [{ rows: [{ relation: null }] }];
    const repository = new PostgresBillingRepository(client, client);
    await expect(repository.recordStripeCreditGrantEvidence({ stripeEventId: 'evt-1',
      externalId: { type: 'checkout', id: 'cs-1' }, userId: 'user-1', organizationId: null }, client))
      .resolves.toBeUndefined();
    expect(client.queries).toHaveLength(1);
    expect(client.queries[0]).toContain("quote_ident(current_schema()) || '.stripe_credit_grant_evidence'");
  });

  it('personal checkoutを同scope・同bucket・同額のledger/paymentへ一意に結ぶ', async () => {
    const client = new QueryCapturingClient();
    const evidence = { credit_ledger_id: 'ledger-1', payment_record_id: 'payment-1',
      stripe_event_id: 'evt-1', amount_jpy: 2000, granted_credits: 50,
      credit_bucket: 'purchased', payment_kind: 'credit_purchase', external_type: 'checkout', external_id: 'cs-1' };
    client.results = [
      { rows: [{ relation: 'stripe_credit_grant_evidence' }] },
      { rows: [evidence] },
      { rows: [evidence], rowCount: 1 },
    ];
    const repository = new PostgresBillingRepository(client, client);
    await repository.recordStripeCreditGrantEvidence({ stripeEventId: 'evt-1',
      externalId: { type: 'checkout', id: 'cs-1' }, userId: 'user-1', organizationId: null }, client);
    expect(client.queries[1]).toContain('payment.stripe_checkout_session_id=$4');
    expect(client.queries[1]).toContain("ledger.type='monthly_grant'");
    expect(client.queries[1]).toContain("THEN 'purchase' ELSE 'purchased_grant'");
    expect(client.values[1]).toEqual(['evt-1', 'user-1', null, 'cs-1']);
    expect(client.queries[2]).toContain('INSERT INTO stripe_credit_grant_evidence');
  });

  it('organization invoiceの同一証跡再実行は同じbindingだけを冪等成功にする', async () => {
    const client = new QueryCapturingClient();
    const evidence = { credit_ledger_id: 'ledger-org', payment_record_id: 'payment-org',
      stripe_event_id: 'evt-org', amount_jpy: 10000, granted_credits: 500,
      credit_bucket: 'monthly', payment_kind: 'subscription', external_type: 'invoice', external_id: 'in-org' };
    client.results = [
      { rows: [{ relation: 'stripe_credit_grant_evidence' }] },
      { rows: [evidence] },
      { rows: [], rowCount: 0 },
      { rows: [evidence] },
    ];
    const repository = new PostgresBillingRepository(client, client);
    await expect(repository.recordStripeCreditGrantEvidence({ stripeEventId: 'evt-org',
      externalId: { type: 'invoice', id: 'in-org' }, userId: 'actor-1', organizationId: 'org-1' }, client))
      .resolves.toBeUndefined();
    expect(client.queries[1]).toContain('payment.stripe_invoice_id=$4');
    expect(client.values[1]).toEqual(['evt-org', 'actor-1', 'org-1', 'in-org']);
    expect(client.queries[3]).toContain('credit_ledger_id=$1::uuid OR payment_record_id=$2::uuid');
  });

  it('候補が複数または既存bindingが異なる場合はwebhook transactionを失敗させる', async () => {
    const client = new QueryCapturingClient();
    const candidate = { credit_ledger_id: 'ledger-1', payment_record_id: 'payment-1',
      amount_jpy: 2000, granted_credits: 50, credit_bucket: 'purchased', payment_kind: 'credit_purchase' };
    client.results = [
      { rows: [{ relation: 'stripe_credit_grant_evidence' }] },
      { rows: [candidate, { ...candidate, credit_ledger_id: 'ledger-2' }] },
    ];
    const repository = new PostgresBillingRepository(client, client);
    await expect(repository.recordStripeCreditGrantEvidence({ stripeEventId: 'evt-1',
      externalId: { type: 'checkout', id: 'cs-1' }, userId: 'user-1', organizationId: null }, client))
      .rejects.toBeInstanceOf(ConflictError);
  });

  it('processed event を読み取り確認する', async () => {
    const client = new QueryCapturingClient();
    const repository = new PostgresBillingRepository(client, client);

    const result = await repository.hasStripeEventProcessed('evt_1', client);

    expect(result).toBe(true);
    expect(client.queries[0]).toContain('FROM processed_stripe_events');
    expect(client.queries[0]).toContain('stripe_event_id = $1');
    expect(client.values[0]).toEqual(['evt_1']);
  });
});
