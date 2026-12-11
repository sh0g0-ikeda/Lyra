import { describe, expect, it, vi } from 'vitest';
import type { ProcessEntityGenerationJobResult } from '../../../src/services/entity/EntityGenerationWorkerService.js';
import type { ProcessPageGenerationJobResult } from '../../../src/services/page/PageGenerationWorkerService.js';
import type { ProcessEpisodePageSkeletonJobResult } from '../../../src/services/story/EpisodePageSkeletonWorkerService.js';
import type { ProcessEpisodeStoryAutofillJobResult } from '../../../src/services/story/EpisodeStoryAutofillWorkerService.js';
import { GenerationJobPreclaimRetryError } from '../../../src/domain/generation/GenerationJobClaimRetry.js';
import {
  handleGenerationQueue,
  type WorkerDependencies,
  type WorkerQueueEvent,
} from '../../../worker/index.js';

class FakePageGenerationWorkerService {
  public calls: string[] = [];
  public nextResult: ProcessPageGenerationJobResult = {
    status: 'processed',
    jobStatus: 'completed',
  };
  public shouldThrow = false;
  public errorMessage = 'worker unavailable';
  public error: Error | null = null;

  public async processJob(jobId: string): Promise<ProcessPageGenerationJobResult> {
    this.calls.push(jobId);
    if (this.error !== null) throw this.error;
    if (this.shouldThrow) {
      throw new Error(this.errorMessage);
    }

    return this.nextResult;
  }
}

class FakeEntityGenerationWorkerService {
  public calls: string[] = [];
  public nextResult: ProcessEntityGenerationJobResult = {
    status: 'processed',
    jobStatus: 'completed',
  };
  public error: Error | null = null;

  public async processJob(jobId: string): Promise<ProcessEntityGenerationJobResult> {
    this.calls.push(jobId);
    if (this.error !== null) throw this.error;
    return this.nextResult;
  }
}

class FakeEpisodeStoryAutofillWorkerService {
  public calls: string[] = [];
  public nextResult: ProcessEpisodeStoryAutofillJobResult = {
    status: 'processed',
    jobStatus: 'completed',
  };

  public async processJob(jobId: string): Promise<ProcessEpisodeStoryAutofillJobResult> {
    this.calls.push(jobId);
    return this.nextResult;
  }
}

class FakeEpisodePageSkeletonWorkerService {
  public calls: string[] = [];
  public nextResult: ProcessEpisodePageSkeletonJobResult = {
    status: 'processed',
    jobStatus: 'completed',
  };

  public async processJob(jobId: string): Promise<ProcessEpisodePageSkeletonJobResult> {
    this.calls.push(jobId);
    return this.nextResult;
  }
}

