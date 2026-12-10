import {
  mintPaidCostCapMicroJpy, calculateOrihimeReservationCost, type OrihimeOutputBudget,
  OrihimeBudgetHeldError,
  OrihimePricingUnavailableError,
  ORIHIME_FULL_BALANCE_CREDITS,
  ORIHIME_LEGACY_FULL_BALANCE_CREDITS,
  ORIHIME_LEGACY_INITIAL_PROMO_CREDITS,
} from '../../domain/agent/OrihimeBudget.js';
import { ValidationError } from '../../domain/errors/index.js';
import type {
  OrihimeBudgetRepositoryPort,
  OrihimeBudgetScope,
  OrihimeBudgetSnapshot,
  OrihimeReservation,
  OrihimeReservationHoldReason,
} from '../../repositories/OrihimeBudgetRepository.js';

export interface OrihimeBudgetPolicyConfig {
  verifiedRevenueFloorMicroJpyPerCredit: bigint;
  marginBasisPoints: number;
  initialPromoCredits: number;
  verifiedAt: Date;
  validUntil: Date;
  pricingVersion: string;
}

export interface OrihimeBudgetPolicySnapshot {
  policyVersion: OrihimeBudgetPolicyVersion;
  fullBalanceCredits: number;
  costCapPerCreditMicroJpy: bigint;
  fullBalanceMicroJpy: bigint;
  initialPromoCostCapMicroJpy: bigint;
  initialPromoCredits: number;
  verifiedRevenueFloorMicroJpyPerCredit: bigint;
  marginBasisPoints: number;
  pricingVersion: string;
  verifiedAt: Date;
  validUntil: Date;
  paidMintAllowed: boolean;
  autoChargeDefault: true;
}

export type OrihimeBudgetPolicyVersion = 1 | 2;
export type OrihimeBudgetPolicies = Readonly<Record<OrihimeBudgetPolicyVersion, OrihimeBudgetPolicySnapshot>>;

export class OrihimeBudgetService {
  public constructor(
    private readonly repository: OrihimeBudgetRepositoryPort,
    private readonly config: OrihimeBudgetPolicyConfig,
    private readonly clock: () => Date = () => new Date(),
  ) {
    validateConfig(config);
  }

  public async ensure(scope: OrihimeBudgetScope, policyVersion: OrihimeBudgetPolicyVersion = 2): Promise<OrihimeBudgetSnapshot> {
    const policy = this.policy(policyVersion);
    requireFreshPricing(policy);
    return this.repository.ensure(scope, policy);
  }

  public async readBalance(scope: OrihimeBudgetScope): Promise<OrihimeBudgetSnapshot> {
    return this.repository.read(scope);
  }

  public async updateAutoCharge(
    scope: OrihimeBudgetScope,
    enabled: boolean,
    idempotencyKey: string,
    policyVersion: OrihimeBudgetPolicyVersion = 2,
  ): Promise<OrihimeBudgetSnapshot> {
    assertUuid(idempotencyKey, 'Orihime settings idempotency key');
    return this.repository.updateAutoCharge(scope, enabled, idempotencyKey, this.policy(policyVersion));
  }

  public async charge(
    scope: OrihimeBudgetScope,
    input: { credits: number; idempotencyKey: string; reason: 'manual' | 'auto' },
    policyVersion: OrihimeBudgetPolicyVersion = 2,
  ): Promise<OrihimeBudgetSnapshot> {
    const policy = this.policy(policyVersion);
    assertCreditCount(input.credits, policy.fullBalanceCredits);
    assertUuid(input.idempotencyKey, 'Orihime charge idempotency key');
    return this.repository.fund(scope, input, policy);
  }

  public async reserve(scope: OrihimeBudgetScope, input: {
    runId: string;
    executionJobId?: string;
    executionStepId?: string;
    executionLeaseToken?: string;
    callId: string;
    attempt: number;
    maximumCostMicroJpy: bigint;
    outputBudget?: OrihimeOutputBudget;
    model: string;
    rateMetadata: Readonly<Record<string, unknown>>;
  }): Promise<OrihimeReservation> {
    assertUuid(input.runId, 'Orihime run ID');
    if (input.executionJobId !== undefined) assertUuid(input.executionJobId, 'Orihime execution job ID');
    if (input.executionStepId !== undefined) {
      assertUuid(input.executionStepId, 'Orihime execution step ID');
      assertUuid(input.executionLeaseToken ?? '', 'Orihime execution lease token');
      if (input.executionJobId !== undefined) throw new ValidationError('Orihime execution cannot be both job and step');
    } else if (input.executionLeaseToken !== undefined) throw new ValidationError('Orihime execution step is missing');
    assertBoundedText(input.callId, 'Orihime call ID', 200);
    if (!Number.isSafeInteger(input.attempt) || input.attempt < 1 || input.attempt > 100) {
      throw new ValidationError('Orihime provider attempt is invalid');
    }
    if (input.maximumCostMicroJpy <= 0n) throw new ValidationError('Orihime reservation must be positive');
    assertBoundedText(input.model, 'Orihime model', 256);
    assertBoundedJson(input.rateMetadata, 'Orihime rate metadata');
    const policies = this.policies();
    if (input.outputBudget !== undefined) {
      requireFreshPricing(policies[2]);
      if (calculateOrihimeReservationCost(input.outputBudget,input.outputBudget.requestedOutputTokens) !== input.maximumCostMicroJpy) {
        throw new ValidationError('Orihime requested reservation cost does not match its output bound');
      }
    } else if (input.maximumCostMicroJpy > policies[2].fullBalanceMicroJpy) {
      throw new ValidationError('Orihime reservation maximum exceeds full balance');
    }
    return this.repository.reserve(scope, input, policies);
  }

