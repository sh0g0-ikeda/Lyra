import { CANONICAL_REPOSITORY_SCHEMA_PROFILE, type RepositorySchemaProfile } from './RepositorySchemaProfile.js';
import type { QueryResultRow } from 'pg';
import type {
  ConsumerPaidPlanCode,
  CreditPackageCode,
} from '../domain/constants/billing.js';
import type {
  StorePurchaseEnvironment,
  StorePurchaseKind,
  StorePurchaseState,
  StorePurchaseStore,
} from '../domain/storePurchase.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import { PostgresStorePriceEvidenceRepository, type CaptureStorePriceEvidenceInput, type CaptureStorePriceEvidenceResult } from './StorePriceEvidenceRepository.js';

export interface StorePurchaseRecord {
  id: string;
  userId: string;
  store: StorePurchaseStore;
  environment: StorePurchaseEnvironment;
  externalPurchaseKey: string;
  productId: string;
  kind: StorePurchaseKind;
  planCode: ConsumerPaidPlanCode | null;
  creditPackageCode: CreditPackageCode | null;
  state: StorePurchaseState;
  transactionKey: string | null;
  expiresAt: Date | null;
  autoRenewEnabled: boolean | null;
  scheduledProductId?: string | null;
  scheduledPlanCode?: ConsumerPaidPlanCode | null;
  scheduledEffectiveAt?: Date | null;
  grantedCredits: number;
  reversedCredits: number;
  lastObservedAt: Date;
}

export interface StorePurchaseUserRecord {
  id: string;
  planCode: string;
  accountDeleted: boolean;
}

export interface StoreSubscriptionSummaryRecord {
  store?: StorePurchaseStore;
  planCode: ConsumerPaidPlanCode;
  state: 'active' | 'cancelled';
  expiresAt: Date | null;
  autoRenewEnabled: boolean | null;
  scheduledProductId?: string | null;
  scheduledPlanCode?: ConsumerPaidPlanCode | null;
  scheduledEffectiveAt?: Date | null;
}

export interface CreateStorePurchaseInput {
  userId: string;
  store: StorePurchaseStore;
  environment: StorePurchaseEnvironment;
  externalPurchaseKey: string;
  productId: string;
  kind: StorePurchaseKind;
  planCode: ConsumerPaidPlanCode | null;
  creditPackageCode: CreditPackageCode | null;
  state: StorePurchaseState;
  transactionKey: string | null;
  expiresAt: Date | null;
  autoRenewEnabled: boolean | null;
  scheduledProductId?: string | null;
  scheduledPlanCode?: ConsumerPaidPlanCode | null;
  scheduledEffectiveAt?: Date | null;
  lastObservedAt: Date;
}

export interface UpdateStorePurchaseInput {
  productId?: string;
  planCode?: ConsumerPaidPlanCode | null;
  creditPackageCode?: CreditPackageCode | null;
  state: StorePurchaseState;
  transactionKey: string | null;
  expiresAt: Date | null;
  autoRenewEnabled: boolean | null;
  scheduledProductId?: string | null;
  scheduledPlanCode?: ConsumerPaidPlanCode | null;
  scheduledEffectiveAt?: Date | null;
  lastObservedAt: Date;
}

export interface StorePurchaseEventInput {
  purchaseId: string | null;
  store: StorePurchaseStore;
  eventKey: string;
  transactionKey: string | null;
  operation: 'observe' | 'grant' | 'reverse';
  providerEventType: string;
  state: StorePurchaseState;
  occurredAt: Date;
}

export interface StorePurchaseRepository {
  capturePriceEvidence?(input: CaptureStorePriceEvidenceInput, client: DatabaseClient): Promise<CaptureStorePriceEvidenceResult>;
  transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T>;
  lockPurchaseKey(
    store: StorePurchaseStore,
    externalPurchaseKey: string,
    client: DatabaseClient,
  ): Promise<void>;
  findUserForUpdate(
    userId: string,
    client: DatabaseClient,
  ): Promise<StorePurchaseUserRecord | null>;
  findPurchaseForUpdate(
    store: StorePurchaseStore,
    externalPurchaseKey: string,
    client: DatabaseClient,
  ): Promise<StorePurchaseRecord | null>;
  createPurchase(
    input: CreateStorePurchaseInput,
    client: DatabaseClient,
  ): Promise<StorePurchaseRecord>;
  updatePurchase(
    purchaseId: string,
    input: UpdateStorePurchaseInput,
    client: DatabaseClient,
  ): Promise<StorePurchaseRecord>;
  recordEventIfNew(
    input: StorePurchaseEventInput,
    client: DatabaseClient,
  ): Promise<boolean>;
  addGrantedCredits(
    purchaseId: string,
    amount: number,
    client: DatabaseClient,
  ): Promise<void>;
  addReversedCredits(
    purchaseId: string,
    amount: number,
    client: DatabaseClient,
  ): Promise<void>;
  hasActiveStripeConsumerSubscription(
    userId: string,
    client: DatabaseClient,
  ): Promise<boolean>;
  resolvePersonalPlan(
    userId: string,
    client: DatabaseClient,
  ): Promise<ConsumerPaidPlanCode | null>;
  updatePersonalPlan(
    userId: string,
    planCode: ConsumerPaidPlanCode | 'free',
    client: DatabaseClient,
  ): Promise<void>;
  findLatestStoreSubscriptionForUser(
    userId: string,
    client?: DatabaseClient,
  ): Promise<StoreSubscriptionSummaryRecord | null>;
}

