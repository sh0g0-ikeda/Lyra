import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  constructed: [] as Array<readonly unknown[]>,
  warm: { requestWarm: vi.fn(async (): Promise<void> => undefined) },
}));

vi.mock('../../../src/infrastructure/aws/SqsEpisodeExportQueue.js', () => ({
  createEpisodeExportQueueClient: vi.fn(() => ({})),
  SqsEpisodeExportQueue: class {
    public constructor(...args: readonly unknown[]) {
      state.constructed.push(args);
    }
  },
}));

vi.mock('../../../src/infrastructure/aws/GenerationWorkerWarmRuntime.js', () => ({
  resolveGenerationWorkerWarmService: vi.fn(() => state.warm),
}));

import { createEpisodeExportMaintenanceRuntime } from '../../../src/lib/episodeExportMaintenanceRuntime.js';

const database = { query: vi.fn(), transaction: vi.fn() };
const generationQueueUrl = 'https://sqs.ap-northeast-1.amazonaws.com/123/lyra-generation';

describe('episode export maintenance runtime', () => {
  beforeEach(() => { state.constructed.length = 0; });
  it('共有生成キューの復旧ディスパッチだけにウォームアップポートを渡す', () => {
    createEpisodeExportMaintenanceRuntime({
      EPISODE_EXPORT_ENABLED: true,
      SQS_QUEUE_URL_GENERATION: generationQueueUrl,
      S3_BUCKET_IMAGES: 'test-images',
    }, database);

    expect(state.constructed[0]?.[3]).toBe(state.warm);
  });

  it('専用エクスポートキューの復旧ディスパッチにはウォームアップポートを渡さない', () => {
    createEpisodeExportMaintenanceRuntime({
      EPISODE_EXPORT_ENABLED: true,
      SQS_QUEUE_URL_GENERATION: generationQueueUrl,
      SQS_QUEUE_URL_EXPORT: 'https://sqs.ap-northeast-1.amazonaws.com/123/lyra-export',
      S3_BUCKET_IMAGES: 'test-images',
    }, database);

    expect(state.constructed[0]?.[3]).toBeNull();
  });
});
