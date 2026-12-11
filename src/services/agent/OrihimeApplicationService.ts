import {
  AGENT_MAX_UPLOAD_BYTES,
  agentSendMessageSchema,
  type AgentChat,
  type AgentMessageReceipt,
  type AgentRun,
  type AgentSendMessage,
} from '../../../packages/api-contract/src/workAgent.js';
import {
  orihimeChargeRequestSchema,
  orihimeChargeV2RequestSchema,
  orihimeChatResetRequestSchema,
  orihimeChoiceDecisionSchema,
  orihimeChoiceReplySchema,
  orihimeMessagesResponseSchema,
  orihimeSettingsRequestSchema,
  type OrihimeBalance,
  type OrihimeChargeRequest,
  type OrihimeChatResetRequest,
  type OrihimeChoiceDecision,
  type OrihimeChoiceReply,
  type OrihimeMessagesResponse,
  type OrihimeSettingsRequest,
} from '../../../packages/api-contract/src/orihime.js';
import { AppError, NotFoundError, ValidationError } from '../../domain/errors/index.js';
import type { OrihimeBudgetSnapshot } from '../../repositories/OrihimeBudgetRepository.js';
import type { AgentChoiceControlPort } from './AgentChoiceService.js';
import type { AgentActorScope } from './AgentRepository.js';
import type { OrihimeApplicationPort } from './OrihimeApplicationPort.js';
import type { OrihimeBudgetService } from './OrihimeBudgetService.js';

export interface OrihimeLegacyAgentPort {
  resolve(scope: AgentActorScope, target: { type: 'episode'; id: string }): Promise<AgentChat>;
  resetEpisodeChat(scope: AgentActorScope, chatId: string, input: OrihimeChatResetRequest): Promise<AgentChat>;
  episodeMessagesWithChoiceCards(
    scope: AgentActorScope,
    chatId: string,
    query: { limit: number; cursor: string | null; choiceDetails?: boolean },
  ): Promise<OrihimeMessagesResponse>;
  sendOrihime(scope: AgentActorScope, chatId: string, input: AgentSendMessage, budgetPolicyVersion?: 1 | 2): Promise<AgentMessageReceipt>;
  getRun(scope: AgentActorScope, runId: string): Promise<AgentRun>;
}

export interface OrihimeWalletAccessPort {
  availableLyraCredits(scope: AgentActorScope): Promise<number>;
  permissions(scope: AgentActorScope): Promise<{ canManageSettings: boolean; canCharge: boolean }>;
}

export interface OrihimeApplicationDependencies {
  legacy: OrihimeLegacyAgentPort;
  choices: AgentChoiceControlPort;
  budget: Pick<OrihimeBudgetService, 'ensure' | 'readBalance' | 'updateAutoCharge' | 'charge'>;
  wallet: OrihimeWalletAccessPort;
  /** Resume only runs paused for Orihime budget. Implementations must never
   * resume image-adoption, approval, clarification, or conflict waits. */
  resumeBudgetWaits?: (scope: AgentActorScope, options?: { includeBudgetLimit?: boolean }) => Promise<void>;
}

export interface OrihimeApplicationConfig {
  costCapPerCreditMicroJpy: bigint;
  enabled: boolean;
  drainEnabled: boolean;
  budgetPolicyV2Available?: boolean;
}

/** v2 presentation and wallet boundary. Persistence, authorization and billing
 * remain delegated to their owning services and receive the unchanged actor scope. */
export class OrihimeApplicationService implements OrihimeApplicationPort {
  public constructor(
    private readonly dependencies: OrihimeApplicationDependencies,
    private readonly config: OrihimeApplicationConfig,
  ) {
    if (config.costCapPerCreditMicroJpy <= 0n) {
      throw new ValidationError('Orihime cost cap per credit must be positive');
    }
  }

  public capabilities(): ReturnType<OrihimeApplicationPort['capabilities']> {
    return { enabled: this.config.enabled, contract_version: 2,
      ...(this.config.drainEnabled ? { drain_enabled: true } : {}),
      max_self_regenerations: 2, max_upload_bytes: AGENT_MAX_UPLOAD_BYTES };
  }

