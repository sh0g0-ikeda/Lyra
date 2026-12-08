import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { PostgresAgentWorkRepository, snapshotFingerprint, snapshotRevision } from '../../src/repositories/AgentWorkRepository.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { parseAgentCommand } from '../../src/domain/agent/AgentCommand.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;
pgDescribe('承認済みの漫画編集と依頼単位の復元', () => {
  const schema = `agent_mutations_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool; let database: TestDatabase;
  beforeAll(async () => {
    admin = new Pool({ connectionString: url }); await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 8 }); database = new TestDatabase(pool);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
  }, 120000);
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); } });
  async function fixture(): Promise<{ actorUserId: string; organizationId: null; workId: string; chapter: string; episode: string; entity: string; page: string; panel: string }> {
    const actorUserId = randomUUID(); const workId = randomUUID(); const chapter = randomUUID(); const episode = randomUUID(); const entity = randomUUID(); const page = randomUUID(); const panel = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [actorUserId, `${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Agent fixture')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapter, workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episode, chapter]);
    await pool.query("INSERT INTO entities(id,work_id,user_id,entity_type,name,structured_fields) VALUES($1,$2,$3,'character','主人公',$4)", [entity, workId, actorUserId, JSON.stringify({ hair: { color: 'black', length: 'short' }, distinguishing_features: '眼鏡' })]);
    await pool.query("INSERT INTO pages(id,episode_id,page_number,generated_image,status) VALUES($1,$2,1,$3,'generated')", [page, episode, JSON.stringify({ s3_key: 'fixture/official.png', generation_mode: 'nanobanana' })]);
    await pool.query('INSERT INTO panels(id,page_id,"order",situation_text) VALUES($1,$2,1,$3)', [panel, page, '元の状況']);
    await pool.query('INSERT INTO panel_frames(page_id,panel_id,vertices,reading_order) VALUES($1,$2,$3,1)', [page, panel, JSON.stringify([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }])]);
    return { actorUserId, organizationId: null, workId, chapter, episode, entity, page, panel };
  }
  async function insertFixturePanel(pageId: string, order: number): Promise<string> {
    const panelId = randomUUID();
    await pool.query('INSERT INTO panels(id,page_id,"order",situation_text) VALUES($1,$2,$3,$4)', [panelId, pageId, order, `追加コマ${order}`]);
    await pool.query('INSERT INTO panel_frames(page_id,panel_id,vertices,reading_order) VALUES($1,$2,$3,$4)', [pageId, panelId,
      JSON.stringify([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]), order]);
    return panelId;
  }
  async function insertFixturePage(episodeId: string, pageNumber: number): Promise<string> {
    const pageId = randomUUID();
    await pool.query("INSERT INTO pages(id,episode_id,page_number,status) VALUES($1,$2,$3,'designing')", [pageId, episodeId, pageNumber]);
    await insertFixturePanel(pageId, 1);
    return pageId;
  }
  it('髪色のみ変更した場合に他のキャラ設定を保持し、復元で戻せる', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'entity', f.entity);
    const command = parseAgentCommand({ operation: 'update_entity', target_id: f.entity, payload: { structured_fields: { hair: { color: 'red' } } } });
    const mutation = await database.transaction((client) => service.execute(client, f, command, snapshotRevision(before)));
    expect((await pool.query('SELECT structured_fields FROM entities WHERE id=$1', [f.entity])).rows[0].structured_fields).toMatchObject({ hair: { color: 'red', length: 'short' }, distinguishing_features: '眼鏡' });
    await database.transaction((client) => service.undo(client, f, mutation));
    const restored = await work.snapshot(f, 'entity', f.entity);
    expect(snapshotFingerprint(restored)).toBe(snapshotFingerprint(before));
  });
  it('承認後に旧クライアントが編集した場合に古い変更を拒否する', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const before = await work.snapshot(f, 'entity', f.entity);
    await pool.query("UPDATE entities SET free_description='手動編集',updated_at=clock_timestamp() WHERE id=$1", [f.entity]);
    await expect(database.transaction((client) => new AgentMutationService().execute(client, f,
      parseAgentCommand({ operation: 'update_entity', target_id: f.entity, payload: { name: '上書き' } }), snapshotRevision(before)))).rejects.toMatchObject({ code: 'RESOURCE_STALE' });
    expect((await pool.query('SELECT name FROM entities WHERE id=$1', [f.entity])).rows[0].name).toBe('主人公');
  });
  it('後続の編集が存在する場合にundoがその編集を消さない', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService(); const before = await work.snapshot(f, 'entity', f.entity);
    const mutation = await database.transaction((client) => service.execute(client, f, parseAgentCommand({ operation: 'update_entity', target_id: f.entity, payload: { name: '新名' } }), snapshotRevision(before)));
    await pool.query("UPDATE entities SET name='後続の名前',updated_at=clock_timestamp() WHERE id=$1", [f.entity]);
    await expect(database.transaction((client) => service.undo(client, f, mutation))).rejects.toMatchObject({ code: 'RESOURCE_STALE' });
    expect((await pool.query('SELECT name FROM entities WHERE id=$1', [f.entity])).rows[0].name).toBe('後続の名前');
  });
  it('ページ追加と削除を復元した場合に元の画像・コマ・配置を保持する', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService(); const before = await work.snapshot(f, 'episode_pages', f.episode);
    const inserted = await database.transaction((client) => service.execute(client, f, parseAgentCommand({ operation: 'page_structure', target_id: f.episode, payload: { type: 'append', panel_count: 3 } }), snapshotRevision(before)));
    const pages = (await pool.query('SELECT id FROM pages WHERE episode_id=$1 ORDER BY page_number', [f.episode])).rows;
    expect(pages).toHaveLength(2);
    await database.transaction((client) => service.undo(client, f, inserted));
    expect(snapshotFingerprint(await work.snapshot(f, 'episode_pages', f.episode))).toBe(snapshotFingerprint(before));
    const removalRevision = snapshotRevision(await work.snapshot(f, 'episode_pages', f.episode));
    const removed = await database.transaction((client) => service.execute(client, f, parseAgentCommand({ operation: 'page_structure', target_id: f.episode, payload: { type: 'delete', page_id: f.page } }), removalRevision));
    expect((await pool.query('SELECT id FROM pages WHERE id=$1', [f.page])).rowCount).toBe(0);
    await database.transaction((client) => service.undo(client, f, removed));
    expect(snapshotFingerprint(await work.snapshot(f, 'episode_pages', f.episode))).toBe(snapshotFingerprint(before));
  });
  it('承認版に対してページを途中挿入し、依頼単位のundoで元の順序とグラフへ戻す', async () => {
    const f = await fixture(); const second = await insertFixturePage(f.episode, 2);
    const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'episode_pages', f.episode);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'page_structure', target_id: f.episode,
        payload: { type: 'insert_after', page_id: f.page, panel_count: 2 } }), snapshotRevision(before)));
    const created = mutation.result.created_page_id;
    expect(typeof created).toBe('string');
    expect((await pool.query('SELECT id,page_number FROM pages WHERE episode_id=$1 ORDER BY page_number', [f.episode])).rows)
      .toEqual([{ id: f.page, page_number: 1 }, { id: created, page_number: 2 }, { id: second, page_number: 3 }]);
    await database.transaction((client) => service.undo(client, f, mutation));
    expect(snapshotFingerprint(await work.snapshot(f, 'episode_pages', f.episode))).toBe(snapshotFingerprint(before));
  });
  it('承認版に対してページを並べ替え、依頼単位のundoで元の順序へ戻す', async () => {
    const f = await fixture(); const second = await insertFixturePage(f.episode, 2); const third = await insertFixturePage(f.episode, 3);
    const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'episode_pages', f.episode);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'page_structure', target_id: f.episode,
        payload: { type: 'reorder', page_ids: [third, f.page, second] } }), snapshotRevision(before)));
    expect((await pool.query('SELECT id,page_number FROM pages WHERE episode_id=$1 ORDER BY page_number', [f.episode])).rows)
      .toEqual([{ id: third, page_number: 1 }, { id: f.page, page_number: 2 }, { id: second, page_number: 3 }]);
    await database.transaction((client) => service.undo(client, f, mutation));
    expect(snapshotFingerprint(await work.snapshot(f, 'episode_pages', f.episode))).toBe(snapshotFingerprint(before));
  });
  it('コマ修正の場合に正式画像を置換せず内容だけ変更する', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const before = await work.snapshot(f, 'page', f.page);
    const command = parseAgentCommand({ operation: 'update_panel', target_id: f.panel, payload: { situation_text: '赤い髪の主人公が走る' } });
    await database.transaction((client) => new AgentMutationService().execute(client, f, command, snapshotRevision(before)));
    expect((await pool.query('SELECT generated_image FROM pages WHERE id=$1', [f.page])).rows[0].generated_image.s3_key).toBe('fixture/official.png');
    expect((await pool.query('SELECT situation_text FROM panels WHERE id=$1', [f.panel])).rows[0].situation_text).toBe('赤い髪の主人公が走る');
  });
  it('別ユーザーまたは別作品を指定した場合に編集対象を返さない', async () => {
    const f = await fixture(); const other = await fixture(); const work = new PostgresAgentWorkRepository(database);
    await expect(work.snapshot({ ...f, actorUserId: other.actorUserId }, 'entity', f.entity)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(work.snapshot(f, 'entity', other.entity)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('単一ページの復元で同じ話の他ページ番号を変えない', async () => {
    const f = await fixture(); const second = randomUUID(); const third = randomUUID();
    await pool.query('INSERT INTO pages(id,episode_id,page_number) VALUES($1,$2,2),($3,$2,3)', [second, f.episode, third]);
    const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'page', second);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'update_page', target_id: second, payload: { story_page_purpose: '中盤の展開' } }), snapshotRevision(before)));
    await database.transaction((client) => service.undo(client, f, mutation));
    expect((await pool.query('SELECT id,page_number FROM pages WHERE episode_id=$1 ORDER BY page_number', [f.episode])).rows)
      .toEqual([{ id: f.page, page_number: 1 }, { id: second, page_number: 2 }, { id: third, page_number: 3 }]);
  });
  it('作成したキャラを後続参照がなければ依頼単位で取り消せる', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'work', f.workId);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'create_entity', target_id: f.workId, payload: {
        entity_type: 'character', name: '追加キャラ', structured_fields: { hair: { color: 'blue' } }, speech_profile: { first_person: '私' },
      } }), snapshotRevision(before)));
    expect(mutation.before).toBeNull();
    expect((await pool.query('SELECT name FROM entities WHERE id=$1', [mutation.after.id])).rows[0]?.name).toBe('追加キャラ');
    await database.transaction((client) => service.undo(client, f, mutation));
    expect((await pool.query('SELECT id FROM entities WHERE id=$1', [mutation.after.id])).rowCount).toBe(0);
  });
  it('作成したキャラの生成ジョブが稼働中の場合にundoを拒否する', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'work', f.workId);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'create_entity', target_id: f.workId, payload: {
        entity_type: 'character', name: '生成中キャラ', structured_fields: {}, speech_profile: {},
      } }), snapshotRevision(before)));
    const jobId = randomUUID();
    await pool.query("INSERT INTO generation_jobs(id,user_id,job_type,status,credit_cost,params) VALUES($1,$2,'entity_generate','queued',0,$3::jsonb)",
      [jobId, f.actorUserId, JSON.stringify({ entity_id: mutation.after.id })]);
    await expect(database.transaction((client) => service.undo(client, f, mutation))).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await pool.query('SELECT id FROM entities WHERE id=$1', [mutation.after.id])).rowCount).toBe(1);
    await pool.query("UPDATE generation_jobs SET status='failed',completed_at=clock_timestamp() WHERE id=$1", [jobId]);
    await database.transaction((client) => service.undo(client, f, mutation));
  });
  it('作品情報の変更とundoでversionを逆行させない', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'work', f.workId); const beforeVersion = Number(before.tables.works?.[0]?.version);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'update_story', target_id: f.workId, payload: { layer: 'work', fields: { theme: '変更後のテーマ' } } }), snapshotRevision(before)));
    const changedVersion = Number((await work.snapshot(f, 'work', f.workId)).tables.works?.[0]?.version);
    await database.transaction((client) => service.undo(client, f, mutation));
    const restored = await work.snapshot(f, 'work', f.workId);
    expect(Number(restored.tables.works?.[0]?.version)).toBeGreaterThan(changedVersion);
    expect(changedVersion).toBeGreaterThan(beforeVersion);
    expect(restored.tables.works?.[0]?.theme).toBe(before.tables.works?.[0]?.theme);
  });
  it('episode制作メモをraw snapshotから正確にundoする', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'episode', f.episode);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'update_story', target_id: f.episode, payload: {
        layer: 'episode', fields: { production_notes_enabled: true, production_notes: ['夕景を強調'] },
      } }), snapshotRevision(before)));
    expect((await pool.query('SELECT production_notes_enabled,production_notes FROM episodes WHERE id=$1', [f.episode])).rows[0])
      .toMatchObject({ production_notes_enabled: true, production_notes: ['夕景を強調'] });
    await database.transaction((client) => service.undo(client, f, mutation));
    expect(snapshotFingerprint(await work.snapshot(f, 'episode', f.episode))).toBe(snapshotFingerprint(before));
  });
  it('レイアウトとコマ追加をそれぞれページグラフごと復元できる', async () => {
    const f = await fixture(); const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const beforeLayout = await work.snapshot(f, 'page', f.page);
    const layout = await database.transaction((client) => service.execute(client, f, parseAgentCommand({
      operation: 'update_layout', target_id: f.page, payload: { frames: [{ panel_id: f.panel,
        vertices: [{ x: 0, y: 0 }, { x: 0.8, y: 0 }, { x: 0.8, y: 1 }, { x: 0, y: 1 }],
        border_style: 'dashed', border_width: 2, border_color: '#123456', z_index: 2, reading_order: 1 }] },
    }), snapshotRevision(beforeLayout)));
    await database.transaction((client) => service.undo(client, f, layout));
    expect(snapshotFingerprint(await work.snapshot(f, 'page', f.page))).toBe(snapshotFingerprint(beforeLayout));

    const beforePanels = await work.snapshot(f, 'page', f.page);
    const appended = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'panel_structure', target_id: f.page, payload: { type: 'append' } }), snapshotRevision(beforePanels)));
    expect((await pool.query('SELECT id FROM panels WHERE page_id=$1', [f.page])).rowCount).toBe(2);
    await database.transaction((client) => service.undo(client, f, appended));
    expect(snapshotFingerprint(await work.snapshot(f, 'page', f.page))).toBe(snapshotFingerprint(beforePanels));
  });
  it('承認版に対してコマを途中挿入し、依頼単位のundoで元のページグラフへ戻す', async () => {
    const f = await fixture(); const second = await insertFixturePanel(f.page, 2);
    const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'page', f.page);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'panel_structure', target_id: f.page,
        payload: { type: 'insert_after', panel_id: f.panel } }), snapshotRevision(before)));
    const created = mutation.result.created_panel_id;
    expect(typeof created).toBe('string');
    expect((await pool.query('SELECT id,"order" FROM panels WHERE page_id=$1 ORDER BY "order"', [f.page])).rows)
      .toEqual([{ id: f.panel, order: 1 }, { id: created, order: 2 }, { id: second, order: 3 }]);
    await database.transaction((client) => service.undo(client, f, mutation));
    expect(snapshotFingerprint(await work.snapshot(f, 'page', f.page))).toBe(snapshotFingerprint(before));
  });
  it('承認版に対してコマを削除し、依頼単位のundoで内容と配置を戻す', async () => {
    const f = await fixture(); const second = await insertFixturePanel(f.page, 2);
    const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'page', f.page);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'panel_structure', target_id: f.page,
        payload: { type: 'delete', panel_id: f.panel } }), snapshotRevision(before)));
    expect((await pool.query('SELECT id,"order" FROM panels WHERE page_id=$1 ORDER BY "order"', [f.page])).rows)
      .toEqual([{ id: second, order: 1 }]);
    await database.transaction((client) => service.undo(client, f, mutation));
    expect(snapshotFingerprint(await work.snapshot(f, 'page', f.page))).toBe(snapshotFingerprint(before));
  });
  it('承認版に対してコマを並べ替え、依頼単位のundoで内容と配置を戻す', async () => {
    const f = await fixture(); const second = await insertFixturePanel(f.page, 2); const third = await insertFixturePanel(f.page, 3);
    const work = new PostgresAgentWorkRepository(database); const service = new AgentMutationService();
    const before = await work.snapshot(f, 'page', f.page);
    const mutation = await database.transaction((client) => service.execute(client, f,
      parseAgentCommand({ operation: 'panel_structure', target_id: f.page,
        payload: { type: 'reorder', panel_ids: [third, f.panel, second] } }), snapshotRevision(before)));
    expect((await pool.query('SELECT id,"order" FROM panels WHERE page_id=$1 ORDER BY "order"', [f.page])).rows)
      .toEqual([{ id: third, order: 1 }, { id: f.panel, order: 2 }, { id: second, order: 3 }]);
    await database.transaction((client) => service.undo(client, f, mutation));
    expect(snapshotFingerprint(await work.snapshot(f, 'page', f.page))).toBe(snapshotFingerprint(before));
  });
});

class TestDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}
  public query<T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<T>> { return this.pool.query<T>(text, values ? [...values] : undefined); }
  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> => client.query<R>(text, values ? [...values] : undefined) }); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
}
