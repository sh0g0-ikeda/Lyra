import { randomUUID } from 'node:crypto';
import { AppError, ConfigurationError, ConflictError } from '../../domain/errors/index.js';
import type { AppLanguage } from '../../domain/types/language.js';
import {
  isUniqueViolation,
  type GenerationJobCapacityLimits,
  type GenerationJob,
  type GenerationJobRepository,
} from '../../repositories/GenerationJobRepository.js';
import {
  DEFAULT_EPISODE_LONG_JOB_ACTIVE_JOB_LIMITS,
  EPISODE_LONG_JOB_ACTIVE_JOB_TYPES,
  EPISODE_LONG_JOB_STALE_AFTER_MS,
} from '../../domain/constants/generation.js';
import type { EpisodePageSkeletonQueuePort } from './EpisodePageSkeletonQueue.js';
import {
  EPISODE_LONG_JOB_STALE_ERROR_MESSAGE,
  isStaleEpisodeLongJob,
} from './EpisodeLongJobStalePolicy.js';
import { MAX_NEW_EPISODE_PAGES } from '../../../packages/api-contract/src/episodePageLimits.js';

export interface EpisodePageSkeletonJobRepository
  extends Pick<GenerationJobRepository, 'create' | 'findByIdAndUserId' | 'attachQueueMessageId' | 'markFailed'> {
  finalizeCancellation(jobId: string): Promise<boolean>;
  findActiveEpisodePageSkeletonJob(
    userId: string,
    episodeId: string,
    organizationId?: string | null,
  ): Promise<GenerationJob | null>;
}

export interface EnqueueEpisodePageSkeletonInput {
  applyProductionNotes?: boolean;
  overwriteExisting: boolean;
  preserveGeneratedImages?: boolean;
  applyStoryPlan: boolean;
  language: AppLanguage;
}

export interface EnqueueEpisodePageSkeletonResult {
  jobId: string;
}

export interface EpisodePageSkeletonAgentAdmission {
  reservedJobId: string;
  onJobPersisted(jobId: string): Promise<void>;
}

export interface EpisodePageSkeletonServicePort {
  enqueueEpisodePageSkeleton(
    userId: string,
    episodeId: string,
    input: EnqueueEpisodePageSkeletonInput,
    organizationId?: string | null,
    agentAdmission?: EpisodePageSkeletonAgentAdmission,
  ): Promise<EnqueueEpisodePageSkeletonResult>;
}

/**
 * Queues page skeleton generation so long story AI calls do not hold an HTTP
 * request open and produce 504s.
 */
export class EpisodePageSkeletonService implements EpisodePageSkeletonServicePort {
  public constructor(
    private readonly generationJobRepository: EpisodePageSkeletonJobRepository,
    private readonly queue: EpisodePageSkeletonQueuePort,
    private readonly episodeLongJobStaleAfterMs: number = EPISODE_LONG_JOB_STALE_AFTER_MS,
    private readonly now: () => number = () => Date.now(),
    private readonly capacityLimits: GenerationJobCapacityLimits = {
      perUser: DEFAULT_EPISODE_LONG_JOB_ACTIVE_JOB_LIMITS.PER_USER,
      global: DEFAULT_EPISODE_LONG_JOB_ACTIVE_JOB_LIMITS.GLOBAL,
      jobTypes: EPISODE_LONG_JOB_ACTIVE_JOB_TYPES,
    },
  ) {}

