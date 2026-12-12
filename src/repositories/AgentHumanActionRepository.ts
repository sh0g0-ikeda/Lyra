import type { QueryResultRow } from 'pg';
import { canonicalHash, canonicalJson } from '../domain/agent/AgentPolicy.js';
import { ConflictError, NotFoundError, ValidationError } from '../domain/errors/index.js';
import { toImageProvenanceRecord } from '../domain/generation/ImageAccessPolicy.js';
import type { EntityReferenceImage, EntityReferenceSet, EntityReferenceSetStatus } from '../domain/types/entityReference.js';
import type { DatabaseClient } from '../lib/db.js';
import { snapshotFingerprint, snapshotRevision } from './AgentWorkRepository.js';
import type { AgentArtifactRecord } from './AgentArtifactRepository.js';
import type { AgentActorScope, AgentChangeItemRecord } from '../services/agent/AgentRepository.js';
import type { AgentAdoptionJournalInput, AgentPageAdoptionJournalInput } from '../services/agent/AgentArtifactService.js';

interface AdoptionContextRow extends QueryResultRow {
  run_id: string;
  step_id: string;
  proposal_item_id: string;
  item_depends_on: string[];
  chat_id: string;
  work_id: string;
  status: string;
  wait_reason: string | null;
  job_status: string;
  request_origin: string | null;
  pending_regeneration_proposal_id: string | null;
}

interface LockedChangeRow extends QueryResultRow {
  id: string;
  step_id: string;
  proposal_item_id: string;
  step_ordinal: number;
  ordinal: number;
  label: string;
  resource_type: AgentChangeItemRecord['resourceType'];
  resource_id: string;
  before_revision: string | null;
  after_revision: string;
  before_fingerprint: string | null;
  after_fingerprint: string;
  before_snapshot: unknown;
  after_snapshot: unknown;
  inverse_command: unknown;
  depends_on: string[];
  undo_status: AgentChangeItemRecord['undoStatus'];
  undo_reason: string | null;
}

interface ReferenceRow extends QueryResultRow {
  entity_id: string;
  reference_images: unknown;
  primary_ref_id: string | null;
  reference_status: EntityReferenceSetStatus;
  reference_updated_at: Date;
  entity_updated_at: Date;
}

interface SettingsRow extends QueryResultRow {
  id: string;
  max_self_regenerations: number;
  settings_version: number;
}

export interface AgentUndoChangeRecord extends AgentChangeItemRecord {
  proposalItemId: string;
  stepOrdinal: number;
}

export interface AgentLockedUndoContext {
  runId: string;
  chatId: string;
  workId: string;
  changes: AgentUndoChangeRecord[];
}

export interface AgentSettingsSnapshot {
  max_self_regenerations: number;
  settings_version: number;
}

/** Persistence used only by explicit human actions; it never accepts a worker lease. */
export class PostgresAgentHumanActionRepository {
  public async recordPageAdoption(
    client: DatabaseClient,
    scope: AgentActorScope,
    input: AgentPageAdoptionJournalInput,
  ): Promise<void> {
    const context = await this.lockAdoptionContext(client, scope, input.artifactAfter);
    await this.insertAdoptionChange(client, context, input.artifactAfter, {
      resourceType: 'page',
      resourceId: input.targetAfter.id,
      beforeRevision: snapshotRevision(input.targetBefore),
      afterRevision: snapshotRevision(input.targetAfter),
      beforeFingerprint: snapshotFingerprint(input.targetBefore),
      afterFingerprint: snapshotFingerprint(input.targetAfter),
      beforeSnapshot: input.targetBefore,
      afterSnapshot: input.targetAfter,
      inverseCommand: { operation: 'restore_page_adoption', artifact_id: input.artifactAfter.id },
    });
    await this.settleAdoptionRun(client, context, input.artifactAfter.id, snapshotRevision(input.targetAfter));
  }

