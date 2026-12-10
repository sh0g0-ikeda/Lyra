import { CANONICAL_REPOSITORY_SCHEMA_PROFILE, type RepositorySchemaProfile } from './RepositorySchemaProfile.js';
import type { QueryResultRow } from 'pg';
import { toImageProvenanceRecord, type ImageProvenance } from '../domain/generation/ImageAccessPolicy.js';
import type { GenerationJob } from '../domain/types/job.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import { sanitizePersistedErrorMessage } from '../lib/errorSanitizer.js';
import { ConfigurationError } from '../domain/errors/index.js';
import { STORED_RASTER_IMAGE_MAX_BYTES } from '../domain/generation/RasterImageInput.js';
import { buildPersistedPromptDiagnostics } from '../lib/promptDiagnostics.js';
import {
  enqueueTerminalGenerationJobNotificationAfterRegistryLock,
  lockMobilePushTokenRegistryForTerminalSettlement,
} from './PushNotificationOutboxRepository.js';

export interface CompleteEntityGenerationInput extends ImageProvenance {
  jobId: string;
  userId: string;
  structuredFields: Record<string, unknown>;
  candidates: Array<{
    refId: string;
    artifactId?: string;
    s3Key: string;
    cdnUrl: string;
    thumbnailS3Key?: string;
    mimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
    sizeBytes?: number;
  }>;
  compiledBrief: string;
  compiledPrompt: string;
  openaiRequestId: string | null;
  costUsd: number | null;
  compiledPromptUsed: boolean;
  promptCompilerProvider: 'openai' | 'none';
  compilerModel: string | null;
  compilerPromptVersion: string | null;
  compilerError: string | null;
  imageModel: string;
  imageParams: {
    quality: string;
    size: string;
  };
  createdAt: string;
}

export interface TouchEntityGenerationProgressInput {
  jobId: string;
  userId: string;
  message: string;
  updatedAt: string;
}

export interface FailEntityGenerationInput {
  jobId: string;
  userId: string;
  errorMessage: string;
  staleBefore?: Date;
}

export interface EntityGenerationExecutionRepository {
  claimQueuedEntityGenerationJob(jobId: string): Promise<GenerationJob | null>;
  touchEntityGenerationProgress(input: TouchEntityGenerationProgressInput): Promise<boolean>;
  completeEntityGeneration(input: CompleteEntityGenerationInput): Promise<boolean>;
  failEntityGeneration(input: FailEntityGenerationInput): Promise<boolean>;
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

export class PostgresEntityGenerationExecutionRepository implements EntityGenerationExecutionRepository {
  public constructor(
    private readonly client: DatabaseClient & TransactionRunner,
    private readonly schemaProfile: RepositorySchemaProfile = CANONICAL_REPOSITORY_SCHEMA_PROFILE,
  ) {}

  public async claimQueuedEntityGenerationJob(jobId: string): Promise<GenerationJob | null> {
    const result = await this.client.query<GenerationJobRow>(
      `
      UPDATE generation_jobs
      SET status = 'processing',
          started_at = COALESCE(started_at, NOW()),
          error_message = NULL
      WHERE id = $1
        AND job_type = 'entity_generate'
        AND status = 'queued'
        AND cancel_requested_at IS NULL
      RETURNING *
      `,
      [jobId],
    );

    return result.rows[0] === undefined ? null : mapGenerationJobRow(result.rows[0]);
  }

  public async touchEntityGenerationProgress(input: TouchEntityGenerationProgressInput): Promise<boolean> {
    const result = await this.client.query<GenerationJobRow>(
      `
      UPDATE generation_jobs
      SET result = COALESCE(result, '{}'::jsonb) || jsonb_build_object(
            'progress_message', $3::text,
            'progress_updated_at', $4::text
          )
      WHERE id = $1
        AND user_id = $2
        AND job_type = 'entity_generate'
        AND status = 'processing'
        AND cancel_requested_at IS NULL
      RETURNING *
      `,
      [input.jobId, input.userId, input.message, input.updatedAt],
    );

    return (result.rowCount ?? 0) > 0;
  }