interface StorePurchaseRow extends QueryResultRow {
  id: string;
  user_id: string;
  store: StorePurchaseStore;
  environment: StorePurchaseEnvironment;
  external_purchase_key: string;
  product_id: string;
  kind: StorePurchaseKind;
  plan_code: ConsumerPaidPlanCode | null;
  credit_package_code: CreditPackageCode | null;
  state: StorePurchaseState;
  transaction_key: string | null;
  expires_at: Date | null;
  auto_renew_enabled: boolean | null;
  scheduled_product_id: string | null;
  scheduled_plan_code: ConsumerPaidPlanCode | null;
  scheduled_effective_at: Date | null;
  granted_credits: number;
  reversed_credits: number;
  last_observed_at: Date;
}

interface StoreSubscriptionSummaryRow extends QueryResultRow {
  store: StorePurchaseStore;
  plan_code: ConsumerPaidPlanCode;
  state: 'active' | 'cancelled';
  expires_at: Date | null;
  auto_renew_enabled: boolean | null;
  scheduled_product_id: string | null;
  scheduled_plan_code: ConsumerPaidPlanCode | null;
  scheduled_effective_at: Date | null;
}

export class PostgresStorePurchaseRepository implements StorePurchaseRepository {
  public constructor(
    private readonly transactionRunner: TransactionRunner,
    private readonly readClient?: DatabaseClient,
    private readonly schemaProfile: RepositorySchemaProfile = CANONICAL_REPOSITORY_SCHEMA_PROFILE,
  ) {}

  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    return this.transactionRunner.transaction(work);
  }

  public capturePriceEvidence(input: CaptureStorePriceEvidenceInput, client: DatabaseClient): Promise<CaptureStorePriceEvidenceResult> {
    return new PostgresStorePriceEvidenceRepository().capture(input, client);
  }

  public async lockPurchaseKey(
    store: StorePurchaseStore,
    externalPurchaseKey: string,
    client: DatabaseClient,
  ): Promise<void> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${store}:${externalPurchaseKey}`,
    ]);
  }

  public async findUserForUpdate(
    userId: string,
    client: DatabaseClient,
  ): Promise<StorePurchaseUserRecord | null> {
    const result = await client.query<{
      id: string;
      plan_code: string;
      account_deletion_started_at?: Date | null;
      account_deleted_at?: Date | null;
      legacy_account_deleted?: boolean;
    }>(
      `
      SELECT
        id,
        plan_code,
        ${storeUserDeletionProjectionSql(this.schemaProfile)}
      FROM users
      WHERE id = $1
      FOR UPDATE
      `,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined
      ? null
      : {
          id: row.id,
          planCode: row.plan_code,
          accountDeleted:
            this.schemaProfile === 'legacy_2debe_v1'
              ? row.legacy_account_deleted === true
              : row.account_deletion_started_at !== null || row.account_deleted_at !== null,
        };
  }

  public async findPurchaseForUpdate(
    store: StorePurchaseStore,
    externalPurchaseKey: string,
    client: DatabaseClient,
  ): Promise<StorePurchaseRecord | null> {
    const result = await client.query<StorePurchaseRow>(
      `${STORE_PURCHASE_SELECT_SQL}
       WHERE store = $1
         AND external_purchase_key = $2
       FOR UPDATE`,
      [store, externalPurchaseKey],
    );

    return result.rows[0] === undefined ? null : mapStorePurchaseRow(result.rows[0]);
  }

  public async createPurchase(
    input: CreateStorePurchaseInput,
    client: DatabaseClient,
  ): Promise<StorePurchaseRecord> {
    const result = await client.query<StorePurchaseRow>(
      `
      INSERT INTO mobile_store_purchases (
        user_id,
        store,
        environment,
        external_purchase_key,
        product_id,
        kind,
        plan_code,
        credit_package_code,
        state,
        transaction_key,
        expires_at,
        auto_renew_enabled,
        scheduled_product_id, scheduled_plan_code, scheduled_effective_at,
        last_observed_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
      RETURNING ${STORE_PURCHASE_FIELDS}
      `,
      [
        input.userId,
        input.store,
        input.environment,
        input.externalPurchaseKey,
        input.productId,
        input.kind,
        input.planCode,
        input.creditPackageCode,
        input.state,
        input.transactionKey,
        input.expiresAt,
        input.autoRenewEnabled,
        input.scheduledProductId ?? null, input.scheduledPlanCode ?? null, input.scheduledEffectiveAt ?? null,
        input.lastObservedAt,
      ],
    );

    return mapStorePurchaseRow(requireRow(result.rows[0]));
  }

  public async updatePurchase(
    purchaseId: string,
    input: UpdateStorePurchaseInput,
    client: DatabaseClient,
  ): Promise<StorePurchaseRecord> {
    const result = await client.query<StorePurchaseRow>(
      `
      UPDATE mobile_store_purchases
      SET state = $2,
          transaction_key = COALESCE($3, transaction_key),
          expires_at = $4,
          auto_renew_enabled = $5,
          last_observed_at = $6,
          product_id = COALESCE($7, product_id),
          plan_code = CASE WHEN $7::text IS NULL THEN plan_code ELSE $8 END,
          credit_package_code = CASE WHEN $7::text IS NULL THEN credit_package_code ELSE $9 END,
          scheduled_product_id = CASE WHEN $13::boolean THEN $10 ELSE scheduled_product_id END,
          scheduled_plan_code = CASE WHEN $13::boolean THEN $11 ELSE scheduled_plan_code END,
          scheduled_effective_at = CASE WHEN $13::boolean THEN $12 ELSE scheduled_effective_at END,
          updated_at = NOW()
      WHERE id = $1
      RETURNING ${STORE_PURCHASE_FIELDS}
      `,
      [
        purchaseId,
        input.state,
        input.transactionKey,
        input.expiresAt,
        input.autoRenewEnabled,
        input.lastObservedAt,
        input.productId ?? null, input.planCode ?? null, input.creditPackageCode ?? null,
        input.scheduledProductId ?? null, input.scheduledPlanCode ?? null, input.scheduledEffectiveAt ?? null,
        input.scheduledProductId !== undefined,
      ],
    );

    return mapStorePurchaseRow(requireRow(result.rows[0]));
  }

  public async recordEventIfNew(
    input: StorePurchaseEventInput,
    client: DatabaseClient,
  ): Promise<boolean> {
    const result = await client.query(
      `
      INSERT INTO mobile_store_purchase_events (
        purchase_id,
        store,
        event_key,
        transaction_key,
        operation,
        provider_event_type,
        state,
        occurred_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT DO NOTHING
      RETURNING id
      `,
      [
        input.purchaseId,
        input.store,
        input.eventKey,
        input.transactionKey,
        input.operation,
        input.providerEventType,
        input.state,
        input.occurredAt,
      ],
    );
    return (result.rowCount ?? 0) > 0;
  }

  public async addGrantedCredits(
    purchaseId: string,
    amount: number,
    client: DatabaseClient,
  ): Promise<void> {
    await client.query(
      `
      UPDATE mobile_store_purchases
      SET granted_credits = granted_credits + $2,
          updated_at = NOW()
      WHERE id = $1
      `,
      [purchaseId, amount],
    );
  }

  public async addReversedCredits(
    purchaseId: string,
    amount: number,
    client: DatabaseClient,
  ): Promise<void> {
    await client.query(
      `
      UPDATE mobile_store_purchases
      SET reversed_credits = reversed_credits + $2,
          updated_at = NOW()
      WHERE id = $1
      `,
      [purchaseId, amount],
    );
  }

  public async hasActiveStripeConsumerSubscription(
    userId: string,
    client: DatabaseClient,
  ): Promise<boolean> {
    const result = await client.query(
      `
      SELECT 1
      FROM subscriptions
      WHERE user_id = $1
        AND organization_id IS NULL
        AND plan_code IN ('standard', 'premium')
        AND status IN ('active', 'trialing')
      LIMIT 1
      `,
      [userId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  public async resolvePersonalPlan(
    userId: string,
    client: DatabaseClient,
  ): Promise<ConsumerPaidPlanCode | null> {
    const result = await client.query<{ plan_code: ConsumerPaidPlanCode }>(
      `
      WITH stripe_candidate AS (
        SELECT plan_code
        FROM subscriptions
        WHERE user_id = $1
          AND organization_id IS NULL
          AND plan_code IN ('standard', 'premium')
          AND status IN ('active', 'trialing')
        ORDER BY CASE plan_code WHEN 'premium' THEN 2 ELSE 1 END DESC
        LIMIT 1
      ),
      store_candidate AS (
        SELECT plan_code
        FROM mobile_store_purchases
        WHERE user_id = $1
          AND kind = 'subscription'
          AND plan_code IN ('standard', 'premium')
          AND (
            state = 'active'
            OR (state = 'cancelled' AND expires_at IS NOT NULL AND expires_at > NOW())
          )
        ORDER BY CASE plan_code WHEN 'premium' THEN 2 ELSE 1 END DESC
        LIMIT 1
      )
      SELECT plan_code
      FROM stripe_candidate
      UNION ALL
      SELECT plan_code
      FROM store_candidate
      WHERE NOT EXISTS (SELECT 1 FROM stripe_candidate)
      LIMIT 1
      `,
      [userId],
    );

    return result.rows[0]?.plan_code ?? null;
  }

  public async updatePersonalPlan(
    userId: string,
    planCode: ConsumerPaidPlanCode | 'free',
    client: DatabaseClient,
  ): Promise<void> {
    await client.query(
      `
      UPDATE users
      SET plan_code = CASE
            WHEN plan_code IN ('free', 'standard', 'premium') THEN $2
            ELSE plan_code
          END,
          updated_at = NOW()
      WHERE id = $1
      `,
      [userId, planCode],
    );
  }

  public async findLatestStoreSubscriptionForUser(
    userId: string,
    client?: DatabaseClient,
  ): Promise<StoreSubscriptionSummaryRecord | null> {
    const queryClient = client ?? this.readClient;
    if (queryClient === undefined) {
      throw new Error('Store purchase read client is not configured');
    }
    const result = await queryClient.query<StoreSubscriptionSummaryRow>(
      `
      SELECT store, plan_code, state, expires_at, auto_renew_enabled, scheduled_product_id, scheduled_plan_code, scheduled_effective_at
      FROM mobile_store_purchases
      WHERE user_id = $1
        AND kind = 'subscription'
        AND plan_code IN ('standard', 'premium')
        AND (
          state = 'active'
          OR (state = 'cancelled' AND expires_at IS NOT NULL AND expires_at > NOW())
        )
      ORDER BY
        CASE plan_code WHEN 'premium' THEN 2 ELSE 1 END DESC,
        expires_at DESC NULLS LAST,
        updated_at DESC
      LIMIT 1
      `,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      store: row.store,
      planCode: row.plan_code,
      state: row.state,
      expiresAt: row.expires_at,
      autoRenewEnabled: row.auto_renew_enabled,
      scheduledProductId: row.scheduled_product_id ?? null, scheduledPlanCode: row.scheduled_plan_code ?? null, scheduledEffectiveAt: row.scheduled_effective_at ?? null,
    };
  }
}

const STORE_PURCHASE_FIELDS = `
  id,
  user_id,
  store,
  environment,
  external_purchase_key,
  product_id,
  kind,
  plan_code,
  credit_package_code,
  state,
  transaction_key,
  expires_at,
  auto_renew_enabled,
  scheduled_product_id, scheduled_plan_code, scheduled_effective_at,
  granted_credits,
  reversed_credits,
  last_observed_at
`;

const STORE_PURCHASE_SELECT_SQL = `
  SELECT ${STORE_PURCHASE_FIELDS}
  FROM mobile_store_purchases
`;

function requireRow(row: StorePurchaseRow | undefined): StorePurchaseRow {
  if (row === undefined) {
    throw new Error('Mobile store purchase write did not return a row');
  }
  return row;
}

function mapStorePurchaseRow(row: StorePurchaseRow): StorePurchaseRecord {
  return {
    id: row.id,
    userId: row.user_id,
    store: row.store,
    environment: row.environment,
    externalPurchaseKey: row.external_purchase_key,
    productId: row.product_id,
    kind: row.kind,
    planCode: row.plan_code,
    creditPackageCode: row.credit_package_code,
    state: row.state,
    transactionKey: row.transaction_key,
    expiresAt: row.expires_at,
    autoRenewEnabled: row.auto_renew_enabled,
    scheduledProductId: row.scheduled_product_id ?? null, scheduledPlanCode: row.scheduled_plan_code ?? null, scheduledEffectiveAt: row.scheduled_effective_at ?? null,
    grantedCredits: row.granted_credits,
    reversedCredits: row.reversed_credits,
    lastObservedAt: row.last_observed_at,
  };
}

function storeUserDeletionProjectionSql(profile: RepositorySchemaProfile): string {
  if (profile === 'legacy_2debe_v1') {
    return "EXISTS (SELECT 1 FROM account_deletion_requests requests WHERE requests.user_id = users.id AND requests.status IN ('processing', 'pending_external_action', 'completed')) AS legacy_account_deleted";
  }
  return 'account_deletion_started_at,\n        account_deleted_at';
}
