import { randomUUID } from 'node:crypto';
import type { AgentUndoConfirm, AgentUndoPreview } from '../../../packages/api-contract/src/workAgent.js';
import { canonicalHash } from '../../domain/agent/AgentPolicy.js';
import { ConflictError, NotFoundError, ValidationError } from '../../domain/errors/index.js';
import type { EntityReferenceSet } from '../../domain/types/entityReference.js';
import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import {
  PostgresAgentHumanActionRepository, referenceFingerprint,
  type AgentLockedUndoContext, type AgentSettingsSnapshot, type AgentUndoChangeRecord,
} from '../../repositories/AgentHumanActionRepository.js';
import {
  PostgresAgentWorkRepository, snapshotFingerprint, snapshotRevision,
  type AgentResourceSnapshot, type AgentWorkScope,
} from '../../repositories/AgentWorkRepository.js';
import type { AgentMutationReceipt, AgentMutationService } from './AgentMutationService.js';
import type { AgentActorScope, AgentRepositoryPort } from './AgentRepository.js';

const UNDO_PREVIEW_TTL_MS = 10 * 60 * 1000;

interface UndoPreviewChangeMetadata {
  change_id: string;
  status: 'safe' | 'conflict' | 'already_undone';
  reason: string | null;
}

interface UndoPreviewMetadata {
  version: 1;
  changes: UndoPreviewChangeMetadata[];
}

export interface AgentUndoServiceDependencies {
  database: DatabaseClient & TransactionRunner;
  repository: AgentRepositoryPort;
  humanRepository: PostgresAgentHumanActionRepository;
  mutationService: AgentMutationService;
}

/** Reverses durable receipts only after a fresh, explicit human confirmation. */
export class AgentUndoService {
  public constructor(private readonly dependencies: AgentUndoServiceDependencies) {}