  public async resolve(scope: AgentActorScope, target: { type: 'episode'; id: string }): Promise<AgentChat> {
    this.requireAdmission();
    if (target.type !== 'episode') throw new ValidationError('Orihime requires the current episode');
    return this.dependencies.legacy.resolve(scope, target);
  }

  public async messages(
    scope: AgentActorScope,
    chatId: string,
    query: { limit: number; cursor: string | null; choiceDetails?: boolean },
  ): Promise<OrihimeMessagesResponse> {
    this.requireAvailable();
    const response = await this.dependencies.legacy.episodeMessagesWithChoiceCards(scope, chatId, query);
    // The strict public schema rejects a stored option value or any other
    // internal context accidentally surviving the legacy projection.
    return orihimeMessagesResponseSchema.parse(response);
  }

  public async reset(scope: AgentActorScope, chatId: string, input: OrihimeChatResetRequest): Promise<AgentChat> {
    this.requireAvailable();
    return this.dependencies.legacy.resetEpisodeChat(scope, chatId, orihimeChatResetRequestSchema.parse(input));
  }

  public async send(scope: AgentActorScope, chatId: string, input: AgentSendMessage, budgetPolicyVersion: 1 | 2 = 1): Promise<AgentMessageReceipt> {
    this.requireAdmission();
    this.requireBudgetPolicy(budgetPolicyVersion);
    const request = agentSendMessageSchema.parse(input);
    // Initialize the one-time promotional lot before a durable run can reach a
    // provider reservation. Repository ensure is idempotent per billing scope.
    await this.dependencies.budget.ensure(scope, budgetPolicyVersion);
    return this.dependencies.legacy.sendOrihime(scope, chatId, request, budgetPolicyVersion);
  }

  public async decideChoice(
    scope: AgentActorScope,
    choiceId: string,
    input: OrihimeChoiceDecision,
  ): Promise<AgentRun> {
    this.requireAvailable();
    const decision = orihimeChoiceDecisionSchema.parse(input);
    const result = await this.dependencies.choices.decide(scope, {
      choiceId,
      optionId: decision.option_id,
      expectedVersion: decision.expected_version,
      digest: decision.choice_digest,
      idempotencyKey: decision.idempotency_key,
    });
    return this.dependencies.legacy.getRun(scope, result.run.id);
  }

  public async replyToChoice(scope: AgentActorScope, choiceId: string, input: OrihimeChoiceReply): Promise<AgentRun> {
    this.requireAvailable();
    const reply = orihimeChoiceReplySchema.parse(input);
    const result = await this.dependencies.choices.decide(scope, {
      choiceId, replyText: reply.text, expectedVersion: reply.expected_version,
      digest: reply.choice_digest, idempotencyKey: reply.idempotency_key,
    });
    return this.dependencies.legacy.getRun(scope, result.run.id);
  }

  public async readBalance(scope: AgentActorScope, budgetPolicyVersion: 1 | 2 = 1): Promise<OrihimeBalance> {
    this.requireAvailable();
    this.requireBudgetPolicy(budgetPolicyVersion);
    let snapshot: OrihimeBudgetSnapshot;
    try {
      snapshot = await this.dependencies.budget.readBalance(scope);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      snapshot = await this.dependencies.budget.ensure(scope, budgetPolicyVersion);
    }
    return this.publicBalance(scope, snapshot, budgetPolicyVersion);
  }

  public async updateSettings(scope: AgentActorScope, input: OrihimeSettingsRequest, budgetPolicyVersion: 1 | 2 = 1): Promise<OrihimeBalance> {
    this.requireAvailable();
    this.requireBudgetPolicy(budgetPolicyVersion);
    const request = orihimeSettingsRequestSchema.parse(input);
    const snapshot = await this.dependencies.budget.updateAutoCharge(
      scope,
      request.auto_charge_enabled,
      request.idempotency_key,
      budgetPolicyVersion,
    );
    if (request.auto_charge_enabled && snapshot.autoCharge) await this.dependencies.resumeBudgetWaits?.(scope);
    return this.publicBalance(scope, snapshot, budgetPolicyVersion);
  }

