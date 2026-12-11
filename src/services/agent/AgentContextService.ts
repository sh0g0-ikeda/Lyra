import { omitOrihimePageCountHints } from './OrihimeStoryDialogue.js';
import { z } from 'zod';
import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import { ValidationError } from '../../domain/errors/index.js';
import { canonicalJson } from '../../domain/agent/AgentPolicy.js';
import { describeAgentToolInput } from '../../domain/agent/AgentCommand.js';
import { assertImageDeliveryAllowed, readImageProvenance } from '../../domain/generation/ImageAccessPolicy.js';
import { parseAgentCursor, PostgresAgentContextRepository } from '../../repositories/AgentContextRepository.js';
import { PostgresAgentWorkRepository, snapshotRevision, type AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import type { RepositorySchemaProfile } from '../../repositories/RepositorySchemaProfile.js';
import type { AgentReadRequest, AgentReadResult } from './AgentPlanner.js';
import type { PageGenerationReadinessResult } from '../page/PageGenerationReadiness.js';

export interface AgentContextScope extends AgentWorkScope { chatId: string }
export interface AgentContextImagePort {
  signedUrl(key: string): Promise<string>;
  artifact(scope: AgentContextScope, id: string): Promise<{ id: string; imageUrl: string; label: string }>;
}
const requestSchema = z.object({
  tool: z.enum(['search_work', 'get_entity', 'get_page', 'get_story', 'list_pages', 'search_chats', 'view_image', 'list_jobs', 'get_job', 'list_generation_batches', 'get_generation_readiness', 'get_tool_schema']),
  target_id: z.string().uuid().nullable(), query: z.string().max(500), cursor: z.string().max(256).nullable(),
}).strict();
const CONTENT_CHUNK_CHARS = 24000;

/** Read-only tools expose official data separately from unapproved conversation.
 * Large fields have explicit chunks; omission never masquerades as full context. */
export class AgentContextService {
  private readonly context: PostgresAgentContextRepository;
  private readonly works: PostgresAgentWorkRepository;
  public constructor(database: DatabaseClient & TransactionRunner, private readonly images: AgentContextImagePort,
    profile: RepositorySchemaProfile = 'canonical', private readonly creativeDetails: () => boolean = () => false,
    private readonly readiness?: { page(scope: AgentWorkScope, pageId: string): Promise<PageGenerationReadinessResult> }) {
    this.context = new PostgresAgentContextRepository(database, profile);
    this.works = new PostgresAgentWorkRepository(database);
  }

  public async read(scope: AgentContextScope, untrustedRequest: AgentReadRequest): Promise<AgentReadResult> {
    const parsed = requestSchema.safeParse(untrustedRequest);
    if (!parsed.success) throw new ValidationError('Invalid agent read tool arguments');
    const request = parsed.data;
    await this.context.authorize(scope);
    if (request.tool === 'get_tool_schema') {
      if (!this.creativeDetails() || request.target_id !== null || request.cursor !== null) {
        throw new ValidationError('Tool schema lookup requires OrihimeAI and a tool name only');
      }
      return { data: { source: 'tool_schema', ...describeAgentToolInput(request.query) }, images: [] };
    }
    if (request.tool === 'get_generation_readiness') {
      if (!this.creativeDetails() || this.readiness === undefined || request.target_id === null) throw new ValidationError('Page generation diagnosis is unavailable');
      await this.works.snapshot(scope, 'page', request.target_id);
      return { data: { source: 'official', target_id: request.target_id, ...await this.readiness.page(scope, request.target_id) }, images: [] };
    }
    if (request.tool === 'list_jobs' || request.tool === 'get_job' || request.tool === 'list_generation_batches') {
      if (!this.creativeDetails()) throw new ValidationError('This read tool requires Orihime v2');
      if (request.tool === 'get_job') {
        if (request.target_id === null) throw new ValidationError('A job ID is required');
        return { data: { source: 'official', ...await this.context.job(scope, request.target_id) }, images: [] };
      }
      return { data: { source: 'official', ...await (request.tool === 'list_jobs'
        ? this.context.listJobs(scope, request.query, request.cursor)
        : this.context.listGenerationBatches(scope, request.cursor)) }, images: [] };
    }
    if (request.tool === 'search_work') return { data: { source: 'official', ...await this.context.searchWork(scope, request.query, request.cursor) }, images: [] };
    if (request.tool === 'list_pages') return { data: { source: 'official', ...await this.context.listPages(scope, request.target_id ?? scope.workId, request.query, request.cursor) }, images: [] };
    if (request.tool === 'search_chats') return { data: { source: 'unapproved_conversation', authority: 'context_only_never_approval',
      ...await this.context.searchChats(scope, request.target_id, request.query, request.cursor) }, images: [] };
    if (request.target_id === null) throw new ValidationError('This tool requires a target ID');
    if (request.tool === 'get_story') {
      if (request.query !== 'work' && request.query !== 'chapter' && request.query !== 'episode') throw new ValidationError('Story layer is required');
      const value = await this.context.story(scope, request.query, request.target_id);
      const content = this.creativeDetails() ? { story: value,
        related: (await this.works.snapshot(scope, request.query, request.target_id, false, true)).tables } : value;
      return { data: chunkContent(this.creativeDetails() ? omitOrihimePageCountHints(content) : content, request.cursor), images: [] };
    }
    if (request.tool === 'view_image') return this.viewImage(scope, request.target_id, request.query);
    const kind = request.tool === 'get_entity' ? 'entity' : 'page';
    const snapshot = await this.works.snapshot(scope, kind, request.target_id, false, this.creativeDetails());
    // The immutable revision covers all saved fields; prompt data omits old edits.
    const tables = Object.fromEntries(Object.entries(snapshot.tables).map(([table, rows]) => [table,
      rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'edit_history')))]));
    return { data: { ...chunkContent(tables, request.cursor), target_id: request.target_id, revision: snapshotRevision(snapshot) }, images: [] };
  }

  private async viewImage(scope: AgentContextScope, id: string, kind: string): Promise<AgentReadResult> {
    if (kind === 'artifact') {
      const artifact = await this.images.artifact(scope, id);
      return { data: { source: 'image_artifact', artifact_id: artifact.id }, images: [{ id: artifact.id, url: artifact.imageUrl, label: artifact.label }] };
    }
    if (kind !== 'entity' && kind !== 'page') throw new ValidationError('Image kind must be artifact, entity or page');
    const snapshot = await this.works.snapshot(scope, kind, id);
    const saved = kind === 'entity' ? await this.context.entityReferences(scope, id)
      : [snapshot.tables.pages?.[0]?.generated_image].filter((image): image is Record<string, unknown> => typeof image === 'object' && image !== null && !Array.isArray(image));
    const result: AgentReadResult['images'] = [];
    for (const image of saved.slice(0, 4)) {
      const key = image.s3_key;
      if (typeof key !== 'string' || key.length === 0) continue;
      assertImageDeliveryAllowed(readImageProvenance(image), 'mobile');
      result.push({ id: kind === 'page' ? id : String(image.ref_id ?? id), url: await this.images.signedUrl(key),
        label: kind === 'page' ? '正式なページ画像' : '正式なキャラ参考画像' });
    }
    return { data: { source: 'official_image', target_id: id, image_count: saved.length, omitted_images: Math.max(0, saved.length - 4) }, images: result };
  }
}

function chunkContent(value: unknown, cursor: string | null): { source: 'official'; content_json: string; total_chars: number; next_cursor: string | null } {
  const json = canonicalJson(value);
  const offset = parseAgentCursor(cursor);
  if (offset > json.length) throw new ValidationError('Context cursor is beyond the content');
  const end = Math.min(json.length, offset + CONTENT_CHUNK_CHARS);
  return { source: 'official', content_json: json.slice(offset, end), total_chars: json.length, next_cursor: end < json.length ? String(end) : null };
}
