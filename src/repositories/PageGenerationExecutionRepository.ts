import { CANONICAL_REPOSITORY_SCHEMA_PROFILE, type RepositorySchemaProfile } from './RepositorySchemaProfile.js';
﻿import type { QueryResultRow } from 'pg';
import type { PageStatus } from '../domain/types/page.js';
import { toImageProvenanceRecord, type ImageProvenance } from '../domain/generation/ImageAccessPolicy.js';
import type { GenerationJob } from '../domain/types/job.js';
import type { PageGenerationInputSnapshot, PageGenerationMode } from '../domain/types/pageGeneration.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import { sanitizePersistedErrorMessage } from '../lib/errorSanitizer.js';
import { buildPersistedPromptDiagnostics } from '../lib/promptDiagnostics.js';
import { STORED_RASTER_IMAGE_MAX_BYTES } from '../domain/generation/RasterImageInput.js';
import {
  enqueueTerminalGenerationJobNotificationAfterRegistryLock,
  lockMobilePushTokenRegistryForTerminalSettlement,
} from './PushNotificationOutboxRepository.js';
import type {
  PageGenerationStageTimingsMs,
  PagePromptCompilationMetadata,
} from '../services/page/PageGenerationWorkerService.js';

export interface CompletePageGenerationInput extends ImageProvenance {
  jobId: string;
  userId: string;
  organizationId?: string | null;
  pageId: string;
  generationMode: PageGenerationMode;
  requestKind: 'initial' | 'regenerate';
  s3Key: string;
  cdnUrl: string;
  generatedAt: string;
  costUsd: number | null;
  openaiRequestId: string | null;
  providerPromptSha256?: string;
  providerPromptBytes?: number;
  promptMetadata: PagePromptCompilationMetadata;
  stageTimingsMs?: PageGenerationStageTimingsMs;
  artifactMimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  artifactSizeBytes?: number;
  artifactThumbnailS3Key?: string;
  agentCandidate?: { artifactId:string; chatId:string; runId:string; stepId:string; workId:string; targetRevision:string; sourceArtifactIds:string[]; regenerationCount:number; previousStatus:PageStatus; previousGenerationMode:PageGenerationMode|null };
}

export interface FailPageGenerationInput {
  jobId: string;
  userId: string;
  organizationId?: string | null;
  errorMessage: string;
  pageId?: string;
  previousStatus?: PageStatus;
  previousGenerationMode?: PageGenerationMode | null;
  staleBefore?: Date;
}

export interface TouchPageGenerationProgressInput {
  jobId: string;
  userId: string;
  message: string;
  updatedAt: string;
}

export interface SavePageGenerationInputSnapshotInput {
  jobId: string;
  userId: string;
  snapshot: PageGenerationInputSnapshot;
  savedAt: string;
}

export interface PageGenerationExecutionRepository {
  claimQueuedPageGenerationJob(jobId: string): Promise<GenerationJob | null>;
  findPageGenerationJob(jobId: string): Promise<GenerationJob | null>;
  touchPageGenerationProgress(input: TouchPageGenerationProgressInput): Promise<boolean>;
  savePageGenerationInputSnapshot(input: SavePageGenerationInputSnapshotInput): Promise<boolean>;
  completePageGeneration(input: CompletePageGenerationInput): Promise<boolean>;
  failPageGeneration(input: FailPageGenerationInput): Promise<boolean>;
}

interface GenerationJobRow extends QueryResultRow {
  id: string;
  user_id: string;
  organization_id: string | null;
  job_type: GenerationJob['jobType'];
  status: GenerationJob['status'];
  generation_mode: string | null;
  credit_cost: number;
  params: unknown;
  result: unknown;
  sqs_message_id: string | null;
  openai_request_id: string | null;
  error_message: string | null;
  retry_count: number;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  expires_at: Date | null;
  cancel_requested_at: Date | null;
  cancel_requested_by: string | null;
  cancelled_at: Date | null;
  commit_started_at: Date | null;
}

interface PageUpdateRow extends QueryResultRow {
  id: string;
}

