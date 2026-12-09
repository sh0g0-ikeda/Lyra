import { randomUUID } from 'node:crypto';
import type { DatabaseClient } from '../lib/db.js';
import { ConflictError, ForbiddenError, NotFoundError, ResourceStaleError, ValidationError } from '../domain/errors/index.js';
import { canonicalHash, canonicalJson } from '../domain/agent/AgentPolicy.js';
import type { AgentActorScope } from '../services/agent/AgentRepository.js';
import type { AgentCommand } from '../domain/agent/AgentCommand.js';
import { buildPanelFrameTemplateInputs, resolveDefaultPanelFrameTemplateId } from '../domain/constants/panelFrameTemplates.js';
import { lockStoryEpisodeAdmission } from './StoryEpisodeAdmissionLock.js';
import { assertLegacyPersonalWriteAllowed } from './LegacyAccountDeletionWriteFence.js';

export interface AgentWorkScope extends AgentActorScope { workId: string }
export type AgentSnapshotKind = 'work' | 'chapter' | 'episode' | 'entity' | 'page' | 'episode_pages';
type ContentTable = 'works' | 'chapters' | 'episodes' | 'entities' | 'pages' | 'panels' | 'panel_frames' | 'balloons' | 'scenes' | 'entity_states' | 'reference_sets';
type ContentRow = Record<string, unknown>;
export interface AgentResourceSnapshot {
  kind: AgentSnapshotKind; id: string; workId: string;
  tables: Partial<Record<ContentTable, ContentRow[]>>;
}
const TABLE_ORDER: ContentTable[] = ['works', 'chapters', 'episodes', 'entities', 'pages', 'panels', 'panel_frames', 'balloons'];
const WRITE_ROLES = ['owner', 'admin', 'editor'];

/** Authorized, bounded graph reads and persistence details for approved mutations.
 * Snapshots are server-created journal values, never accepted from an HTTP body.
 */
export class PostgresAgentWorkRepository {
  public constructor(private readonly client: DatabaseClient) {}

  public async requireWork(scope: AgentWorkScope, write = false): Promise<ContentRow> {
    const result = await this.client.query<{ data: ContentRow }>(`
      SELECT to_jsonb(w) AS data FROM works w WHERE w.id=$1::uuid AND w.deletion_started_at IS NULL
      AND (($3::uuid IS NULL AND w.user_id=$2::uuid AND w.organization_id IS NULL)
        OR ($3::uuid IS NOT NULL AND w.organization_id=$3::uuid AND EXISTS(
          SELECT 1 FROM organization_members m WHERE m.organization_id=w.organization_id AND m.user_id=$2::uuid AND m.status='active')))
      ${write ? 'FOR SHARE OF w' : ''}`, [scope.workId, scope.actorUserId, scope.organizationId]);
    if (!result.rows[0]) throw new NotFoundError('Work not found');
    if (write) {
      if (scope.organizationId === null) {
        await assertLegacyPersonalWriteAllowed(this.client, { userId: scope.actorUserId, organizationId: null });
      } else {
        const membership = await this.client.query<{ role: string }>(
          "SELECT role FROM organization_members WHERE organization_id=$1::uuid AND user_id=$2::uuid AND status='active' FOR SHARE",
          [scope.organizationId, scope.actorUserId]);
        if (!membership.rows[0] || !WRITE_ROLES.includes(membership.rows[0].role)) throw new ForbiddenError('Editing this work is not permitted');
      }
    }
    return result.rows[0].data;
  }

  public async panelPageId(scope: AgentWorkScope, panelId: string): Promise<string> {
    await this.requireWork(scope);
    const result = await this.client.query<{ page_id: string }>(`
      SELECT p.page_id FROM panels p JOIN pages pg ON pg.id=p.page_id
      JOIN episodes e ON e.id=pg.episode_id JOIN chapters c ON c.id=e.chapter_id
      WHERE p.id=$1::uuid AND c.work_id=$2::uuid`, [panelId, scope.workId]);
    if (!result.rows[0]) throw new NotFoundError('Panel not found');
    return result.rows[0].page_id;
  }

