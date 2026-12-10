import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  OrihimeBudgetRepositoryPort,
  OrihimeBudgetSnapshot,
  OrihimeReservation,
} from '../../../../src/repositories/OrihimeBudgetRepository.js';
import { OrihimeBudgetService } from '../../../../src/services/agent/OrihimeBudgetService.js';

const userId = randomUUID();
const scope = { actorUserId: userId, organizationId: null } as const;
const now = new Date('2026-12-10T00:00:00.000Z');

describe('OrihimeBudgetService', () => {
  it('15%未満のmargin configを拒否する', () => {
    expect(() => new OrihimeBudgetService(fakeRepository(), {
      verifiedRevenueFloorMicroJpyPerCredit: 10_000_000n,
      marginBasisPoints: 1_499,
      initialPromoCredits: 50,
      verifiedAt: now,
      validUntil: new Date('2026-12-11T00:00:00.000Z'),
      pricingVersion: 'test-v1',
    }, () => now)).toThrow('margin basis points');
  });

  it('未来日付のpricing verificationはrepositoryへpaid mint不可として渡す', async () => {
    const repository = fakeRepository();
    const service = new OrihimeBudgetService(repository, {
      verifiedRevenueFloorMicroJpyPerCredit: 10_000_000n,
      marginBasisPoints: 1_500,
      initialPromoCredits: 50,
      verifiedAt: new Date('2026-12-10T00:00:00.001Z'),
      validUntil: new Date('2026-12-11T00:00:00.000Z'),
      pricingVersion: 'test-v1',
    }, () => now);
    await service.charge(scope, { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    expect(repository.fund).toHaveBeenCalledWith(scope, expect.anything(), expect.objectContaining({ paidMintAllowed: false }));
  });

  it('verified floor期限切れはrepositoryへ新規mint不可として渡す', async () => {
    const repository = fakeRepository();
    const service = new OrihimeBudgetService(repository, {
      verifiedRevenueFloorMicroJpyPerCredit: 10_000_000n,
      marginBasisPoints: 1_500,
      initialPromoCredits: 50,
      verifiedAt: new Date('2026-12-01T00:00:00.000Z'),
      validUntil: new Date('2026-12-09T23:59:59.999Z'),
      pricingVersion: 'test-v1',
    }, () => now);

    await service.charge(scope, { credits: 1, idempotencyKey: randomUUID(), reason: 'manual' });
    expect(repository.fund).toHaveBeenCalledWith(scope, expect.anything(), expect.objectContaining({ paidMintAllowed: false }));
  });

  it('initial 50%をbilling scopeごとに一度だけensureへ渡す', async () => {
    const repository = fakeRepository();
    const service = serviceFor(repository);
    await service.ensure(scope);
    expect(repository.ensure).toHaveBeenCalledWith(scope, expect.objectContaining({
      policyVersion: 2,
      fullBalanceCredits: 100,
      initialPromoCostCapMicroJpy: 425_000_000n,
      autoChargeDefault: true,
    }));
  });

  it('legacy policyは10credit fullと初期50%を維持する', async () => {
    const repository = fakeRepository();
    const service = serviceFor(repository);
    await service.ensure(scope, 1);
    expect(repository.ensure).toHaveBeenCalledWith(scope, expect.objectContaining({
      policyVersion: 1,
      fullBalanceCredits: 10,
      marginBasisPoints: 1_500,
      initialPromoCredits: 5,
      initialPromoCostCapMicroJpy: 42_500_000n,
    }));
  });

  it('manual charge上限はpolicy versionごとに10または100creditに固定する', async () => {
    const repository = fakeRepository();
    const service = serviceFor(repository);
    await expect(service.charge(scope, { credits: 0, idempotencyKey: randomUUID(), reason: 'manual' }))
      .rejects.toThrow('between 1 and 10');
    await expect(service.charge(scope, { credits: 101, idempotencyKey: randomUUID(), reason: 'manual' }))
      .rejects.toThrow('between 1 and 100');
    await expect(service.charge(scope, { credits: 11, idempotencyKey: randomUUID(), reason: 'manual' }, 1))
      .rejects.toThrow('between 1 and 10');
  });

  it('reservation上限がfull balanceを超える場合はcreditを引く前に拒否する', async () => {
    const repository = fakeRepository();
    const service = serviceFor(repository);
    await expect(service.reserve(scope, {
      runId: randomUUID(), callId: randomUUID(), attempt: 1,
      maximumCostMicroJpy: 850_000_001n, model: 'gpt-6.1-terra',
      rateMetadata: { pricing_version: 'test-v1' },
    })).rejects.toThrow('maximum exceeds full balance');
    expect(repository.reserve).not.toHaveBeenCalled();
  });

  it('actualがreservationを超えたsettlementはrepositoryでheldにして例外にする', async () => {
    const repository = fakeRepository();
    repository.settle.mockResolvedValue({ kind: 'held_overrun', reservation: reservation('held') });
    const service = serviceFor(repository);
    await expect(service.settle(scope, randomUUID(), {
      actualCostMicroJpy: 8n, usage: { input_tokens: 1 }, requestId: 'req-1',
    })).rejects.toThrow('exceeded its reservation');
  });
});

function serviceFor(repository: ReturnType<typeof fakeRepository>): OrihimeBudgetService {
  return new OrihimeBudgetService(repository, {
    verifiedRevenueFloorMicroJpyPerCredit: 10_000_000n,
    marginBasisPoints: 1_500,
    initialPromoCredits: 50,
    verifiedAt: new Date('2026-12-10T00:00:00.000Z'),
    validUntil: new Date('2026-12-11T00:00:00.000Z'),
    pricingVersion: 'test-v1',
  }, () => now);
}

function snapshot(): OrihimeBudgetSnapshot {
  return {
    accountId: randomUUID(), actorUserId: userId, organizationId: null,
    autoCharge: true, availableMicroJpy: 35_000_000n, reservedMicroJpy: 0n,
    paidAvailableMicroJpy: 0n, promotionalAvailableMicroJpy: 35_000_000n,
    heldMicroJpy: 0n, availableCreditMicrounits: 5_000_000n, version: 1,
  };
}

function reservation(status: OrihimeReservation['status']): OrihimeReservation {
  return {
    id: randomUUID(), accountId: randomUUID(), runId: randomUUID(), callId: randomUUID(), attempt: 1,
    status, maximumCostMicroJpy: 7n, actualCostMicroJpy: 8n, model: 'gpt-6.1-terra',
    requestId: 'req-1', holdReason: status === 'held' ? 'settlement' : null,
  };
}

function fakeRepository() {
  return {
    ensure: vi.fn(async () => snapshot()),
    read: vi.fn(async () => snapshot()),
    updateAutoCharge: vi.fn(async () => snapshot()),
    fund: vi.fn(async () => snapshot()),
    reserve: vi.fn(async () => reservation('reserved')),
    settle: vi.fn<OrihimeBudgetRepositoryPort['settle']>(async () => ({
      kind: 'settled' as const,
      reservation: reservation('settled'),
    })),
    hold: vi.fn(async () => reservation('held')),
    release: vi.fn(async () => reservation('released')),
  } satisfies OrihimeBudgetRepositoryPort;
}