export class PostgresPageGenerationExecutionRepository implements PageGenerationExecutionRepository {
  public constructor(
    private readonly client: DatabaseClient & TransactionRunner,
    private readonly schemaProfile: RepositorySchemaProfile = CANONICAL_REPOSITORY_SCHEMA_PROFILE,
  ) {}

  public async claimQueuedPageGenerationJob(jobId: string): Promise<GenerationJob | null> {
    const result = await this.client.query<GenerationJobRow>(
      `
      UPDATE generation_jobs
      SET status = 'processing',
          started_at = COALESCE(started_at, NOW()),
          error_message = NULL
      WHERE id = $1
        AND job_type = 'page_generate'
        AND status = 'queued'
        AND cancel_requested_at IS NULL
      RETURNING *
      `,
      [jobId],
    );

    return result.rows[0] === undefined ? null : mapGenerationJobRow(result.rows[0]);
  }

  public async findPageGenerationJob(jobId: string): Promise<GenerationJob | null> {
    const result = await this.client.query<GenerationJobRow>(
      `
      SELECT *
      FROM generation_jobs
      WHERE id = $1
        AND job_type = 'page_generate'
      `,
      [jobId],
    );

    return result.rows[0] === undefined ? null : mapGenerationJobRow(result.rows[0]);
  }

  public async touchPageGenerationProgress(input: TouchPageGenerationProgressInput): Promise<boolean> {
    const result = await this.client.query<GenerationJobRow>(
      `
      UPDATE generation_jobs
      SET result = COALESCE(result, '{}'::jsonb) || jsonb_build_object(
            'progress_message', $3::text,
            'progress_updated_at', $4::text
          )
      WHERE id = $1
        AND user_id = $2
        AND job_type = 'page_generate'
        AND status = 'processing'
        AND cancel_requested_at IS NULL
      RETURNING *
      `,
      [input.jobId, input.userId, input.message, input.updatedAt],
    );

    return (result.rowCount ?? 0) > 0;
  }

  public async savePageGenerationInputSnapshot(input: SavePageGenerationInputSnapshotInput): Promise<boolean> {
    const result = await this.client.query<GenerationJobRow>(
      `
      UPDATE generation_jobs
      SET result = COALESCE(result, '{}'::jsonb) || jsonb_build_object(
            'input_snapshot', $3::jsonb,
            'input_snapshot_saved_at', $4::text,
            -- Retries replace the diagnostic snapshot, but must not erase the
            -- sole deletion inventory for an earlier reference. Keep only the
            -- distinct entity/key pairs, never old prompts, names or dialogue.
            'retained_input_references', (
              SELECT COALESCE(jsonb_agg(reference_record
                ORDER BY reference_record->>'entityId', reference_record->>'s3Key'), '[]'::jsonb)
              FROM (
                SELECT DISTINCT jsonb_build_object(
                  'entityId', reference_image->>'entityId',
                  's3Key', reference_image->>'s3Key'
                ) AS reference_record
                FROM jsonb_array_elements(
                  CASE WHEN jsonb_typeof(result->'retained_input_references') = 'array'
                    THEN result->'retained_input_references' ELSE '[]'::jsonb END
                  || CASE WHEN jsonb_typeof(result->'input_snapshot'->'references') = 'array'
                    THEN result->'input_snapshot'->'references' ELSE '[]'::jsonb END
                  || CASE WHEN jsonb_typeof($3::jsonb->'references') = 'array'
                    THEN $3::jsonb->'references' ELSE '[]'::jsonb END
                ) AS reference_image
                WHERE jsonb_typeof(reference_image->'entityId') = 'string'
                  AND jsonb_typeof(reference_image->'s3Key') = 'string'
              ) AS reference_records
            )
          )
      WHERE id = $1
        AND user_id = $2
        AND job_type = 'page_generate'
        AND status = 'processing'
        AND cancel_requested_at IS NULL
        AND COALESCE(jsonb_typeof(result->'retained_input_references'), 'null') IN ('null', 'array')
        AND COALESCE(jsonb_typeof(result->'input_snapshot'->'references'), 'null') IN ('null', 'array')
      RETURNING *
      `,
      [input.jobId, input.userId, JSON.stringify(input.snapshot), input.savedAt],
    );

    return (result.rowCount ?? 0) > 0;
  }