  public async snapshot(scope: AgentWorkScope, kind: AgentSnapshotKind, id: string, lock = false, creativeDetails = false): Promise<AgentResourceSnapshot> {
    await this.requireWork(scope, lock);
    const tables: AgentResourceSnapshot['tables'] = {};
    if (kind === 'work') {
      if (id !== scope.workId) throw new NotFoundError('Work not found');
      tables.works = await this.rows('works', 't.id=$1::uuid', [id], lock);
    } else if (kind === 'entity') {
      tables.entities = await this.rows('entities', 't.id=$1::uuid AND t.work_id=$2::uuid', [id, scope.workId], lock);
    } else if (kind === 'chapter') {
      tables.chapters = await this.rows('chapters', 't.id=$1::uuid AND t.work_id=$2::uuid', [id, scope.workId], lock);
    } else if (kind === 'episode') {
      tables.episodes = await this.rows('episodes', 't.id=$1::uuid AND EXISTS(SELECT 1 FROM chapters c WHERE c.id=t.chapter_id AND c.work_id=$2::uuid)', [id, scope.workId], lock);
    } else {
      const episode = await this.client.query<{ id: string }>(kind === 'page'
        ? 'SELECT e.id FROM pages p JOIN episodes e ON e.id=p.episode_id JOIN chapters c ON c.id=e.chapter_id WHERE p.id=$1::uuid AND c.work_id=$2::uuid'
        : 'SELECT e.id FROM episodes e JOIN chapters c ON c.id=e.chapter_id WHERE e.id=$1::uuid AND c.work_id=$2::uuid', [id, scope.workId]);
      if (!episode.rows[0]) throw new NotFoundError('Page context not found');
      if (lock) {
        await lockStoryEpisodeAdmission(this.client, episode.rows[0].id);
        await this.client.query('SELECT id FROM episodes WHERE id=$1::uuid FOR UPDATE', [episode.rows[0].id]);
      }
      tables.pages = await this.rows('pages', kind === 'page' ? 't.id=$1::uuid' : 't.episode_id=$1::uuid', [id], lock);
      const pageIds = tables.pages.map(rowId);
      for (const table of ['panels', 'panel_frames', 'balloons'] as const) {
        tables[table] = await this.rows(table, 't.page_id=ANY($1::uuid[])', [pageIds], lock);
      }
    }
    if (kind !== 'episode_pages' && Object.values(tables)[0]?.length === 0) throw new NotFoundError('Editing target not found');
    // Only the v2 creative actions extend their approval fence. Existing v1
    // hashes and undo journals retain their exact historical projection.
    if (creativeDetails) await this.addCreativeDetails(scope, kind, id, tables, lock);
    const snapshot = { kind, id, workId: scope.workId, tables };
    canonicalJson(snapshot);
    return snapshot;
  }

  private async addCreativeDetails(scope: AgentWorkScope, kind: AgentSnapshotKind, id: string,
    tables: AgentResourceSnapshot['tables'], lock: boolean): Promise<void> {
    if (kind === 'entity') {
      tables.entity_states = await this.rows('entity_states', 't.entity_id=$1::uuid', [id], lock);
      tables.reference_sets = await this.rows('reference_sets', 't.entity_id=$1::uuid', [id], lock);
      return;
    }
    if (kind === 'page' || kind === 'episode_pages') return;
    // Sibling ordering and cross-chapter moves depend on the hierarchy, while
    // deleting a parent must detect changes anywhere in the affected subtree.
    tables.chapters = await this.rows('chapters', 't.work_id=$1::uuid', [scope.workId], lock);
    tables.episodes = await this.rows('episodes', 't.chapter_id=ANY($1::uuid[])', [tables.chapters.map(rowId)], lock);
    const episodeIds = tables.episodes.filter((row) => kind === 'work'
      || (kind === 'chapter' ? row.chapter_id === id : row.id === id)).map(rowId);
    tables.scenes = await this.rows('scenes', 't.episode_id=ANY($1::uuid[])', [episodeIds], lock);
    tables.pages = await this.rows('pages', 't.episode_id=ANY($1::uuid[])', [episodeIds], lock);
    const pageIds = tables.pages.map(rowId);
    for (const table of ['panels', 'panel_frames', 'balloons'] as const) {
      tables[table] = await this.rows(table, 't.page_id=ANY($1::uuid[])', [pageIds], lock);
    }
    tables.entity_states = await this.rows('entity_states', 't.scene_id=ANY($1::uuid[])', [tables.scenes.map(rowId)], lock);
    if (kind === 'work') {
      tables.entities = await this.rows('entities', 't.work_id=$1::uuid', [scope.workId], lock);
      const ids = tables.entities.map(rowId);
      tables.entity_states = await this.rows('entity_states', 't.entity_id=ANY($1::uuid[])', [ids], lock);
      tables.reference_sets = await this.rows('reference_sets', 't.entity_id=ANY($1::uuid[])', [ids], lock);
    }
  }

