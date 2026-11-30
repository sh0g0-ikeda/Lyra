import { describe, expect, it, vi } from 'vitest';
import { createEpisodeExportMaintenanceRuntime } from '../../../src/lib/episodeExportMaintenanceRuntime.js';

const database = { query: vi.fn(), transaction: vi.fn() };
const generationQueueUrl = 'https://sqs.ap-northeast-1.amazonaws.com/123/lyra-generation';

describe('episode export maintenance runtime', () => {
  it('共有生成キューの復旧ディスパッチだけで起動制御を解決する', () => {
    const resolveWarm = vi.fn(() => ({ requestWarm: async (): Promise<void> => undefined }));
    const runtime = createEpisodeExportMaintenanceRuntime({
      EPISODE_EXPORT_ENABLED: true,
      SQS_QUEUE_URL_GENERATION: generationQueueUrl,
      S3_BUCKET_IMAGES: 'test-images',
    }, database, resolveWarm);
    expect(runtime).not.toBeNull();
    expect(resolveWarm).toHaveBeenCalledTimes(1);
  });

  it('専用エクスポートキューでは共有ワーカーの起動制御を解決しない', () => {
    const resolveWarm = vi.fn(() => { throw new Error('Dedicated exports must not resolve shared worker control'); });
    const runtime = createEpisodeExportMaintenanceRuntime({
      EPISODE_EXPORT_ENABLED: true,
      SQS_QUEUE_URL_GENERATION: generationQueueUrl,
      SQS_QUEUE_URL_EXPORT: 'https://sqs.ap-northeast-1.amazonaws.com/123/lyra-export',
      S3_BUCKET_IMAGES: 'test-images',
    }, database, resolveWarm);
    expect(runtime).not.toBeNull();
    expect(resolveWarm).not.toHaveBeenCalled();
  });

  it('出力が無効な場合は起動制御もストレージも初期化しない', () => {
    const resolveWarm = vi.fn(() => { throw new Error('Disabled exports must not resolve worker control'); });
    expect(createEpisodeExportMaintenanceRuntime({ EPISODE_EXPORT_ENABLED: false }, database, resolveWarm)).toBeNull();
    expect(resolveWarm).not.toHaveBeenCalled();
  });
});
