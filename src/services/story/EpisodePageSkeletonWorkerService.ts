import { ConfigurationError } from '../../domain/errors/index.js';
import type { AppLanguage } from '../../domain/types/language.js';
import type { GenerationJob } from '../../domain/types/job.js';
import type {
  EpisodePageSkeletonExecutionRepository,
  LegacyEpisodePageSkeletonCommitPort,
} from '../../repositories/EpisodePageSkeletonExecutionRepository.js';
import { sanitizePersistedErrorMessage } from '../../lib/errorSanitizer.js';
import type { PageServicePort } from '../page/PageService.js';
import type {
  PageSkeletonPageLimitPolicy,
  PageSkeletonServicePort,
} from './PageSkeletonService.js';
import type {
  GenerationJobCancellationControlRepository,
} from '../../repositories/GenerationJobRepository.js';
import { MAX_NEW_EPISODE_PAGES } from '../../../packages/api-contract/src/episodePageLimits.js';
import {
  isOrihimeCreativeBudgetPauseError,
  type OrihimeCreativeJobExecution,
} from '../agent/OrihimeCreativeJobExecution.js';

export interface ProcessEpisodePageSkeletonJobResult {
  status: 'processed' | 'skipped' | 'retry';
  jobStatus?: 'completed' | 'failed' | 'cancelled';
  reason?: string;
}

export interface EpisodePageSkeletonWorkerPort {
  processJob(jobId: string): Promise<ProcessEpisodePageSkeletonJobResult>;
}

export class EpisodePageSkeletonWorkerService implements EpisodePageSkeletonWorkerPort {
  public constructor(
    private readonly repository: EpisodePageSkeletonExecutionRepository,
    private readonly pageSkeletonService: PageSkeletonServicePort,
    _pageService?: PageServicePort,
    private readonly cancellationControl?: GenerationJobCancellationControlRepository,
    private readonly legacyCommit?: LegacyEpisodePageSkeletonCommitPort,
    private readonly orihimeExecution?: Pick<OrihimeCreativeJobExecution, 'run'>,
  ) {}

  public async processJob(jobId: string): Promise<ProcessEpisodePageSkeletonJobResult> {
    const job = await this.repository.claimQueuedEpisodePageSkeletonJob(jobId);
    if (job === null) {
      return { status: 'skipped' };
    }
    if (this.legacyCommit !== undefined) {
      return this.runWithOrihimeExecution(job, () => this.processLegacyJob(job, this.legacyCommit!));
    }
    if (await this.finalizeCancellationIfRequested(job.id)) {
      return { status: 'processed', jobStatus: 'cancelled' };
    }

    const episodeId = readStringParam(job.params, 'episode_id');
    const language = readLanguageParam(job.params, 'language');
    const overwriteExisting = readBooleanParam(job.params, 'overwrite_existing');
    const preserveGeneratedImages = readBooleanParamOrDefault(job.params, 'preserve_generated_images', false);
    const pageLimitPolicy = readPageLimitPolicy(job.params);
    if (
      episodeId === null ||
      language === null ||
      overwriteExisting === null ||
      pageLimitPolicy === null
    ) {
      await this.repository.failEpisodePageSkeleton({
        jobId: job.id,
        userId: job.userId,
        errorMessage: 'Episode page skeleton job is missing required params',
      });
      return { status: 'processed', jobStatus: 'failed' };
    }

    return this.runWithOrihimeExecution(job, async () => {
      try {
      await this.recordProgress(job.id, job.userId, {
        stage: 'started',
        message: 'Generating page skeleton. This process can take around 20 minutes.',
      });
      console.info('episode_page_skeleton_started', {
        jobId: job.id,
        userId: job.userId,
        episodeId,
      });

      const preparation = await this.pageSkeletonService.prepareForEpisode(job.userId, episodeId, {
        overwriteExisting,
        preserveGeneratedImages,
        language,
        allowCompilerFallback: false,
        pageLimitPolicy,
        ...(job.params.production_notes_version === 'v1' ? { applyProductionNotes: true } : {}),
      }, job.organizationId);
      if (await this.finalizeCancellationIfRequested(job.id)) {
        return { status: 'processed', jobStatus: 'cancelled' };
      }
      if (!(await this.beginCommit(job.id))) {
        return { status: 'processed', jobStatus: 'cancelled' };
      }
      const result = await this.pageSkeletonService.persistPreparedForEpisode(preparation);

      // Old queued apply_story_plan=true jobs also remain skeleton-only.
      const completed = await this.repository.completeEpisodePageSkeleton({
        jobId: job.id,
        userId: job.userId,
        result,
        storyPlanApplied: false,
        storyPlanResult: null,
      });
      if (!completed) {
        throw new ConfigurationError('Page skeleton terminal state could not be committed');
      }
      console.info('episode_page_skeleton_completed', {
        jobId: job.id,
        userId: job.userId,
        episodeId,
        pagesCreated: result.pagesCreated,
        panelsCreated: result.panelsCreated,
        storyPlanApplied: false,
      });
      return { status: 'processed', jobStatus: 'completed' };
      } catch (error) {
      if (isOrihimeCreativeBudgetPauseError(error)) throw error;
      if (await this.finalizeCancellationIfRequested(job.id)) {
        return { status: 'processed', jobStatus: 'cancelled' };
      }
      console.warn('episode_page_skeleton_failed', {
        jobId: job.id,
        userId: job.userId,
        episodeId,
        reason: sanitizePersistedErrorMessage(error, 'Episode page skeleton failed'),
      });
      await this.repository.failEpisodePageSkeleton({
        jobId: job.id,
        userId: job.userId,
        errorMessage: sanitizePersistedErrorMessage(error, 'Episode page skeleton failed'),
      });
      return { status: 'processed', jobStatus: 'failed' };
      }
    });
  }

