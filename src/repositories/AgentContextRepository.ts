import type { QueryResultRow } from 'pg';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import { NotFoundError, ValidationError } from '../domain/errors/index.js';
import { PostgresAgentWorkRepository, type AgentWorkScope } from './AgentWorkRepository.js';
import { PostgresStoryRepository } from './StoryRepository.js';
import type { RepositorySchemaProfile } from './RepositorySchemaProfile.js';

export const AGENT_CONTEXT_PAGE_SIZE = 25;
export interface AgentContextPage { items: Record<string, unknown>[]; next_cursor: string | null }

/** Every tool query is constrained to an already-authorized work. Search text is
 * always a bound value; a model cannot supply table names, predicates or URLs. */
export class PostgresAgentContextRepository {
  private readonly works: PostgresAgentWorkRepository;
  private readonly stories: PostgresStoryRepository;
  public constructor(private readonly database: DatabaseClient & TransactionRunner, profile: RepositorySchemaProfile = 'canonical') {
    this.works = new PostgresAgentWorkRepository(database);
    this.stories = new PostgresStoryRepository(database, database, profile);
  }

  public async authorize(scope: AgentWorkScope): Promise<void> { await this.works.requireWork(scope); }

  public async searchWork(scope: AgentWorkScope, query: string, cursor: string | null): Promise<AgentContextPage> {
    await this.authorize(scope);
    return this.page(`SELECT * FROM (
      SELECT 'entity'::text AS kind,id,name AS title,NULL::uuid AS parent_id FROM entities WHERE work_id=$1::uuid
      UNION ALL SELECT 'chapter',id,title,work_id FROM chapters WHERE work_id=$1::uuid
      UNION ALL SELECT 'episode',e.id,e.title,e.chapter_id FROM episodes e JOIN chapters c ON c.id=e.chapter_id WHERE c.work_id=$1::uuid
    ) found WHERE COALESCE(title,'') ILIKE $2 ESCAPE '\\' ORDER BY kind,id LIMIT $3 OFFSET $4`, scope, query, cursor);
  }

  public async listPages(scope: AgentWorkScope, targetId: string, query: string, cursor: string | null): Promise<AgentContextPage> {
    await this.authorize(scope);
    await this.requireStoryTarget(scope, targetId);
    const offset = parseAgentCursor(cursor);
    const result = await this.database.query(`SELECT p.id,p.episode_id,e.chapter_id,p.page_number,p.status,p.updated_at,
      EXISTS(SELECT 1 WHERE p.generated_image IS NOT NULL) AS has_image,
      COALESCE((SELECT jsonb_agg(DISTINCT assignment->>'entity_id') FROM panels pn,
        LATERAL jsonb_array_elements(COALESCE(pn.entities,'[]'::jsonb)) assignment
        WHERE pn.page_id=p.id AND assignment->>'entity_id' IS NOT NULL),'[]'::jsonb) AS entity_ids
      FROM pages p JOIN episodes e ON e.id=p.episode_id JOIN chapters c ON c.id=e.chapter_id
      WHERE c.work_id=$1::uuid AND ($2::uuid=c.work_id OR $2::uuid=c.id OR $2::uuid=e.id)
      AND ($3='' OR COALESCE(e.title,'') ILIKE $4 ESCAPE '\\' OR EXISTS(
        SELECT 1 FROM panels pn WHERE pn.page_id=p.id AND (
          COALESCE(pn.situation_text,'') ILIKE $4 ESCAPE '\\'
          OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(pn.entities,'[]'::jsonb)) a
            JOIN entities ent ON ent.id::text=a->>'entity_id' AND ent.work_id=$1::uuid
            WHERE ent.name ILIKE $4 ESCAPE '\\' OR ent.id::text=$3))))
      ORDER BY c."order",c.id,e."order",e.id,p.page_number,p.id LIMIT $5 OFFSET $6`,
    [scope.workId, targetId, query, searchPattern(query), AGENT_CONTEXT_PAGE_SIZE + 1, offset]);
    return toPage(result.rows, offset);
  }

