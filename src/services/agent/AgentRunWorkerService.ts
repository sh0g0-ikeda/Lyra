import { AppError, ConflictError } from '../../domain/errors/index.js';
import { AGENT_RUN_LEASE_MS } from '../../domain/agent/AgentPolicy.js';
import type { AgentRepositoryPort, AgentRunClaim } from './AgentRepository.js';
import type { AgentRunProcessor } from './AgentRunProcessor.js';
import { AgentCancellationSettlementPendingError } from './AgentRunSignals.js';

const DEFAULT_MAX_ATTEMPTS = 4;
const BASE_RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;

export interface AgentRunNotificationPort {
  captureRun(runId: string): Promise<unknown>;
  recoverMissing(limit: number): Promise<number>;
}

export interface AgentCreativeJobRedispatchPort {
  /** Bounded server-only recovery. Implementations must select only jobs linked
   * to an authorized, non-cancelled agent run and preserve the persisted v2
   * request origin used by worker metering. */
  recoverMissing(limit: number): Promise<number>;
}

export interface AgentPricingRecoveryPort {
  recoverWaiting(limit: number): Promise<number>;
}

export interface AgentRunWorkerOptions {
  workerId: string;
  leaseDurationMs?: number;
  maxAttempts?: number;
  now?: () => Date;
}

export interface AgentRunWorkerResult {
  woken: number;
  claimed: boolean;
  processed: boolean;
  outcome: 'idle' | 'processed' | 'retry_scheduled' | 'terminal_failed' | 'cancel_deferred' | 'stale' | 'stopped';
}

/** One durable polling iteration. Runtime scheduling and process signals stay in the parent factory. */
export class AgentRunWorkerService {
  private readonly leaseDurationMs: number;
  private readonly maxAttempts: number;
  private readonly now: () => Date;
  private stopped = false;
  private inFlight: Promise<AgentRunWorkerResult> | null = null;

  public constructor(
    private readonly repository: Pick<AgentRepositoryPort,
      'settleUnauthorizedWaitingRuns' | 'wakeCompletedJobRuns' | 'claimNextRun' | 'renewRunLease' | 'settleWorkerFailure' | 'deferCancellationRecovery'>,
    private readonly processor: Pick<AgentRunProcessor, 'process'>,
    private readonly notifications: AgentRunNotificationPort,
    private readonly options: AgentRunWorkerOptions,
    private readonly creativeDispatcher?: AgentCreativeJobRedispatchPort,
    private readonly pricingRecovery?: AgentPricingRecoveryPort,
  ) {
    if (options.workerId.trim().length === 0 || options.workerId.length > 200) throw new Error('Invalid agent worker ID');
    this.leaseDurationMs = options.leaseDurationMs ?? AGENT_RUN_LEASE_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.now = options.now ?? (() => new Date());
    if (!Number.isInteger(this.leaseDurationMs) || this.leaseDurationMs < 10_000
      || !Number.isInteger(this.maxAttempts) || this.maxAttempts < 1 || this.maxAttempts > 20) {
      throw new Error('Invalid agent worker options');
    }
  }

  public runOnce(): Promise<AgentRunWorkerResult> {
    if (this.stopped) return Promise.resolve(result(0, false, false, 'stopped'));
    if (this.inFlight !== null) return this.inFlight;
    const work = this.executeOnce();
    this.inFlight = work;
    void work.finally(() => { if (this.inFlight === work) this.inFlight = null; }).catch(() => undefined);
    return work;
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    await (this.inFlight ?? Promise.resolve());
  }

