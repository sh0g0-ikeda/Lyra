import { describe, expect, it, vi } from 'vitest';
import type { GenerationJob } from '../../../../src/domain/types/job.js';
import type { AppLanguage } from '../../../../src/domain/types/language.js';
import type { CreateGenerationJobInput } from '../../../../src/repositories/GenerationJobRepository.js';
import { EpisodePageSkeletonService } from '../../../../src/services/story/EpisodePageSkeletonService.js';
import type {
  EnqueueEpisodePageSkeletonResult,
  EpisodePageSkeletonQueuePayload,
  EpisodePageSkeletonQueuePort,
} from '../../../../src/services/story/EpisodePageSkeletonQueue.js';
import { EpisodeStoryAutofillService } from '../../../../src/services/story/EpisodeStoryAutofillService.js';
import type {
  EnqueueEpisodeStoryAutofillResult,
  EpisodeStoryAutofillQueuePayload,
  EpisodeStoryAutofillQueuePort,
} from '../../../../src/services/story/EpisodeStoryAutofillQueue.js';
import { MAX_NEW_EPISODE_PAGES } from '../../../../packages/api-contract/src/episodePageLimits.js';

const now = new Date('2026-06-08T00:00:00.000Z');

class FakeEpisodeStoryAutofillRepository {
  public activeJob: GenerationJob | null = null;
  public createdJobs: CreateGenerationJobInput[] = [];
  public failedJobs: Array<{ jobId: string; errorMessage: string }> = [];
  public attachedMessages: Array<{ jobId: string; messageId: string }> = [];
  public cancelledJobIds: string[] = [];

  public async create(input: CreateGenerationJobInput): Promise<GenerationJob> {
    this.createdJobs.push(input);
    return buildJob({
      id: input.id ?? 'created-story-job',
      userId: input.userId,
      jobType: input.jobType,
      status: 'queued',
      params: input.params,
      creditCost: input.creditCost,
    });
  }

  public async attachQueueMessageId(jobId: string, messageId: string): Promise<boolean> {
    this.attachedMessages.push({ jobId, messageId });
    return true;
  }

  public async findByIdAndUserId(jobId: string): Promise<GenerationJob | null> {
    return this.activeJob?.id === jobId ? this.activeJob : null;
  }

  public async markFailed(jobId: string, errorMessage: string): Promise<boolean> {
    this.failedJobs.push({ jobId, errorMessage });
    if (this.activeJob?.id === jobId) {
      this.activeJob = { ...this.activeJob, status: 'failed', errorMessage, completedAt: now };
    }
    return true;
  }

  public async findActiveEpisodeStoryAutofillJob(): Promise<GenerationJob | null> {
    return this.activeJob;
  }

  public async finalizeCancellation(jobId: string): Promise<boolean> {
    this.cancelledJobIds.push(jobId);
    if (this.activeJob?.id === jobId) {
      this.activeJob = { ...this.activeJob, status: 'cancelled', completedAt: now, cancelledAt: now };
    }
    return true;
  }
}

class FakeEpisodePageSkeletonRepository {
  public activeJob: GenerationJob | null = null;
  public createdJobs: CreateGenerationJobInput[] = [];
  public failedJobs: Array<{ jobId: string; errorMessage: string }> = [];
  public attachedMessages: Array<{ jobId: string; messageId: string }> = [];
  public cancelledJobIds: string[] = [];

  public async create(input: CreateGenerationJobInput): Promise<GenerationJob> {
    this.createdJobs.push(input);
    return buildJob({
      id: input.id ?? 'created-skeleton-job',
      userId: input.userId,
      jobType: input.jobType,
      status: 'queued',
      params: input.params,
      creditCost: input.creditCost,
    });
  }

  public async attachQueueMessageId(jobId: string, messageId: string): Promise<boolean> {
    this.attachedMessages.push({ jobId, messageId });
    return true;
  }

  public async findByIdAndUserId(jobId: string): Promise<GenerationJob | null> {
    return this.activeJob?.id === jobId ? this.activeJob : null;
  }

  public async markFailed(jobId: string, errorMessage: string): Promise<boolean> {
    this.failedJobs.push({ jobId, errorMessage });
    if (this.activeJob?.id === jobId) {
      this.activeJob = { ...this.activeJob, status: 'failed', errorMessage, completedAt: now };
    }
    return true;
  }