  public async recordReferenceAdoption(
    client: DatabaseClient,
    scope: AgentActorScope,
    input: AgentAdoptionJournalInput,
  ): Promise<void> {
    const context = await this.lockAdoptionContext(client, scope, input.artifactAfter);
    const revision = await this.readReferenceRevision(client, scope, context.work_id, input.targetAfter.entityId, false);
    await this.insertAdoptionChange(client, context, input.artifactAfter, {
      resourceType: 'entity',
      resourceId: input.targetAfter.entityId,
      beforeRevision: input.artifactBefore.targetRevision,
      afterRevision: revision,
      beforeFingerprint: referenceFingerprint(input.targetBefore),
      afterFingerprint: referenceFingerprint(input.targetAfter),
      beforeSnapshot: input.targetBefore,
      afterSnapshot: input.targetAfter,
      inverseCommand: { operation: 'restore_reference_adoption', artifact_id: input.artifactAfter.id },
    });
    await this.settleAdoptionRun(client, context, input.artifactAfter.id, revision);
  }

  public async lockUndoContext(
    client: DatabaseClient,
    scope: AgentActorScope,
    runId: string,
  ): Promise<AgentLockedUndoContext> {
    const locator = await client.query<{ chat_id: string }>('SELECT chat_id FROM agent_runs WHERE id=$1::uuid', [runId]);
    const chatId = locator.rows[0]?.chat_id;
    if (chatId === undefined) throw new NotFoundError('Agent run not found');
    const access = await lockHumanChatAccess(client, scope, chatId);
    if (access === null) throw new NotFoundError('Agent run not found');
    const run = await client.query<{ id: string }>(
      'SELECT id FROM agent_runs WHERE id=$1::uuid AND chat_id=$2::uuid FOR UPDATE', [runId, chatId],
    );
    if (run.rows[0] === undefined) throw new NotFoundError('Agent run not found');
    const changes = await client.query<LockedChangeRow>(
      `SELECT changes.*,steps.proposal_item_id,steps.ordinal AS step_ordinal
       FROM agent_change_items changes JOIN agent_run_steps steps ON steps.id=changes.step_id
       WHERE steps.run_id=$1::uuid ORDER BY steps.ordinal DESC,changes.ordinal DESC FOR UPDATE OF changes`, [runId],
    );
    return { runId, chatId, workId: access.workId, changes: changes.rows.map(mapLockedChange) };
  }

  public async readReference(
    client: DatabaseClient,
    scope: AgentActorScope,
    workId: string,
    entityId: string,
    lock = false,
  ): Promise<{ referenceSet: EntityReferenceSet; revision: string }> {
    const row = await this.referenceRow(client, scope, workId, entityId, lock);
    return { referenceSet: mapReferenceSet(row), revision: referenceRevision(row) };
  }

  public async restoreReference(
    client: DatabaseClient,
    scope: AgentActorScope,
    workId: string,
    before: EntityReferenceSet,
    expectedAfter: EntityReferenceSet,
    strictRevision: string | null,
  ): Promise<void> {
    if (before.entityId !== expectedAfter.entityId) throw new ValidationError('Reference undo target is invalid');
    const current = await this.readReference(client, scope, workId, expectedAfter.entityId, true);
    if ((strictRevision !== null && current.revision !== strictRevision)
      || referenceFingerprint(current.referenceSet) !== referenceFingerprint(expectedAfter)) {
      throw new ConflictError('Character references changed after the agent edit');
    }
    const images = before.images.map(toReferenceImageRecord);
    const updated = await client.query(
      `UPDATE reference_sets SET reference_images=$2::jsonb,primary_ref_id=$3,status=$4,
         updated_at=GREATEST(date_trunc('milliseconds',clock_timestamp()),
           date_trunc('milliseconds',reference_sets.updated_at)+INTERVAL '1 millisecond')
       WHERE entity_id=$1::uuid`,
      [before.entityId, canonicalJson(images), before.primaryRefId, before.status],
    );
    if ((updated.rowCount ?? 0) !== 1) throw new ConflictError('Character references changed after the agent edit');
    await client.query(
      `UPDATE entities SET status=$2,updated_at=GREATEST(date_trunc('milliseconds',clock_timestamp()),
         date_trunc('milliseconds',entities.updated_at)+INTERVAL '1 millisecond') WHERE id=$1::uuid`,
      [before.entityId, before.images.length === 0 ? 'draft' : 'ready'],
    );
  }