  private async executeOnce(): Promise<AgentRunWorkerResult> {
    if (this.stopped) return result(0, false, false, 'stopped');
    await this.repository.settleUnauthorizedWaitingRuns(100);
    const pricingWoken = await this.pricingRecovery?.recoverWaiting(100) ?? 0;
    await this.creativeDispatcher?.recoverMissing(100).catch(() => 0);
    await this.notifications.recoverMissing(100).catch(() => 0);
    const woken = pricingWoken + await this.repository.wakeCompletedJobRuns(100);
    if (this.stopped) return result(woken, false, false, 'stopped');
    const claim = await this.repository.claimNextRun({ workerId: this.options.workerId, leaseDurationMs: this.leaseDurationMs });
    if (claim === null) return result(woken, false, false, 'idle');
    const heartbeat = this.startHeartbeat(claim);
    try {
      await this.processor.process(claim);
      await heartbeat.stop();
      await this.notifications.captureRun(claim.run.id).catch(() => null);
      return result(woken, true, true, 'processed');
    } catch (error) {
      await heartbeat.stop();
      if (error instanceof AgentCancellationSettlementPendingError) {
        const deferred = await this.repository.deferCancellationRecovery({ runId: claim.run.id,
          leaseToken: claim.leaseToken, errorCode: 'CANCELLATION_SETTLEMENT_PENDING',
          nextAttemptAt: new Date(this.now().getTime() + BASE_RETRY_MS) });
        return result(woken, true, false, deferred ? 'cancel_deferred' : 'stale');
      }
      const structuredFailure = structuredResponseFailure(error);
      if (structuredFailure !== null) console.warn('agent_structured_response_failure', {
        runId: claim.run.id, reason: structuredFailure.reason, retryable: structuredFailure.retryable,
      });
      const settled = await this.repository.settleWorkerFailure({ runId: claim.run.id, leaseToken: claim.leaseToken,
        errorCode: workerErrorCode(error), retryable: retryable(error), maxAttempts: this.maxAttempts,
        nextAttemptAt: new Date(this.now().getTime() + retryDelayMs(claim)) });
      if (settled.outcome === 'terminal_failed') await this.notifications.captureRun(claim.run.id);
      return result(woken, true, false, settled.outcome);
    }
  }

  private startHeartbeat(claim: AgentRunClaim): { stop(): Promise<boolean> } {
    let current: Promise<boolean> | null = null;
    let active = true;
    let currentResult = true;
    const renew = (): void => {
      if (!active || current !== null || !currentResult) return;
      const pending = this.repository.renewRunLease({ runId: claim.run.id, leaseToken: claim.leaseToken,
        leaseDurationMs: this.leaseDurationMs });
      current = pending;
      void pending.then((renewed) => { currentResult = renewed; }).catch(() => { currentResult = false; })
        .finally(() => { if (current === pending) current = null; });
    };
    const timer = setInterval(renew, Math.max(5_000, Math.floor(this.leaseDurationMs / 3)));
    timer.unref();
    return { stop: async (): Promise<boolean> => {
      active = false;
      clearInterval(timer);
      if (current !== null) await current.catch(() => false);
      return currentResult;
    } };
  }
}

function retryable(error: unknown): boolean {
  const structuredFailure = structuredResponseFailure(error);
  if (structuredFailure !== null) return structuredFailure.retryable;
  if (!(error instanceof AppError)) return true;
  return error instanceof ConflictError || error.code === 'RATE_LIMITED';
}

const STRUCTURED_RESPONSE_FAILURE_REASONS = new Set([
  'incomplete_max_output_tokens', 'incomplete_other', 'refusal', 'unsuccessful_status',
  'no_output', 'invalid_json', 'invalid_payload',
]);

function structuredResponseFailure(error: unknown): { reason: string; retryable: boolean } | null {
  if (!(error instanceof AppError) || error.code !== 'CONFIGURATION_ERROR'
    || !('reason' in error) || typeof error.reason !== 'string' || !STRUCTURED_RESPONSE_FAILURE_REASONS.has(error.reason)
    || !('retryable' in error) || typeof error.retryable !== 'boolean') return null;
  return { reason: error.reason, retryable: error.retryable };
}

function workerErrorCode(error: unknown): string {
  if (error instanceof AppError && /^[A-Z0-9_]{1,100}$/u.test(error.code)) return error.code;
  return 'AGENT_PROCESSING_FAILED';
}

function retryDelayMs(claim: AgentRunClaim): number {
  return Math.min(MAX_RETRY_MS, BASE_RETRY_MS * (claim.reclaimed ? 2 : 1));
}

function result(
  woken: number, claimed: boolean, processed: boolean, outcome: AgentRunWorkerResult['outcome'],
): AgentRunWorkerResult { return { woken, claimed, processed, outcome }; }