  public async preview(scope: AgentActorScope, runId: string): Promise<AgentUndoPreview> {
    const context = await this.dependencies.repository.findRequestContext({ ...scope, runId });
    if (context === null) throw new NotFoundError('Agent run not found');
    if (!['completed', 'partially_completed', 'failed', 'cancelled'].includes(context.run.status)) {
      throw new ConflictError('Only a finished agent request can be undone');
    }
    const locked = await this.dependencies.database.transaction((client) =>
      this.dependencies.humanRepository.lockUndoContext(client, scope, runId));
    const metadata: UndoPreviewMetadata = { version: 1, changes: await this.inspect(scope, locked, null) };
    const digest = undoDigest(runId, metadata.changes);
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + UNDO_PREVIEW_TTL_MS);
    await this.dependencies.repository.createUndoPreviewMetadata({ ...scope, id, runId, digest, expiresAt, metadata });
    return { undo_id: id, run_id: runId, digest, expires_at: expiresAt.toISOString(),
      changes: toPublicChanges(locked.changes, metadata.changes) };
  }

  public async confirm(
    scope: AgentActorScope,
    undoId: string,
    input: AgentUndoConfirm,
  ): Promise<{ runId: string }> {
    // Locate the immutable preview before acquiring locks. Every subsequent
    // resource read and write uses the one confirmation transaction.
    const preview = await this.dependencies.repository.readUndoPreview({ ...scope, undoId });
    if (preview === null) throw new NotFoundError('Agent undo preview not found');
    const metadata = parsePreviewMetadata(preview.metadata);
    validateSelected(input.selected_change_ids, metadata);
    return this.dependencies.repository.transaction(async (transaction, client) => {
      const locked = await this.dependencies.humanRepository.lockUndoContext(client, scope, preview.runId);
      validateSelectionDependencies(locked.changes, new Set(input.selected_change_ids));
      const confirmed = await transaction.confirmUndoMetadata({ actorUserId: scope.actorUserId,
        organizationId: scope.organizationId, undoId, digest: input.digest,
        selectedChangeIds: input.selected_change_ids, idempotencyKey: input.idempotency_key });
      if (confirmed.replayed) return { runId: preview.runId };

      const selected = new Set(input.selected_change_ids);
      const fresh = await this.inspect(scope, locked, selected, client);
      const conflict = fresh.find((change) => selected.has(change.change_id) && change.status !== 'safe');
      if (conflict !== undefined) throw new ConflictError(conflict.reason ?? 'Undo target changed');
      await this.applyReverse(client, scope, locked, selected);
      const changed = await transaction.markChangesUndone({ undoId, changeIds: input.selected_change_ids, status: 'undone' });
      if (changed !== input.selected_change_ids.length) throw new ConflictError('Undo receipt changed before confirmation');
      await this.dependencies.humanRepository.markFullyUndoneSteps(client, preview.runId, input.selected_change_ids);
      return { runId: preview.runId };
    });
  }

  private async inspect(
    scope: AgentActorScope,
    context: AgentLockedUndoContext,
    selection: ReadonlySet<string> | null,
    client: DatabaseClient = this.dependencies.database,
  ): Promise<UndoPreviewChangeMetadata[]> {
    const result: UndoPreviewChangeMetadata[] = [];
    const simulated = new Map<string, string | null>();
    const verifiedReferenceUndos = new Set<string>();
    const selected = selection ?? new Set(context.changes.filter((change) => change.undoStatus === 'available').map((change) => change.id));
    for (const change of context.changes) {
      if (change.undoStatus === 'undone') {
        result.push({ change_id: change.id, status: 'already_undone', reason: change.undoReason });
        continue;
      }
      if (change.undoStatus === 'conflict') {
        result.push({ change_id: change.id, status: 'conflict', reason: change.undoReason ?? '以前のundo確認で競合しました' });
        continue;
      }
      if (!selected.has(change.id)) {
        result.push({ change_id: change.id, status: 'safe', reason: null });
        continue;
      }
      const key = resourceKey(change);
      const expected = simulated.get(key);
      try {
        const referenceUndo=expected===undefined&&isEntitySnapshotChange(change)
          ? findVerifiedEntityReferenceUndo(context.changes,selected,verifiedReferenceUndos,change):null;
        if(referenceUndo!==null){
          // The selected adoption was verified against its exact reference
          // target revision, which also binds entity.updated_at. Project the
          // status that reference restoration writes, then require every other
          // entity field to match the approved edit before accepting the chain.
          await this.assertEntityAfterReferenceUndo(scope,context,change,referenceUndo,client);
          simulated.set(key,change.beforeFingerprint);
          result.push({change_id:change.id,status:'safe',reason:null});
          continue;
        }
        if (expected === undefined) await this.assertCurrent(scope, context, change, true, client);
        else if (expected !== change.afterFingerprint) throw new ConflictError('同じ対象の後続変更も一緒にundoしてください');
        simulated.set(key, change.beforeFingerprint);
        if(isReferenceChange(change))verifiedReferenceUndos.add(change.resourceId);
        result.push({ change_id: change.id, status: 'safe', reason: null });
      } catch (error) {
        if (!(error instanceof ConflictError) && !(error instanceof NotFoundError)) throw error;
        result.push({ change_id: change.id, status: 'conflict', reason: conflictReason(error) });
      }
    }
    return result;
  }

  private async assertCurrent(
    scope: AgentActorScope,
    context: AgentLockedUndoContext,
    change: AgentUndoChangeRecord,
    strict: boolean,
    client: DatabaseClient = this.dependencies.database,
  ): Promise<void> {
    if (isSettingsChange(change)) {
      const current = await this.dependencies.humanRepository.readSettings(client, scope, context.chatId, false);
      const after = settingsSnapshot(change.afterSnapshot);
      if (current.max_self_regenerations !== after.max_self_regenerations
        || (strict && current.settings_version !== after.settings_version)) throw new ConflictError('設定が後から変更されています');
      return;
    }
    if (isReferenceChange(change)) {
      const current = await this.dependencies.humanRepository.readReference(client, scope, context.workId, change.resourceId, false);
      if (referenceFingerprint(current.referenceSet) !== change.afterFingerprint
        || (strict && current.revision !== change.afterRevision)) throw new ConflictError('参照画像が後から変更されています');
      return;
    }
    const after = resourceSnapshot(change.afterSnapshot);
    const workScope = { ...scope, workId: context.workId };
    const current = await new PostgresAgentWorkRepository(client).snapshot(workScope, after.kind, after.id);
    if (snapshotFingerprint(current) !== change.afterFingerprint
      || (strict && snapshotRevision(current) !== change.afterRevision)) throw new ConflictError('作品データが後から変更されています');
  }

  private async assertEntityAfterReferenceUndo(
    scope:AgentActorScope,context:AgentLockedUndoContext,change:AgentUndoChangeRecord,
    referenceUndo:AgentUndoChangeRecord,client:DatabaseClient,
  ):Promise<void>{
    const after=resourceSnapshot(change.afterSnapshot);
    const current=await new PostgresAgentWorkRepository(client).snapshot({...scope,workId:context.workId},'entity',after.id);
    const beforeReference=referenceSnapshot(referenceUndo.beforeSnapshot);
    const restoredStatus=beforeReference.images.length===0?'draft':'ready';
    const projected:AgentResourceSnapshot={...current,tables:{...current.tables,
      entities:(current.tables.entities??[]).map((row)=>row.id===after.id?{...row,status:restoredStatus}:row)}};
    if(snapshotFingerprint(projected)!==change.afterFingerprint){
      throw new ConflictError('参照画像の採用前後にキャラ設定が変更されています');
    }
  }

  private async applyReverse(
    client: DatabaseClient,
    scope: AgentActorScope,
    context: AgentLockedUndoContext,
    selected: ReadonlySet<string>,
  ): Promise<void> {
    const touched = new Set<string>();
    const workScope: AgentWorkScope = { ...scope, workId: context.workId };
    for (const change of context.changes) {
      if (!selected.has(change.id)) continue;
      const key = resourceKey(change);
      const strict = !touched.has(key);
      await this.assertCurrent(scope, context, change, strict, client);
      if (isSettingsChange(change)) {
        await this.dependencies.humanRepository.restoreSettings(client, scope, context.chatId,
          settingsSnapshot(change.beforeSnapshot), settingsSnapshot(change.afterSnapshot), strict);
      } else if (isReferenceChange(change)) {
        await this.dependencies.humanRepository.restoreReference(client, scope, context.workId,
          referenceSnapshot(change.beforeSnapshot), referenceSnapshot(change.afterSnapshot), strict ? change.afterRevision : null);
      } else {
        const before = change.beforeSnapshot === null ? null : resourceSnapshot(change.beforeSnapshot);
        const after = resourceSnapshot(change.afterSnapshot);
        await this.dependencies.mutationService.undo(client, workScope, mutationReceipt(change, before, after));
      }
      touched.add(key);
      if(isReferenceChange(change))touched.add(`entity:${change.resourceId}`);
    }
  }
}

