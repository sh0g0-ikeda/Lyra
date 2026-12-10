import { canonicalHash } from '../domain/agent/AgentPolicy.js';
import type { QueryResultRow } from 'pg';
import {
  creditsRequiredForFullRefill, calculateOrihimeReservationCost, selectAffordableOrihimeOutput,
  OrihimeBudgetLimitError, type OrihimeOutputBudget,
  OrihimeBudgetInsufficientError,
  OrihimePricingUnavailableError,
} from '../domain/agent/OrihimeBudget.js';
import {
  replayOrihimeCreditProvenance,
  takeOrihimeCreditProvenance,
  type OrihimeCreditLedgerEvidence,
  type OrihimeCreditPaymentEvidence,
  type OrihimeCreditProvenanceLot,
} from '../domain/agent/OrihimeCreditProvenance.js';
import {
  ConflictError,
  CreditRecoveryRequiredError,
  ForbiddenError,
  NotFoundError,
} from '../domain/errors/index.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import type {
  OrihimeBudgetPolicies,
  OrihimeBudgetPolicySnapshot,
  OrihimeBudgetPolicyVersion,
} from '../services/agent/OrihimeBudgetService.js';
import { OrganizationService } from '../services/organization/OrganizationService.js';
import { PostgresCreditRepository } from './CreditRepository.js';
import { PostgresOrganizationRepository } from './OrganizationRepository.js';
import { bindTransaction } from './TransactionBoundDatabase.js';
import { storedStorePriceEvidenceSchema } from './StorePriceEvidenceRepository.js';

export interface OrihimeBudgetScope {
  actorUserId: string;
  organizationId: string | null;
}

export interface OrihimeBudgetSnapshot {
  accountId: string;
  actorUserId: string;
  organizationId: string | null;
  autoCharge: boolean;
  availableMicroJpy: bigint;
  reservedMicroJpy: bigint;
  paidAvailableMicroJpy: bigint;
  promotionalAvailableMicroJpy: bigint;
  heldMicroJpy: bigint;
  availableCreditMicrounits: bigint;
  version: number;
}

export type OrihimeReservationStatus = 'reserved' | 'held' | 'settled' | 'released';
export type OrihimeReservationHoldReason = 'transport' | 'http' | 'invalid_response' | 'settlement';

export interface OrihimeReservation {
  id: string;
  accountId: string;
  runId: string;
  callId: string;
  attempt: number;
  status: OrihimeReservationStatus;
  maximumCostMicroJpy: bigint;
  effectiveMaxOutputTokens?: number;
  actualCostMicroJpy: bigint | null;
  model: string;
  requestId: string | null;
  holdReason: OrihimeReservationHoldReason | null;
}

export interface OrihimeBudgetRepositoryPort {
  ensure(scope: OrihimeBudgetScope, policy: OrihimeBudgetPolicySnapshot): Promise<OrihimeBudgetSnapshot>;
  read(scope: OrihimeBudgetScope): Promise<OrihimeBudgetSnapshot>;
  updateAutoCharge(
    scope: OrihimeBudgetScope,
    enabled: boolean,
    idempotencyKey: string,
    policy: OrihimeBudgetPolicySnapshot,
  ): Promise<OrihimeBudgetSnapshot>;
  fund(scope: OrihimeBudgetScope, input: {
    credits: number;
    idempotencyKey: string;
    reason: 'manual' | 'auto';
  }, policy: OrihimeBudgetPolicySnapshot): Promise<OrihimeBudgetSnapshot>;
  reserve(scope: OrihimeBudgetScope, input: {
    runId: string;
    executionJobId?: string; executionStepId?: string; executionLeaseToken?: string;
    callId: string;
    attempt: number;
    maximumCostMicroJpy: bigint;
    outputBudget?: OrihimeOutputBudget;
    model: string;
    rateMetadata: Readonly<Record<string, unknown>>;
  }, policies: OrihimeBudgetPolicies): Promise<OrihimeReservation>;
  settle(scope: OrihimeBudgetScope, reservationId: string, input: {
    actualCostMicroJpy: bigint;
    usage: Readonly<Record<string, unknown>>;
    requestId: string | null;
  }): Promise<{ kind: 'settled' | 'held_overrun'; reservation: OrihimeReservation }>;
  hold(scope: OrihimeBudgetScope, reservationId: string, input: {
    reason: OrihimeReservationHoldReason;
    status?: number;
    requestId: string | null;
  }): Promise<OrihimeReservation>;
  release(scope: OrihimeBudgetScope, reservationId: string, input: {
    reason: string;
    status?: number;
  }): Promise<OrihimeReservation>;
}

interface AccountRow extends QueryResultRow {
  id: string;
  user_id: string | null;
  organization_id: string | null;
  auto_charge: boolean;
  version: number;
}

interface ReservationRow extends QueryResultRow {
  id: string;
  account_id: string;
  run_id: string;
  call_id: string;
  attempt: number;
  status: OrihimeReservationStatus;
  maximum_cost_micro_jpy: string;
  actual_cost_micro_jpy: string | null;
  model: string;
  rate_metadata: Record<string, unknown>;
  usage_metadata: Record<string, unknown> | null;
  provider_request_id: string | null;
  hold_reason: OrihimeReservationHoldReason | null;
}

interface CreditBalanceState {
  monthlyCredits: number;
  purchasedCredits: number;
  monthlyExpiresAt: Date | null;
}

interface FundingClassification {
  lots: readonly OrihimeCreditProvenanceLot[];
}

interface CreditLedgerEvidenceRow extends QueryResultRow {
  id: string; type: OrihimeCreditLedgerEvidence['type']; amount: number;
  monthly_delta: number | null; purchased_delta: number | null;
  monthly_after: number; purchased_after: number; stripe_event_id: string | null;
  mobile_store_event_key: string | null; payment_record_id: string | null;
  job_id: string | null; created_at: Date;
}

interface CreditPaymentEvidenceRow extends QueryResultRow {
  id: string; amount_jpy: number; granted_credits: number;
  credit_bucket: 'monthly' | 'purchased'; source_ledger_id: string; created_at: Date;
}

interface StorePaymentEvidenceRow extends QueryResultRow {
  ledger_event_key: string;
  granted_credits: number;
  credit_bucket: 'monthly' | 'purchased';
  metadata: Record<string, unknown>;
  purchase_state: string;
  created_at: Date;
}

interface FundingLotRow extends QueryResultRow {
  id: string;
  available_cost_cap_micro_jpy: string;
}

interface PaidFundingProvenanceRow extends QueryResultRow {
  id: string;
  minted_cost_cap_micro_jpy: string;
  available_cost_cap_micro_jpy: string;
  verified_revenue_micro_jpy: string;
  source_snapshot: Record<string, unknown>;
}

interface PaidReceiptStateRow extends QueryResultRow {
  id: string;
  amount_jpy: number;
  status: string;
  observed_refunded_amount_jpy: number;
  lost_dispute_amount_jpy: string;
  pending_adjustment: boolean;
}

interface StoreReceiptStateRow extends QueryResultRow {
  ledger_event_key: string;
  metadata: Record<string, unknown>;
  state: string;
  granted_credits: number;
  reversed_credits: number;
}

interface AllocationRow extends QueryResultRow {
  funding_lot_id: string;
  reserved_micro_jpy: string;
  settled_micro_jpy: string;
}

/**
 * Transaction owner for Orihime cost-cap lots. This repository intentionally
 * leaves image-generation job accounting untouched and links only its own refill
 * debit to the existing credit ledger.
 */