  public async completePageGeneration(input: CompletePageGenerationInput): Promise<boolean> {
    return this.client.transaction(async (transactionClient) => {
      await lockMobilePushTokenRegistryForTerminalSettlement(transactionClient);
      if (input.agentCandidate !== undefined) {
        if (input.artifactMimeType === undefined || input.artifactSizeBytes === undefined || input.artifactThumbnailS3Key === undefined
          || input.artifactSizeBytes < 1 || input.artifactSizeBytes > STORED_RASTER_IMAGE_MAX_BYTES) return false;
        // Lock and validate every participant before the first write. Returning
        // false after a partial update would commit a released page with no
        // durable artifact/job receipt.
        const locked = await transactionClient.query<GenerationJobRow>(
          `SELECT job.* FROM generation_jobs job
           JOIN agent_image_artifacts artifact ON artifact.id=$3::uuid
           JOIN pages page ON page.id=$4::uuid
           WHERE job.id=$1::uuid AND job.user_id=$2::uuid AND job.job_type='page_generate'
             AND job.status='processing' AND job.cancel_requested_at IS NULL AND job.cancelled_at IS NULL AND job.commit_started_at IS NOT NULL
             AND artifact.chat_id=$5::uuid AND artifact.run_id=$6::uuid AND artifact.step_id=$7::uuid
             AND artifact.work_id=$8::uuid AND artifact.owner_user_id=$2::uuid
             AND artifact.organization_id IS NOT DISTINCT FROM $9::uuid
             AND artifact.status='candidate' AND artifact.target_type='page' AND artifact.target_id=$4::uuid
             AND artifact.target_revision=$10 AND artifact.upload_state='ready'
             AND (artifact.generation_job_id IS NULL OR artifact.generation_job_id=$1::uuid)
             AND page.status='generating'
           FOR UPDATE OF job,artifact,page`,
          [input.jobId,input.userId,input.agentCandidate.artifactId,input.pageId,input.agentCandidate.chatId,input.agentCandidate.runId,
            input.agentCandidate.stepId,input.agentCandidate.workId,input.organizationId??null,input.agentCandidate.targetRevision],
        );
        if (locked.rows[0] === undefined) return false;
        await transactionClient.query<PageUpdateRow>(
          `UPDATE pages SET status=$2::text,generation_mode=$3::text,updated_at=NOW() WHERE id=$1::uuid`,
          [input.pageId,input.agentCandidate.previousStatus,input.agentCandidate.previousGenerationMode],
        );
        await transactionClient.query<PageUpdateRow>(
          `UPDATE agent_image_artifacts SET generation_job_id=$2::uuid,s3_key=$3::text,mime_type=$4,size_bytes=$5,
             thumbnail_s3_key=$7::text,provenance=provenance || $6::jsonb,updated_at=NOW()
           WHERE id=$1::uuid RETURNING id`,
          [input.agentCandidate.artifactId,input.jobId,input.s3Key,input.artifactMimeType,input.artifactSizeBytes,
            JSON.stringify({
              ingest_trust:'trusted_saved',cdn_url:input.cdnUrl,generation_mode:input.generationMode,generated_at:input.generatedAt,
              ...toImageProvenanceRecord(input),
            }),input.artifactThumbnailS3Key],
        );
        const result = await transactionClient.query<GenerationJobRow>(
          `UPDATE generation_jobs SET status='completed',result=COALESCE(result,'{}'::jsonb)||$3::jsonb,
             openai_request_id=$4::text,completed_at=NOW()
           WHERE id=$1::uuid AND user_id=$2::uuid RETURNING *`,
          [input.jobId,input.userId,JSON.stringify({agent_candidate:true,artifact_id:input.agentCandidate.artifactId,
            s3_key:input.s3Key,cdn_url:input.cdnUrl,...toImageProvenanceRecord(input)}),input.openaiRequestId],
        );
        const completed = result.rows[0];
        if (completed === undefined) throw new Error('Failed to persist agent page candidate completion');
        await enqueueTerminalGenerationJobNotificationAfterRegistryLock(transactionClient,completed,'completed',this.schemaProfile);
        return true;
      }
      const pageUpdate = await transactionClient.query<PageUpdateRow>(
        `
        UPDATE pages
        SET generated_image = jsonb_build_object(
              's3_key', $3::text,
              'cdn_url', $4::text,
              'generation_mode', $5::text,
              'generated_at', $6::text
            ) || $8::jsonb,
            generation_mode = $5::text,
            status = 'generated',
            updated_at = NOW()
        FROM episodes
        INNER JOIN chapters ON chapters.id = episodes.chapter_id
        INNER JOIN works ON works.id = chapters.work_id
        WHERE pages.id = $1
          AND pages.episode_id = episodes.id
          AND (
            ($7::uuid IS NULL AND works.user_id = $2 AND works.organization_id IS NULL)
            OR (
            $7::uuid IS NOT NULL
            AND works.organization_id = $7::uuid
            AND EXISTS (
              SELECT 1
              FROM organization_members
              WHERE organization_members.organization_id = works.organization_id
                AND organization_members.user_id = $2
                AND organization_members.status = 'active'
            )
          )
          )
        RETURNING pages.id
        `,
        [
          input.pageId,
          input.userId,
          input.s3Key,
          input.cdnUrl,
          input.generationMode,
          input.generatedAt,
          input.organizationId ?? null,
          JSON.stringify(toImageProvenanceRecord(input)),
        ],
      );

      if ((pageUpdate.rowCount ?? 0) === 0) {
        return false;
      }

      const jobUpdate = await transactionClient.query<GenerationJobRow>(
        `
        UPDATE generation_jobs
        SET status = 'completed',
            result = COALESCE(result, '{}'::jsonb) || $3::jsonb,
            openai_request_id = $4::text,
            completed_at = NOW()
        WHERE id = $1
          AND user_id = $2
          AND status = 'processing'
          AND cancel_requested_at IS NULL
          AND cancelled_at IS NULL
          AND commit_started_at IS NOT NULL
        RETURNING *
        `,
        [
          input.jobId,
          input.userId,
          JSON.stringify({
            s3_key: input.s3Key,
            cdn_url: input.cdnUrl,
            generation_mode: input.generationMode,
            request_kind: input.requestKind,
            cost_usd: input.costUsd,
            ...toImageProvenanceRecord(input),
            ...buildPromptMetadataDiagnostics(input.promptMetadata),
            ...buildProviderPromptDiagnostics(input),
            compiled_prompt_used: input.promptMetadata.compiledPromptUsed,
            prompt_compiler_provider: input.promptMetadata.promptCompilerProvider,
            compiler_model: input.promptMetadata.compilerModel,
            compiler_prompt_version: input.promptMetadata.compilerPromptVersion,
            compiler_error: input.promptMetadata.compilerError,
            stage_timings_ms: input.stageTimingsMs ?? null,
          }),
          input.openaiRequestId,
        ],
      );

      const completedJob = jobUpdate.rows[0];
      if (completedJob === undefined) {
        throw new Error('Failed to update generation job completion state');
      }

      await enqueueTerminalGenerationJobNotificationAfterRegistryLock(
        transactionClient,
        completedJob,
        'completed',
        this.schemaProfile,
      );

      return true;
    });
  }

