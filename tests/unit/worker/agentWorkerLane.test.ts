import { describe, expect, it, vi } from 'vitest';
import type { DatabaseClient } from '../../../src/lib/db.js';
import { GenerationWorkerLaneRepository } from '../../../src/repositories/GenerationWorkerLaneRepository.js';
import { handleGenerationQueue, type WorkerDependencies } from '../../../worker/index.js';

const jobId = '11111111-1111-4111-8111-111111111111';

function fixture(params: unknown) {
  const query = vi.fn().mockResolvedValue({ rows: [{ params }], rowCount: 1 });
  return { query, repository: new GenerationWorkerLaneRepository({ query } as DatabaseClient) };
}

describe('generation worker lane', () => {
  it('従来jobの場合に新しいテーブルを参照せず通常consumerを許可する', async () => {
    const { repository, query } = fixture({ page_id: jobId });
    await repository.assertLane(jobId, 'page_generate', 'standard');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FROM generation_jobs'), [jobId, 'page_generate']);
    expect(query.mock.calls[0]?.[0]).not.toMatch(/agent_(?:runs|artifacts|steps)/u);
  });

  it.each([{ agent_candidate: {} }, { agent_candidate: null }, { agent_generation_input: {} }])(
    'agentの入力が通常キューに届いた場合に生成を拒否する %j', async (params) => {
      const { repository } = fixture(params);
      await expect(repository.assertLane(jobId, 'page_generate', 'standard')).rejects.toThrow('lane');
    },
  );

  it('専用キューへ通常jobが届いた場合に拒否しagent markerがある場合だけ通す', async () => {
    await expect(fixture({ page_id: jobId }).repository.assertLane(jobId, 'page_generate', 'agent')).rejects.toThrow('lane');
    await expect(fixture({ agent_candidate: {} }).repository.assertLane(jobId, 'entity_generate', 'agent')).resolves.toBeUndefined();
  });

  it('従来exportは従来経路のままで専用キューの非画像jobは拒否する', async () => {
    const { repository, query } = fixture({});
    await repository.assertLane(jobId, 'episode_export', 'standard');
    expect(query).not.toHaveBeenCalled();
    await expect(repository.assertLane(jobId, 'episode_export', 'agent')).rejects.toThrow('lane');
    expect(query).not.toHaveBeenCalled();
  });

  it('lane検証が失敗した場合にworkerを呼ばずメッセージを再試行へ残す', async () => {
    const processJob = vi.fn().mockResolvedValue({ status: 'processed', jobStatus: 'completed' });
    const assertJobLane = vi.fn().mockRejectedValue(new Error('Generation worker lane mismatch'));
    const dependencies: WorkerDependencies = {
      assertJobLane, pageGenerationWorkerService: { processJob }, entityGenerationWorkerService: { processJob },
      episodeStoryAutofillWorkerService: { processJob }, episodePageSkeletonWorkerService: { processJob },
    };
    const result = await handleGenerationQueue({ Records: [{ messageId: 'message-1',
      body: JSON.stringify({ job_id: jobId, job_type: 'page_generate' }) }] }, dependencies);
    expect(assertJobLane).toHaveBeenCalledWith(jobId, 'page_generate');
    expect(processJob).not.toHaveBeenCalled();
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'message-1' }]);
  });
});
