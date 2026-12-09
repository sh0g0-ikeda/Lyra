import { describe, expect, it } from 'vitest';
import type { GenerationJob } from '../../../../src/domain/types/job.js';
import type { EpisodePageSkeletonExecutionRepository } from '../../../../src/repositories/EpisodePageSkeletonExecutionRepository.js';
import type { EpisodePagePlanApplyResult } from '../../../../src/domain/types/page.js';
import type { PageSkeletonPersistResult } from '../../../../src/domain/types/storyAi.js';
import { EpisodePageSkeletonWorkerService } from '../../../../src/services/story/EpisodePageSkeletonWorkerService.js';
import type {
  PageSkeletonGenerationOptions,
  PageSkeletonPreparation,
  PageSkeletonServicePort,
} from '../../../../src/services/story/PageSkeletonService.js';
import type { PageServicePort } from '../../../../src/services/page/PageService.js';
import type {
  GenerationJobCancellationControlRepository,
} from '../../../../src/repositories/GenerationJobRepository.js';
import { MAX_NEW_EPISODE_PAGES } from '../../../../packages/api-contract/src/episodePageLimits.js';
import { STORY_AI_LIMITS } from '../../../../src/domain/constants/storyAi.js';

class FakeEpisodePageSkeletonRepository implements EpisodePageSkeletonExecutionRepository {
  public job: GenerationJob | null = {
    id: '55555555-5555-4555-8555-555555555555',
    userId: 'user-1',
    jobType: 'episode_page_skeleton',
    status: 'queued',
    generationMode: null,
    creditCost: 0,
    params: {
      episode_id: '33333333-3333-4333-8333-333333333333',
      language: 'ja',
      overwrite_existing: true,
      apply_story_plan: false,
    },
    result: null,
    sqsMessageId: null,
    openaiRequestId: null,
    errorMessage: null,
    retryCount: 0,
    createdAt: new Date('2026-06-26T00:00:00.000Z'),
    startedAt: null,
    completedAt: null,
    expiresAt: null,
    cancelRequestedAt: null,
    cancelRequestedBy: null,
    cancelledAt: null,
    commitStartedAt: null,
  };
  public completed: unknown = null;
  public failed: unknown = null;
  public progressUpdates: unknown[] = [];
  public completeResult = true;

  public async claimQueuedEpisodePageSkeletonJob(): Promise<GenerationJob | null> {
    return this.job;
  }

  public async updateEpisodePageSkeletonProgress(input: unknown): Promise<boolean> {
    this.progressUpdates.push(input);
    return true;
  }

  public async completeEpisodePageSkeleton(input: unknown): Promise<boolean> {
    this.completed = input;
    return this.completeResult;
  }

  public async failEpisodePageSkeleton(input: unknown): Promise<boolean> {
    this.failed = input;
    return true;
  }
}

class FakePageSkeletonService implements PageSkeletonServicePort {
  public lastOptions: PageSkeletonGenerationOptions | undefined;
  public rollbackCalls: Array<{ userId: string; episodeId: string; expectedPageCount: number }> = [];
  public persistCalls: PageSkeletonPreparation[] = [];
  public onPrepare: () => void = () => undefined;
  public persistResult: PageSkeletonPersistResult = {
    pagesCreated: 2,
    panelsCreated: 8,
    replacedExisting: false,
  };

  public async generateForEpisode(
    userId: string,
    episodeId: string,
    options?: PageSkeletonGenerationOptions,
  ): Promise<PageSkeletonPersistResult> {
    const preparation = await this.prepareForEpisode(userId, episodeId, options);
    return this.persistPreparedForEpisode(preparation);
  }

  public async prepareForEpisode(
    userId: string,
    episodeId: string,
    options?: PageSkeletonGenerationOptions,
  ): Promise<PageSkeletonPreparation> {
    this.lastOptions = options;
    this.onPrepare();
    return {
      userId,
      episodeId,
      organizationId: null,
      overwriteExisting: options?.overwriteExisting === true,
      maxNewPageCount: options?.pageLimitPolicy === 'legacy_accepted_job'
        ? STORY_AI_LIMITS.maxSkeletonPages
        : MAX_NEW_EPISODE_PAGES,
      pages: [],
    };
  }

  public async persistPreparedForEpisode(
    preparation: PageSkeletonPreparation,
  ): Promise<PageSkeletonPersistResult> {
    this.persistCalls.push(preparation);
    return {
      ...this.persistResult,
      replacedExisting: this.persistResult.replacedExisting || preparation.overwriteExisting,
    };
  }

  public async rollbackFreshSkeleton(
    userId: string,
    episodeId: string,
    expectedPageCount: number,
  ): Promise<boolean> {
    this.rollbackCalls.push({ userId, episodeId, expectedPageCount });
    return true;
  }
}

class FakeCancellationControl implements GenerationJobCancellationControlRepository {
  public cancellationRequested = false;
  public finalizeCalls = 0;
  public beginCommitCalls = 0;