function validateSelected(selectedIds: string[], metadata: UndoPreviewMetadata): void {
  const allowed = new Map(metadata.changes.map((change) => [change.change_id, change]));
  for (const id of selectedIds) {
    const change = allowed.get(id);
    if (change === undefined || change.status !== 'safe') throw new ConflictError('Only safe preview changes can be selected');
  }
}

function validateSelectionDependencies(changes: AgentUndoChangeRecord[], selected: ReadonlySet<string>): void {
  const index = new Map(changes.map((change, position) => [change.id, position]));
  for (const change of changes) {
    if (!selected.has(change.id)) continue;
    const position = index.get(change.id)!;
    for (let later = 0; later < position; later += 1) {
      const candidate = changes[later]!;
      if (candidate.undoStatus === 'available' && resourceKey(candidate) === resourceKey(change) && !selected.has(candidate.id)) {
        throw new ConflictError('同じ対象の後続変更も一緒にundoしてください');
      }
    }
    for (const candidate of changes) {
      if (candidate.undoStatus !== 'available' || selected.has(candidate.id)) continue;
      if (candidate.dependsOn.includes(change.proposalItemId)) {
        throw new ConflictError('依存する後続変更も一緒にundoしてください');
      }
      const group = undoGroupKey(change);
      if (undoGroupKey(candidate) === group) {
        const message = group.startsWith('entity:')
          ? '同じキャラの設定と参照画像の変更はすべて一緒にundoしてください'
          : '同じ対象の変更はすべて一緒に元に戻してください';
        throw new ConflictError(message);
      }
    }
  }
}

function mutationReceipt(
  change: AgentUndoChangeRecord,
  before: AgentResourceSnapshot | null,
  after: AgentResourceSnapshot,
): AgentMutationReceipt {
  return {
    operation: 'update_page', targetId: after.id, approvedRevision: change.beforeRevision ?? change.afterRevision,
    beforeRevision: change.beforeRevision, afterRevision: change.afterRevision,
    beforeFingerprint: change.beforeFingerprint, afterFingerprint: change.afterFingerprint,
    before, after, result: {},
  };
}

function resourceKey(change: AgentUndoChangeRecord): string {
  if (isSettingsChange(change)) return `settings:${change.resourceId}`;
  if (isReferenceChange(change)) return `reference:${change.resourceId}`;
  const after = resourceSnapshot(change.afterSnapshot);
  return `${after.kind}:${after.id}`;
}