describe('worker queue handler', () => {
  it('preclaim一時失敗は安全なhintだけを記録しSQS retryに残す', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();
    entityWorkerService.error = new GenerationJobPreclaimRetryError('db_serialization');
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await handleGenerationQueue(buildEvent({ job_id: '11111111-1111-4111-8111-111111111111', job_type: 'entity_generate' }), buildDependencies(pageWorkerService, entityWorkerService));
    expect(result.results[0]).toMatchObject({ status: 'retry', retryHint: { phase: 'preclaim', safeCode: 'db_serialization' } });
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'message-1' }]);
    expect(warning).toHaveBeenCalledWith('[generation-worker] retrying preclaim failure', expect.objectContaining({ job_type: 'entity_generate', phase: 'preclaim', safe_code: 'db_serialization' }));
    warning.mockRestore();
  });
  it('page_generate の場合に page worker service を呼ぶ', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();

    const result = await handleGenerationQueue(
      buildEvent({
        job_id: '11111111-1111-4111-8111-111111111111',
        job_type: 'page_generate',
      }),
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(pageWorkerService.calls).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(entityWorkerService.calls).toEqual([]);
    expect(result).toMatchObject({
      processedCount: 1,
      skippedCount: 0,
      failedCount: 0,
    });
    expect(result.results[0]).toMatchObject({
      status: 'completed',
      jobId: '11111111-1111-4111-8111-111111111111',
    });
  });

  it('entity_generate の場合に entity worker service を呼ぶ', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();

    const result = await handleGenerationQueue(
      buildEvent({
        job_id: '11111111-1111-4111-8111-111111111111',
        job_type: 'entity_generate',
      }),
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(pageWorkerService.calls).toEqual([]);
    expect(entityWorkerService.calls).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(result).toMatchObject({
      processedCount: 1,
      skippedCount: 0,
      failedCount: 0,
    });
  });

  it('unsupported job_type は恒久失敗として再試行しない', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();

    const result = await handleGenerationQueue(
      buildEvent({
        job_id: '11111111-1111-4111-8111-111111111111',
        job_type: 'unknown_generate',
      }),
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(pageWorkerService.calls).toEqual([]);
    expect(entityWorkerService.calls).toEqual([]);
    expect(result).toMatchObject({
      processedCount: 0,
      skippedCount: 0,
      failedCount: 1,
    });
    expect(result.batchItemFailures).toEqual([]);
    expect(result.results[0]?.status).toBe('failed');
    expect(result.results[0]?.reason).toContain('Unsupported job_type');
  });

  it('不正な body は failed として後続を継続する', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();
    const event: WorkerQueueEvent = {
      Records: [
        { messageId: 'message-1', body: 'not-json' },
        {
          messageId: 'message-2',
          body: JSON.stringify({
            job_id: '11111111-1111-4111-8111-111111111111',
            job_type: 'page_generate',
          }),
        },
      ],
    };

    const result = await handleGenerationQueue(
      event,
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(pageWorkerService.calls).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(result).toMatchObject({
      processedCount: 1,
      skippedCount: 0,
      failedCount: 1,
    });
    expect(result.results[0]).toMatchObject({
      messageId: 'message-1',
      status: 'failed',
      reason: 'Invalid queue message',
    });
    expect(result.batchItemFailures).toEqual([]);
  });

  it('worker service 失敗は failed として記録する', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();
    pageWorkerService.shouldThrow = true;

    const result = await handleGenerationQueue(
      buildEvent({
        job_id: '11111111-1111-4111-8111-111111111111',
        job_type: 'page_generate',
      }),
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(result).toMatchObject({
      processedCount: 0,
      skippedCount: 0,
      failedCount: 1,
    });
    expect(result.results[0]).toMatchObject({
      status: 'failed',
      reason: 'Worker processing failed',
    });
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'message-1' }]);
  });

  it('raw error の機密文言を出さず UNCLASSIFIED として記録する', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();
    const secret = 'postgres://user:secret-password@db.example/lyra';
    pageWorkerService.error = new Error(`provider failed with ${secret}`);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await handleGenerationQueue(
      buildEvent({ job_id: '11111111-1111-4111-8111-111111111111', job_type: 'page_generate' }),
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(warning).toHaveBeenCalledWith('[generation-worker] worker failure', {
      job_id: '11111111-1111-4111-8111-111111111111',
      job_type: 'page_generate',
      phase: 'worker',
      safe_code: 'UNCLASSIFIED',
    });
    expect(JSON.stringify(warning.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.results[0]).toMatchObject({ status: 'failed' });
    warning.mockRestore();
  });

  it('SQLSTATE を安全な worker failure code として記録する', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();
    pageWorkerService.error = Object.assign(new Error('column does not exist'), { code: '42703' });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await handleGenerationQueue(
      buildEvent({ job_id: '11111111-1111-4111-8111-111111111111', job_type: 'page_generate' }),
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(warning).toHaveBeenCalledWith('[generation-worker] worker failure', expect.objectContaining({
      phase: 'worker',
      safe_code: '42703',
    }));
    warning.mockRestore();
  });

  it('page worker が retry を返したら SQS メッセージを削除しない', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();
    pageWorkerService.nextResult = {
      status: 'retry',
      reason: 'Page generation job is already processing',
    };

    const result = await handleGenerationQueue(
      buildEvent({
        job_id: '11111111-1111-4111-8111-111111111111',
        job_type: 'page_generate',
      }),
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(result).toMatchObject({
      processedCount: 0,
      skippedCount: 0,
      retryCount: 1,
      failedCount: 0,
    });
    expect(result.results[0]).toMatchObject({
      status: 'retry',
      reason: 'Page generation job is already processing',
    });
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'message-1' }]);
  });

  it('worker service 失敗理由は固定値にする', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();
    pageWorkerService.shouldThrow = true;
    const fakeApiKey = ['sk', 'test-secret'].join('-');
    pageWorkerService.errorMessage = `worker failed Authorization: Bearer ${fakeApiKey} ${'x'.repeat(600)}`;

    const result = await handleGenerationQueue(
      buildEvent({
        job_id: '11111111-1111-4111-8111-111111111111',
        job_type: 'page_generate',
      }),
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    const reason = result.results[0]?.reason;
    if (reason === undefined) {
      throw new Error('worker failure reason was not returned');
    }
    expect(result.results[0]?.status).toBe('failed');
    expect(reason).toBe('Worker processing failed');
    expect(reason.includes(fakeApiKey)).toBe(false);
    expect(reason.length).toBeLessThanOrEqual(300);
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'message-1' }]);
  });

  it('invalid body と unsupported job_type は batch failure に含めない', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();
    const event: WorkerQueueEvent = {
      Records: [
        { messageId: 'message-1', body: 'not-json' },
        {
          messageId: 'message-2',
          body: JSON.stringify({
            job_id: '11111111-1111-4111-8111-111111111111',
            job_type: 'unsupported_generate',
          }),
        },
      ],
    };

    const result = await handleGenerationQueue(
      event,
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(result.failedCount).toBe(2);
    expect(result.skippedCount).toBe(0);
    expect(result.batchItemFailures).toEqual([]);
  });

  it('過大な job_type は結果 reason に反映せず invalid queue message として扱う', async () => {
    const pageWorkerService = new FakePageGenerationWorkerService();
    const entityWorkerService = new FakeEntityGenerationWorkerService();

    const result = await handleGenerationQueue(
      buildEvent({
        job_id: '11111111-1111-4111-8111-111111111111',
        job_type: 'x'.repeat(10_000),
      }),
      buildDependencies(pageWorkerService, entityWorkerService),
    );

    expect(pageWorkerService.calls).toEqual([]);
    expect(entityWorkerService.calls).toEqual([]);
    expect(result.results[0]).toMatchObject({
      status: 'failed',
      reason: 'Invalid queue message',
    });
    expect(result.results[0]?.reason?.length).toBeLessThanOrEqual(64);
    expect(result.batchItemFailures).toEqual([]);
  });
});

function buildDependencies(
  pageGenerationWorkerService: FakePageGenerationWorkerService,
  entityGenerationWorkerService: FakeEntityGenerationWorkerService,
): WorkerDependencies {
  return {
    pageGenerationWorkerService,
    entityGenerationWorkerService,
    episodeStoryAutofillWorkerService: new FakeEpisodeStoryAutofillWorkerService(),
    episodePageSkeletonWorkerService: new FakeEpisodePageSkeletonWorkerService(),
  };
}

function buildEvent(body: Record<string, unknown>): WorkerQueueEvent {
  return {
    Records: [
      {
        messageId: 'message-1',
        body: JSON.stringify(body),
      },
    ],
  };
}