  public async settle(scope: OrihimeBudgetScope, reservationId: string, input: {
    actualCostMicroJpy: bigint;
    usage: Readonly<Record<string, unknown>>;
    requestId: string | null;
  }): Promise<OrihimeReservation> {
    assertUuid(reservationId, 'Orihime reservation ID');
    if (input.actualCostMicroJpy < 0n) throw new ValidationError('Orihime actual cost must not be negative');
    assertBoundedJson(input.usage, 'Orihime provider usage');
    if (input.requestId !== null) assertBoundedText(input.requestId, 'Orihime provider request ID', 512);
    const result = await this.repository.settle(scope, reservationId, input);
    if (result.kind === 'held_overrun') {
      throw new OrihimeBudgetHeldError('Orihime provider cost exceeded its reservation and is held for reconciliation');
    }
    return result.reservation;
  }

  public async hold(scope: OrihimeBudgetScope, reservationId: string, input: {
    reason: OrihimeReservationHoldReason;
    status?: number;
    requestId: string | null;
  }): Promise<OrihimeReservation> {
    assertUuid(reservationId, 'Orihime reservation ID');
    assertOptionalStatus(input.status);
    if (input.requestId !== null) assertBoundedText(input.requestId, 'Orihime provider request ID', 512);
    return this.repository.hold(scope, reservationId, input);
  }

  public async release(scope: OrihimeBudgetScope, reservationId: string, input: {
    reason: string;
    status?: number;
  }): Promise<OrihimeReservation> {
    assertUuid(reservationId, 'Orihime reservation ID');
    assertBoundedText(input.reason, 'Orihime release reason', 100);
    assertOptionalStatus(input.status);
    return this.repository.release(scope, reservationId, input);
  }

  private policies(): OrihimeBudgetPolicies {
    return { 1: this.policy(1), 2: this.policy(2) };
  }

  private policy(policyVersion: OrihimeBudgetPolicyVersion): OrihimeBudgetPolicySnapshot {
    const marginBasisPoints = this.config.marginBasisPoints;
    const initialPromoCredits = policyVersion === 1
      ? ORIHIME_LEGACY_INITIAL_PROMO_CREDITS : this.config.initialPromoCredits;
    const fullBalanceCredits = policyVersion === 1
      ? ORIHIME_LEGACY_FULL_BALANCE_CREDITS : ORIHIME_FULL_BALANCE_CREDITS;
    const costCapPerCreditMicroJpy = mintPaidCostCapMicroJpy(
      this.config.verifiedRevenueFloorMicroJpyPerCredit,
      marginBasisPoints,
    );
    return {
      policyVersion,
      fullBalanceCredits,
      costCapPerCreditMicroJpy,
      fullBalanceMicroJpy: costCapPerCreditMicroJpy * BigInt(fullBalanceCredits),
      initialPromoCostCapMicroJpy: costCapPerCreditMicroJpy * BigInt(initialPromoCredits),
      initialPromoCredits,
      verifiedRevenueFloorMicroJpyPerCredit: this.config.verifiedRevenueFloorMicroJpyPerCredit,
      marginBasisPoints,
      pricingVersion: this.config.pricingVersion,
      verifiedAt: this.config.verifiedAt,
      validUntil: this.config.validUntil,
      paidMintAllowed: this.clock().getTime() >= this.config.verifiedAt.getTime()
        && this.clock().getTime() <= this.config.validUntil.getTime(),
      autoChargeDefault: true,
    };
  }
}

function validateConfig(config: OrihimeBudgetPolicyConfig): void {
  if (config.verifiedRevenueFloorMicroJpyPerCredit <= 0n) {
    throw new ValidationError('Orihime verified credit floor must be positive');
  }
  if (!Number.isSafeInteger(config.marginBasisPoints) || config.marginBasisPoints < 1_500 || config.marginBasisPoints >= 10_000) {
    throw new ValidationError('Orihime margin basis points are invalid');
  }
  if (!Number.isSafeInteger(config.initialPromoCredits) || config.initialPromoCredits < 1
    || config.initialPromoCredits >= ORIHIME_FULL_BALANCE_CREDITS) {
    throw new ValidationError('Orihime initial promotional credits are invalid');
  }
  if (Number.isNaN(config.verifiedAt.getTime()) || Number.isNaN(config.validUntil.getTime())
    || config.validUntil.getTime() < config.verifiedAt.getTime()) {
    throw new ValidationError('Orihime pricing verification window is invalid');
  }
  assertBoundedText(config.pricingVersion, 'Orihime pricing version', 100);
}

function requireFreshPricing(policy: OrihimeBudgetPolicySnapshot): void {
  if (!policy.paidMintAllowed) throw new OrihimePricingUnavailableError('Orihime pricing verification has expired');
}

function assertCreditCount(credits: number, maximumCredits: number): void {
  if (!Number.isSafeInteger(credits) || credits < 1 || credits > maximumCredits) {
    throw new ValidationError(`Orihime charge credits must be between 1 and ${maximumCredits}`);
  }
}

function assertUuid(value: string, label: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) {
    throw new ValidationError(`${label} is invalid`);
  }
}

function assertBoundedText(value: string, label: string, max: number): void {
  if (value.trim().length < 1 || value.length > max) throw new ValidationError(`${label} is invalid`);
}

function assertBoundedJson(value: Readonly<Record<string, unknown>>, label: string): void {
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 64 * 1024) throw new ValidationError(`${label} is too large`);
}

function assertOptionalStatus(status: number | undefined): void {
  if (status !== undefined && (!Number.isSafeInteger(status) || status < 100 || status > 599)) {
    throw new ValidationError('Orihime provider HTTP status is invalid');
  }
}