  private async processLegacyJob(
    job: GenerationJob,
    commit: LegacyEpisodePageSkeletonCommitPort,
  ): Promise<ProcessEpisodePageSkeletonJobResult> {
    try {
      const initial = await commit.settleEpisodePageSkeletonAttempt(job);
      if (initial === 'cancelled' || initial === 'failed') return { status: 'processed', jobStatus: initial };
      if (initial !== 'active') return { status: 'skipped' };
      const episodeId = readStringParam(job.params, 'episode_id');
      const language = readLanguageParam(job.params, 'language');
      const overwriteExisting = readBooleanParam(job.params, 'overwrite_existing');
      const preserveGeneratedImages = readBooleanParamOrDefault(job.params, 'preserve_generated_images', false);
      const pageLimitPolicy = readPageLimitPolicy(job.params);
      if (episodeId === null || language === null || overwriteExisting === null || pageLimitPolicy === null) {
        throw new ConfigurationError('Episode page skeleton job is missing required params');
      }
      // Provider, repair and schema validation finish before the DB transaction.
      const preparation = await this.pageSkeletonService.prepareForEpisode(job.userId, episodeId, {
        overwriteExisting, preserveGeneratedImages, language, allowCompilerFallback: false, pageLimitPolicy,
        ...(job.params.production_notes_version === 'v1' ? { applyProductionNotes: true } : {}),
      }, job.organizationId);
      await commit.commitPreparedEpisodePageSkeleton(job, preparation);
      return { status: 'processed', jobStatus: 'completed' };
    } catch (error: unknown) {
      if (isOrihimeCreativeBudgetPauseError(error)) throw error;
      const settlement = await commit.settleEpisodePageSkeletonAttempt(job,
        sanitizePersistedErrorMessage(error, 'Episode page skeleton failed'));
      if (settlement === 'failed' || settlement === 'cancelled') return { status: 'processed', jobStatus: settlement };
      return { status: 'skipped' };
    }
  }

  private async runWithOrihimeExecution(
    job: GenerationJob,
    operation: () => Promise<ProcessEpisodePageSkeletonJobResult>,
  ): Promise<ProcessEpisodePageSkeletonJobResult> {
    if (this.orihimeExecution === undefined) return operation();
    const outcome = await this.orihimeExecution.run(job, operation);
    return outcome.status === 'deferred'
      ? { status: 'retry', reason: 'Orihime creative job is waiting for budget' }
      : outcome.value;
  }

  private async finalizeCancellationIfRequested(jobId: string): Promise<boolean> {
    return this.cancellationControl?.finalizeCancellation(jobId) ?? false;
  }

  private async beginCommit(jobId: string): Promise<boolean> {
    if (this.cancellationControl === undefined) {
      return true;
    }
    if (await this.cancellationControl.beginCommit(jobId)) {
      return true;
    }
    if (await this.cancellationControl.finalizeCancellation(jobId)) {
      return false;
    }
    throw new ConfigurationError('Page skeleton commit gate could not be acquired');
  }

  private async recordProgress(
    jobId: string,
    userId: string,
    progress: { stage: string; message: string },
  ): Promise<void> {
    try {
      await this.repository.updateEpisodePageSkeletonProgress({
        jobId,
        userId,
        stage: progress.stage,
        message: progress.message,
      });
    } catch (error) {
      console.warn('episode_page_skeleton_progress_update_failed', {
        jobId,
        reason: sanitizePersistedErrorMessage(error, 'Progress update failed'),
      });
    }
  }
}

function readStringParam(params: Record<string, unknown>, key: string): string | null {
  const value = params[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readLanguageParam(params: Record<string, unknown>, key: string): AppLanguage | null {
  const value = params[key];
  return value === 'ja' || value === 'en' ? value : null;
}

function readBooleanParam(params: Record<string, unknown>, key: string): boolean | null {
  const value = params[key];
  return typeof value === 'boolean' ? value : null;
}

function readBooleanParamOrDefault(params: Record<string, unknown>, key: string, defaultValue: boolean): boolean {
  const value = params[key];
  return typeof value === 'boolean' ? value : defaultValue;
}

function readPageLimitPolicy(params: Record<string, unknown>): PageSkeletonPageLimitPolicy | null {
  if (!Object.prototype.hasOwnProperty.call(params, 'max_new_page_count')) {
    return 'legacy_accepted_job';
  }
  return params.max_new_page_count === MAX_NEW_EPISODE_PAGES ? 'current' : null;
}
