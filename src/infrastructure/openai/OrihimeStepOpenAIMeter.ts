import { AsyncLocalStorage } from 'node:async_hooks';
import { withOpenAIMetering } from './OpenAIMetering.js';
import { canonicalHash } from '../../domain/agent/AgentPolicy.js';
import { OrihimeBudgetHeldError } from '../../domain/agent/OrihimeBudget.js';
import type { OrihimeStepProviderResultKey, OrihimeStepProviderResultStore, OrihimeStepProviderScope } from '../../repositories/OrihimeStepProviderResultRepository.js';
import type { OrihimeBudgetService } from '../../services/agent/OrihimeBudgetService.js';
import type { OpenAIMeteredResponse, OpenAIMeteringPort, OpenAIMeteringReservation } from './OpenAIMetering.js';
import { OrihimeOpenAIMeter, type OrihimeProviderPricing } from './OrihimeOpenAIMeter.js';

interface ReplayCall { key: OrihimeStepProviderResultKey; attemptOffset: number }

/** Each claim begins a new occurrence counter; identical successful model calls
 * replay after a budget pause while intentional repeated calls remain distinct. */
export class OrihimeStepOpenAIMeter implements OpenAIMeteringPort {
  private readonly counts = new Map<string, number>();
  private readonly calls = new Map<string, ReplayCall>();
  private readonly reservations = new Map<string, OrihimeStepProviderResultKey>();
  private readonly meter: OrihimeOpenAIMeter;

  public constructor(
    private readonly budget: Pick<OrihimeBudgetService, 'reserve' | 'settle' | 'hold' | 'release'>,
    private readonly scope: OrihimeStepProviderScope,
    pricing: OrihimeProviderPricing,
    private readonly store: OrihimeStepProviderResultStore,
    now: () => Date = () => new Date(),
  ) {
    this.meter = new OrihimeOpenAIMeter(budget, scope, scope.runId, pricing, now, {
      executionStepId: scope.stepId, executionLeaseToken: scope.leaseToken,
      beforeSettle: async (reservation, response, settlement) => {
        const key = this.reservations.get(reservation.id);
        if (key === undefined) throw new OrihimeBudgetHeldError();
        await store.save(scope, { ...key, reservationId: reservation.id, response, settlement });
      },
    });
  }

  public async replay(input: { callId: string; request: Readonly<Record<string, unknown>> }): Promise<OpenAIMeteredResponse | null> {
    const requestHash = canonicalHash(input.request);
    const occurrence = (this.counts.get(requestHash) ?? 0) + 1;
    this.counts.set(requestHash, occurrence);
    const key = { requestHash, occurrence, callId: `step:${this.scope.stepId}:${requestHash}:${occurrence}` };
    const prior = await this.store.find(this.scope, key);
    if (prior.result !== null) {
      try { await this.budget.settle(this.scope, prior.result.reservationId, prior.result.settlement); }
      catch { throw new OrihimeBudgetHeldError('Orihime saved response is awaiting cost reconciliation'); }
      return prior.result.response;
    }
    if (prior.uncertain) throw new OrihimeBudgetHeldError('Orihime prior provider attempt has an unknown outcome');
    this.calls.set(input.callId, { key, attemptOffset: prior.maximumAttempt });
    return null;
  }

  public async reserve(input: Parameters<OpenAIMeteringPort['reserve']>[0]): Promise<OpenAIMeteringReservation> {
    const call = this.calls.get(input.callId);
    if (call === undefined) throw new OrihimeBudgetHeldError('Orihime provider replay was not checked');
    const reservation = await this.meter.reserve({ ...input, callId: call.key.callId, attempt: input.attempt + call.attemptOffset });
    this.reservations.set(reservation.id, call.key);
    return reservation;
  }

  public async settle(reservation: OpenAIMeteringReservation, input: Parameters<OpenAIMeteringPort['settle']>[1]): Promise<void> {
    try { await this.meter.settle(reservation, input); }
    catch { throw new OrihimeBudgetHeldError('Orihime provider response is awaiting durable cost reconciliation'); }
  }
  public release(reservation: OpenAIMeteringReservation, input: Parameters<OpenAIMeteringPort['release']>[1]): Promise<void> {
    return this.meter.release(reservation, input);
  }
  public async hold(reservation: OpenAIMeteringReservation, input: Parameters<OpenAIMeteringPort['hold']>[1]): Promise<void> {
    await this.meter.hold(reservation, input);
    if (input.reason === 'transport' || input.reason === 'http') {
      throw new OrihimeBudgetHeldError('Orihime provider outcome is unknown; a fresh attempt is blocked');
    }
  }
}

interface StepReplayExecution {
  meter(stepId: string, leaseToken: string): OpenAIMeteringPort;
  canResume(stepId: string, leaseToken: string): Promise<boolean>;
}
const stepReplay = new AsyncLocalStorage<StepReplayExecution>();

export function withOrihimeStepReplayExecution<T>(execution: StepReplayExecution, operation: () => T): T {
  return stepReplay.run(execution, operation);
}

export function withOrihimeStepProviderReplay<T>(stepId: string, leaseToken: string, operation: () => Promise<T>): Promise<T> {
  const execution = stepReplay.getStore();
  return execution === undefined ? operation() : withOpenAIMetering(execution.meter(stepId, leaseToken), operation);
}

export function canResumeOrihimeStepPreparation(stepId: string, leaseToken: string): Promise<boolean> {
  return stepReplay.getStore()?.canResume(stepId, leaseToken) ?? Promise.resolve(false);
}