  public async failPageGeneration(input: FailPageGenerationInput): Promise<boolean> {
    const persistedErrorMessage = sanitizePersistedErrorMessage(input.errorMessage, 'Page generation failed');
    return this.client.transaction(async (transactionClient) => {
      await lockMobilePushTokenRegistryForTerminalSettlement(transactionClient);
      const jobUpdate = await transactionClient.query<GenerationJobRow>(
        `
        UPDATE generation_jobs
        SET status = 'failed',
            error_message = $3,
            completed_at = NOW()
        WHERE id = $1
          AND user_id = $2
          AND status IN ('queued', 'processing')
          AND cancel_requested_at IS NULL
          AND cancelled_at IS NULL
          AND (
            $4::timestamptz IS NULL
            OR (
              status = 'queued'
              AND created_at < $4::timestamptz
            )
            OR (
              status = 'processing'
              AND COALESCE(
                CASE
                  WHEN result->>'progress_updated_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?Z$'
                  THEN (result->>'progress_updated_at')::timestamptz
                  ELSE NULL
                END,
                started_at,
                created_at
              ) < $4::timestamptz
            )
          )
        RETURNING *
        `,
        [input.jobId, input.userId, persistedErrorMessage, input.staleBefore?.toISOString() ?? null],
      );

      const failedJob = jobUpdate.rows[0];
      if (failedJob === undefined) {
        return false;
      }

      if (
        input.pageId !== undefined &&
        input.previousStatus !== undefined &&
        input.previousGenerationMode !== undefined
      ) {
        await transactionClient.query<PageUpdateRow>(
          `
          UPDATE pages
          SET status = $3::text,
              generation_mode = $4::text,
              updated_at = NOW()
          FROM episodes
          INNER JOIN chapters ON chapters.id = episodes.chapter_id
          INNER JOIN works ON works.id = chapters.work_id
          WHERE pages.id = $1
            AND pages.episode_id = episodes.id
            AND (
              ($5::uuid IS NULL AND works.user_id = $2 AND works.organization_id IS NULL)
              OR (
            $5::uuid IS NOT NULL
            AND works.organization_id = $5::uuid
            AND EXISTS (
              SELECT 1
              FROM organization_members
              WHERE organization_members.organization_id = works.organization_id
                AND organization_members.user_id = $2
                AND organization_members.status = 'active'
            )
          )
            )
          RETURNING pages.id
          `,
          [
            input.pageId,
            input.userId,
            input.previousStatus,
            input.previousGenerationMode,
            input.organizationId ?? null,
          ],
        );
      }

      await enqueueTerminalGenerationJobNotificationAfterRegistryLock(
        transactionClient,
        failedJob,
        'failed',
        this.schemaProfile,
      );

      return true;
    });
  }
}