  public async charge(scope: AgentActorScope, input: OrihimeChargeRequest, budgetPolicyVersion: 1 | 2 = 1): Promise<OrihimeBalance> {
    this.requireAvailable();
    this.requireBudgetPolicy(budgetPolicyVersion);
    const request = (budgetPolicyVersion === 2 ? orihimeChargeV2RequestSchema : orihimeChargeRequestSchema).parse(input);
    await this.dependencies.budget.ensure(scope, budgetPolicyVersion);
    const snapshot = await this.dependencies.budget.charge(scope, {
      credits: request.credits,
      idempotencyKey: request.idempotency_key,
      reason: 'manual',
    }, budgetPolicyVersion);
    await this.dependencies.resumeBudgetWaits?.(scope, { includeBudgetLimit: true });
    return this.publicBalance(scope, snapshot, budgetPolicyVersion);
  }

  private requireAvailable(): void {
    if (!this.config.enabled && !this.config.drainEnabled) {
      throw new NotFoundError('Orihime is unavailable');
    }
  }

  private requireBudgetPolicy(version: 1 | 2): void {
    if (version === 2 && this.config.budgetPolicyV2Available !== true) {
      throw new AppError('ORIHIME_POLICY_NOT_READY', 'OrihimeAIを更新しています。少し待ってからもう一度お試しください。', 409);
    }
  }

  private requireAdmission(): void {
    if (!this.config.enabled) throw new NotFoundError('New Orihime requests are unavailable');
  }

  private async publicBalance(scope: AgentActorScope, snapshot: OrihimeBudgetSnapshot, budgetPolicyVersion: 1 | 2): Promise<OrihimeBalance> {
    requireMatchingScope(scope, snapshot);
    const [availableLyraCredits, permissions] = await Promise.all([
      this.dependencies.wallet.availableLyraCredits(scope),
      this.dependencies.wallet.permissions(scope),
    ]);
    if (!Number.isSafeInteger(availableLyraCredits) || availableLyraCredits < 0) {
      throw new ValidationError('Available Lyra credits are invalid');
    }
    const fullBalanceCreditMicrounits = BigInt(budgetPolicyVersion === 2 ? 100 : 10) * 1_000_000n;
    const balanceCreditMicrounits = snapshot.availableCreditMicrounits < fullBalanceCreditMicrounits
      ? snapshot.availableCreditMicrounits : fullBalanceCreditMicrounits;
    const carryCreditMicrounits = snapshot.availableCreditMicrounits > fullBalanceCreditMicrounits
      ? snapshot.availableCreditMicrounits - fullBalanceCreditMicrounits : 0n;
    return {
      balance_percent: percentage(balanceCreditMicrounits, fullBalanceCreditMicrounits),
      carry_percent: percentage(carryCreditMicrounits, fullBalanceCreditMicrounits),
      auto_charge_enabled: snapshot.autoCharge,
      available_lyra_credits: availableLyraCredits,
      ...(budgetPolicyVersion === 2
        ? { credits_per_full_charge: 100 as const, percent_per_credit: 1 as const }
        : { credits_per_full_charge: 10 as const, percent_per_credit: 10 as const }),
      can_manage_settings: permissions.canManageSettings,
      can_charge: permissions.canCharge,
    };
  }
}

function requireMatchingScope(scope: AgentActorScope, snapshot: OrihimeBudgetSnapshot): void {
  if (snapshot.actorUserId !== scope.actorUserId || snapshot.organizationId !== scope.organizationId) {
    throw new Error('Orihime budget scope mismatch');
  }
  if (snapshot.availableMicroJpy < 0n) throw new Error('Orihime budget balance is invalid');
  if (snapshot.availableCreditMicrounits < 0n) throw new Error('Orihime budget credit basis is invalid');
}

function percentage(amount: bigint, fullBalance: bigint): number {
  const decimalPlaces = 10_000n;
  const value = Number(amount * 100n * decimalPlaces / fullBalance) / Number(decimalPlaces);
  if (!Number.isFinite(value) || value < 0) throw new Error('Orihime balance percentage is invalid');
  return value;
}
