import { describe, expect, it } from 'vitest';
import {
  GenerationJobPreclaimRetryError,
  claimGenerationJobWithRetry,
} from '../../../../src/domain/generation/GenerationJobClaimRetry.js';

describe('claimGenerationJobWithRetry', () => {
  it('serialization failure before claim is a typed safe retry', async () => {
    await expect(claimGenerationJobWithRetry(async () => {
      throw Object.assign(new Error('private database detail'), { code: '40001' });
    })).rejects.toMatchObject({ phase: 'preclaim', safeCode: 'db_serialization' });
  });

  it('unknown failure remains original and is not marked preclaim retry', async () => {
    const error = new Error('private permanent detail');
    await expect(claimGenerationJobWithRetry(async () => { throw error; })).rejects.toBe(error);
    expect(error).not.toBeInstanceOf(GenerationJobPreclaimRetryError);
  });

  it('connection-disconnect outcome remains unshortened because a claim may have committed', async () => {
    const error = Object.assign(new Error('connection dropped'), { code: 'ECONNRESET' });
    await expect(claimGenerationJobWithRetry(async () => { throw error; })).rejects.toBe(error);
  });
});