  public async findActiveEpisodePageSkeletonJob(): Promise<GenerationJob | null> {
    return this.activeJob;
  }

  public async finalizeCancellation(jobId: string): Promise<boolean> {
    this.cancelledJobIds.push(jobId);
    if (this.activeJob?.id === jobId) {
      this.activeJob = { ...this.activeJob, status: 'cancelled', completedAt: now, cancelledAt: now };
    }
    return true;
  }
}

class FakeStoryQueue implements EpisodeStoryAutofillQueuePort {
  public payloads: EpisodeStoryAutofillQueuePayload[] = [];

  public async enqueue(
    payload: EpisodeStoryAutofillQueuePayload,
  ): Promise<EnqueueEpisodeStoryAutofillResult> {
    this.payloads.push(payload);
    return { messageId: 'story-message-1' };
  }
}

class FakeSkeletonQueue implements EpisodePageSkeletonQueuePort {
  public payloads: EpisodePageSkeletonQueuePayload[] = [];

  public async enqueue(
    payload: EpisodePageSkeletonQueuePayload,
  ): Promise<EnqueueEpisodePageSkeletonResult> {
    this.payloads.push(payload);
    return { messageId: 'skeleton-message-1' };
  }
}

describe('Episode long job enqueue services', () => {
  it('story autofill enqueue recovers stale active job before creating a new job', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    repository.activeJob = buildJob({
      id: 'stale-story-job',
      jobType: 'episode_story_autofill',
      status: 'processing',
      params: { episode_id: 'episode-1' },
      result: { progress_updated_at: '2026-06-07T23:00:00.000Z' },
    });
    const queue = new FakeStoryQueue();
    const service = new EpisodeStoryAutofillService(
      repository,
      queue,
      45 * 60 * 1000,
      () => now.getTime(),
    );

    const result = await service.enqueueEpisodeStoryAutofill(
      'user-1',
      'episode-1',
      'ja' satisfies AppLanguage,
    );

    expect(result.jobId).toBe(repository.createdJobs[0]?.id);
    expect(repository.failedJobs).toEqual([
      {
        jobId: 'stale-story-job',
        errorMessage:
          'Long-running story/page planning job stopped before completion; recovered stale queued or processing job',
      },
    ]);
    expect(repository.createdJobs).toHaveLength(1);
    expect(repository.createdJobs[0]?.jobType).toBe('episode_story_autofill');
    expect(repository.createdJobs[0]?.capacityLimits).toEqual({
      perUser: 1,
      global: 5,
      jobTypes: ['episode_story_autofill', 'episode_page_skeleton'],
    });
    expect(queue.payloads).toHaveLength(1);
    expect(repository.attachedMessages).toEqual([
      { jobId: result.jobId, messageId: 'story-message-1' },
    ]);
  });

  it('story autofill enqueue keeps fresh active job protected', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    repository.activeJob = buildJob({
      id: 'fresh-story-job',
      jobType: 'episode_story_autofill',
      status: 'processing',
      params: { episode_id: 'episode-1' },
      result: { progress_updated_at: '2026-06-07T23:40:00.000Z' },
    });
    const service = new EpisodeStoryAutofillService(
      repository,
      new FakeStoryQueue(),
      45 * 60 * 1000,
      () => now.getTime(),
    );

    await expect(
      service.enqueueEpisodeStoryAutofill('user-1', 'episode-1', 'ja'),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Episode story autofill is already queued or processing',
    });
    expect(repository.failedJobs).toEqual([]);
    expect(repository.createdJobs).toEqual([]);
  });

  it('state autofill v1はgateがOFFならjob作成とqueue前に409にする', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const queue = new FakeStoryQueue();
    const service = new EpisodeStoryAutofillService(repository, queue);

    await expect(service.enqueueEpisodeStoryAutofill(
      'user-1', 'episode-1', 'ja', null,
      { stateAutofillVersion: 'v1', stateAssignmentPolicy: 'overwrite_existing' },
    )).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(repository.createdJobs).toEqual([]);
    expect(queue.payloads).toEqual([]);
  });

  it('state autofill v1は明示overwriteをjob paramsへ固定し、通常paramsは不変にする', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const queue = new FakeStoryQueue();
    const service = new EpisodeStoryAutofillService(
      repository, queue, undefined, undefined, undefined, true,
    );

    await service.enqueueEpisodeStoryAutofill(
      'user-1', 'episode-v1', 'ja', null,
      { stateAutofillVersion: 'v1', stateAssignmentPolicy: 'overwrite_existing' },
    );
    await service.enqueueEpisodeStoryAutofill('user-1', 'episode-legacy', 'en');

    expect(repository.createdJobs[0]?.params).toMatchObject({
      episode_id: 'episode-v1', language: 'ja', organization_id: null,
      state_autofill_version: 'v1', state_assignment_policy: 'overwrite_existing',
    });
    expect(repository.createdJobs[1]?.params).toEqual({
      episode_id: 'episode-legacy', language: 'en', organization_id: null,
    });
  });

  it('演出指示は新版の明示opt-inだけをjob paramsへ固定し旧版省略は不変にする', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const service = new EpisodeStoryAutofillService(repository, new FakeStoryQueue());

    await service.enqueueEpisodeStoryAutofill(
      'user-1', 'episode-v2', 'ja', null, { productionNotesVersion: 'v1' },
    );
    await service.enqueueEpisodeStoryAutofill('user-1', 'episode-v1', 'ja');

    expect(repository.createdJobs[0]?.params).toMatchObject({ production_notes_version: 'v1' });
    expect(repository.createdJobs[1]?.params).not.toHaveProperty('production_notes_version');
  });

  it('server defaultは話全体の自動再入力として既存状態も更新するintentをjobへ固定する', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const service = new EpisodeStoryAutofillService(
      repository, new FakeStoryQueue(), undefined, undefined, undefined, true, true,
    );

    await service.enqueueEpisodeStoryAutofill('user-1', 'episode-1', 'ja');

    expect(repository.createdJobs[0]?.params).toEqual({
      episode_id: 'episode-1', language: 'ja', organization_id: null,
      state_autofill_enabled: true,
      state_autofill_origin: 'server_default',
      state_autofill_version: 'v1',
      state_assignment_policy: 'overwrite_existing',
    });
  });

  it('明示booleanは有効無効のintentを保持し高度指定との混在を拒否する', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const service = new EpisodeStoryAutofillService(
      repository, new FakeStoryQueue(), undefined, undefined, undefined, true, true,
    );

    await service.enqueueEpisodeStoryAutofill(
      'user-1', 'enabled', 'ja', null, { stateAutofillEnabled: true },
    );
    await service.enqueueEpisodeStoryAutofill(
      'user-1', 'disabled', 'en', null, { stateAutofillEnabled: false },
    );

    expect(repository.createdJobs[0]?.params).toMatchObject({
      state_autofill_enabled: true,
      state_autofill_origin: 'request_enabled',
      state_autofill_version: 'v1',
      state_assignment_policy: 'overwrite_existing',
    });
    expect(repository.createdJobs[1]?.params).toEqual({
      episode_id: 'disabled', language: 'en', organization_id: null,
      state_autofill_enabled: false,
      state_autofill_origin: 'request_disabled',
    });
    await expect(service.enqueueEpisodeStoryAutofill(
      'user-1', 'mixed', 'ja', null,
      { stateAutofillEnabled: true, stateAutofillVersion: 'v1' },
    )).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('再試行はretryableなstory jobの内部intentと言語と法人scopeを保持して再enqueueする', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const service = new EpisodeStoryAutofillService(
      repository, new FakeStoryQueue(), undefined, undefined, undefined, true, false,
    );
    const source = buildJob({
      userId: 'original-org-member',
      jobType: 'episode_story_autofill',
      status: 'failed',
      organizationId: 'org-1',
      errorMessage: 'provider timeout',
      params: {
        episode_id: 'episode-1', language: 'en', organization_id: 'org-1',
        state_autofill_enabled: true,
        state_autofill_origin: 'server_default',
        state_autofill_version: 'v1',
        state_assignment_policy: 'preserve_existing',
      },
    });

    await service.retryEpisodeStoryAutofill('user-1', source);

    expect(repository.createdJobs[0]?.params).toEqual(source.params);
    expect(repository.createdJobs[0]?.userId).toBe('user-1');
    expect(repository.createdJobs[0]?.organizationId).toBe('org-1');
  });

  it('再試行は旧省略を現在のserver defaultへ解決し明示v1は明示契約のまま保つ', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const service = new EpisodeStoryAutofillService(
      repository, new FakeStoryQueue(), undefined, undefined, undefined, true, true,
    );
    const legacy = buildJob({
      id: 'legacy', jobType: 'episode_story_autofill', status: 'failed',
      errorMessage: 'provider timeout', params: { episode_id: 'legacy-episode', language: 'ja' },
    });
    const explicit = buildJob({
      id: 'explicit', jobType: 'episode_story_autofill', status: 'failed',
      errorMessage: 'provider timeout', params: {
        episode_id: 'explicit-episode', language: 'en',
        state_autofill_version: 'v1', state_assignment_policy: 'preserve_existing',
      },
    });

    await service.retryEpisodeStoryAutofill('user-1', legacy);
    await service.retryEpisodeStoryAutofill('user-1', explicit);

    expect(repository.createdJobs[0]?.params).toMatchObject({
      state_autofill_enabled: true, state_autofill_origin: 'server_default',
      state_autofill_version: 'v1', state_assignment_policy: 'overwrite_existing',
    });
    expect(repository.createdJobs[1]?.params).toEqual({
      episode_id: 'explicit-episode', language: 'en', organization_id: null,
      state_autofill_version: 'v1', state_assignment_policy: 'preserve_existing',
    });
  });

  it('再試行は別種job・未完了job・入力不正failureをenqueueしない', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const service = new EpisodeStoryAutofillService(
      repository, new FakeStoryQueue(), undefined, undefined, undefined, true, true,
    );
    const invalidJobs = [
      buildJob({ jobType: 'page_generate', status: 'failed', errorMessage: 'provider timeout' }),
      buildJob({ jobType: 'episode_story_autofill', status: 'processing' }),
      buildJob({ jobType: 'episode_story_autofill', status: 'failed', errorMessage: 'missing required params' }),
    ];

    for (const job of invalidJobs) {
      await expect(service.retryEpisodeStoryAutofill('user-1', job)).rejects.toMatchObject({ code: 'CONFLICT' });
    }
    expect(repository.createdJobs).toEqual([]);
  });

  it('story autofill enqueueはstale停止要求をfailedにせずcancelledへ確定する', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    repository.activeJob = buildJob({
      id: 'cancelled-story-job',
      jobType: 'episode_story_autofill',
      status: 'processing',
      params: { episode_id: 'episode-1' },
      cancelRequestedAt: new Date('2026-06-07T22:59:00.000Z'),
      cancelRequestedBy: 'user-1',
      startedAt: new Date('2026-06-07T23:00:00.000Z'),
    });
    const service = new EpisodeStoryAutofillService(
      repository,
      new FakeStoryQueue(),
      45 * 60 * 1000,
      () => now.getTime(),
    );

    await service.enqueueEpisodeStoryAutofill('user-1', 'episode-1', 'ja');

    expect(repository.cancelledJobIds).toEqual(['cancelled-story-job']);
    expect(repository.failedJobs).toEqual([]);
    expect(repository.createdJobs).toHaveLength(1);
  });

  it('page skeleton enqueue recovers stale active job before creating a new job', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    repository.activeJob = buildJob({
      id: 'stale-skeleton-job',
      jobType: 'episode_page_skeleton',
      status: 'processing',
      params: { episode_id: 'episode-1' },
      startedAt: new Date('2026-06-07T23:00:00.000Z'),
    });
    const queue = new FakeSkeletonQueue();
    const service = new EpisodePageSkeletonService(
      repository,
      queue,
      45 * 60 * 1000,
      () => now.getTime(),
    );

    const result = await service.enqueueEpisodePageSkeleton('user-1', 'episode-1', {
      overwriteExisting: true,
      applyStoryPlan: true,
      language: 'ja',
    });

    expect(result.jobId).toBe(repository.createdJobs[0]?.id);
    expect(repository.failedJobs).toEqual([
      {
        jobId: 'stale-skeleton-job',
        errorMessage:
          'Long-running story/page planning job stopped before completion; recovered stale queued or processing job',
      },
    ]);
    expect(repository.createdJobs).toHaveLength(1);
    expect(repository.createdJobs[0]?.jobType).toBe('episode_page_skeleton');
    expect(repository.createdJobs[0]?.params.apply_story_plan).toBe(false);
    expect(repository.createdJobs[0]?.params.max_new_page_count).toBe(MAX_NEW_EPISODE_PAGES);
    expect(repository.createdJobs[0]?.capacityLimits).toEqual({
      perUser: 1,
      global: 5,
      jobTypes: ['episode_story_autofill', 'episode_page_skeleton'],
    });
    expect(queue.payloads).toEqual([{ jobId: result.jobId }]);
    expect(repository.attachedMessages).toEqual([
      { jobId: result.jobId, messageId: 'skeleton-message-1' },
    ]);
  });

  it('page skeleton enqueue keeps fresh active job protected', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    repository.activeJob = buildJob({
      id: 'fresh-skeleton-job',
      jobType: 'episode_page_skeleton',
      status: 'queued',
      params: { episode_id: 'episode-1' },
      createdAt: new Date('2026-06-07T23:40:00.000Z'),
    });
    const service = new EpisodePageSkeletonService(
      repository,
      new FakeSkeletonQueue(),
      45 * 60 * 1000,
      () => now.getTime(),
    );

    await expect(
      service.enqueueEpisodePageSkeleton('user-1', 'episode-1', {
        overwriteExisting: true,
        applyStoryPlan: true,
        language: 'ja',
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Episode page skeleton generation is already queued or processing',
    });
    expect(repository.failedJobs).toEqual([]);
    expect(repository.createdJobs).toEqual([]);
  });

  it('overwriteしない場合は画像保持flagをfalseへ正規化してlegacy commitと一致させる', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    const service = new EpisodePageSkeletonService(repository, new FakeSkeletonQueue());

    await service.enqueueEpisodePageSkeleton('user-1', 'episode-1', {
      overwriteExisting: false,
      preserveGeneratedImages: true,
      applyStoryPlan: false,
      language: 'ja',
    });

    expect(repository.createdJobs[0]?.params).toMatchObject({
      overwrite_existing: false,
      preserve_generated_images: false,
    });
  });

  it('page skeleton enqueueはstale停止要求をfailedにせずcancelledへ確定する', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    repository.activeJob = buildJob({
      id: 'cancelled-skeleton-job',
      jobType: 'episode_page_skeleton',
      status: 'processing',
      params: { episode_id: 'episode-1' },
      cancelRequestedAt: new Date('2026-06-07T22:59:00.000Z'),
      cancelRequestedBy: 'user-1',
      startedAt: new Date('2026-06-07T23:00:00.000Z'),
    });
    const service = new EpisodePageSkeletonService(
      repository,
      new FakeSkeletonQueue(),
      45 * 60 * 1000,
      () => now.getTime(),
    );

    await service.enqueueEpisodePageSkeleton('user-1', 'episode-1', {
      overwriteExisting: true,
      applyStoryPlan: false,
      language: 'ja',
    });

    expect(repository.cancelledJobIds).toEqual(['cancelled-skeleton-job']);
    expect(repository.failedJobs).toEqual([]);
    expect(repository.createdJobs).toHaveLength(1);
  });

  it('通常editorのqueue失敗ではstoryとskeletonを従来どおりfailedにする', async () => {
    const storyRepository=new FakeEpisodeStoryAutofillRepository(); const storyQueue=new FakeStoryQueue();
    const skeletonRepository=new FakeEpisodePageSkeletonRepository(); const skeletonQueue=new FakeSkeletonQueue();
    storyQueue.enqueue=async()=>{throw new Error('queue unavailable');};skeletonQueue.enqueue=async()=>{throw new Error('queue unavailable');};
    await expect(new EpisodeStoryAutofillService(storyRepository,storyQueue).enqueueEpisodeStoryAutofill('user-1','episode-1','ja')).rejects.toThrow();
    await expect(new EpisodePageSkeletonService(skeletonRepository,skeletonQueue).enqueueEpisodePageSkeleton('user-1','episode-1',
      {overwriteExisting:false,applyStoryPlan:false,language:'ja'})).rejects.toThrow();
    expect(storyRepository.failedJobs).toHaveLength(1);expect(skeletonRepository.failedJobs).toHaveLength(1);
  });

  it('agent storyはlink成功後のqueue失敗をqueuedのまま保持して回復対象に残す', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const queue = new FakeStoryQueue(); queue.enqueue=async()=>{throw new Error('queue unavailable');};
    const service = new EpisodeStoryAutofillService(repository,queue);
    await expect(service.enqueueEpisodeStoryAutofill('user-1','episode-1','ja',null,undefined,
      {reservedJobId:'linked-story',onJobPersisted:async()=>{}})).resolves.toEqual({jobId:'linked-story'});
    expect(repository.failedJobs).toEqual([]);
  });

  it('agent skeletonはlink成功後のqueue失敗をqueuedのまま保持して回復対象に残す', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    const queue = new FakeSkeletonQueue(); queue.enqueue=async()=>{throw new Error('queue unavailable');};
    const service = new EpisodePageSkeletonService(repository,queue);
    await expect(service.enqueueEpisodePageSkeleton('user-1','episode-1',{overwriteExisting:false,applyStoryPlan:false,language:'ja'},null,
      {reservedJobId:'linked-skeleton',onJobPersisted:async()=>{}})).resolves.toEqual({jobId:'linked-skeleton'});
    expect(repository.failedJobs).toEqual([]);
  });

  it('agent link失敗時はqueue送信せず作成したjobをfailedにする', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const queue = new FakeStoryQueue(); const enqueue=vi.spyOn(queue,'enqueue');
    const service=new EpisodeStoryAutofillService(repository,queue);
    await expect(service.enqueueEpisodeStoryAutofill('user-1','episode-1','ja',null,undefined,
      {reservedJobId:'unlinked-story',onJobPersisted:async()=>{throw new Error('link rejected');}})).rejects.toThrow();
    expect(enqueue).not.toHaveBeenCalled();expect(repository.failedJobs).toHaveLength(1);
  });

  it('agent story retryは予約IDでstepを永続化してからqueueへdispatchする', async () => {
    const repository = new FakeEpisodeStoryAutofillRepository();
    const order: string[] = [];
    const queue = new FakeStoryQueue();
    const originalEnqueue = queue.enqueue.bind(queue);
    queue.enqueue = async (payload) => { order.push('queue'); return originalEnqueue(payload); };
    const service = new EpisodeStoryAutofillService(repository, queue);
    const source = buildJob({ status:'failed', errorMessage:'provider timeout', params:{episode_id:'episode-1',language:'ja'} });
    await service.retryEpisodeStoryAutofill('user-1', source, {reservedJobId:'retry-step-job',onJobPersisted:async(jobId)=>{
      expect(jobId).toBe('retry-step-job');order.push('link');
    }});
    expect(order).toEqual(['link','queue']);
    expect(repository.createdJobs[0]?.id).toBe('retry-step-job');
  });

  it('agent page skeletonはstep linkを永続化してからqueueへdispatchする', async () => {
    const repository = new FakeEpisodePageSkeletonRepository();
    const queue = new FakeSkeletonQueue();
    const service = new EpisodePageSkeletonService(repository, queue);
    const order: string[] = [];
    const originalEnqueue = queue.enqueue.bind(queue);
    queue.enqueue = async (payload): Promise<EnqueueEpisodePageSkeletonResult> => {
      order.push('queue');
      return originalEnqueue(payload);
    };
    await service.enqueueEpisodePageSkeleton('user-1', 'episode-1', {
      overwriteExisting: false, applyStoryPlan: false, language: 'ja',
    }, null, { reservedJobId: 'agent-step-job', onJobPersisted: async (jobId) => {
      expect(jobId).toBe('agent-step-job'); order.push('link');
    } });
    expect(order).toEqual(['link', 'queue']);
  });
});

function buildJob(overrides: Partial<GenerationJob> = {}): GenerationJob {
  return {
    id: 'job-1',
    userId: 'user-1',
    jobType: 'episode_story_autofill',
    status: 'queued',
    generationMode: null,
    creditCost: 0,
    params: {},
    result: null,
    sqsMessageId: null,
    openaiRequestId: null,
    errorMessage: null,
    retryCount: 0,
    createdAt: now,
    startedAt: null,
    completedAt: null,
    expiresAt: null,
    cancelRequestedAt: null,
    cancelRequestedBy: null,
    cancelledAt: null,
    commitStartedAt: null,
    ...overrides,
  };
}
