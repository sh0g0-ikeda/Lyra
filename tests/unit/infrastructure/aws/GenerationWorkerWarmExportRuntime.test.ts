import { beforeEach, describe, expect, it, vi } from 'vitest';

const test = vi.hoisted(() => ({
  config: {
    GENERATION_WORKER_WARM_ENABLED: true,
    AWS_REGION: 'ap-northeast-1',
    GENERATION_WORKER_SCALABLE_RESOURCE_ID: 'service/test/worker',
    SQS_QUEUE_URL_GENERATION: 'https://sqs.example.test/generation',
    SQS_QUEUE_URL_EXPORT: undefined as string | undefined,
    EPISODE_EXPORT_ENABLED: false,
  },
  repository: vi.fn(function () {}),
}));
vi.mock('../../../../src/lib/env.js', () => ({ env: test.config }));
vi.mock('../../../../src/lib/db.js', () => ({ db: {} }));
vi.mock('../../../../src/repositories/GenerationWorkerWarmRepository.js', () => ({ PostgresGenerationWorkerWarmRepository: test.repository }));

beforeEach(() => {
  vi.resetModules(); test.repository.mockClear();
  test.config.EPISODE_EXPORT_ENABLED = false;
  test.config.SQS_QUEUE_URL_EXPORT = undefined;
});

describe('shared export warm runtime', () => {
  it.each([
    { enabled: false, queue: undefined, include: false },
    { enabled: true, queue: undefined, include: true },
    { enabled: true, queue: 'https://sqs.example.test/generation', include: true },
    { enabled: true, queue: 'https://sqs.example.test/exports', include: false },
  ])('export enabled=$enabled / queue=$queue の場合は共有稼働判定include=$includeになる', async ({ enabled, queue, include }) => {
    test.config.EPISODE_EXPORT_ENABLED = enabled;
    test.config.SQS_QUEUE_URL_EXPORT = queue;
    const { resolveGenerationWorkerWarmService } = await import('../../../../src/infrastructure/aws/GenerationWorkerWarmRuntime.js');
    resolveGenerationWorkerWarmService();
    expect(test.repository).toHaveBeenCalledWith({}, { includeEpisodeExports: include });
  });
});
