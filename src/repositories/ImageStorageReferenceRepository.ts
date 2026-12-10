import type { QueryResultRow } from 'pg';
import type { DatabaseClient } from '../lib/db.js';

export interface ProtectedImageS3KeyLookupInput {
  protectRecentCandidateHours: number;
}

export interface ImageStorageReferenceRepository {
  findProtectedImageS3Keys(input: ProtectedImageS3KeyLookupInput): Promise<Set<string>>;
}

export interface ImageStorageReferenceRepositoryOptions {
  /** True only after the 059/060 agent image schema has been attested. */
  agentImageStorageSchemaAvailable?: boolean;
}

interface ImageS3KeyRow extends QueryResultRow {
  s3_key: string | null;
}

/**
 * Reads only current/live image references from the database. Operational
 * pruning uses this as the safety list before touching temporary S3 objects.
 */
export class PostgresImageStorageReferenceRepository implements ImageStorageReferenceRepository {
  public constructor(
    private readonly client: DatabaseClient,
    private readonly options: ImageStorageReferenceRepositoryOptions = {},
  ) {}

  public async findProtectedImageS3Keys(
    input: ProtectedImageS3KeyLookupInput,
  ): Promise<Set<string>> {
    const agentCtes = this.options.agentImageStorageSchemaAvailable === true ? `,
      retained_agent_artifact_images AS (
        SELECT s3_key FROM agent_image_artifacts WHERE s3_key IS NOT NULL
        UNION ALL
        SELECT thumbnail_s3_key AS s3_key FROM agent_image_artifacts WHERE thumbnail_s3_key IS NOT NULL
        UNION ALL
        SELECT 'saved/'||owner_user_id::text||'/agent/'||work_id::text||'/'||id::text||'/reference.'||
          CASE mime_type WHEN 'image/jpeg' THEN 'jpeg' WHEN 'image/png' THEN 'png' ELSE 'webp' END
        FROM agent_image_artifacts WHERE upload_state='pending'
        UNION ALL
        SELECT 'saved/'||owner_user_id::text||'/agent/'||work_id::text||'/'||id::text||'/thumbnail.webp'
        FROM agent_image_artifacts WHERE upload_state='pending'
      ),
      retained_agent_undo_images AS (
        SELECT image_key #>> '{}' AS s3_key
        FROM agent_change_items changes
        CROSS JOIN LATERAL jsonb_path_query(
          jsonb_build_array(changes.before_snapshot,changes.after_snapshot),
          'lax $.**."s3_key"'
        ) image_key
        UNION ALL
        SELECT image_key #>> '{}' AS s3_key
        FROM agent_change_items changes
        CROSS JOIN LATERAL jsonb_path_query(
          jsonb_build_array(changes.before_snapshot,changes.after_snapshot),
          'lax $.**."s3Key"'
        ) image_key
      )` : '';
    const agentUnions = this.options.agentImageStorageSchemaAvailable === true ? `
        UNION ALL
        SELECT s3_key FROM retained_agent_artifact_images
        UNION ALL
        SELECT s3_key FROM retained_agent_undo_images` : '';
    const result = await this.client.query<ImageS3KeyRow>(
      `
      WITH live_page_images AS (
        SELECT generated_image->>'s3_key' AS s3_key
        FROM pages
        WHERE generated_image IS NOT NULL
      ),
      live_reference_images AS (
        SELECT reference_image->>'s3_key' AS s3_key
        FROM reference_sets
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(reference_images) = 'array' THEN reference_images
            ELSE '[]'::jsonb
          END
        ) AS reference_image
      ),
      live_entity_state_reference_images AS (
        SELECT entity_states.reference_image->>'s3_key' AS s3_key
        FROM entity_states
        WHERE jsonb_typeof(entity_states.reference_image) = 'object'
      ),
      recent_entity_candidates AS (
        SELECT candidate->>'s3_key' AS s3_key
        FROM generation_jobs
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(generation_jobs.result->'candidates') = 'array'
              THEN generation_jobs.result->'candidates'
            ELSE '[]'::jsonb
          END
        ) AS candidate
        WHERE job_type = 'entity_generate'
          AND status = 'completed'
          AND completed_at >= NOW() - ($1::int * INTERVAL '1 hour')
      ),
      recent_entity_source_images AS (
        SELECT params->>'source_s3_key' AS s3_key
        FROM generation_jobs
        WHERE job_type = 'entity_generate'
          AND params ? 'source_s3_key'
          AND created_at >= NOW() - ($1::int * INTERVAL '1 hour')
      ),
      retained_state_reference_copies AS (
        -- Intents survive copy/commit failures and replacements. Do not age them
        -- out while their job remains: account deletion owns exact-key cleanup.
        SELECT copy_intent->>'s3_key' AS s3_key
        FROM generation_jobs
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(result->'state_reference_copies') = 'array'
            THEN result->'state_reference_copies' ELSE '[]'::jsonb END
        ) AS copy_intent
        WHERE job_type = 'entity_generate'
          AND params->>'target' = 'entity_state'
      ),
      retained_fenced_state_reference_keys AS (
        -- All states, including scrubbed terminal rows: the same key retains its
        -- ordinary marker forever unless a separately reviewed protocol replaces it.
        SELECT s3_key FROM state_reference_copy_attempts
        UNION ALL
        SELECT candidate_s3_key AS s3_key FROM state_reference_copy_attempts WHERE scrubbed_at IS NULL
      ),
      quoted_import_images AS (
        SELECT params->>'source_s3_key' AS s3_key FROM generation_jobs
        WHERE job_type = 'entity_import_analysis'
        UNION ALL
        SELECT result->>'import_copy_intent' AS s3_key FROM generation_jobs
        WHERE job_type = 'entity_import_analysis'
      ),
      retained_input_snapshot_reference_images AS (
        SELECT reference_image->>'s3Key' AS s3_key
        FROM generation_jobs
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(generation_jobs.result->'input_snapshot'->'references') = 'array'
              THEN generation_jobs.result->'input_snapshot'->'references'
            ELSE '[]'::jsonb
          END
          || CASE WHEN jsonb_typeof(generation_jobs.result->'retained_input_references') = 'array'
            THEN generation_jobs.result->'retained_input_references' ELSE '[]'::jsonb END
        ) AS reference_image
      )${agentCtes}
      SELECT DISTINCT s3_key
      FROM (
        SELECT s3_key FROM live_page_images
        UNION ALL
        SELECT s3_key FROM live_reference_images
        UNION ALL
        SELECT s3_key FROM live_entity_state_reference_images
        UNION ALL
        SELECT s3_key FROM recent_entity_candidates
        UNION ALL
        SELECT s3_key FROM recent_entity_source_images
        UNION ALL
        SELECT s3_key FROM retained_input_snapshot_reference_images
        UNION ALL
        SELECT s3_key FROM retained_state_reference_copies
        UNION ALL
        SELECT s3_key FROM quoted_import_images
        UNION ALL
        SELECT s3_key FROM retained_fenced_state_reference_keys
        ${agentUnions}
      ) AS protected_keys
      WHERE s3_key IS NOT NULL
        AND s3_key <> ''
      `,
      [input.protectRecentCandidateHours],
    );

    return new Set(result.rows.flatMap((row) => (row.s3_key === null ? [] : [row.s3_key])));
  }
}
