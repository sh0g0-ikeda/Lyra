import { canonicalHash } from '../../domain/agent/AgentPolicy.js';
import type { AgentRepositoryPort } from './AgentRepository.js';
import type { AgentPricingRecoveryPort } from './AgentRunWorkerService.js';
import { ORIHIME_DEFAULT_MARGIN_BASIS_POINTS } from '../../domain/agent/OrihimeBudget.js';

interface PricingSnapshot {
  budget: { pricingVersion: string; verifiedAt: Date; validUntil: Date;
    verifiedRevenueFloorMicroJpyPerCredit: bigint; marginBasisPoints: number };
  provider: { version: string; verifiedAt: Date; validUntil: Date;
    fxMicroJpyPerUsd: bigint; surchargeBasisPoints: number };
}

/** Recovery uses the exact snapshot installed in the worker's meters. It only
 * queues durable work; the meter checks freshness again before every new call. */
export class OrihimePricingRecoveryService implements AgentPricingRecoveryPort {
  public constructor(
    private readonly repository: Pick<AgentRepositoryPort, 'resumeOrihimePricingWaits'>,
    private readonly snapshot: PricingSnapshot,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async recoverWaiting(limit: number): Promise<number> {
    const { budget, provider } = this.snapshot;
    const now = this.now().getTime();
    if (!fresh(now, budget) || !fresh(now, provider)
      || budget.pricingVersion.trim().length === 0 || provider.version.trim().length === 0
      || budget.verifiedRevenueFloorMicroJpyPerCredit <= 0n
      || !Number.isSafeInteger(budget.marginBasisPoints)
      || budget.marginBasisPoints < ORIHIME_DEFAULT_MARGIN_BASIS_POINTS || budget.marginBasisPoints >= 10000
      || provider.fxMicroJpyPerUsd <= 0n || !Number.isSafeInteger(provider.surchargeBasisPoints)
      || provider.surchargeBasisPoints < 0) return 0;
    const pricingVersion = canonicalHash({
      budget: { ...budget, verifiedRevenueFloorMicroJpyPerCredit: budget.verifiedRevenueFloorMicroJpyPerCredit.toString(),
        verifiedAt: budget.verifiedAt.toISOString(), validUntil: budget.validUntil.toISOString() },
      provider: { ...provider, fxMicroJpyPerUsd: provider.fxMicroJpyPerUsd.toString(),
        verifiedAt: provider.verifiedAt.toISOString(), validUntil: provider.validUntil.toISOString() },
    });
    return this.repository.resumeOrihimePricingWaits({ limit, pricingVersion });
  }
}

function fresh(now: number, window: { verifiedAt: Date; validUntil: Date }): boolean {
  return Number.isFinite(now) && Number.isFinite(window.verifiedAt.getTime()) && Number.isFinite(window.validUntil.getTime())
    && now >= window.verifiedAt.getTime() && now <= window.validUntil.getTime();
}
