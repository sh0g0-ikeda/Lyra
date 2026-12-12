import type { DatabaseClient } from '../lib/db.js';
import type { AdoptedPageImageRepositoryPort, PageImageSourceScope } from '../services/storage/PageImageSourceAccess.js';

/** Official images remain valid after chat reset. Authority is current page ownership
 * plus the exact adopted artifact, never whether the originating chat is active. */
export class PostgresAgentPageImageSourceRepository implements AdoptedPageImageRepositoryPort {
  public constructor(private readonly client: DatabaseClient) {}
  public async isCurrentAdoptedPageImage(input: PageImageSourceScope): Promise<boolean> {
    const result = await this.client.query(`SELECT artifact.id
      FROM pages
      JOIN episodes ON episodes.id=pages.episode_id
      JOIN chapters ON chapters.id=episodes.chapter_id
      JOIN works ON works.id=chapters.work_id
      JOIN agent_image_artifacts artifact ON artifact.target_id=pages.id AND artifact.work_id=works.id
      WHERE pages.id=$1::uuid AND artifact.s3_key=$2
        AND pages.generated_image->>'s3_key'=$2
        AND artifact.target_type='page' AND artifact.kind='candidate' AND artifact.purpose='result'
        AND artifact.status='adopted' AND artifact.upload_state='ready'
        AND artifact.organization_id IS NOT DISTINCT FROM works.organization_id
        AND artifact.s3_key=('saved/' || artifact.owner_user_id::text || '/agent/' || works.id::text || '/' || artifact.id::text || '/reference.' ||
          CASE artifact.mime_type WHEN 'image/jpeg' THEN 'jpeg' WHEN 'image/webp' THEN 'webp' ELSE 'png' END)
        AND ($5::uuid IS NULL OR works.id=$5::uuid)
        AND (($4::uuid IS NULL AND works.organization_id IS NULL AND works.user_id=$3::uuid AND artifact.owner_user_id=$3::uuid)
          OR ($4::uuid IS NOT NULL AND works.organization_id=$4::uuid AND EXISTS (
            SELECT 1 FROM organization_members member WHERE member.organization_id=works.organization_id
              AND member.user_id=$3::uuid AND member.status='active')))
      LIMIT 1`, [input.pageId, input.s3Key, input.userId, input.organizationId, input.workId ?? null]);
    return result.rows.length === 1;
  }
}