  public async readSettings(
    client: DatabaseClient,
    scope: AgentActorScope,
    chatId: string,
    lock = false,
  ): Promise<AgentSettingsSnapshot> {
    const result = await client.query<SettingsRow>(
      `SELECT chats.id,chats.max_self_regenerations,chats.settings_version FROM agent_chats chats
       JOIN works work ON work.id=chats.work_id JOIN users actor ON actor.id=$2::uuid
       WHERE chats.id=$1::uuid AND chats.retired_at IS NULL
         AND ${authorizedWorkSql('work', 2, 3)} ${lock ? 'FOR UPDATE OF chats' : ''}`,
      [chatId, scope.actorUserId, scope.organizationId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new NotFoundError('Agent chat not found');
    return { max_self_regenerations: row.max_self_regenerations, settings_version: row.settings_version };
  }

  public async restoreSettings(
    client: DatabaseClient,
    scope: AgentActorScope,
    chatId: string,
    before: AgentSettingsSnapshot,
    expectedAfter: AgentSettingsSnapshot,
    strictVersion: boolean,
  ): Promise<void> {
    const current = await this.readSettings(client, scope, chatId, true);
    if (current.max_self_regenerations !== expectedAfter.max_self_regenerations
      || (strictVersion && current.settings_version !== expectedAfter.settings_version)) {
      throw new ConflictError('Agent settings changed after the agent edit');
    }
    const updated = await client.query(
      `UPDATE agent_chats SET max_self_regenerations=$2,settings_version=settings_version+1,
         updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond')
       WHERE id=$1::uuid AND settings_version=$3`,
      [chatId, before.max_self_regenerations, current.settings_version],
    );
    if ((updated.rowCount ?? 0) !== 1) throw new ConflictError('Agent settings changed after the agent edit');
  }

  public async markFullyUndoneSteps(client: DatabaseClient, runId: string, changeIds: string[]): Promise<number> {
    const result = await client.query(
      `UPDATE agent_run_steps steps SET status='undo_completed',completed_at=NULL,updated_at=NOW()
       WHERE steps.run_id=$1::uuid
         AND EXISTS(SELECT 1 FROM agent_change_items selected
           WHERE selected.step_id=steps.id AND selected.id=ANY($2::uuid[]))
         AND NOT EXISTS(SELECT 1 FROM agent_change_items remaining
           WHERE remaining.step_id=steps.id AND remaining.undo_status<>'undone')`,
      [runId, changeIds],
    );
    return result.rowCount ?? 0;
  }

  private async lockAdoptionContext(
    client: DatabaseClient,
    scope: AgentActorScope,
    artifact: AgentArtifactRecord,
  ): Promise<AdoptionContextRow> {
    if (artifact.runId === null || artifact.stepId === null || artifact.generationJobId === null || artifact.review === null) {
      throw new ValidationError('Candidate is not attached to a reviewed successful generation');
    }
    const access = await lockHumanChatAccess(client, scope, artifact.chatId);
    if (access === null || access.workId !== artifact.workId) throw new NotFoundError('Agent adoption target not found');
    const result = await client.query<AdoptionContextRow>(
      `SELECT runs.id AS run_id,steps.id AS step_id,steps.proposal_item_id,items.depends_on AS item_depends_on,
         chats.id AS chat_id,chats.work_id,runs.status,runs.wait_reason,jobs.status AS job_status,
         request.context->>'origin' AS request_origin,NULL::uuid AS pending_regeneration_proposal_id
       FROM agent_run_steps steps JOIN agent_runs runs ON runs.id=steps.run_id
       JOIN agent_chats chats ON chats.id=runs.chat_id JOIN works work ON work.id=chats.work_id
       JOIN agent_chat_messages request ON request.id=runs.request_message_id
       JOIN users actor ON actor.id=$3::uuid JOIN agent_proposal_items items ON items.id=steps.proposal_item_id
       JOIN agent_step_generation_jobs job_link ON job_link.step_id=steps.id AND job_link.job_id=$7::uuid
       JOIN generation_jobs jobs ON jobs.id=job_link.job_id
       WHERE runs.id=$1::uuid AND steps.id=$2::uuid AND chats.id=$4::uuid AND chats.work_id=$5::uuid
         AND chats.retired_at IS NULL AND ${authorizedWorkSql('work', 3, 6)} FOR UPDATE OF runs,steps`,
      [artifact.runId, artifact.stepId, scope.actorUserId, artifact.chatId, artifact.workId, scope.organizationId,
        artifact.generationJobId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new NotFoundError('Agent adoption target not found');
    const waitingForAdoption = row.status === 'waiting_user' && row.wait_reason === 'image_adoption';
    const terminal = ['completed', 'partially_completed', 'failed', 'cancelled'].includes(row.status);
    const pendingRegenerationProposalId = row.request_origin === 'orihime_v2'
      && row.status === 'waiting_user' && row.wait_reason === 'approval'
      ? await this.lockPendingRegenerationProposal(client, row.run_id, row.step_id, artifact) : null;
    if (row.job_status !== 'completed' || (!waitingForAdoption && !terminal && pendingRegenerationProposalId === null)) {
      throw new ConflictError('Agent run is not waiting for image adoption');
    }
    return { ...row, pending_regeneration_proposal_id: pendingRegenerationProposalId };
  }

  private async insertAdoptionChange(
    client: DatabaseClient,
    context: AdoptionContextRow,
    artifact: AgentArtifactRecord,
    change: {
      resourceType: AgentChangeItemRecord['resourceType']; resourceId: string;
      beforeRevision: string | null; afterRevision: string; beforeFingerprint: string | null; afterFingerprint: string;
      beforeSnapshot: unknown; afterSnapshot: unknown; inverseCommand: unknown;
    },
  ): Promise<void> {
    const ordinalResult = await client.query<{ ordinal: number }>(
      'SELECT COALESCE(MAX(ordinal),-1)+1 AS ordinal FROM agent_change_items WHERE step_id=$1::uuid', [context.step_id],
    );
    const ordinal = ordinalResult.rows[0]?.ordinal ?? 0;
    const inserted = await client.query(
      `INSERT INTO agent_change_items(id,step_id,ordinal,label,resource_type,resource_id,before_revision,after_revision,
         before_fingerprint,after_fingerprint,before_snapshot,after_snapshot,inverse_command,depends_on)
       VALUES($1::uuid,$2::uuid,$3,$4,$5,$6::uuid,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14::uuid[])
       ON CONFLICT(id) DO NOTHING`,
      [artifact.id, context.step_id, ordinal, adoptionLabel(artifact), change.resourceType, change.resourceId,
        change.beforeRevision, change.afterRevision, change.beforeFingerprint, change.afterFingerprint,
        change.beforeSnapshot === null ? null : canonicalJson(change.beforeSnapshot), canonicalJson(change.afterSnapshot),
        canonicalJson(change.inverseCommand), context.item_depends_on],
    );
    if ((inserted.rowCount ?? 0) === 1) return;
    const existing = await client.query<LockedChangeRow>('SELECT changes.*,0 AS step_ordinal,$2::uuid AS proposal_item_id FROM agent_change_items changes WHERE id=$1::uuid', [artifact.id, context.proposal_item_id]);
    const row = existing.rows[0];
    if (row === undefined || row.step_id !== context.step_id || row.resource_id !== change.resourceId
      || row.after_fingerprint !== change.afterFingerprint || row.before_fingerprint !== change.beforeFingerprint) {
      throw new ConflictError('Adoption journal identity was reused');
    }
  }

  private async settleAdoptionRun(
    client: DatabaseClient,
    context: AdoptionContextRow,
    artifactId: string,
    afterRevision: string,
  ): Promise<void> {
    if (['completed', 'partially_completed', 'failed', 'cancelled'].includes(context.status)) return;
    if (context.pending_regeneration_proposal_id !== null) {
      const superseded = await client.query(
        "UPDATE agent_proposals SET status='superseded' WHERE id=$1::uuid AND run_id=$2::uuid AND status='pending'",
        [context.pending_regeneration_proposal_id, context.run_id],
      );
      if ((superseded.rowCount ?? 0) !== 1) throw new ConflictError('Agent regeneration approval changed during adoption');
      const step = await client.query(
        `UPDATE agent_run_steps SET status='completed',after_revision=$2,
           result=COALESCE(result,'{}'::jsonb)||jsonb_build_object('artifact_id',$3::text,'adopted',true),
           error_code=NULL,completed_at=NOW(),updated_at=NOW()
         WHERE id=$1::uuid AND run_id=$4::uuid AND status IN ('running','waiting_job')`,
        [context.step_id, afterRevision, artifactId, context.run_id],
      );
      if ((step.rowCount ?? 0) !== 1) throw new ConflictError('Agent generation step changed during adoption');
      await client.query(
        `UPDATE agent_proposals SET status='executed'
         WHERE id=(SELECT proposal_id FROM agent_proposal_items WHERE id=$1::uuid)
           AND run_id=$2::uuid AND status='approved'`,
        [context.proposal_item_id, context.run_id],
      );
      const terminal = await client.query(
        `UPDATE agent_runs SET status='completed',wait_reason=NULL,completed_at=NOW(),
           partial_info=partial_info||jsonb_build_object('adopted_artifact_id',$2::text),
           state_version=state_version+1,updated_at=NOW()
         WHERE id=$1::uuid AND status='waiting_user' AND wait_reason='approval'`,
        [context.run_id, artifactId],
      );
      if ((terminal.rowCount ?? 0) !== 1) throw new ConflictError('Agent adoption completion was stale');
      return;
    }
    const updated = await client.query(
      `UPDATE agent_runs SET status='queued',wait_reason=NULL,state_version=state_version+1,
         partial_info=partial_info || jsonb_build_object('adopted_artifact_id',$2::text),updated_at=NOW()
       WHERE id=$1::uuid AND status='waiting_user' AND wait_reason='image_adoption'`, [context.run_id, artifactId],
    );
    if ((updated.rowCount ?? 0) !== 1) throw new ConflictError('Agent adoption wake was stale');
  }

  private async lockPendingRegenerationProposal(
    client: DatabaseClient,
    runId: string,
    stepId: string,
    artifact: AgentArtifactRecord,
  ): Promise<string | null> {
    if (artifact.targetId === null) return null;
    const latest = await client.query<{ id: string; status: string }>(
      'SELECT id,status FROM agent_proposals WHERE run_id=$1::uuid ORDER BY version DESC LIMIT 1 FOR UPDATE', [runId],
    );
    const proposal = latest.rows[0];
    if (proposal === undefined || proposal.status !== 'pending') return null;
    const match = await client.query<{ id: string }>(
      `SELECT proposals.id FROM agent_proposals proposals
       JOIN agent_proposal_items item ON item.proposal_id=proposals.id
       JOIN agent_run_steps step ON step.id::text=item.command->>'continues_step_id'
       JOIN agent_proposals source_proposal ON source_proposal.id=(
         SELECT proposal_id FROM agent_proposal_items WHERE id=step.proposal_item_id)
       WHERE proposals.id=$1::uuid AND proposals.run_id=$2::uuid AND proposals.status='pending'
         AND step.id=$3::uuid AND step.run_id=proposals.run_id AND step.operation=item.operation
         AND step.status IN ('running','waiting_job') AND item.operation IN ('generate_page','generate_reference')
         AND item.target_id=$4::uuid AND item.command->'approved_command'->>'target_id'=$4::text
         AND item.command->'approved_command'->'payload'->'source_artifact_ids' @> jsonb_build_array($5::text)
         AND source_proposal.run_id=proposals.run_id AND source_proposal.status='approved'
         AND (SELECT COUNT(*) FROM agent_proposal_items siblings WHERE siblings.proposal_id=proposals.id)=1
         AND (SELECT COUNT(*) FROM agent_proposal_items source_items WHERE source_items.proposal_id=source_proposal.id)=1`,
      [proposal.id, runId, stepId, artifact.targetId, artifact.id],
    );
    return match.rows.length === 1 ? match.rows[0]!.id : null;
  }

  private async readReferenceRevision(
    client: DatabaseClient, scope: AgentActorScope, workId: string, entityId: string, lock: boolean,
  ): Promise<string> {
    return referenceRevision(await this.referenceRow(client, scope, workId, entityId, lock));
  }

  private async referenceRow(
    client: DatabaseClient, scope: AgentActorScope, workId: string, entityId: string, lock: boolean,
  ): Promise<ReferenceRow> {
    const result = await client.query<ReferenceRow>(
      `SELECT refs.entity_id,refs.reference_images,refs.primary_ref_id,refs.status AS reference_status,
         refs.updated_at AS reference_updated_at,entity.updated_at AS entity_updated_at
       FROM reference_sets refs JOIN entities entity ON entity.id=refs.entity_id
       JOIN works work ON work.id=entity.work_id JOIN users actor ON actor.id=$3::uuid
       WHERE refs.entity_id=$1::uuid AND work.id=$2::uuid AND ${authorizedWorkSql('work', 3, 4)}
       ${lock ? 'FOR UPDATE OF refs,entity' : ''}`,
      [entityId, workId, scope.actorUserId, scope.organizationId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new NotFoundError('Character references not found');
    return row;
  }
}

async function lockHumanChatAccess(
  client: DatabaseClient,
  scope: AgentActorScope,
  chatId: string,
): Promise<{ workId: string } | null> {
  if (scope.organizationId === null) {
    const result = await client.query<{ work_id: string }>(
      `SELECT work.id AS work_id FROM agent_chats chats JOIN works work ON work.id=chats.work_id
       JOIN users actor ON actor.id=$2::uuid
       WHERE chats.id=$1::uuid AND chats.retired_at IS NULL AND ${authorizedWorkSql('work', 2, 3)}
       FOR UPDATE OF chats,work FOR SHARE OF actor`, [chatId, scope.actorUserId, scope.organizationId],
    );
    return result.rows[0] === undefined ? null : { workId: result.rows[0].work_id };
  }
  const result = await client.query<{ work_id: string }>(
    `SELECT work.id AS work_id FROM agent_chats chats JOIN works work ON work.id=chats.work_id
     JOIN users actor ON actor.id=$2::uuid JOIN organizations organization ON organization.id=work.organization_id
     JOIN organization_members member ON member.organization_id=organization.id AND member.user_id=$2::uuid
     WHERE chats.id=$1::uuid AND chats.retired_at IS NULL AND work.deletion_started_at IS NULL
       AND actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
       AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=work.id AND deletion.status<>'completed')
       AND work.organization_id=$3::uuid AND organization.status IN ('active','trialing')
       AND member.status='active' AND member.role IN ('owner','admin','editor')
     FOR UPDATE OF chats,work FOR SHARE OF actor,organization,member`, [chatId, scope.actorUserId, scope.organizationId],
  );
  return result.rows[0] === undefined ? null : { workId: result.rows[0].work_id };
}

function authorizedWorkSql(alias: string, actorIndex: number, organizationIndex: number): string {
  return `${alias}.deletion_started_at IS NULL
    AND actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=${alias}.id AND deletion.status<>'completed')
    AND (($${organizationIndex}::uuid IS NULL AND ${alias}.organization_id IS NULL AND ${alias}.user_id=$${actorIndex}::uuid)
      OR ($${organizationIndex}::uuid IS NOT NULL AND ${alias}.organization_id=$${organizationIndex}::uuid
        AND EXISTS(SELECT 1 FROM organizations organization WHERE organization.id=$${organizationIndex}::uuid
          AND organization.status IN ('active','trialing'))
        AND EXISTS(SELECT 1 FROM organization_members member WHERE member.organization_id=$${organizationIndex}::uuid
          AND member.user_id=$${actorIndex}::uuid AND member.status='active' AND member.role IN ('owner','admin','editor'))))`;
}

function mapLockedChange(row: LockedChangeRow): AgentUndoChangeRecord {
  return {
    id: row.id, stepId: row.step_id, proposalItemId: row.proposal_item_id, stepOrdinal: row.step_ordinal,
    label: row.label, resourceType: row.resource_type, resourceId: row.resource_id, ordinal: row.ordinal,
    beforeRevision: row.before_revision, afterRevision: row.after_revision,
    beforeFingerprint: row.before_fingerprint, afterFingerprint: row.after_fingerprint,
    beforeSnapshot: row.before_snapshot, afterSnapshot: row.after_snapshot, inverseCommand: row.inverse_command,
    dependsOn: row.depends_on, undoStatus: row.undo_status, undoReason: row.undo_reason,
  };
}

function mapReferenceSet(row: ReferenceRow): EntityReferenceSet {
  return { entityId: row.entity_id, images: parseReferenceImages(row.reference_images), primaryRefId: row.primary_ref_id,
    status: row.reference_status, updatedAt: row.reference_updated_at };
}

function parseReferenceImages(value: unknown): EntityReferenceImage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    if (typeof row.ref_id !== 'string' || typeof row.s3_key !== 'string' || typeof row.cdn_url !== 'string') return [];
    return [{
      refId: row.ref_id, s3Key: row.s3_key, cdnUrl: row.cdn_url,
      source: row.source === 'generated' ? 'generated' as const : 'upload' as const,
      createdAt: typeof row.created_at === 'string' ? row.created_at : new Date(0).toISOString(),
      ...(typeof row.image_model === 'string' || row.image_model === null ? { imageModel: row.image_model } : {}),
      ...(typeof row.provider_model_id === 'string' || row.provider_model_id === null ? { providerModelId: row.provider_model_id } : {}),
      ...(typeof row.provider === 'string' || row.provider === null ? { provider: row.provider } : {}),
    }];
  });
}

function toReferenceImageRecord(image: EntityReferenceImage): Record<string, unknown> {
  return { ...toImageProvenanceRecord(image), ref_id: image.refId, s3_key: image.s3Key, cdn_url: image.cdnUrl,
    source: image.source, created_at: image.createdAt };
}

export function referenceFingerprint(referenceSet: EntityReferenceSet): string {
  return canonicalHash({ entity_id: referenceSet.entityId, images: referenceSet.images, primary_ref_id: referenceSet.primaryRefId,
    status: referenceSet.status });
}

function referenceRevision(row: ReferenceRow): string {
  return canonicalHash({ entity_updated_at: row.entity_updated_at, reference_updated_at: row.reference_updated_at });
}

function adoptionLabel(artifact: AgentArtifactRecord): string {
  return artifact.targetType === 'page' ? '生成候補をページ画像として採用' : '生成候補をキャラクター参照画像として採用';
}
