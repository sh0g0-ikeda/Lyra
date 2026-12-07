import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const test = {
  config: {
    GENERATION_WORKER_WARM_ENABLED: true,
    AWS_REGION: 'ap-northeast-1',
    GENERATION_WORKER_SCALABLE_RESOURCE_ID: 'service/test/worker',
    SQS_QUEUE_URL_GENERATION: 'https://sqs.example.test/generation',
    SQS_QUEUE_URL_EXPORT: undefined as string | undefined,
    EPISODE_EXPORT_ENABLED: false,
  },
  repository: vi.fn(function () {}),
};
vi.mock('../../../../src/lib/env.js', () => ({ env: test.config }));
vi.mock('../../../../src/lib/db.js', () => ({ db: {} }));
vi.mock('../../../../src/repositories/GenerationWorkerWarmRepository.js', () => ({ PostgresGenerationWorkerWarmRepository: test.repository }));

beforeEach(() => {
  if (typeof vi.resetModules === 'function') vi.resetModules();
  test.repository.mockClear();
  test.config.EPISODE_EXPORT_ENABLED = false;
  test.config.SQS_QUEUE_URL_EXPORT = undefined;
});

describe('shared export warm runtime', () => {
  it.each([
    { key: 'disabled', enabled: false, queue: undefined, include: false },
    { key: 'shared-default', enabled: true, queue: undefined, include: true },
    { key: 'shared-explicit', enabled: true, queue: 'https://sqs.example.test/generation', include: true },
    { key: 'dedicated', enabled: true, queue: 'https://sqs.example.test/exports', include: false },
  ])('export enabled=$enabled / queue=$queue の場合は共有稼働判定include=$includeになる', async ({ key, enabled, queue, include }) => {
    test.config.EPISODE_EXPORT_ENABLED = enabled;
    test.config.SQS_QUEUE_URL_EXPORT = queue;
    // Bun has no resetModules; each case must get its own cached runtime singleton.
    const { resolveGenerationWorkerWarmService } = await import(/* @vite-ignore */ ['../../../../src/infrastructure/aws/GenerationWorkerWarmRuntime.js', '?export-warm-', key].join(''));
    resolveGenerationWorkerWarmService();
    expect(test.repository).toHaveBeenCalledWith({}, { includeEpisodeExports: include });
  });
});

afterAll(async () => {
  if (!('Bun' in globalThis)) return;
  const bunTest = await import(/* @vite-ignore */ ['bun', 'test'].join(':')) as { mock: { restore(): void } };
  bunTest.mock.restore();
});