  public async enqueueEpisodePageSkeleton(
    userId: string,
    episodeId: string,
    input: EnqueueEpisodePageSkeletonInput,
    organizationId: string | null = null,
    agentAdmission?: EpisodePageSkeletonAgentAdmission,
  ): Promise<EnqueueEpisodePageSkeletonResult> {
    if (agentAdmission !== undefined) {
      const existing = await this.generationJobRepository.findByIdAndUserId(
        agentAdmission.reservedJobId, userId, organizationId,
      );
      if (existing !== null) {
        if (existing.jobType !== 'episode_page_skeleton' || existing.params.episode_id !== episodeId) {
          throw new ConflictError('Agent page skeleton job ID was reused');
        }
        await agentAdmission.onJobPersisted(existing.id);
        if (existing.status === 'queued' && existing.sqsMessageId === null) {
          try { await this.enqueuePersistedJob(existing.id); }
          catch { /* The committed agent link remains eligible for dispatch recovery. */ }
        }
        return { jobId: existing.id };
      }
    }
    await this.ensureNoActiveJob(userId, episodeId, organizationId);

    const reservedJobId = agentAdmission?.reservedJobId ?? randomUUID();
    let createdJobId: string | null = null;
    let agentLinked = false;

    try {
      const job = await this.generationJobRepository.create({
        id: reservedJobId,
        userId,
        organizationId,
        jobType: 'episode_page_skeleton',
        generationMode: null,
        creditCost: 0,
        params: {
          episode_id: episodeId,
          overwrite_existing: input.overwriteExisting,
          preserve_generated_images: input.overwriteExisting && input.preserveGeneratedImages === true,
          apply_story_plan: false,
          language: input.language,
          organization_id: organizationId,
          max_new_page_count: MAX_NEW_EPISODE_PAGES,
          ...(input.applyProductionNotes === true ? { production_notes_version: 'v1' } : {}),
        },
        capacityLimits: this.capacityLimits,
      });
      createdJobId = job.id;
      await agentAdmission?.onJobPersisted(job.id);
      agentLinked = agentAdmission !== undefined;
      await this.enqueuePersistedJob(job.id);

      return { jobId: job.id };
    } catch (error) {
      // A committed agent link owns recovery. Preserve queued state if SQS
      // acceptance is unknown; recovery resends this same idempotent job ID.
      if (agentLinked && createdJobId !== null) return { jobId: createdJobId };
      if (createdJobId !== null) {
        await this.generationJobRepository.markFailed(
          createdJobId,
          'Failed to enqueue episode page skeleton job',
        );
      }

      if (error instanceof AppError) {
        throw error;
      }

      if (isUniqueViolation(error)) {
        throw new ConflictError('Episode page skeleton generation is already queued or processing');
      }

      throw new ConfigurationError('Failed to enqueue episode page skeleton job');
    }
  }

  private async enqueuePersistedJob(jobId: string): Promise<void> {
    const enqueueResult = await this.queue.enqueue({ jobId });
    if (enqueueResult.messageId !== null) await this.persistQueueMessageId(jobId, enqueueResult.messageId);
  }

  private async ensureNoActiveJob(userId: string, episodeId: string, organizationId: string | null): Promise<void> {
    const activeJob = await this.generationJobRepository.findActiveEpisodePageSkeletonJob(
      userId,
      episodeId,
      organizationId,
    );
    if (activeJob === null) {
      return;
    }

    if (isStaleEpisodeLongJob(activeJob, this.now(), this.episodeLongJobStaleAfterMs)) {
      if (activeJob.cancelRequestedAt !== null && activeJob.commitStartedAt === null) {
        const cancelled = await this.generationJobRepository.finalizeCancellation(activeJob.id);
        if (cancelled) {
          return;
        }
      }
      const recovered = await this.generationJobRepository.markFailed(
        activeJob.id,
        EPISODE_LONG_JOB_STALE_ERROR_MESSAGE,
      );
      if (recovered) {
        return;
      }
    }

    throw new ConflictError('Episode page skeleton generation is already queued or processing');
  }

  private async persistQueueMessageId(jobId: string, messageId: string): Promise<void> {
    try {
      await this.generationJobRepository.attachQueueMessageId(jobId, messageId);
    } catch {
      // The queue already accepted the job. Missing metadata must not turn the
      // accepted background task into a user-visible enqueue failure.
    }
  }
}