  public async requirePagesIdle(snapshot: AgentResourceSnapshot): Promise<void> {
    const pages = snapshot.tables.pages ?? [];
    const ids = pages.map(rowId);
    if (pages.some((row) => row.status === 'generating')) throw new ConflictError('A target page is generating');
    const episodeIds = [...new Set(pages.map((row) => String(row.episode_id)))];
    if (snapshot.kind === 'episode_pages') episodeIds.push(snapshot.id);
    const active = await this.client.query(`SELECT id FROM generation_jobs WHERE status IN ('queued','processing')
      AND (params->>'page_id'=ANY($1::text[]) OR (job_type IN ('episode_page_skeleton','episode_story_autofill') AND params->>'episode_id'=ANY($2::text[]))) LIMIT 1`, [ids, episodeIds]);
    if ((active.rowCount ?? 0) > 0) throw new ConflictError('Generation is active for this editing target');
  }

  public async applyPageStructure(scope: AgentWorkScope, episodeId: string, input: Extract<AgentCommand, { operation: 'page_structure' }>['payload']): Promise<{ createdPageId: string | null }> {
    const snapshot = await this.snapshot(scope, 'episode_pages', episodeId, true);
    await this.requirePagesIdle(snapshot);
    const pages = [...(snapshot.tables.pages ?? [])].sort((a, b) => Number(a.page_number) - Number(b.page_number));
    const ids = pages.map(rowId);
    let createdPageId: string | null = null;
    let desiredIds: string[];
    if (input.type === 'reorder') {
      if (input.page_ids.length !== ids.length || input.page_ids.some((id) => !ids.includes(id))) throw new ValidationError('Page order must include each current page');
      desiredIds = input.page_ids;
    } else if (input.type === 'delete') {
      if (!ids.includes(input.page_id)) throw new NotFoundError('Page not found in this episode');
      await this.client.query('DELETE FROM panel_frames WHERE page_id=$1::uuid', [input.page_id]);
      await this.client.query('DELETE FROM pages WHERE id=$1::uuid AND episode_id=$2::uuid', [input.page_id, episodeId]);
      desiredIds = ids.filter((id) => id !== input.page_id);
    } else {
      if (ids.length >= 1000) throw new ValidationError('The episode page limit was reached');
      if (input.type === 'insert_after' && !ids.includes(input.page_id)) throw new NotFoundError('Insertion page not found');
      createdPageId = randomUUID();
      const pageNumber = Math.max(0, ...pages.map((page) => Number(page.page_number))) + 1;
      await this.client.query('INSERT INTO pages(id,episode_id,page_number) VALUES($1::uuid,$2::uuid,$3)', [createdPageId, episodeId, pageNumber]);
      const template = resolveDefaultPanelFrameTemplateId(input.panel_count);
      if (template === null) throw new ValidationError('No page layout exists for the requested panel count');
      const frames = buildPanelFrameTemplateInputs(template);
      for (let i = 0; i < input.panel_count; i += 1) {
        const panelId = randomUUID();
        await this.client.query('INSERT INTO panels(id,page_id,"order") VALUES($1::uuid,$2::uuid,$3)', [panelId, createdPageId, i + 1]);
        const frame = frames[i]!;
        await this.client.query(`INSERT INTO panel_frames(id,page_id,panel_id,vertices,border_style,border_width,border_color,z_index,reading_order)
          VALUES($1::uuid,$2::uuid,$3::uuid,$4::jsonb,$5,$6,$7,$8,$9)`, [randomUUID(), createdPageId, panelId, JSON.stringify(frame.vertices), frame.borderStyle, frame.borderWidth, frame.borderColor, frame.zIndex, frame.readingOrder]);
      }
      desiredIds = [...ids];
      desiredIds.splice(input.type === 'append' ? ids.length : ids.indexOf(input.page_id) + 1, 0, createdPageId);
    }
    await this.shiftOrdering('pages', 'episode_id', episodeId, 'page_number');
    for (const [index, id] of desiredIds.entries()) {
      await this.client.query("UPDATE pages SET page_number=$3,updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$1::uuid AND episode_id=$2::uuid", [id, episodeId, index + 1]);
    }
    return { createdPageId };
  }