  public async searchChats(scope: AgentWorkScope, targetId: string | null, query: string, cursor: string | null): Promise<AgentContextPage> {
    await this.authorize(scope);
    if (targetId !== null) {
      const chat = await this.database.query('SELECT id FROM agent_chats WHERE id=$1::uuid AND work_id=$2::uuid', [targetId, scope.workId]);
      if (chat.rowCount !== 1) throw new NotFoundError('Related chat not found');
    }
    const offset = parseAgentCursor(cursor);
    const result = await this.database.query(`SELECT m.id,m.chat_id,m.sequence,m.role,m.text,m.attachment_ids,m.created_at,
      c.scope_type,c.chapter_id,c.episode_id,r.status AS run_status
      FROM agent_chat_messages m JOIN agent_chats c ON c.id=m.chat_id LEFT JOIN agent_runs r ON r.id=m.run_id
      WHERE c.work_id=$1::uuid AND ($2::uuid IS NULL OR c.id=$2::uuid) AND m.text ILIKE $3 ESCAPE '\\'
      ORDER BY m.created_at DESC,m.id DESC LIMIT $4 OFFSET $5`,
    [scope.workId, targetId, searchPattern(query), AGENT_CONTEXT_PAGE_SIZE + 1, offset]);
    return toPage(result.rows, offset);
  }

  public async story(scope: AgentWorkScope, layer: 'work' | 'chapter' | 'episode', targetId: string): Promise<unknown> {
    await this.works.snapshot(scope, layer, targetId);
    const value = layer === 'work'
      ? await this.stories.findWorkByIdAndUserId(targetId, scope.actorUserId, scope.organizationId)
      : layer === 'chapter'
        ? await this.stories.findChapterByIdAndUserId(targetId, scope.actorUserId, scope.organizationId)
        : await this.stories.findEpisodeByIdAndUserId(targetId, scope.actorUserId, scope.organizationId);
    if (value === null) throw new NotFoundError('Story not found');
    const { editHistory: _history, ...content } = value;
    return content;
  }

  public async entityReferences(scope: AgentWorkScope, entityId: string): Promise<Record<string, unknown>[]> {
    await this.works.snapshot(scope, 'entity', entityId);
    const result = await this.database.query<{ reference_images: unknown }>(
      'SELECT reference_images FROM reference_sets WHERE entity_id=$1::uuid', [entityId]);
    const images = result.rows[0]?.reference_images;
    return Array.isArray(images) ? images.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && !Array.isArray(entry)) : [];
  }

  private async requireStoryTarget(scope: AgentWorkScope, targetId: string): Promise<void> {
    if (targetId === scope.workId) return;
    const found = await this.database.query(`SELECT id FROM chapters WHERE id=$1::uuid AND work_id=$2::uuid
      UNION ALL SELECT e.id FROM episodes e JOIN chapters c ON c.id=e.chapter_id WHERE e.id=$1::uuid AND c.work_id=$2::uuid`,
    [targetId, scope.workId]);
    if (found.rowCount !== 1) throw new NotFoundError('Story scope not found');
  }

  private async page(sql: string, scope: AgentWorkScope, query: string, cursor: string | null): Promise<AgentContextPage> {
    const offset = parseAgentCursor(cursor);
    const result = await this.database.query(sql, [scope.workId, searchPattern(query), AGENT_CONTEXT_PAGE_SIZE + 1, offset]);
    return toPage(result.rows, offset);
  }
}

export function parseAgentCursor(cursor: string | null): number {
  if (cursor === null) return 0;
  if (!/^\d{1,7}$/u.test(cursor)) throw new ValidationError('Invalid agent context cursor');
  return Number(cursor);
}
function searchPattern(query: string): string { return `%${query.replace(/[\\%_]/gu, '\\$&')}%`; }
function toPage(rows: QueryResultRow[], offset: number): AgentContextPage {
  return { items: rows.slice(0, AGENT_CONTEXT_PAGE_SIZE) as Record<string, unknown>[],
    next_cursor: rows.length > AGENT_CONTEXT_PAGE_SIZE ? String(offset + AGENT_CONTEXT_PAGE_SIZE) : null };
}
