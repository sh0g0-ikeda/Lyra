import type { GenerationJob } from '../../domain/types/job.js';
import { ConflictError } from '../../domain/errors/index.js';

export type OrihimeCreativeJobRunStatus =
  | 'queued'
  | 'running'
  | 'waiting_user'
  | 'waiting_job'
  | 'cancel_requested'
  | 'completed'
  | 'partially_completed'
  | 'failed'
  | 'cancelled';

export interface OrihimeCreativeJobContext {
  jobId: string;
  actorUserId: string;
  organizationId: string | null;
  runId: string;
  runStatus: OrihimeCreativeJobRunStatus;
  waitReason: string | null;
  budgetWaiting: boolean;
  outputIncomplete?: boolean;
  pricingWaiting?: boolean;
  budgetHeld?: boolean;
}

export type OrihimeCreativeJobBudgetPauseReason =
  | 'insufficient'
  | 'pricing_unavailable'
  | 'budget_limit'
  | 'output_incomplete'
  | 'held';

export interface OrihimeCreativeJobRepositoryPort {
  findContext(job: GenerationJob): Promise<OrihimeCreativeJobContext | null>;
  defer(job: GenerationJob, context: OrihimeCreativeJobContext): Promise<boolean>;
  pauseForBudget(
    job: GenerationJob,
    context: OrihimeCreativeJobContext,
    reason: OrihimeCreativeJobBudgetPauseReason,
  ): Promise<boolean>;
}

export interface OrihimeCreativeJobRuntimePort {
  run<T>(context: OrihimeCreativeJobContext, operation: () => Promise<T>): Promise<T>;
}

export type OrihimeCreativeJobExecutionResult<T> =
  | { status: 'completed'; value: T }
  | { status: 'deferred' };

/** Restores metering only for a trusted Orihime-linked child job. Ordinary
 * editor jobs deliberately execute outside the Orihime AsyncLocalStorage. */
export class OrihimeCreativeJobExecution {
  public constructor(
    private readonly repository: OrihimeCreativeJobRepositoryPort,
    private readonly runtime: OrihimeCreativeJobRuntimePort,
  ) {}

  public async run<T>(
    job: GenerationJob,
    operation: () => Promise<T>,
  ): Promise<OrihimeCreativeJobExecutionResult<T>> {
    const context = await this.repository.findContext(job);
    if (context === null) return { status: 'completed', value: await operation() };

    if (context.runStatus === 'queued'
      || (context.runStatus === 'waiting_user'
        && ((context.waitReason === 'additional_credit' && context.budgetWaiting)
          || (context.waitReason === 'additional_credit' && context.pricingWaiting === true)
          || (['clarification','additional_credit'].includes(context.waitReason ?? '') && context.budgetHeld === true)
          || (context.waitReason === 'clarification' && context.outputIncomplete === true)))) {
      if (!await this.repository.defer(job, context)) {
        throw new ConflictError('Orihime creative job deferral is stale');
      }
      return { status: 'deferred' };
    }
    if (context.runStatus !== 'running' && context.runStatus !== 'waiting_job') {
      throw new ConflictError('Orihime parent run is not accepting creative execution');
    }

    try {
      return { status: 'completed', value: await this.runtime.run(context, operation) };
    } catch (error) {
      const reason = budgetPauseReason(error);
      if (reason === null) throw error;
      if (!await this.repository.pauseForBudget(job, context, reason)) {
        throw new ConflictError('Orihime creative budget pause is stale');
      }
      return { status: 'deferred' };
    }
  }
}

export function isOrihimeCreativeBudgetPauseError(error: unknown): boolean {
  return budgetPauseReason(error) !== null;
}

function budgetPauseReason(error: unknown): OrihimeCreativeJobBudgetPauseReason | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  switch (error.code) {
    case 'ORIHIME_BUDGET_INSUFFICIENT':
      if ('outputIncomplete' in error && error.outputIncomplete === true) return 'output_incomplete';
      return 'budgetLimit' in error && error.budgetLimit === true ? 'budget_limit' : 'insufficient';
    case 'ORIHIME_PRICING_UNAVAILABLE': return 'pricing_unavailable';
    case 'ORIHIME_BUDGET_HELD': return 'held';
    default: return null;
  }
}