  public async completeEntityGeneration(input: CompleteEntityGenerationInput): Promise<boolean> {
    return this.client.transaction(async (transactionClient) => {
      await lockMobilePushTokenRegistryForTerminalSettlement(transactionClient);
      const locked = await transactionClient.query<GenerationJobRow>(
        `SELECT * FROM generation_jobs WHERE id=$1::uuid AND user_id=$2::uuid AND job_type='entity_generate'
         AND status='processing' AND cancel_requested_at IS NULL AND cancelled_at IS NULL AND commit_started_at IS NOT NULL
         FOR UPDATE`,
        [input.jobId,input.userId],
      );
      const currentJob = locked.rows[0];
      if (currentJob === undefined) return false;
      const marker = parseAgentEntityCandidate(currentJob.params);
      if (marker !== null) {
        if (input.candidates.length === 0) throw new ConfigurationError('Agent entity generation produced no image candidate');
        if (input.candidates[0]?.artifactId!==marker.artifactId || input.candidates.some((candidate) => candidate.mimeType === undefined || candidate.sizeBytes === undefined
          || candidate.artifactId === undefined || candidate.thumbnailS3Key === undefined
          || candidate.sizeBytes < 1 || candidate.sizeBytes > STORED_RASTER_IMAGE_MAX_BYTES)) {
          throw new ConfigurationError('Agent entity candidate metadata is incomplete');
        }
        const params = toRecord(currentJob.params);
        if (params.entity_id !== marker.targetId) throw new ConfigurationError('Agent entity candidate target does not match its generation job');
        const primary = input.candidates[0]!;
        const updated = await transactionClient.query(
          `UPDATE agent_image_artifacts SET generation_job_id=$2::uuid,s3_key=$3,mime_type=$4,size_bytes=$5,thumbnail_s3_key=$15,
             provenance=provenance || $6::jsonb,updated_at=NOW()
           WHERE id=$1::uuid AND chat_id=$7::uuid AND run_id=$8::uuid AND step_id=$9::uuid AND work_id=$10::uuid
             AND owner_user_id=$11::uuid AND organization_id IS NOT DISTINCT FROM $12::uuid
             AND status='candidate' AND target_type='entity' AND target_id=$13::uuid AND target_revision=$14
             AND (generation_job_id IS NULL OR generation_job_id=$2::uuid) RETURNING id`,
          [marker.artifactId,input.jobId,primary.s3Key,primary.mimeType,primary.sizeBytes,JSON.stringify({ ingest_trust:'trusted_saved',cdn_url:primary.cdnUrl,...toImageProvenanceRecord(input) }),
            marker.chatId,marker.runId,marker.stepId,marker.workId,input.userId,currentJob.organization_id,marker.targetId,marker.targetRevision,primary.thumbnailS3Key],
        );
        if (updated.rows[0] === undefined) return false;
        for (const candidate of input.candidates.slice(1)) {
          await transactionClient.query(
            `INSERT INTO agent_image_artifacts(
              id,chat_id,run_id,step_id,generation_job_id,owner_user_id,organization_id,work_id,kind,status,purpose,
              mime_type,size_bytes,s3_key,thumbnail_s3_key,target_type,target_id,target_revision,generation_input_revision,source_artifact_ids,
              regeneration_count,provenance,retained_until
             ) SELECT $2::uuid,chat_id,run_id,step_id,$3::uuid,owner_user_id,organization_id,work_id,kind,status,purpose,
              $5,$6,$4,$8,target_type,target_id,target_revision,generation_input_revision,source_artifact_ids,
                regeneration_count,provenance || $7::jsonb,retained_until
               FROM agent_image_artifacts WHERE id=$1::uuid`,
            [marker.artifactId,candidate.artifactId,input.jobId,candidate.s3Key,candidate.mimeType,candidate.sizeBytes,
              JSON.stringify({ ingest_trust:'trusted_saved',cdn_url:candidate.cdnUrl,...toImageProvenanceRecord(input) }),candidate.thumbnailS3Key],
          );
        }
      }
      const result = await transactionClient.query<GenerationJobRow>(
        `
        UPDATE generation_jobs
        SET status = 'completed',
            result = $3::jsonb,
            openai_request_id = $4,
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
            structured_fields: input.structuredFields,
            candidates: input.candidates.map((candidate) => ({
              ref_id: candidate.refId,
              s3_key: candidate.s3Key,
              cdn_url: candidate.cdnUrl,
            })),
            ...buildPromptDiagnostics(input),
            cost_usd: input.costUsd,
            compiled_prompt_used: input.compiledPromptUsed,
            prompt_compiler_provider: input.promptCompilerProvider,
            compiler_model: input.compilerModel,
            compiler_prompt_version: input.compilerPromptVersion,
            compiler_error: input.compilerError,
            image_model: input.imageModel,
            ...toImageProvenanceRecord(input),
            image_params: input.imageParams,
            created_at: input.createdAt,
            ...(marker === null ? {} : { agent_candidate:true,artifact_id:marker.artifactId }),
          }),
          input.openaiRequestId,
        ],
      );
      const completedJob = result.rows[0];
      if (completedJob === undefined) {
        return false;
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

  public async failEntityGeneration(input: FailEntityGenerationInput): Promise<boolean> {
    const persistedErrorMessage = sanitizePersistedErrorMessage(input.errorMessage, 'Entity generation failed');
    return this.client.transaction(async (transactionClient) => {
      await lockMobilePushTokenRegistryForTerminalSettlement(transactionClient);
      const result = await transactionClient.query<GenerationJobRow>(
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
      const failedJob = result.rows[0];
      if (failedJob === undefined) {
        return false;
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

interface AgentEntityCandidateMarker {
  artifactId: string; chatId: string; runId: string; stepId: string; workId: string;
  targetId: string; targetRevision: string;
}

function parseAgentEntityCandidate(value: unknown): AgentEntityCandidateMarker | null {
  const params = toRecord(value);
  if (!Object.hasOwn(params,'agent_candidate')) return null;
  const marker = toRecord(params.agent_candidate);
  const required = ['artifact_id','chat_id','run_id','step_id','work_id','target_id','target_revision'] as const;
  if (marker.target_type !== 'entity' || required.some((key) => typeof marker[key] !== 'string')
    || !Array.isArray(marker.source_artifact_ids) || !marker.source_artifact_ids.every((entry) => typeof entry === 'string')
    || !Number.isInteger(marker.regeneration_count)) {
    throw new ConfigurationError('Invalid agent entity candidate marker');
  }
  return { artifactId:marker.artifact_id as string,chatId:marker.chat_id as string,runId:marker.run_id as string,
    stepId:marker.step_id as string,workId:marker.work_id as string,targetId:marker.target_id as string,targetRevision:marker.target_revision as string };
}

function toRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function buildPromptDiagnostics(
  input: Pick<CompleteEntityGenerationInput, 'compiledBrief' | 'compiledPrompt'>,
): Record<string, string | number> {
  const compiledBrief = buildPersistedPromptDiagnostics(input.compiledBrief);
  const compiledPrompt = buildPersistedPromptDiagnostics(input.compiledPrompt);

  return {
    compiled_brief_sha256: compiledBrief.sha256,
    compiled_brief_bytes: compiledBrief.bytes,
    compiled_prompt_sha256: compiledPrompt.sha256,
    compiled_prompt_bytes: compiledPrompt.bytes,
  };
}

function mapGenerationJobRow(row: GenerationJobRow): GenerationJob {
  return {
    id: row.id,
    userId: row.user_id,
    organizationId: row.organization_id,
    jobType: row.job_type,
    status: row.status,
    generationMode: row.generation_mode === 'standard' || row.generation_mode === 'thinking'
      ? row.generation_mode
      : null,
    creditCost: row.credit_cost,
    params:
      typeof row.params === 'object' && row.params !== null && !Array.isArray(row.params)
        ? (row.params as Record<string, unknown>)
        : {},
    result:
      typeof row.result === 'object' && row.result !== null && !Array.isArray(row.result)
        ? (row.result as Record<string, unknown>)
        : null,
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