function mapGenerationJobRow(row: GenerationJobRow): GenerationJob {
  return {
    id: row.id,
    userId: row.user_id,
    organizationId: row.organization_id,
    jobType: row.job_type,
    status: row.status,
    generationMode: toPageGenerationMode(row.generation_mode),
    creditCost: row.credit_cost,
    params: toJsonObject(row.params),
    result: row.result === null ? null : toJsonObject(row.result),
    sqsMessageId: row.sqs_message_id,
    openaiRequestId: row.openai_request_id,
    errorMessage: row.error_message,
    retryCount: row.retry_count,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    expiresAt: row.expires_at,
    cancelRequestedAt: row.cancel_requested_at,
    cancelRequestedBy: row.cancel_requested_by,
    cancelledAt: row.cancelled_at,
    commitStartedAt: row.commit_started_at,
  };
}

function toPageGenerationMode(value: string | null): PageGenerationMode | null {
  return value === 'standard' || value === 'thinking' ? value : null;
}

function toJsonObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function buildPromptMetadataDiagnostics(
  metadata: PagePromptCompilationMetadata,
): Record<string, string | number> {
  const draftPrompt = buildPersistedPromptDiagnostics(metadata.draftPrompt);
  const compiledBrief = buildPersistedPromptDiagnostics(metadata.compilerBrief);
  const compiledPrompt = buildPersistedPromptDiagnostics(metadata.compiledPrompt);

  return {
    draft_prompt_sha256: draftPrompt.sha256,
    draft_prompt_bytes: draftPrompt.bytes,
    compiled_brief_sha256: compiledBrief.sha256,
    compiled_brief_bytes: compiledBrief.bytes,
    compiled_prompt_sha256: compiledPrompt.sha256,
    compiled_prompt_bytes: compiledPrompt.bytes,
  };
}

function buildProviderPromptDiagnostics(
  input: CompletePageGenerationInput,
): Record<string, string | number> {
  if (input.providerPromptSha256 === undefined || input.providerPromptBytes === undefined) {
    return {};
  }

  return {
    provider_prompt_sha256: input.providerPromptSha256,
    provider_prompt_bytes: input.providerPromptBytes,
  };
}