export class PostgresOrihimeBudgetRepository implements OrihimeBudgetRepositoryPort {
  public constructor(
    private readonly database: DatabaseClient & TransactionRunner,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  public async ensure(scope: OrihimeBudgetScope, policy: OrihimeBudgetPolicySnapshot): Promise<OrihimeBudgetSnapshot> {
    return this.database.transaction(async (client) => {
      await this.authorize(scope, 'generate', client);
      const account = await this.ensureAccount(scope, policy, client);
      return this.snapshot(scope, account, client);
    });
  }

  public async read(scope: OrihimeBudgetScope): Promise<OrihimeBudgetSnapshot> {
    return this.database.transaction(async (client) => {
      await this.authorize(scope, 'generate', client);
      const account = await this.findAccount(scope, client, false);
      if (account === null) throw new NotFoundError('Orihime budget is not initialized');
      return this.snapshot(scope, account, client);
    });
  }

  public async updateAutoCharge(
    scope: OrihimeBudgetScope,
    enabled: boolean,
    idempotencyKey: string,
    policy: OrihimeBudgetPolicySnapshot,
  ): Promise<OrihimeBudgetSnapshot> {
    return this.database.transaction(async (client) => {
      await this.authorize(scope, scope.organizationId === null ? 'generate' : 'manage_billing', client);
      let account = await this.findAccount(scope, client, true);
      if (account === null) {
        if (!policy.paidMintAllowed) {
          throw new OrihimePricingUnavailableError('Orihime pricing verification has expired');
        }
        account = await this.ensureAccount(scope, policy, client);
      }
      const replay = await this.findIdempotentEvent(account.id, idempotencyKey, client);
      if (replay !== null) {
        if (replay.event_type !== 'auto_charge_updated' || replay.metadata.enabled !== enabled) {
          throw new ConflictError('Orihime settings idempotency key was reused with different input');
        }
        return this.snapshot(scope, account, client);
      }
      const updated = await client.query<AccountRow>(`
        UPDATE orihime_budget_accounts SET auto_charge=$2,version=version+1,updated_at=NOW()
        WHERE id=$1 RETURNING *`, [account.id, enabled]);
      await this.insertEvent(client, account.id, scope.actorUserId, 'auto_charge_updated', 0n,
        { enabled }, idempotencyKey, null);
      return this.snapshot(scope, requiredRow(updated.rows[0], 'Orihime account update failed'), client);
    });
  }

  public async fund(
    scope: OrihimeBudgetScope,
    input: { credits: number; idempotencyKey: string; reason: 'manual' | 'auto' },
    policy: OrihimeBudgetPolicySnapshot,
  ): Promise<OrihimeBudgetSnapshot> {
    return this.database.transaction(async (client) => {
      await this.authorize(scope, 'generate', client);
      const account = await this.ensureAccount(scope, policy, client);
      const replay = await this.findIdempotentEvent(account.id, input.idempotencyKey, client);
      if (replay !== null) {
        if (!['manual_refill', 'auto_refill'].includes(replay.event_type)
          || replay.metadata.credits !== input.credits || replay.metadata.reason !== input.reason) {
          throw new ConflictError('Orihime charge idempotency key was reused with different input');
        }
        return this.snapshot(scope, account, client);
      }
      if (!policy.paidMintAllowed) {
        throw new OrihimePricingUnavailableError('Orihime pricing verification has expired');
      }
      await this.fundInTransaction(scope, account, input.credits, input.reason, policy, client, input.idempotencyKey);
      return this.snapshot(scope, account, client);
    });
  }

  public async reserve(
    scope: OrihimeBudgetScope,
    input: {
      runId: string; executionJobId?: string; executionStepId?: string; executionLeaseToken?: string; callId: string; attempt: number; maximumCostMicroJpy: bigint; outputBudget?: OrihimeOutputBudget;
      model: string; rateMetadata: Readonly<Record<string, unknown>>;
    },
    policies: OrihimeBudgetPolicies,
  ): Promise<OrihimeReservation> {
    return this.database.transaction(async (client) => {
      await this.authorize(scope, 'generate', client);
      const policyVersion = await this.lockReservableRun(
        scope, input.runId, input.executionJobId, client, input.executionStepId, input.executionLeaseToken,
      );
      const policy = policies[policyVersion];
      if (input.outputBudget === undefined && input.maximumCostMicroJpy > policy.fullBalanceMicroJpy) {
        throw new OrihimeBudgetLimitError();
      }
      const account = await this.ensureAccount(scope, policy, client);
      const replay = await client.query<ReservationRow>(`
        SELECT * FROM orihime_budget_reservations
        WHERE account_id=$1 AND run_id=$2::uuid AND call_id=$3 AND attempt=$4
        FOR UPDATE`, [account.id, input.runId, input.callId, input.attempt]);
      if (replay.rows[0] !== undefined) {
        const existing = replay.rows[0];
        const sameBound = input.outputBudget === undefined
          ? BigInt(existing.maximum_cost_micro_jpy) === input.maximumCostMicroJpy
          : existing.rate_metadata.output_budget_fingerprint === outputBudgetFingerprint(input.outputBudget)
            && existing.rate_metadata.requested_cost_micro_jpy === input.maximumCostMicroJpy.toString();
        if (!sameBound || existing.model !== input.model) {
          throw new ConflictError('Orihime reservation identity was reused with different input');
        }
        return mapReservation(existing);
      }

      await this.reconcilePaidFundingLots(account.id, client);
      let available = await this.availableCostCap(account.id, client);
      const outputBudget = input.outputBudget;
      const minimumCost = outputBudget === undefined ? input.maximumCostMicroJpy
        : calculateOrihimeReservationCost(outputBudget,outputBudget.minimumOutputTokens);
      if (available < minimumCost) {
        const refill = creditsRequiredForFullRefill({
          availableCreditMicrounits: await this.availableCreditMicrounits(account.id, client),
          fullBalanceCredits: policy.fullBalanceCredits,
        });
        if (outputBudget !== undefined && refill.credits === 0) throw new OrihimeBudgetLimitError();
        if (!account.auto_charge) throw new OrihimeBudgetInsufficientError('Orihime balance is insufficient and auto-charge is disabled');
        if (refill.credits === 0) throw new OrihimeBudgetInsufficientError('Orihime reservation cannot fit the available balance');
        if (!policy.paidMintAllowed) {
          throw new OrihimePricingUnavailableError('Orihime pricing verification has expired');
        }
        await this.fundInTransaction(scope, account, refill.credits, 'auto', policy, client, null);
        available = await this.availableCostCap(account.id, client);
      }
      if (available < minimumCost) {
        if(outputBudget !== undefined)throw new OrihimeBudgetLimitError();
        throw new OrihimeBudgetInsufficientError();
      }
      // Explicitly purchased carry is spendable; automatic funding remains capped at the full gauge above.
      const selected = outputBudget === undefined ? null
        : selectAffordableOrihimeOutput(outputBudget,available);
      if(outputBudget !== undefined && selected === null)throw new OrihimeBudgetLimitError();
      const maximumCost = selected?.maximumCostMicroJpy ?? input.maximumCostMicroJpy;
      const metadata = selected === null || outputBudget === undefined ? input.rateMetadata : {
        ...input.rateMetadata, requested_max_output_tokens:outputBudget.requestedOutputTokens,
        minimum_output_tokens:outputBudget.minimumOutputTokens,effective_max_output_tokens:selected.maxOutputTokens,
        max_output_tokens:selected.maxOutputTokens,requested_cost_micro_jpy:input.maximumCostMicroJpy.toString(),
        output_budget_fingerprint:outputBudgetFingerprint(outputBudget),
      };

      const inserted = await client.query<ReservationRow>(`
        INSERT INTO orihime_budget_reservations (
          account_id,run_id,call_id,attempt,maximum_cost_micro_jpy,model,rate_metadata
        ) VALUES ($1,$2::uuid,$3,$4,$5,$6,$7::jsonb) RETURNING *`,
      [account.id, input.runId, input.callId, input.attempt, maximumCost.toString(),
        input.model, JSON.stringify(metadata)]);
      const reservation = requiredRow(inserted.rows[0], 'Orihime reservation insert failed');
      await this.allocate(account.id, reservation.id, maximumCost, client);
      await this.insertEvent(client, account.id, scope.actorUserId, 'reserved', maximumCost,
        { reservation_id: reservation.id, run_id: input.runId, call_id: input.callId, attempt: input.attempt,
          budget_policy_version: policyVersion }, null, null);
      return mapReservation(reservation);
    });
  }

  public async settle(
    scope: OrihimeBudgetScope,
    reservationId: string,
    input: { actualCostMicroJpy: bigint; usage: Readonly<Record<string, unknown>>; requestId: string | null },
  ): Promise<{ kind: 'settled' | 'held_overrun'; reservation: OrihimeReservation }> {
    return this.database.transaction(async (client) => {
      const locked = await this.lockReservation(scope, reservationId, client);
      if (locked.status === 'settled') {
        if (BigInt(locked.actual_cost_micro_jpy ?? '-1') !== input.actualCostMicroJpy
          || locked.provider_request_id !== input.requestId
          || canonicalJson(locked.usage_metadata ?? {}) !== canonicalJson(input.usage)) {
          throw new ConflictError('Orihime settlement replay differs from the recorded usage');
        }
        return { kind: 'settled', reservation: mapReservation(locked) };
      }
      if (locked.status === 'released') throw new ConflictError('Released Orihime reservation cannot be settled');
      if (locked.status === 'held' && locked.actual_cost_micro_jpy !== null
        && BigInt(locked.actual_cost_micro_jpy) > BigInt(locked.maximum_cost_micro_jpy)) {
        return { kind: 'held_overrun', reservation: mapReservation(locked) };
      }
      if (input.actualCostMicroJpy > BigInt(locked.maximum_cost_micro_jpy)) {
        const held = await client.query<ReservationRow>(`
          UPDATE orihime_budget_reservations SET status='held',actual_cost_micro_jpy=$2,
            usage_metadata=$3::jsonb,provider_request_id=$4,hold_reason='settlement',updated_at=NOW()
          WHERE id=$1 RETURNING *`, [reservationId, input.actualCostMicroJpy.toString(),
          JSON.stringify(input.usage), input.requestId]);
        await this.insertEvent(client, locked.account_id, scope.actorUserId, 'held', input.actualCostMicroJpy,
          { reservation_id: reservationId, reason: 'settlement', reserved_micro_jpy: locked.maximum_cost_micro_jpy }, null, null);
        return { kind: 'held_overrun', reservation: mapReservation(requiredRow(held.rows[0], 'Orihime hold failed')) };
      }

      const allocations = await this.lockAllocations(reservationId, client);
      let remaining = input.actualCostMicroJpy;
      for (const allocation of allocations) {
        const reserved = BigInt(allocation.reserved_micro_jpy);
        const settled = remaining < reserved ? remaining : reserved;
        const released = reserved - settled;
        await client.query(`UPDATE orihime_budget_reservation_allocations SET settled_micro_jpy=$3
          WHERE reservation_id=$1 AND funding_lot_id=$2`, [reservationId, allocation.funding_lot_id, settled.toString()]);
        if (released > 0n) await this.restoreLot(allocation.funding_lot_id, released, client);
        remaining -= settled;
      }
      if (remaining !== 0n) throw new ConflictError('Orihime settlement allocations are incomplete');
      const settled = await client.query<ReservationRow>(`
        UPDATE orihime_budget_reservations SET status='settled',actual_cost_micro_jpy=$2,
          usage_metadata=$3::jsonb,provider_request_id=$4,hold_reason=NULL,settled_at=NOW(),updated_at=NOW()
        WHERE id=$1 RETURNING *`, [reservationId, input.actualCostMicroJpy.toString(),
        JSON.stringify(input.usage), input.requestId]);
      await this.insertEvent(client, locked.account_id, scope.actorUserId, 'settled', input.actualCostMicroJpy,
        { reservation_id: reservationId, request_id: input.requestId }, null, null);
      return { kind: 'settled', reservation: mapReservation(requiredRow(settled.rows[0], 'Orihime settlement failed')) };
    });
  }

  public async hold(
    scope: OrihimeBudgetScope,
    reservationId: string,
    input: { reason: OrihimeReservationHoldReason; status?: number; requestId: string | null },
  ): Promise<OrihimeReservation> {
    return this.database.transaction(async (client) => {
      const locked = await this.lockReservation(scope, reservationId, client);
      if (locked.status === 'settled') return mapReservation(locked);
      if (locked.status === 'held') {
        if (locked.hold_reason !== input.reason || locked.provider_request_id !== input.requestId) {
          throw new ConflictError('Orihime hold replay differs from the recorded outcome');
        }
        return mapReservation(locked);
      }
      if (locked.status !== 'reserved') throw new ConflictError('Only a reserved Orihime call can be held');
      const held = await client.query<ReservationRow>(`
        UPDATE orihime_budget_reservations SET status='held',hold_reason=$2,provider_status=$3,
          provider_request_id=$4,updated_at=NOW() WHERE id=$1 RETURNING *`,
      [reservationId, input.reason, input.status ?? null, input.requestId]);
      await this.insertEvent(client, locked.account_id, scope.actorUserId, 'held', BigInt(locked.maximum_cost_micro_jpy),
        { reservation_id: reservationId, reason: input.reason, status: input.status ?? null }, null, null);
      return mapReservation(requiredRow(held.rows[0], 'Orihime hold failed'));
    });
  }

  public async release(
    scope: OrihimeBudgetScope,
    reservationId: string,
    input: { reason: string; status?: number },
  ): Promise<OrihimeReservation> {
    return this.database.transaction(async (client) => {
      const locked = await this.lockReservation(scope, reservationId, client);
      if (locked.status === 'released') return mapReservation(locked);
      if (locked.status === 'settled' || locked.actual_cost_micro_jpy !== null) {
        throw new ConflictError('Incurred Orihime cost cannot be released');
      }
      const allocations = await this.lockAllocations(reservationId, client);
      for (const allocation of allocations) {
        await this.restoreLot(allocation.funding_lot_id, BigInt(allocation.reserved_micro_jpy), client);
      }
      const released = await client.query<ReservationRow>(`
        UPDATE orihime_budget_reservations SET status='released',hold_reason=NULL,provider_status=$2,
          settled_at=NOW(),updated_at=NOW() WHERE id=$1 RETURNING *`, [reservationId, input.status ?? null]);
      await this.insertEvent(client, locked.account_id, scope.actorUserId, 'released', BigInt(locked.maximum_cost_micro_jpy),
        { reservation_id: reservationId, reason: input.reason, status: input.status ?? null }, null, null);
      return mapReservation(requiredRow(released.rows[0], 'Orihime release failed'));
    });
  }

  private async ensureAccount(
    scope: OrihimeBudgetScope,
    policy: OrihimeBudgetPolicySnapshot,
    client: DatabaseClient,
  ): Promise<AccountRow> {
    await client.query(`INSERT INTO orihime_budget_accounts (user_id,organization_id,auto_charge)
      VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
    [scope.organizationId === null ? scope.actorUserId : null, scope.organizationId, policy.autoChargeDefault]);
    const account = await this.findAccount(scope, client, true);
    if (account === null) throw new ConflictError('Orihime budget account could not be created');
    const inserted = await client.query<{ id: string }>(`
      INSERT INTO orihime_budget_funding_lots (
        account_id,funding_kind,source_bucket,source_credits,verified_revenue_micro_jpy,
        minted_cost_cap_micro_jpy,available_cost_cap_micro_jpy,pricing_version,source_snapshot
      ) VALUES ($1,'promo_initial','promotional',$2,0,$3,$3,$4,$5::jsonb)
      ON CONFLICT DO NOTHING RETURNING id`, [account.id, policy.initialPromoCredits,
      policy.initialPromoCostCapMicroJpy.toString(), policy.pricingVersion,
      JSON.stringify({ pricing_verified_at: policy.verifiedAt.toISOString(), pricing_valid_until: policy.validUntil.toISOString() })]);
    if (inserted.rows[0] !== undefined) {
      if (!policy.paidMintAllowed) {
        throw new OrihimePricingUnavailableError('Orihime pricing verification has expired');
      }
      await this.insertEvent(client, account.id, scope.actorUserId, 'initial_grant', policy.initialPromoCostCapMicroJpy,
        { promotional: true, credit_equivalent: policy.initialPromoCredits, pricing_version: policy.pricingVersion }, null, null);
    }
    return account;
  }

  private async lockReservableRun(
    scope: OrihimeBudgetScope,
    runId: string,
    executionJobId: string | undefined,
    client: DatabaseClient,
    executionStepId?: string,
    executionLeaseToken?: string,
  ): Promise<OrihimeBudgetPolicyVersion> {
    const result = await client.query<{
      actor_user_id: string;
      organization_id: string | null;
      status: string;
      cancel_requested_at: Date | null;
      orihime_budget_policy_version: number;
    }>(`SELECT actor_user_id,organization_id,status,cancel_requested_at,
        COALESCE((to_jsonb(agent_runs)->>'orihime_budget_policy_version')::integer,1) AS orihime_budget_policy_version
      FROM agent_runs WHERE id=$1::uuid FOR UPDATE`, [runId]);
    const run = result.rows[0];
    if (run === undefined || run.actor_user_id !== scope.actorUserId
      || run.organization_id !== scope.organizationId) {
      throw new ForbiddenError('Orihime run does not belong to the billing scope');
    }
    const allowedStatuses = executionJobId === undefined ? ['running'] : ['running', 'waiting_job'];
    if (!allowedStatuses.includes(run.status) || run.cancel_requested_at !== null) {
      throw new ConflictError('Orihime run is not accepting provider reservations');
    }
    const policyVersion = Number(run.orihime_budget_policy_version);
    if (policyVersion !== 1 && policyVersion !== 2) {
      throw new ConflictError('Orihime run has an unsupported budget policy');
    }
    if (executionStepId !== undefined) {
      const step = await client.query<{ id: string }>(`SELECT step.id FROM agent_run_steps step
        JOIN agent_runs run ON run.id=step.run_id
        WHERE step.id=$1::uuid AND run.id=$2::uuid AND run.processing_token=$3::uuid
          AND run.lease_expires_at > now() AND step.status='running'
          AND step.result->>'preparation'='dispatching' AND step.result->>'leaseToken'=$3::text
        FOR SHARE OF step`, [executionStepId, runId, executionLeaseToken]);
      if (step.rows.length !== 1) throw new ConflictError('Orihime synchronous preparation lease is stale');
    }
    if (executionJobId === undefined) return policyVersion;
    const linked = await client.query<{ id: string }>(`
      SELECT job.id FROM agent_run_steps step
      INNER JOIN agent_step_generation_jobs link ON link.step_id=step.id
      INNER JOIN generation_jobs job ON job.id=link.job_id
      WHERE step.run_id=$1::uuid AND link.job_id=$2::uuid AND job.status='processing'
        AND job.user_id=$3::uuid AND job.organization_id IS NOT DISTINCT FROM $4::uuid
      FOR SHARE OF job`, [runId, executionJobId, scope.actorUserId, scope.organizationId]);
    if (linked.rows[0] === undefined) {
      throw new ForbiddenError('Orihime execution job does not belong to the run billing scope');
    }
    return policyVersion;
  }

  private async findAccount(scope: OrihimeBudgetScope, client: DatabaseClient, lock: boolean): Promise<AccountRow | null> {
    const result = await client.query<AccountRow>(`
      SELECT * FROM orihime_budget_accounts WHERE
        (($2::uuid IS NULL AND user_id=$1::uuid AND organization_id IS NULL)
          OR ($2::uuid IS NOT NULL AND organization_id=$2::uuid AND user_id IS NULL))
      ${lock ? 'FOR UPDATE' : ''}`, [scope.actorUserId, scope.organizationId]);
    return result.rows[0] ?? null;
  }

  private async authorize(
    scope: OrihimeBudgetScope,
    capability: 'generate' | 'manage_billing',
    client: DatabaseClient,
  ): Promise<void> {
    const user = await client.query(`SELECT 1 FROM users WHERE id=$1::uuid
      AND account_deletion_started_at IS NULL AND account_deleted_at IS NULL`, [scope.actorUserId]);
    if ((user.rowCount ?? 0) !== 1) throw new ForbiddenError('Orihime billing owner is unavailable');
    if (scope.organizationId === null) return;
    const bound = bindTransaction(client);
    await new OrganizationService(new PostgresOrganizationRepository(bound, bound))
      .requireMembership(scope.organizationId, scope.actorUserId, capability, client);
  }

  private async fundInTransaction(
    scope: OrihimeBudgetScope,
    account: AccountRow,
    credits: number,
    reason: 'manual' | 'auto',
    policy: OrihimeBudgetPolicySnapshot,
    client: DatabaseClient,
    idempotencyKey: string | null,
  ): Promise<void> {
    const creditMicrounitsBefore = await this.availableCreditMicrounits(account.id, client);
    const debit = await this.debitLyraCredits(scope, credits, client);
    const eventType = reason === 'manual' ? 'manual_refill' : 'auto_refill';
    let minted = 0n;
    for (const bucket of debit.buckets) {
      for (const source of bucket.classification.lots) {
        if (source.credits === 0) continue;
        const lotKind = source.kind === 'paid' ? 'paid_credit' as const : 'promo_unknown' as const;
        const revenue = source.kind === 'paid'
          ? paidRevenueMicroJpy(source) : 0n;
        const standardCap = policy.costCapPerCreditMicroJpy * BigInt(source.credits);
        const amount = standardCap;
        await client.query(`INSERT INTO orihime_budget_funding_lots (
          account_id,funding_kind,source_credit_ledger_id,source_bucket,source_credits,
          verified_revenue_micro_jpy,minted_cost_cap_micro_jpy,available_cost_cap_micro_jpy,
          pricing_version,source_snapshot
        ) VALUES ($1,$2,$3::uuid,$4,$5,$6,$7,$7,$8,$9::jsonb)`,
        [account.id, lotKind, debit.ledgerId, bucket.name, source.credits, revenue.toString(), amount.toString(),
          policy.pricingVersion, JSON.stringify({
            source_credit_ledger_id: debit.ledgerId,
            source_bucket: bucket.name,
            source_provenance_ledger_ids: source.sourceLedgerIds,
            paid_evidence_ids: source.paymentEvidenceSource === 'stripe_payment' && source.paymentEvidenceId !== null
              ? [source.paymentEvidenceId] : [],
            paid_evidence_kind: source.paymentEvidenceSource,
            store_ledger_event_key: source.paymentEvidenceSource === 'store_price' ? source.paymentEvidenceId : null,
            classification: source.kind === 'free' ? 'known_free'
              : source.kind === 'unknown_paid' ? 'unknown_paid' : 'paid_credit',
            payment_amount_micro_jpy: source.paymentAmountMicroJpy?.toString() ?? null,
            payment_granted_credits: source.paymentGrantedCredits,
            verified_floor_micro_jpy_per_credit: policy.verifiedRevenueFloorMicroJpyPerCredit.toString(),
          })]);
        minted += amount;
      }
    }
    await this.insertEvent(client, account.id, scope.actorUserId, eventType, minted,
      { credits, reason, monthly_credits: debit.monthlyDebit, purchased_credits: debit.purchasedDebit,
        pricing_version: policy.pricingVersion,
        gauge_credit_microunits_before: creditMicrounitsBefore.toString(),
        gauge_credit_microunits_after: (creditMicrounitsBefore + BigInt(credits) * 1_000_000n).toString(),
      }, idempotencyKey, debit.ledgerId);
  }

  private async debitLyraCredits(
    scope: OrihimeBudgetScope,
    credits: number,
    client: DatabaseClient,
  ): Promise<{
    ledgerId: string;
    monthlyDebit: number;
    purchasedDebit: number;
    buckets: Array<{ name: 'monthly' | 'purchased'; classification: FundingClassification }>;
  }> {
    const bound = bindTransaction(client);
    let balance: CreditBalanceState;
    if (scope.organizationId === null) {
      const creditsRepository = new PostgresCreditRepository(bound, bound);
      await creditsRepository.settleOutstandingStripeRecoveries?.(scope.actorUserId, client);
      const recovery = await creditsRepository.getPaidGenerationRecoveryStatus?.(scope.actorUserId, client);
      if (recovery?.paidGenerationBlocked === true) throw new CreditRecoveryRequiredError();
      const row = await creditsRepository.getBalanceForUpdate(scope.actorUserId, client);
      if (row === null) throw new OrihimeBudgetInsufficientError('Lyra credit balance is insufficient for Orihime refill');
      balance = { monthlyCredits: row.monthlyCredits, purchasedCredits: row.purchasedCredits,
        monthlyExpiresAt: row.monthlyExpiresAt };
    } else {
      const organizationRepository = new PostgresOrganizationRepository(bound, bound);
      await organizationRepository.settleOutstandingStripeRecoveries?.(scope.organizationId, client);
      const recovery = await organizationRepository.getPaidGenerationRecoveryStatus?.(scope.organizationId, client);
      if (recovery?.paidGenerationBlocked === true) throw new CreditRecoveryRequiredError();
      const row = await organizationRepository.getCreditBalanceForUpdate(scope.organizationId, client);
      if (row === null) throw new OrihimeBudgetInsufficientError('Lyra credit balance is insufficient for Orihime refill');
      balance = { monthlyCredits: row.monthlyCredits, purchasedCredits: row.purchasedCredits,
        monthlyExpiresAt: row.monthlyExpiresAt };
    }
    if (balance.monthlyExpiresAt !== null && balance.monthlyExpiresAt.getTime() <= this.clock().getTime()) {
      balance = { ...balance, monthlyCredits: 0, monthlyExpiresAt: null };
    }
    if (balance.monthlyCredits + balance.purchasedCredits < credits) {
      throw new OrihimeBudgetInsufficientError('Lyra credit balance is insufficient for Orihime refill');
    }
    const replay = await this.replayFunding(scope, balance, client);
    const monthlyDebit = Math.min(balance.monthlyCredits, credits);
    const purchasedDebit = credits - monthlyDebit;
    const classifications = new Map<'monthly' | 'purchased', FundingClassification>();
    if (monthlyDebit > 0) classifications.set('monthly', {
      lots: takeOrihimeCreditProvenance(replay.monthly, monthlyDebit),
    });
    if (purchasedDebit > 0) classifications.set('purchased', {
      lots: takeOrihimeCreditProvenance(replay.purchased, purchasedDebit),
    });
    const nextMonthly = balance.monthlyCredits - monthlyDebit;
    const nextPurchased = balance.purchasedCredits - purchasedDebit;
    if (scope.organizationId === null) {
      await client.query(`UPDATE credit_balances SET monthly_credits=$2,purchased_credits=$3,
        monthly_expires_at=$4,updated_at=NOW() WHERE user_id=$1::uuid`,
      [scope.actorUserId, nextMonthly, nextPurchased, balance.monthlyExpiresAt]);
    } else {
      await client.query(`UPDATE organization_credit_balances SET monthly_credits=$2,purchased_credits=$3,
        monthly_expires_at=$4,updated_at=NOW() WHERE organization_id=$1::uuid`,
      [scope.organizationId, nextMonthly, nextPurchased, balance.monthlyExpiresAt]);
    }
    const ledger = await client.query<{ id: string }>(`INSERT INTO credit_ledger (
      user_id,organization_id,type,amount,monthly_delta,purchased_delta,monthly_after,purchased_after,description
    ) VALUES ($1::uuid,$2::uuid,'consume',$3,$4,$5,$6,$7,'OrihimeAI budget refill') RETURNING id`,
    [scope.actorUserId, scope.organizationId, -credits, -monthlyDebit, -purchasedDebit, nextMonthly, nextPurchased]);
    const ledgerId = requiredRow(ledger.rows[0], 'Orihime credit ledger insert failed').id;
    if (scope.organizationId !== null) {
      await client.query(`INSERT INTO organization_usage_events (
        organization_id,user_id,event_type,credit_amount,metadata
      ) VALUES ($1::uuid,$2::uuid,'orihime.refill',$3,$4::jsonb)`,
      [scope.organizationId, scope.actorUserId, credits, JSON.stringify({
        credits_used: credits, monthly_credits: monthlyDebit, purchased_credits: purchasedDebit,
      })]);
      await client.query(`INSERT INTO organization_audit_logs (
        organization_id,actor_user_id,action,target_type,target_id,metadata
      ) VALUES ($1::uuid,$2::uuid,'credit.consumed','credit',$3::uuid,$4::jsonb)`,
      [scope.organizationId, scope.actorUserId, ledgerId, JSON.stringify({
        amount: credits, monthly_delta: -monthlyDebit, purchased_delta: -purchasedDebit,
        purpose: 'orihime_refill',
      })]);
    }
    return {
      ledgerId, monthlyDebit, purchasedDebit,
      buckets: [...classifications.entries()].map(([name, classification]) => ({ name, classification })),
    };
  }

  private async replayFunding(
    scope: OrihimeBudgetScope,
    balance: CreditBalanceState,
    client: DatabaseClient,
  ): Promise<ReturnType<typeof replayOrihimeCreditProvenance>> {
    const ledger = await client.query<CreditLedgerEvidenceRow>(`
      SELECT ledger.id,ledger.type,ledger.amount,ledger.monthly_delta,ledger.purchased_delta,
        ledger.monthly_after,ledger.purchased_after,ledger.stripe_event_id,ledger.mobile_store_event_key,
        evidence.payment_record_id,ledger.job_id,ledger.created_at
      FROM credit_ledger ledger
      LEFT JOIN stripe_credit_grant_evidence evidence ON evidence.credit_ledger_id=ledger.id
      WHERE (($1::uuid IS NULL AND ledger.user_id=$2::uuid AND ledger.organization_id IS NULL)
        OR ($1::uuid IS NOT NULL AND ledger.organization_id=$1::uuid))
      ORDER BY ledger.created_at,ledger.id`, [scope.organizationId, scope.actorUserId]);
    const payments = await client.query<CreditPaymentEvidenceRow>(`
      SELECT payment.id,evidence.amount_jpy,evidence.granted_credits,evidence.credit_bucket,
        evidence.credit_ledger_id AS source_ledger_id,evidence.created_at
      FROM stripe_credit_grant_evidence evidence
      INNER JOIN payment_records payment ON payment.id=evidence.payment_record_id
      INNER JOIN credit_ledger ledger ON ledger.id=evidence.credit_ledger_id
      WHERE (($1::uuid IS NULL AND ledger.user_id=$2::uuid AND ledger.organization_id IS NULL
          AND payment.user_id=$2::uuid AND payment.organization_id IS NULL)
        OR ($1::uuid IS NOT NULL AND ledger.organization_id=$1::uuid
          AND payment.organization_id=$1::uuid))
        AND payment.status='paid' AND evidence.amount_jpy>0
        AND evidence.granted_credits > 0 AND evidence.credit_bucket IN ('monthly','purchased')
      ORDER BY evidence.created_at,payment.id`, [scope.organizationId, scope.actorUserId]);
    const storePayments = scope.organizationId === null
      ? await client.query<StorePaymentEvidenceRow>(`
        SELECT ledger.mobile_store_event_key AS ledger_event_key,ledger.amount AS granted_credits,
          CASE WHEN ledger.type='monthly_grant' THEN 'monthly' ELSE 'purchased' END AS credit_bucket,
          event.metadata,purchase.state AS purchase_state,event.created_at
        FROM credit_ledger ledger
        INNER JOIN mobile_store_purchase_events event
          ON event.metadata->'price_evidence_v1'->>'ledger_event_key'=ledger.mobile_store_event_key
          AND event.operation='grant'
        INNER JOIN mobile_store_purchases purchase ON purchase.id=event.purchase_id
          AND purchase.user_id=ledger.user_id
        WHERE ledger.user_id=$1::uuid AND ledger.organization_id IS NULL
          AND ledger.mobile_store_event_key IS NOT NULL
          AND ledger.type IN ('purchase','monthly_grant')
        ORDER BY event.created_at,event.id`, [scope.actorUserId])
      : { rows: [] as StorePaymentEvidenceRow[] };
    return replayOrihimeCreditProvenance({
      ledger: ledger.rows.map(mapCreditLedgerEvidence),
      payments: [...payments.rows.map(mapCreditPaymentEvidence),
        ...storePayments.rows.flatMap(mapStorePaymentEvidence)],
      monthlyBalance: balance.monthlyCredits,
      purchasedBalance: balance.purchasedCredits,
    });
  }

  private async allocate(accountId: string, reservationId: string, amount: bigint, client: DatabaseClient): Promise<void> {
    const lots = await client.query<FundingLotRow>(`
      SELECT id,available_cost_cap_micro_jpy FROM orihime_budget_funding_lots
      WHERE account_id=$1 AND available_cost_cap_micro_jpy>0
      ORDER BY CASE WHEN funding_kind='promo_initial' THEN 0 WHEN source_bucket='monthly' THEN 1 ELSE 2 END,
        created_at,id FOR UPDATE`, [accountId]);
    let remaining = amount;
    for (const lot of lots.rows) {
      if (remaining === 0n) break;
      const available = BigInt(lot.available_cost_cap_micro_jpy);
      const taken = remaining < available ? remaining : available;
      await client.query(`UPDATE orihime_budget_funding_lots
        SET available_cost_cap_micro_jpy=available_cost_cap_micro_jpy-$2 WHERE id=$1`,
      [lot.id, taken.toString()]);
      await client.query(`INSERT INTO orihime_budget_reservation_allocations (
        reservation_id,funding_lot_id,reserved_micro_jpy
      ) VALUES ($1,$2,$3)`, [reservationId, lot.id, taken.toString()]);
      remaining -= taken;
    }
    if (remaining !== 0n) throw new ConflictError('Orihime funding allocation is incomplete');
  }

  private async availableCostCap(accountId: string, client: DatabaseClient): Promise<bigint> {
    const result = await client.query<{ amount: string }>(`SELECT COALESCE(SUM(available_cost_cap_micro_jpy),0)::text AS amount
      FROM orihime_budget_funding_lots WHERE account_id=$1`, [accountId]);
    return BigInt(result.rows[0]?.amount ?? '0');
  }

  private async reconcilePaidFundingLots(accountId: string, client: DatabaseClient): Promise<void> {
    const lots = await client.query<PaidFundingProvenanceRow>(`
      SELECT id,minted_cost_cap_micro_jpy,available_cost_cap_micro_jpy,
        verified_revenue_micro_jpy,source_snapshot
      FROM orihime_budget_funding_lots
      WHERE account_id=$1 AND funding_kind='paid_credit'
      ORDER BY created_at,id FOR UPDATE`, [accountId]);
    const evidenceIds = [...new Set(lots.rows.flatMap((lot) => paidEvidenceIds(lot.source_snapshot)))];
    const receipts = evidenceIds.length === 0 ? { rows: [] as PaidReceiptStateRow[] }
      : await (async () => {
        await client.query(`SELECT id FROM payment_records WHERE id=ANY($1::uuid[]) FOR UPDATE`, [evidenceIds]);
        await client.query(`SELECT id FROM stripe_payment_recoveries
          WHERE payment_record_id=ANY($1::uuid[]) FOR UPDATE`, [evidenceIds]);
        return client.query<PaidReceiptStateRow>(`
      SELECT payment.id,evidence.amount_jpy,payment.status,
        COALESCE(recovery.observed_refunded_amount_jpy,0) AS observed_refunded_amount_jpy,
        COALESCE((SELECT SUM(adjustment.amount_jpy)
          FROM stripe_payment_adjustment_objects adjustment
          WHERE adjustment.recovery_id=recovery.id
            AND adjustment.provider_type='dispute' AND adjustment.status='lost'),0)::text AS lost_dispute_amount_jpy,
        (EXISTS (SELECT 1 FROM stripe_payment_adjustment_objects adjustment
          WHERE adjustment.recovery_id=recovery.id AND adjustment.status IN ('pending','open'))
          OR EXISTS (SELECT 1 FROM stripe_unresolved_payment_adjustments unresolved
          WHERE unresolved.payment_record_id=payment.id AND unresolved.resolved_at IS NULL
            AND unresolved.status NOT IN ('failed','won'))) AS pending_adjustment
      FROM payment_records payment
      INNER JOIN stripe_credit_grant_evidence evidence ON evidence.payment_record_id=payment.id
      LEFT JOIN stripe_payment_recoveries recovery ON recovery.payment_record_id=payment.id
      WHERE payment.id=ANY($1::uuid[])`, [evidenceIds]);
      })();
    const receiptById = new Map(receipts.rows.map((receipt) => [receipt.id, receipt]));
    for (const lot of lots.rows) {
      if (lot.source_snapshot.paid_evidence_kind !== 'stripe_payment') continue;
      const evidenceId = paidEvidenceIds(lot.source_snapshot)[0];
      const receipt = evidenceId === undefined ? undefined : receiptById.get(evidenceId);
      const minted = BigInt(lot.minted_cost_cap_micro_jpy);
      const available = BigInt(lot.available_cost_cap_micro_jpy);
      const previousWithheld = jsonBigInt(lot.source_snapshot.provenance_withheld_micro_jpy);
      const economicSpent = minted - available - previousWithheld;
      if (economicSpent < 0n) throw new ConflictError('Orihime paid provenance accounting is invalid');
      let allowable = 0n;
      let pending = true;
      let effectiveRevenue = 0n;
      if (receipt !== undefined && receipt.status === 'paid' && receipt.amount_jpy > 0) {
        const refunded = BigInt(receipt.observed_refunded_amount_jpy) + BigInt(receipt.lost_dispute_amount_jpy);
        const originalRevenue = BigInt(receipt.amount_jpy) * 1_000_000n;
        effectiveRevenue = originalRevenue > refunded * 1_000_000n
          ? originalRevenue - refunded * 1_000_000n : 0n;
        allowable = minted * effectiveRevenue / originalRevenue;
        pending = receipt.pending_adjustment;
      }
      const targetAvailable = pending ? 0n : maxBigInt(0n, allowable - economicSpent);
      const boundedAvailable = minBigInt(targetAvailable, minted - economicSpent);
      const withheld = minted - economicSpent - boundedAvailable;
      const loss = maxBigInt(0n, economicSpent - allowable);
      if (boundedAvailable === available && withheld === previousWithheld
        && jsonBigInt(lot.source_snapshot.provenance_loss_micro_jpy) === loss) continue;
      await client.query(`UPDATE orihime_budget_funding_lots
        SET available_cost_cap_micro_jpy=$2,
          source_snapshot=source_snapshot || $3::jsonb
        WHERE id=$1`, [lot.id, boundedAvailable.toString(), JSON.stringify({
        provenance_withheld_micro_jpy: withheld.toString(),
        provenance_loss_micro_jpy: loss.toString(),
        provenance_effective_revenue_micro_jpy: effectiveRevenue.toString(),
        provenance_pending_adjustment: pending,
        provenance_reconciled_at: this.clock().toISOString(),
      })]);
    }
    const storeKeys = [...new Set(lots.rows.flatMap((lot) => {
      const key = lot.source_snapshot.store_ledger_event_key;
      return lot.source_snapshot.paid_evidence_kind === 'store_price' && typeof key === 'string' ? [key] : [];
    }))];
    if (storeKeys.length === 0) return;
    await client.query(`SELECT purchase.id FROM mobile_store_purchases purchase
      INNER JOIN mobile_store_purchase_events event ON event.purchase_id=purchase.id
      WHERE event.metadata->'price_evidence_v1'->>'ledger_event_key'=ANY($1::text[])
      FOR UPDATE OF purchase`, [storeKeys]);
    const stores = await client.query<StoreReceiptStateRow>(`
      SELECT event.metadata->'price_evidence_v1'->>'ledger_event_key' AS ledger_event_key,
        event.metadata,purchase.state,purchase.granted_credits,purchase.reversed_credits
      FROM mobile_store_purchase_events event
      INNER JOIN mobile_store_purchases purchase ON purchase.id=event.purchase_id
      WHERE event.operation='grant'
        AND event.metadata->'price_evidence_v1'->>'ledger_event_key'=ANY($1::text[])
      FOR UPDATE OF event`, [storeKeys]);
    const storeByKey = new Map(stores.rows.map((store) => [store.ledger_event_key, store]));
    for (const lot of lots.rows) {
      if (lot.source_snapshot.paid_evidence_kind !== 'store_price') continue;
      const key = lot.source_snapshot.store_ledger_event_key;
      const store = typeof key === 'string' ? storeByKey.get(key) : undefined;
      const parsed = storedStorePriceEvidenceSchema.safeParse(store?.metadata.price_evidence_v1);
      let effectiveRevenue = 0n;
      let pending = true;
      if (store !== undefined && parsed.success && parsed.data.status === 'verified'
        && parsed.data.ledger_event_key === key && store.granted_credits > 0) {
        const gross = BigInt(parsed.data.gross_amount_nanos) / 1_000n;
        const remainingCredits = Math.max(0, store.granted_credits - store.reversed_credits);
        effectiveRevenue = ['refunded', 'revoked', 'failed'].includes(store.state) || gross <= 0n
          ? 0n : BigInt(lot.verified_revenue_micro_jpy) * BigInt(remainingCredits) / BigInt(store.granted_credits);
        pending = store.state === 'pending';
      }
      await this.reconcilePaidLot(lot, effectiveRevenue, pending, client);
    }
  }

  private async reconcilePaidLot(
    lot: PaidFundingProvenanceRow,
    effectiveRevenue: bigint,
    pending: boolean,
    client: DatabaseClient,
  ): Promise<void> {
    const minted = BigInt(lot.minted_cost_cap_micro_jpy);
    const available = BigInt(lot.available_cost_cap_micro_jpy);
    const originalRevenue = BigInt(lot.verified_revenue_micro_jpy);
    const previousWithheld = jsonBigInt(lot.source_snapshot.provenance_withheld_micro_jpy);
    const economicSpent = minted - available - previousWithheld;
    if (economicSpent < 0n) throw new ConflictError('Orihime paid provenance accounting is invalid');
    const allowable = originalRevenue <= 0n ? 0n : minted * effectiveRevenue / originalRevenue;
    const targetAvailable = pending ? 0n : maxBigInt(0n, allowable - economicSpent);
    const boundedAvailable = minBigInt(targetAvailable, minted - economicSpent);
    const withheld = minted - economicSpent - boundedAvailable;
    const loss = maxBigInt(0n, economicSpent - allowable);
    if (boundedAvailable === available && withheld === previousWithheld
      && jsonBigInt(lot.source_snapshot.provenance_loss_micro_jpy) === loss) return;
    await client.query(`UPDATE orihime_budget_funding_lots
      SET available_cost_cap_micro_jpy=$2,source_snapshot=source_snapshot || $3::jsonb WHERE id=$1`,
    [lot.id, boundedAvailable.toString(), JSON.stringify({
      provenance_withheld_micro_jpy: withheld.toString(), provenance_loss_micro_jpy: loss.toString(),
      provenance_effective_revenue_micro_jpy: effectiveRevenue.toString(), provenance_pending_adjustment: pending,
      provenance_reconciled_at: this.clock().toISOString(),
    })]);
  }

  private async availableCreditMicrounits(accountId: string, client: DatabaseClient): Promise<bigint> {
    const result = await client.query<{ amount: string }>(`
      SELECT COALESCE(SUM(FLOOR(source_credits::numeric * 1000000
        * available_cost_cap_micro_jpy::numeric / NULLIF(minted_cost_cap_micro_jpy,0))),0)::text AS amount
      FROM orihime_budget_funding_lots WHERE account_id=$1`, [accountId]);
    return BigInt(result.rows[0]?.amount ?? '0');
  }

  private async lockReservation(scope: OrihimeBudgetScope, id: string, client: DatabaseClient): Promise<ReservationRow> {
    const result = await client.query<ReservationRow>(`
      SELECT reservation.* FROM orihime_budget_reservations reservation
      INNER JOIN orihime_budget_accounts account ON account.id=reservation.account_id
      WHERE reservation.id=$1::uuid AND (
        ($3::uuid IS NULL AND account.user_id=$2::uuid AND account.organization_id IS NULL)
        OR ($3::uuid IS NOT NULL AND account.organization_id=$3::uuid AND account.user_id IS NULL)
      ) FOR UPDATE OF reservation`, [id, scope.actorUserId, scope.organizationId]);
    if (result.rows[0] === undefined) throw new NotFoundError('Orihime reservation not found');
    return result.rows[0];
  }

  private async lockAllocations(reservationId: string, client: DatabaseClient): Promise<AllocationRow[]> {
    const result = await client.query<AllocationRow>(`SELECT allocation.*
      FROM orihime_budget_reservation_allocations allocation
      INNER JOIN orihime_budget_funding_lots lot ON lot.id=allocation.funding_lot_id
      WHERE allocation.reservation_id=$1::uuid ORDER BY lot.created_at,lot.id FOR UPDATE OF allocation,lot`,
    [reservationId]);
    return result.rows;
  }

  private async restoreLot(lotId: string, amount: bigint, client: DatabaseClient): Promise<void> {
    const restored = await client.query(`UPDATE orihime_budget_funding_lots
      SET available_cost_cap_micro_jpy=available_cost_cap_micro_jpy+$2
      WHERE id=$1 AND available_cost_cap_micro_jpy+$2<=minted_cost_cap_micro_jpy`, [lotId, amount.toString()]);
    if (restored.rowCount !== 1) throw new ConflictError('Orihime funding lot cannot be restored');
  }

  private async snapshot(scope: OrihimeBudgetScope, account: AccountRow, client: DatabaseClient): Promise<OrihimeBudgetSnapshot> {
    await this.reconcilePaidFundingLots(account.id, client);
    const lots = await client.query<{
      available: string; paid_available: string; promo_available: string; available_credit_microunits: string;
    }>(`SELECT COALESCE(SUM(available_cost_cap_micro_jpy),0)::text AS available,
      COALESCE(SUM(available_cost_cap_micro_jpy) FILTER (WHERE funding_kind='paid_credit'),0)::text AS paid_available,
      COALESCE(SUM(available_cost_cap_micro_jpy) FILTER (WHERE funding_kind<>'paid_credit'),0)::text AS promo_available,
      COALESCE(SUM(FLOOR(source_credits::numeric * 1000000
        * available_cost_cap_micro_jpy::numeric / NULLIF(minted_cost_cap_micro_jpy,0))),0)::text AS available_credit_microunits
      FROM orihime_budget_funding_lots WHERE account_id=$1`, [account.id]);
    const reservations = await client.query<{ reserved: string; held: string }>(`
      SELECT COALESCE(SUM(allocation.reserved_micro_jpy-allocation.settled_micro_jpy)
        FILTER (WHERE reservation.status='reserved'),0)::text AS reserved,
      COALESCE(SUM(allocation.reserved_micro_jpy-allocation.settled_micro_jpy)
        FILTER (WHERE reservation.status='held'),0)::text AS held
      FROM orihime_budget_reservations reservation
      LEFT JOIN orihime_budget_reservation_allocations allocation ON allocation.reservation_id=reservation.id
      WHERE reservation.account_id=$1`, [account.id]);
    const lot = lots.rows[0];
    const reservation = reservations.rows[0];
    return {
      accountId: account.id,
      actorUserId: scope.actorUserId,
      organizationId: account.organization_id,
      autoCharge: account.auto_charge,
      availableMicroJpy: BigInt(lot?.available ?? '0'),
      reservedMicroJpy: BigInt(reservation?.reserved ?? '0'),
      paidAvailableMicroJpy: BigInt(lot?.paid_available ?? '0'),
      promotionalAvailableMicroJpy: BigInt(lot?.promo_available ?? '0'),
      heldMicroJpy: BigInt(reservation?.held ?? '0'),
      availableCreditMicrounits: BigInt(lot?.available_credit_microunits ?? '0'),
      version: account.version,
    };
  }

  private async findIdempotentEvent(accountId: string, key: string, client: DatabaseClient): Promise<{
    event_type: string; metadata: Record<string, unknown>;
  } | null> {
    const result = await client.query<{ event_type: string; metadata: Record<string, unknown> }>(`
      SELECT event_type,metadata FROM orihime_budget_events WHERE account_id=$1 AND idempotency_key=$2::uuid`,
    [accountId, key]);
    return result.rows[0] ?? null;
  }

  private async insertEvent(
    client: DatabaseClient,
    accountId: string,
    actorUserId: string,
    eventType: string,
    amount: bigint,
    metadata: Record<string, unknown>,
    idempotencyKey: string | null,
    sourceCreditLedgerId: string | null,
  ): Promise<void> {
    await client.query(`INSERT INTO orihime_budget_events (
      account_id,actor_user_id,event_type,idempotency_key,source_credit_ledger_id,amount_micro_jpy,metadata
    ) VALUES ($1,$2::uuid,$3,$4::uuid,$5::uuid,$6,$7::jsonb)`,
    [accountId, actorUserId, eventType, idempotencyKey, sourceCreditLedgerId, amount.toString(), JSON.stringify(metadata)]);
  }
}

function mapReservation(row: ReservationRow): OrihimeReservation {
  return {
    id: row.id,
    accountId: row.account_id,
    runId: row.run_id,
    callId: row.call_id,
    attempt: Number(row.attempt),
    status: row.status,
    maximumCostMicroJpy: BigInt(row.maximum_cost_micro_jpy),
    ...(typeof row.rate_metadata?.effective_max_output_tokens === 'number' ? {effectiveMaxOutputTokens:row.rate_metadata.effective_max_output_tokens} : {}),
    actualCostMicroJpy: row.actual_cost_micro_jpy === null ? null : BigInt(row.actual_cost_micro_jpy),
    model: row.model,
    requestId: row.provider_request_id,
    holdReason: row.hold_reason,
  };
}

function mapCreditLedgerEvidence(row: CreditLedgerEvidenceRow): OrihimeCreditLedgerEvidence {
  return {
    id: row.id,
    type: row.type,
    amount: Number(row.amount),
    monthlyDelta: row.monthly_delta === null ? null : Number(row.monthly_delta),
    purchasedDelta: row.purchased_delta === null ? null : Number(row.purchased_delta),
    monthlyAfter: Number(row.monthly_after),
    purchasedAfter: Number(row.purchased_after),
    stripeEventId: row.stripe_event_id,
    mobileStoreEventKey: row.mobile_store_event_key,
    paymentRecordId: row.payment_record_id,
    jobId: row.job_id,
    createdAt: row.created_at,
  };
}

function mapCreditPaymentEvidence(row: CreditPaymentEvidenceRow): OrihimeCreditPaymentEvidence {
  return {
    id: row.id,
    source: 'stripe_payment',
    amountMicroJpy: BigInt(row.amount_jpy) * 1_000_000n,
    grantedCredits: Number(row.granted_credits),
    bucket: row.credit_bucket,
    sourceLedgerId: row.source_ledger_id,
    ledgerEventKey: null,
    createdAt: row.created_at,
  };
}

function mapStorePaymentEvidence(row: StorePaymentEvidenceRow): OrihimeCreditPaymentEvidence[] {
  const parsed = storedStorePriceEvidenceSchema.safeParse(row.metadata.price_evidence_v1);
  if (!parsed.success || parsed.data.status !== 'verified'
    || parsed.data.ledger_event_key !== row.ledger_event_key
    || ['refunded', 'revoked', 'failed'].includes(row.purchase_state)) return [];
  const grossMicroJpy = BigInt(parsed.data.gross_amount_nanos) / 1_000n;
  if (grossMicroJpy <= 0n) return [];
  return [{
    id: row.ledger_event_key,
    source: 'store_price',
    amountMicroJpy: grossMicroJpy,
    grantedCredits: Number(row.granted_credits),
    bucket: row.credit_bucket,
    sourceLedgerId: null,
    ledgerEventKey: row.ledger_event_key,
    createdAt: row.created_at,
  }];
}

function paidRevenueMicroJpy(lot: OrihimeCreditProvenanceLot): bigint {
  if (lot.paymentAmountMicroJpy === null || lot.paymentGrantedCredits === null || lot.paymentGrantedCredits <= 0) {
    throw new OrihimePricingUnavailableError('Paid Lyra credit evidence is incomplete');
  }
  return lot.paymentAmountMicroJpy * BigInt(lot.credits)
    / BigInt(lot.paymentGrantedCredits);
}

function maxBigInt(left: bigint, right: bigint): bigint {
  return left > right ? left : right;
}

function minBigInt(left: bigint, right: bigint): bigint {
  return left < right ? left : right;
}

function paidEvidenceIds(snapshot: Record<string, unknown>): string[] {
  const value = snapshot.paid_evidence_ids;
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function jsonBigInt(value: unknown): bigint {
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/u.test(value) ? BigInt(value) : 0n;
}

function requiredRow<T>(row: T | undefined, message: string): T {
  if (row === undefined) throw new ConflictError(message);
  return row;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
}

function outputBudgetFingerprint(input: OrihimeOutputBudget): string {
  return canonicalHash(JSON.parse(JSON.stringify(input,(_key,value:unknown)=>typeof value === 'bigint' ? value.toString() : value)));
}
