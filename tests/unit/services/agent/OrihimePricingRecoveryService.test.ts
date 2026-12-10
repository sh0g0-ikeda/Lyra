import { describe, expect, it, vi } from 'vitest';
import { OrihimePricingRecoveryService } from '../../../../src/services/agent/OrihimePricingRecoveryService.js';

const now = new Date('2026-12-10T00:00:00Z');
const snapshot = {
  budget: { pricingVersion: 'v2', verifiedAt: new Date('2026-12-09'), validUntil: new Date('2026-12-11'),
    verifiedRevenueFloorMicroJpyPerCredit: 10000000n, marginBasisPoints: 1500 },
  provider: { version: 'v2', verifiedAt: new Date('2026-12-09'), validUntil: new Date('2026-12-11'),
    fxMicroJpyPerUsd: 180000000n, surchargeBasisPoints: 2100 },
};
describe('OrihimePricingRecoveryService', () => {
  it('現在有効なbudget/provider snapshotでだけbounded回復を行う', async () => {
    const repository = { resumeOrihimePricingWaits: vi.fn(async () => 2) };
    const service = new OrihimePricingRecoveryService(repository, snapshot, () => now);
    await expect(service.recoverWaiting(10)).resolves.toBe(2);
    expect(repository.resumeOrihimePricingWaits).toHaveBeenCalledWith({ limit: 10, pricingVersion: expect.stringMatching(/^[a-f0-9]{64}$/u) });
  });
  it.each(['expired_provider','expired_budget','future','invalid_fx','invalid_surcharge','invalid_version','invalid_clock'] as const)
    ('%sではDBを更新せず料金待ちを維持する', async (reason) => {
      const configured = structuredClone(snapshot);
      if(reason==='expired_provider')configured.provider.validUntil=new Date('2026-12-09');
      if(reason==='expired_budget')configured.budget.validUntil=new Date('2026-12-09');
      if(reason==='future')configured.provider.verifiedAt=new Date('2026-12-11');
      if(reason==='invalid_fx')configured.provider.fxMicroJpyPerUsd=0n;
      if(reason==='invalid_surcharge')configured.provider.surchargeBasisPoints=-1;
      if(reason==='invalid_version')configured.provider.version='';
      const repository = { resumeOrihimePricingWaits: vi.fn(async () => 2) };
      await expect(new OrihimePricingRecoveryService(repository,configured,()=>reason==='invalid_clock'?new Date('invalid'):now).recoverWaiting(10)).resolves.toBe(0);
      expect(repository.resumeOrihimePricingWaits).not.toHaveBeenCalled();
    });
  it('snapshot更新は新しい回復identityとなり期限切れ後は再開しない',async()=>{
    const repository={resumeOrihimePricingWaits:vi.fn(async()=>1)};let clock=now;
    const service=new OrihimePricingRecoveryService(repository,snapshot,()=>clock);
    await service.recoverWaiting(10);const first=repository.resumeOrihimePricingWaits.mock.calls[0];
    await new OrihimePricingRecoveryService(repository,{...snapshot,provider:{...snapshot.provider,version:'v3'}},()=>now).recoverWaiting(10);
    expect(repository.resumeOrihimePricingWaits.mock.calls[1]).not.toEqual(first);
    clock=new Date('2026-12-12');await expect(service.recoverWaiting(10)).resolves.toBe(0);
    expect(repository.resumeOrihimePricingWaits).toHaveBeenCalledTimes(2);
  });
});
