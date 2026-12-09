import { describe, expect, it } from 'vitest';
import { OrihimeCreativeJobRuntime } from '../../../../src/infrastructure/agent/OrihimeCreativeJobRuntime.js';
import { currentOpenAIMetering } from '../../../../src/infrastructure/openai/OpenAIMetering.js';

describe('OrihimeCreativeJobRuntime', () => {
  it('子job専用meterをoperation内だけに復元する', async () => {
    const unavailable = async (): Promise<never> => { throw new Error('not used'); };
    const runtime = new OrihimeCreativeJobRuntime({
      reserve: unavailable,
      settle: unavailable,
      hold: unavailable,
      release: unavailable,
    }, {
      fxMicroJpyPerUsd: 150_000_000n,
      surchargeBasisPoints: 0,
      verifiedAt: new Date('2026-12-10T00:00:00.000Z'),
      validUntil: new Date('2026-12-11T00:00:00.000Z'),
      version: 'test',
    }, {
      find: unavailable,
      save: unavailable,
    });

    expect(currentOpenAIMetering()).toBeUndefined();
    const observed = await runtime.run({
      jobId: '11111111-1111-4111-8111-111111111111',
      actorUserId: '22222222-2222-4222-8222-222222222222',
      organizationId: null,
      runId: '33333333-3333-4333-8333-333333333333',
      runStatus: 'waiting_job',
      waitReason: null,
      budgetWaiting: false,
    }, async () => currentOpenAIMetering());
    expect(observed).toBeDefined();
    expect(currentOpenAIMetering()).toBeUndefined();
  });
});