  public async requestCancellation(): Promise<GenerationJob | null> {
    throw new Error('not used');
  }

  public async finalizeCancellation(): Promise<boolean> {
    this.finalizeCalls += 1;
    return this.cancellationRequested;
  }

  public async beginCommit(): Promise<boolean> {
    this.beginCommitCalls += 1;
    return !this.cancellationRequested;
  }
}

class FakePageService implements PageServicePort {
  public autofillResult: EpisodePagePlanApplyResult = {
    updatedPageCount: 1,
    updatedPanelCount: 4,
    updatedAssignmentCount: 2,
    filledFieldCount: 8,
    compilerUsed: true,
    compilerProvider: 'openai',
    compilerModel: 'gpt-4o',
    compilerPromptVersion: 'test',
    compilerError: null,
  };

  public async updatePageSettings(): Promise<never> {
    throw new Error('not implemented');
  }

  public async autofillFromScenes(): Promise<never> {
    throw new Error('not implemented');
  }

  public autofillCalls = 0;
  public async autofillEpisodeFromStory(): Promise<EpisodePagePlanApplyResult> {
    this.autofillCalls += 1;
    return this.autofillResult;
  }
}

describe('EpisodePageSkeletonWorkerService', () => {
  it('Orihime予算待ちはproviderとgeneric失敗を呼ばずSQS再配信を要求する', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    const service = new FakePageSkeletonService();
    let executionCalls = 0;
    const execution = { run: async () => {
      executionCalls += 1;
      return { status: 'deferred' as const };
    } };
    const worker = new EpisodePageSkeletonWorkerService(
      repository,
      service,
      undefined,
      undefined,
      undefined,
      execution,
    );

    await expect(worker.processJob('job')).resolves.toEqual({
      status: 'retry',
      reason: 'Orihime creative job is waiting for budget',
    });
    expect(executionCalls).toBe(1);
    expect(service.lastOptions).toBeUndefined();
    expect(repository.failed).toBeNull();
  });

  // Spec 5/11: explicit legacy strategy owns admission, attempt CAS, graph writes
  // and terminal settlement in one transaction; canonical ports stay unchanged.
  it('legacy atomic portを選ぶ場合は分離commit保存terminal経路を呼ばない', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    const service = new FakePageSkeletonService();
    const cancellation = new FakeCancellationControl();
    let commits = 0;
    const atomic = {
      settleEpisodePageSkeletonAttempt: async () => 'active' as const,
      commitPreparedEpisodePageSkeleton: async () => {
        commits += 1;
        return { pagesCreated: 1, panelsCreated: 1, replacedExisting: false };
      },
    };
    const worker = new EpisodePageSkeletonWorkerService(repository, service, undefined, cancellation, atomic);
    expect(await worker.processJob('job')).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(commits).toBe(1);
    expect(service.persistCalls).toEqual([]);
    expect(repository.completed).toBeNull();
    expect(repository.progressUpdates).toEqual([]);
    expect(cancellation.beginCommitCalls).toBe(0);
    expect(cancellation.finalizeCalls).toBe(0);
  });

  it('legacy確定後attemptを失った場合はgeneric failとcancelで別試行を上書きしない', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    const cancellation = new FakeCancellationControl();
    let settlements = 0;
    const atomic = {
      settleEpisodePageSkeletonAttempt: async () => ++settlements === 1 ? 'active' as const : 'lost' as const,
      commitPreparedEpisodePageSkeleton: async () => { throw new Error('stale attempt'); },
    };
    const worker = new EpisodePageSkeletonWorkerService(repository, new FakePageSkeletonService(), undefined, cancellation, atomic);
    expect(await worker.processJob('job')).toEqual({ status: 'skipped' });
    expect(repository.failed).toBeNull();
    expect(cancellation.finalizeCalls).toBe(0);
  });
  it('disables compiler fallback before saving queued page skeletons', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    const pageSkeletonService = new FakePageSkeletonService();
    const worker = new EpisodePageSkeletonWorkerService(
      repository,
      pageSkeletonService,
      new FakePageService(),
    );

    const result = await worker.processJob('55555555-5555-4555-8555-555555555555');

    expect(result).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(pageSkeletonService.lastOptions).toMatchObject({
      overwriteExisting: true,
      language: 'ja',
      allowCompilerFallback: false,
      pageLimitPolicy: 'legacy_accepted_job',
    });
    expect(repository.completed).not.toBeNull();
    expect(repository.failed).toBeNull();
  });

  it('新規job markerは20ページpolicyをworker準備へ渡す', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    repository.job = {
      ...repository.job!,
      params: {
        ...repository.job!.params,
        max_new_page_count: MAX_NEW_EPISODE_PAGES,
      },
    };
    const pageSkeletonService = new FakePageSkeletonService();
    const worker = new EpisodePageSkeletonWorkerService(repository, pageSkeletonService);

    await expect(worker.processJob('job')).resolves.toEqual({
      status: 'processed',
      jobStatus: 'completed',
    });
    expect(pageSkeletonService.lastOptions?.pageLimitPolicy).toBe('current');
    expect(pageSkeletonService.persistCalls[0]?.maxNewPageCount).toBe(MAX_NEW_EPISODE_PAGES);
  });

  it('未知page limit markerはprovider準備前に失敗させる', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    repository.job = {
      ...repository.job!,
      params: {
        ...repository.job!.params,
        max_new_page_count: STORY_AI_LIMITS.maxSkeletonPages,
      },
    };
    const pageSkeletonService = new FakePageSkeletonService();
    const worker = new EpisodePageSkeletonWorkerService(repository, pageSkeletonService);

    await expect(worker.processJob('job')).resolves.toEqual({
      status: 'processed',
      jobStatus: 'failed',
    });
    expect(pageSkeletonService.lastOptions).toBeUndefined();
    expect(repository.failed).toMatchObject({
      errorMessage: 'Episode page skeleton job is missing required params',
    });
  });

  it('旧jobがapply_story_plan=trueでも新規skeletonからautofillを自動実行しない', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    repository.job = {
      ...repository.job!,
      params: {
        episode_id: '33333333-3333-4333-8333-333333333333',
        language: 'ja',
        overwrite_existing: false,
        apply_story_plan: true,
      },
    };
    const pageSkeletonService = new FakePageSkeletonService();
    const pageService = new FakePageService();
    pageService.autofillResult = {
      ...pageService.autofillResult,
      compilerUsed: false,
      compilerProvider: 'fallback',
      compilerError: 'compiler unavailable',
    };
    const worker = new EpisodePageSkeletonWorkerService(
      repository,
      pageSkeletonService,
      pageService,
    );

    const result = await worker.processJob('55555555-5555-4555-8555-555555555555');

    expect(result).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(repository.completed).toMatchObject({ storyPlanApplied: false, storyPlanResult: null });
    expect(pageService.autofillCalls).toBe(0);
    expect(repository.failed).toBeNull();
    expect(pageService.autofillCalls).toBe(0);
    expect(pageSkeletonService.rollbackCalls).toEqual([]);
  });

  it('旧jobがapply_story_plan=trueでも置換skeletonからautofillを自動実行しない', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    repository.job = {
      ...repository.job!,
      params: {
        episode_id: '33333333-3333-4333-8333-333333333333',
        language: 'ja',
        overwrite_existing: true,
        apply_story_plan: true,
      },
    };
    const pageSkeletonService = new FakePageSkeletonService();
    const pageService = new FakePageService();
    pageService.autofillResult = {
      ...pageService.autofillResult,
      compilerUsed: false,
      compilerProvider: 'fallback',
      compilerError: 'compiler unavailable',
    };
    const worker = new EpisodePageSkeletonWorkerService(
      repository,
      pageSkeletonService,
      pageService,
    );

    const result = await worker.processJob('55555555-5555-4555-8555-555555555555');

    expect(result).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(pageService.autofillCalls).toBe(0);
    expect(pageSkeletonService.rollbackCalls).toEqual([]);
  });

  it('DBのterminal更新が成立しない場合はcompletedを返さない', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    repository.completeResult = false;
    const worker = new EpisodePageSkeletonWorkerService(
      repository,
      new FakePageSkeletonService(),
      new FakePageService(),
    );

    const result = await worker.processJob('55555555-5555-4555-8555-555555555555');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(repository.completed).not.toBeNull();
    expect(repository.failed).not.toBeNull();
  });

  it('AI準備中の停止要求はpage skeletonを保存せずcancelledへ確定する', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    const pageSkeletonService = new FakePageSkeletonService();
    const cancellationControl = new FakeCancellationControl();
    pageSkeletonService.onPrepare = () => {
      cancellationControl.cancellationRequested = true;
    };
    const worker = new EpisodePageSkeletonWorkerService(
      repository,
      pageSkeletonService,
      new FakePageService(),
      cancellationControl,
    );

    const result = await worker.processJob('55555555-5555-4555-8555-555555555555');

    expect(result).toEqual({ status: 'processed', jobStatus: 'cancelled' });
    expect(pageSkeletonService.persistCalls).toEqual([]);
    expect(repository.completed).toBeNull();
    expect(repository.failed).toBeNull();
  });

  it('停止要求なしではcommit gateを確定してからpage skeletonを保存する', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    const pageSkeletonService = new FakePageSkeletonService();
    const cancellationControl = new FakeCancellationControl();
    const worker = new EpisodePageSkeletonWorkerService(
      repository,
      pageSkeletonService,
      new FakePageService(),
      cancellationControl,
    );

    const result = await worker.processJob('55555555-5555-4555-8555-555555555555');

    expect(result).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(cancellationControl.beginCommitCalls).toBe(1);
    expect(pageSkeletonService.persistCalls).toHaveLength(1);
    expect(repository.completed).not.toBeNull();
  });
});