  public async restore(scope: AgentWorkScope, before: AgentResourceSnapshot | null, after: AgentResourceSnapshot): Promise<void> {
    await this.requireWork(scope, true);
    if (after.workId !== scope.workId || (before !== null && before.workId !== scope.workId)) throw new NotFoundError('Undo target not found');
    const current = await this.snapshot(scope, after.kind, after.id, true);
    if (snapshotFingerprint(current) !== snapshotFingerprint(after)) throw new ResourceStaleError();
    await this.requirePagesIdle(current);
    if (before === null) {
      if (after.kind !== 'entity') throw new ValidationError('Unsupported created resource undo');
      const refs = await this.client.query(`SELECT 1 FROM panels p JOIN pages pg ON pg.id=p.page_id JOIN episodes e ON e.id=pg.episode_id JOIN chapters c ON c.id=e.chapter_id
        WHERE c.work_id=$2::uuid AND (p.entities::text LIKE $3 OR p.dialogue::text LIKE $3)
        UNION ALL SELECT 1 FROM works WHERE id=$2::uuid AND main_entity_ids::text LIKE $3
        UNION ALL SELECT 1 FROM chapters WHERE work_id=$2::uuid AND entities_involved::text LIKE $3
        UNION ALL SELECT 1 FROM episodes e JOIN chapters c ON c.id=e.chapter_id WHERE c.work_id=$2::uuid AND e.entities_involved::text LIKE $3
        UNION ALL SELECT 1 FROM balloons WHERE speaker_entity_id=$1::uuid
        UNION ALL SELECT 1 FROM entity_states WHERE entity_id=$1::uuid
        UNION ALL SELECT 1 FROM generation_jobs WHERE status IN ('queued','processing') AND params->>'entity_id'=$1::text LIMIT 1`, [after.id, scope.workId, `%${after.id}%`]);
      if ((refs.rowCount ?? 0) > 0) throw new ConflictError('Created character is used by later edits');
      await this.client.query('DELETE FROM entities WHERE id=$1::uuid AND work_id=$2::uuid', [after.id, scope.workId]);
      return;
    }
    if (before.kind !== after.kind || before.id !== after.id) throw new ValidationError('Undo resource does not match its receipt');
    await this.validateRestoredReferences(scope, before);
    const pageIds = [...new Set([...(current.tables.pages ?? []).map(rowId), ...(before.tables.pages ?? []).map(rowId)])];
    for (const table of ['panel_frames', 'balloons', 'panels'] as const) {
      if (before.tables[table] !== undefined) await this.client.query(`DELETE FROM ${table} WHERE page_id=ANY($1::uuid[]) AND NOT(id=ANY($2::uuid[]))`, [pageIds, before.tables[table]!.map(rowId)]);
    }
    if (before.tables.pages !== undefined) {
      const keep = before.tables.pages.map(rowId);
      const remove = (current.tables.pages ?? []).map(rowId).filter((id) => !keep.includes(id));
      if (remove.length > 0) await this.client.query('DELETE FROM pages WHERE id=ANY($1::uuid[])', [remove]);
      // A page snapshot contains only one page. Shifting its whole episode here
      // would strand every sibling at temporary order values because they are
      // intentionally absent from this restore. Full graph restores do include
      // every episode page and can safely shift before replaying their order.
      if (before.kind === 'episode_pages') {
        const episodeIds = [...new Set(before.tables.pages.map((row) => String(row.episode_id)))];
        for (const episodeId of episodeIds) await this.shiftOrdering('pages', 'episode_id', episodeId, 'page_number');
      }
    }
    for (const pageId of pageIds) {
      if (before.tables.panels !== undefined) await this.shiftOrdering('panels', 'page_id', pageId, 'order');
    }
    for (const table of TABLE_ORDER) {
      const rows = before.tables[table];
      if (rows === undefined || rows.length === 0) continue;
      const columns = await this.client.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1 ORDER BY ordinal_position`, [table]);
      const mutable = columns.rows.map((row) => row.column_name).filter((column) => !['id', 'created_at', 'edit_history'].includes(column));
      if (mutable.some((column) => !/^[a-z][a-z0-9_]*$/u.test(column))) throw new ValidationError('Unexpected persistence schema');
      const assignments = mutable.map((column) => column === 'updated_at'
        ? `updated_at=GREATEST(clock_timestamp(),${table}.updated_at+INTERVAL '1 millisecond')`
        : column === 'version' ? `version=${table}.version+1` : `"${column}"=EXCLUDED."${column}"`).join(',');
      for (const row of rows) {
        await this.client.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_record(NULL::${table},$1::jsonb) ON CONFLICT(id) DO UPDATE SET ${assignments}`, [JSON.stringify(row)]);
      }
    }
  }

  private async validateRestoredReferences(scope: AgentWorkScope, snapshot: AgentResourceSnapshot): Promise<void> {
    const entityIds = new Set<string>();
    for (const panel of snapshot.tables.panels ?? []) {
      for (const list of [panel.entities, panel.dialogue]) {
        if (!Array.isArray(list)) continue;
        for (const item of list) if (typeof item === 'object' && item !== null && typeof item.entity_id === 'string') entityIds.add(item.entity_id);
      }
    }
    for (const balloon of snapshot.tables.balloons ?? []) if (typeof balloon.speaker_entity_id === 'string') entityIds.add(balloon.speaker_entity_id);
    if (entityIds.size === 0) return;
    const found = await this.client.query('SELECT id FROM entities WHERE work_id=$1::uuid AND id=ANY($2::uuid[])', [scope.workId, [...entityIds]]);
    if (found.rowCount !== entityIds.size) throw new ConflictError('A referenced character changed or was deleted');
  }

  private async rows(table: ContentTable, where: string, values: readonly unknown[], lock: boolean): Promise<ContentRow[]> {
    const result = await this.client.query<{ data: ContentRow }>(`SELECT to_jsonb(t) AS data FROM ${table} t WHERE ${where} ORDER BY t.id ${lock ? 'FOR UPDATE OF t' : ''}`, values);
    return result.rows.map((row) => row.data);
  }
  private async shiftOrdering(table: 'pages' | 'panels', parent: 'episode_id' | 'page_id', parentId: string, order: 'page_number' | 'order'): Promise<void> {
    await this.client.query(`UPDATE ${table} SET "${order}"="${order}"+(SELECT COALESCE(MAX("${order}"),0)+1001 FROM ${table} WHERE ${parent}=$1::uuid) WHERE ${parent}=$1::uuid`, [parentId]);
  }
}

export function snapshotRevision(snapshot: AgentResourceSnapshot): string { return canonicalHash(snapshot); }
export function snapshotFingerprint(snapshot: AgentResourceSnapshot): string {
  const tables = Object.fromEntries(Object.entries(snapshot.tables).map(([table, rows]) => [table,
    rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !['updated_at', 'created_at', 'version', 'edit_history'].includes(key)))),
  ]));
  return canonicalHash({ kind: snapshot.kind, id: snapshot.id, workId: snapshot.workId, tables });
}
function rowId(row: ContentRow): string {
  if (typeof row.id !== 'string') throw new ValidationError('Persisted content is missing its identity');
  return row.id;
}