function isReferenceChange(change: AgentUndoChangeRecord): boolean {
  return inverseOperation(change.inverseCommand) === 'restore_reference_adoption';
}

function isEntitySnapshotChange(change: AgentUndoChangeRecord): boolean {
  if (inverseOperation(change.inverseCommand) !== 'restore_snapshot') return false;
  const after = resourceSnapshot(change.afterSnapshot);
  return after.kind === 'entity' && after.id === change.resourceId;
}

function undoGroupKey(change: AgentUndoChangeRecord): string {
  if (isReferenceChange(change)) return `entity:${change.resourceId}`;
  return resourceKey(change);
}

function findVerifiedEntityReferenceUndo(
  changes:AgentUndoChangeRecord[],selected:ReadonlySet<string>,verified:ReadonlySet<string>,creation:AgentUndoChangeRecord,
):AgentUndoChangeRecord|null{
  if(!verified.has(creation.resourceId))return null;
  return changes.find((candidate)=>selected.has(candidate.id)&&isReferenceChange(candidate)
    && candidate.resourceId===creation.resourceId&&candidate.dependsOn.includes(creation.proposalItemId))??null;
}

function isSettingsChange(change: AgentUndoChangeRecord): boolean {
  return change.resourceType === 'chat' && inverseOperation(change.inverseCommand) === 'update_settings';
}

function inverseOperation(value: unknown): string | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && typeof (value as Record<string, unknown>).operation === 'string'
    ? (value as Record<string, unknown>).operation as string : null;
}

function resourceSnapshot(value: unknown): AgentResourceSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidationError('Undo snapshot is invalid');
  const snapshot = value as Partial<AgentResourceSnapshot>;
  if (typeof snapshot.kind !== 'string' || typeof snapshot.id !== 'string' || typeof snapshot.workId !== 'string'
    || typeof snapshot.tables !== 'object' || snapshot.tables === null) throw new ValidationError('Undo snapshot is invalid');
  return snapshot as AgentResourceSnapshot;
}

function referenceSnapshot(value: unknown): EntityReferenceSet {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidationError('Reference undo snapshot is invalid');
  const snapshot = value as Partial<EntityReferenceSet>;
  if (typeof snapshot.entityId !== 'string' || !Array.isArray(snapshot.images) || typeof snapshot.status !== 'string') {
    throw new ValidationError('Reference undo snapshot is invalid');
  }
  return { ...snapshot, updatedAt: snapshot.updatedAt instanceof Date ? snapshot.updatedAt : new Date(String(snapshot.updatedAt)) } as EntityReferenceSet;
}

function settingsSnapshot(value: unknown): AgentSettingsSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidationError('Settings undo snapshot is invalid');
  const record = value as Record<string, unknown>;
  if (!Number.isInteger(record.max_self_regenerations) || !Number.isInteger(record.settings_version)) {
    throw new ValidationError('Settings undo snapshot is invalid');
  }
  return { max_self_regenerations: record.max_self_regenerations as number, settings_version: record.settings_version as number };
}

function parsePreviewMetadata(value: unknown): UndoPreviewMetadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ConflictError('Undo preview metadata is invalid');
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.changes)) throw new ConflictError('Undo preview metadata is invalid');
  const changes = record.changes.map((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new ConflictError('Undo preview metadata is invalid');
    const item = entry as Record<string, unknown>;
    if (typeof item.change_id !== 'string' || !['safe', 'conflict', 'already_undone'].includes(String(item.status))
      || (item.reason !== null && typeof item.reason !== 'string')) throw new ConflictError('Undo preview metadata is invalid');
    return { change_id: item.change_id, status: item.status as UndoPreviewChangeMetadata['status'], reason: item.reason as string | null };
  });
  return { version: 1, changes };
}

function undoDigest(runId: string, changes: UndoPreviewChangeMetadata[]): string {
  return canonicalHash({ run_id: runId, changes });
}

function toPublicChanges(changes: AgentUndoChangeRecord[], inspected: UndoPreviewChangeMetadata[]): AgentUndoPreview['changes'] {
  const labels = new Map(changes.map((change) => [change.id, change.label]));
  return inspected.map((change) => ({ change_id: change.change_id, label: labels.get(change.change_id) ?? '',
    status: change.status, reason: change.reason }));
}

function conflictReason(error: unknown): string {
  return error instanceof ConflictError ? error.message : '対象が変更または削除されています';
}
