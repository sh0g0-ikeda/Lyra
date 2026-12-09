import { ConflictError, ValidationError } from '../../domain/errors/index.js';
import type { AgentWorkActionCommand } from '../../domain/agent/AgentCommand.js';
import type { GenerationJob } from '../../domain/types/job.js';
import type { AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import type { AgentArtifactService } from './AgentArtifactService.js';
import type { AgentWorkActionHandlerPort } from './AgentCreativeToolService.js';
import type { AgentActionExecutionContext, AgentActionExecutionResult } from './AgentOperationService.js';
import type { CreateEpisodeExportRequest, EpisodeExportAccepted, EpisodeExportServicePort, EpisodeExportStatus } from '../export/EpisodeExportService.js';
import type { JobServicePort } from '../job/JobService.js';
import type { PageExportServicePort } from '../page/PageExportService.js';

type SupportedAction = Extract<AgentWorkActionCommand['payload']['action'],
  'export_episode' | 'export_page' | 'show_saved_image' | 'show_page_image' | 'show_entity_images' | 'cancel_job' | 'retry_job' | 'hide_job'>;

export interface AgentJobRetryPort {
  /** Dispatches only an already-approved retry through the existing typed
   * retry workflow. Paid workflows must retain their existing debit/refund fences. */
  retry(input: {
    scope: AgentWorkScope;
    sourceJob: GenerationJob;
    approvedCredits: number;
    context: AgentActionExecutionContext;
  }): Promise<{ jobId: string; durablyLinked?: boolean }>;
}

export interface AgentAssistantAttachmentPort {
  /** Must be idempotent by idempotencyKey and append under the active run lease.
   * A replay may observe the prior message but must not create a duplicate. */
  appendAttachment(input: {
    scope: AgentWorkScope;
    chatId: string;
    runId: string;
    leaseToken: string;
    stepId: string;
    idempotencyKey: string;
    text: string;
    attachmentId: string;
  }): Promise<void>;
}

export interface AgentExportJobToolDependencies {
  episodeExports: Pick<EpisodeExportServicePort, 'createExport' | 'getExport' | 'createDownload'>;
  createLinkedExport?(context: AgentActionExecutionContext, input: CreateEpisodeExportRequest): Promise<EpisodeExportAccepted>;
  pageExports: PageExportServicePort;
  savedEntityImages: { read(scope: AgentWorkScope, entityId: string): Promise<Array<{
    id: string; imageData: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  }>> };
  jobs: Pick<JobServicePort, 'getJob' | 'cancelJob' | 'hideJobFromHistory'>;
  assertJobInWork(scope: AgentWorkScope, jobId: string): Promise<void>;
  retries: AgentJobRetryPort;
  artifacts: Pick<AgentArtifactService, 'get' | 'saveTrustedImage'>;
  messages: AgentAssistantAttachmentPort;
}

const SUPPORTED_ACTIONS: ReadonlySet<SupportedAction> = new Set([
  'export_episode', 'export_page', 'show_saved_image', 'show_page_image', 'show_entity_images', 'cancel_job', 'retry_job', 'hide_job',
]);

/** Bounded adapter for read/export/job controls. It never returns raw buffers,
 * storage keys or provider/job internals to the model-visible step receipt. */
export class AgentExportJobToolService implements AgentWorkActionHandlerPort {
  public constructor(private readonly dependencies: AgentExportJobToolDependencies) {}

  public supports(action: AgentWorkActionCommand['payload']['action']): boolean {
    return SUPPORTED_ACTIONS.has(action as SupportedAction);
  }

  public async execute(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
  ): Promise<AgentActionExecutionResult> {
    const action = context.command.payload.action;
    if (!this.supports(action)) throw new ValidationError(`Agent work action is unavailable: ${action}`);
    switch (action) {
      case 'export_episode': return this.exportEpisode(context, context.command.payload);
      case 'export_page': return this.exportPage(context);
      case 'show_page_image': return this.exportPage(context, true);
      case 'show_entity_images': return this.showEntityImages(context);
      case 'show_saved_image': return this.showSavedImage(context, context.command.payload.artifact_id);
      case 'cancel_job': return this.cancelJob(context, context.command.payload.job_id);
      case 'hide_job': return this.hideJob(context, context.command.payload.job_id);
      case 'retry_job': return this.retryJob(context, context.command.payload.job_id);
      default: throw new ValidationError('Agent export/job action is unavailable');
    }
  }

  private async exportEpisode(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
    payload: Extract<AgentWorkActionCommand['payload'], { action: 'export_episode' }>,
  ): Promise<AgentActionExecutionResult> {
    const linked = context.jobs.at(-1);
    if (linked !== undefined) return this.observeEpisodeExport(context, linked.jobId);
    const input: CreateEpisodeExportRequest = {
        audience: 'mobile',
        format: payload.input.format,
        pageIds: payload.input.page_ids,
        ...(payload.input.filename === undefined ? {} : { filename: payload.input.filename }),
        // Agent steps use their stable proposal-item UUID as both step identity
        // and external export request identity.
        idempotencyKey: context.step.id,
      };
    const accepted = this.dependencies.createLinkedExport === undefined
      ? await this.dependencies.episodeExports.createExport(context.scope.actorUserId, context.command.target_id, input, context.scope.organizationId)
      : await this.dependencies.createLinkedExport(context, input);
    if (accepted.status === 'queued' || accepted.status === 'processing') {
      return { ...waitingJob('export_episode', accepted.jobId, accepted.status),
        ...(this.dependencies.createLinkedExport === undefined ? {} : { durablyLinked: true }) };
    }
    return this.observeEpisodeExport(context, accepted.jobId);
  }

  private async observeEpisodeExport(
    context: AgentActionExecutionContext,
    jobId: string,
  ): Promise<AgentActionExecutionResult> {
    const status = await this.dependencies.episodeExports.getExport(
      context.scope.actorUserId,
      jobId,
      context.scope.organizationId,
      'mobile',
    );
    if (status.status === 'queued' || status.status === 'processing') {
      return waitingJob('export_episode', jobId, status.status);
    }
    if (status.status === 'failed' || status.status === 'canceled') {
      throw new ConflictError('Episode export did not complete');
    }
    return this.completedEpisodeExport(context, status);
  }

  private async completedEpisodeExport(
    context: AgentActionExecutionContext,
    status: EpisodeExportStatus,
  ): Promise<AgentActionExecutionResult> {
    if (status.status !== 'completed' || !status.downloadReady) {
      throw new ConflictError('Episode export download is not ready');
    }
    const download = await this.dependencies.episodeExports.createDownload(
      context.scope.actorUserId,
      status.jobId,
      context.scope.organizationId,
      'mobile',
    );
    return { kind: 'completed', afterRevision: context.expectedRevision, result: {
      workflow: 'export_episode', job_id: status.jobId, status: 'completed',
      filename: status.filename, format: status.format,
      download_url: download.url, download_expires_at: download.expiresAt.toISOString(),
    } };
  }

  private async exportPage(context: AgentActionExecutionContext, displayOnly = false): Promise<AgentActionExecutionResult> {
    const exported = await this.dependencies.pageExports.exportGeneratedImage(
      context.scope.actorUserId,
      context.command.target_id,
      context.scope.organizationId,
      'mobile',
    );
    const artifact = await this.dependencies.artifacts.saveTrustedImage(
      artifactScope(context),
      { clientRequestId: context.step.id, data: exported.imageData,
        mimeType: exported.mimeType, purpose: 'composition' },
    );
    await this.appendAttachment(context, artifact.id, displayOnly ? '現在のページ画像です。' : 'ページ画像を書き出しました。');
    return { kind: 'completed', afterRevision: context.expectedRevision,
      result: { workflow: displayOnly ? 'show_page_image' : 'export_page', page_id: context.command.target_id, artifact_id: artifact.id } };
  }

  private async showEntityImages(context: AgentActionExecutionContext): Promise<AgentActionExecutionResult> {
    const images = await this.dependencies.savedEntityImages.read(context.scope, context.command.target_id);
    const artifactIds: string[] = [];
    for (const image of images.slice(0, 4)) {
      const artifact = await this.dependencies.artifacts.saveTrustedImage(artifactScope(context), {
        clientRequestId: imageRequestId(context.step.id, image.id), data: image.imageData,
        mimeType: image.mimeType, purpose: 'character',
      });
      await this.appendAttachment(context, artifact.id, '現在のキャラ参考画像です。');
      artifactIds.push(artifact.id);
    }
    return { kind: 'completed', afterRevision: context.expectedRevision,
      result: { workflow: 'show_entity_images', entity_id: context.command.target_id, artifact_ids: artifactIds, image_count: images.length } };
  }

  private async showSavedImage(
    context: AgentActionExecutionContext,
    artifactId: string,
  ): Promise<AgentActionExecutionResult> {
    const artifact = await this.dependencies.artifacts.get(artifactScope(context), artifactId);
    if (artifact.status === 'discarded' || artifact.uploadState !== 'ready'
      || artifact.s3Key === null || artifact.imageUrl === null) {
      throw new ConflictError('Saved image is unavailable');
    }
    await this.appendAttachment(context, artifact.id, '保存済み画像を表示しました。');
    return { kind: 'completed', afterRevision: context.expectedRevision,
      result: { workflow: 'show_saved_image', artifact_id: artifact.id } };
  }

  private async hideJob(context: AgentActionExecutionContext, jobId: string): Promise<AgentActionExecutionResult> {
    await this.dependencies.assertJobInWork(context.scope, jobId);
    await this.dependencies.jobs.hideJobFromHistory(context.scope.actorUserId, jobId, context.scope.organizationId);
    return { kind: 'completed', afterRevision: context.expectedRevision,
      result: { workflow: 'hide_job', job_id: jobId, hidden: true } };
  }

  private async cancelJob(
    context: AgentActionExecutionContext,
    jobId: string,
  ): Promise<AgentActionExecutionResult> {
    await this.dependencies.assertJobInWork(context.scope, jobId);
    const cancelled = await this.dependencies.jobs.cancelJob(
      context.scope.actorUserId,
      jobId,
      context.scope.organizationId,
    );
    return { kind: 'completed', afterRevision: context.expectedRevision,
      result: { workflow: 'cancel_job', job_id: cancelled.id, status: cancelled.status } };
  }

  private async retryJob(
    context: AgentActionExecutionContext,
    sourceJobId: string,
  ): Promise<AgentActionExecutionResult> {
    await this.dependencies.assertJobInWork(context.scope, sourceJobId);
    const linked = context.jobs.at(-1);
    if (linked !== undefined) return this.observeRetry(context, linked.jobId);
    const sourceJob = await this.dependencies.jobs.getJob(
      context.scope.actorUserId,
      sourceJobId,
      context.scope.organizationId,
    );
    if (sourceJob.status === 'queued' || sourceJob.status === 'processing') {
      return waitingJob('retry_job', sourceJob.id, sourceJob.status);
    }
    if (sourceJob.status === 'completed') {
      return completedJob(context, 'retry_job', sourceJob);
    }
    if (sourceJob.status !== 'failed') throw new ConflictError('Job cannot be retried');
    if (sourceJob.creditCost > context.item.amountCredits) {
      throw new ConflictError('Paid retry approval is insufficient');
    }
    const retry = await this.dependencies.retries.retry({
      scope: context.scope,
      sourceJob,
      approvedCredits: context.item.amountCredits,
      context,
    });
    return { ...waitingJob('retry_job', retry.jobId, 'queued'),
      ...(retry.durablyLinked === true ? { durablyLinked: true } : {}) };
  }

  private async observeRetry(
    context: AgentActionExecutionContext,
    jobId: string,
  ): Promise<AgentActionExecutionResult> {
    await this.dependencies.assertJobInWork(context.scope, jobId);
    const job = await this.dependencies.jobs.getJob(
      context.scope.actorUserId,
      jobId,
      context.scope.organizationId,
    );
    if (job.status === 'queued' || job.status === 'processing') return waitingJob('retry_job', job.id, job.status);
    if (job.status !== 'completed') throw new ConflictError('Retried job did not complete');
    return completedJob(context, 'retry_job', job);
  }

  private appendAttachment(
    context: AgentActionExecutionContext,
    attachmentId: string,
    text: string,
  ): Promise<void> {
    return this.dependencies.messages.appendAttachment({
      scope: context.scope,
      chatId: context.chat.id,
      runId: context.claim.run.id,
      leaseToken: context.claim.leaseToken,
      stepId: context.step.id,
      idempotencyKey: context.step.idempotencyKey,
      text,
      attachmentId,
    });
  }
}

function imageRequestId(stepId: string, imageId: string): string {
  const hex = createHash('sha256').update(`${stepId}:${imageId}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function artifactScope(context: AgentActionExecutionContext): AgentWorkScope & { chatId: string } {
  return { ...context.scope, chatId: context.chat.id };
}

function waitingJob(
  workflow: 'export_episode' | 'retry_job',
  jobId: string,
  status: 'queued' | 'processing',
): AgentActionExecutionResult {
  return { kind: 'waiting_job', jobId, ...(workflow === 'export_episode' ? { jobKind: 'episode_export' as const } : {}),
    result: { workflow, job_id: jobId, status } };
}

function completedJob(
  context: AgentActionExecutionContext,
  workflow: 'retry_job',
  job: GenerationJob,
): AgentActionExecutionResult {
  return { kind: 'completed', afterRevision: context.expectedRevision,
    result: { workflow, job_id: job.id, status: job.status } };
}
import { createHash } from 'node:crypto';
