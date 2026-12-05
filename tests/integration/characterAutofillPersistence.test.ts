import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresCharacterAutofillRepository } from '../../src/repositories/CharacterAutofillRepository.js';
import type { CharacterAutofillCandidate } from '../../src/services/story/CharacterAutofillFields.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.APP_ENV === 'test' && databaseUrl ? describe : describe.skip;

// Design: the repository owns the final version/authorization check and serializes
// a work roster so concurrent retries cannot create duplicate entities or states.
describePostgres('character autofill persistence', () => {
  let admin: Pool;
  let pool: Pool;
  let repository: PostgresCharacterAutofillRepository;
  const schema = `character_autofill_${process.pid}_${Date.now()}`;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema},public`, max: 8 });
    const database = new TestDatabase(pool);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    repository = new PostgresCharacterAutofillRepository(database);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });

  async function fixture(): Promise<{ user: string; work: string; episode: string }> {
    const user = randomUUID();
    const work = randomUUID();
    const chapter = randomUUID();
    const episode = randomUUID();
    await pool.query('INSERT INTO users (id,supabase_id,email) VALUES ($1,$2,$3)', [
      user, `autofill-${user}`, `${user}@example.invalid`,
    ]);
    await pool.query("INSERT INTO works (id,user_id,title) VALUES ($1,$2,'work')", [work, user]);
    await pool.query('INSERT INTO chapters (id,work_id,"order") VALUES ($1,$2,1)', [chapter, work]);
    await pool.query('INSERT INTO episodes (id,chapter_id,"order",story_input_mode,story_full_draft) VALUES ($1,$2,1,\'full\',\'ミオとノアが走る。\')', [episode, chapter]);
    return { user, work, episode };
  }

  it('必須話者を保存できない場合は先行する新規キャラもまとめてロールバックする', async () => {
    const ids = await fixture();
    await expect(repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      requiredNames: ['ミオ', 'ノア'], candidates: [
        { name: 'ミオ', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [] },
        { name: 'ノア', entityType: null, freeDescription: null, structuredFields: {}, changes: [] },
      ],
    })).rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' });
    expect((await pool.query('SELECT COUNT(*)::int AS count FROM entities WHERE work_id=$1', [ids.work])).rows[0])
      .toEqual({ count: 0 });
  });

  it('同時再実行でも既存本体を上書きせず、新規キャラと引用単位の状態を一度だけ追加する', async () => {
    const ids = await fixture();
    const existingId = randomUUID();
    await pool.query(
      `INSERT INTO entities (id,work_id,user_id,entity_type,name,free_description,structured_fields)
       VALUES ($1,$2,$3,'character','ミオ','手入力の正本', '{"character_identity":{"aliases":["Mio"]}}')`,
      [existingId, ids.work, ids.user],
    );
    await pool.query("INSERT INTO reference_sets (entity_id,status) VALUES ($1,'empty')", [existingId]);
    const candidates: CharacterAutofillCandidate[] = [
      {
        name: 'Mio', entityType: 'character', freeDescription: 'AIが作った説明', structuredFields: {},
        changes: [{ name: '負傷', description: '左頬に赤い傷', quote: 'ミオの左頬に赤い傷があり、右目が青く光る。' }],
      },
      {
        name: 'ノア', entityType: 'nonhuman', freeDescription: '青い翼を持つ',
        structuredFields: { distinctive_features: '青い翼' },
        changes: [{ name: '発光', description: '翼が光る', quote: 'ノアの翼が光る。' }],
      },
      {
        name: '影の人', entityType: null, freeDescription: null, structuredFields: {}, changes: [],
      },
    ];

    const results = await Promise.all([
      repository.saveCandidates({ userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null, candidates }),
      repository.saveCandidates({ userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null, candidates }),
    ]);

    expect(results.map((result) => result.skipped_names)).toEqual([['影の人'], ['影の人']]);
    expect(results.flatMap((result) => result.characters).filter((item) => item.name === 'ノア' && item.created)).toHaveLength(1);
    expect(results.flatMap((result) => result.characters).filter((item) => item.name === 'Mio' && item.created)).toHaveLength(0);
    const savedEntities = await pool.query<{ id: string; name: string; free_description: string | null }>(
      'SELECT id,name,free_description FROM entities WHERE work_id=$1 ORDER BY name', [ids.work],
    );
    expect(savedEntities.rows).toHaveLength(2);
    expect(savedEntities.rows.find((row) => row.id === existingId)?.free_description).toBe('手入力の正本');
    const states = await pool.query<{ entity_id: string; name: string; description: string; extra_note: string }>(
      'SELECT entity_id,name,description,extra_note FROM entity_states WHERE entity_id = ANY($1::uuid[]) ORDER BY entity_id',
      [savedEntities.rows.map((row) => row.id)],
    );
    expect(states.rows).toHaveLength(2);
    expect(states.rows.map((row) => row.extra_note).sort()).toEqual(['ノアの翼が光る。', 'ミオの左頬に赤い傷があり、右目が青く光る。']);

    const retry = await repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      candidates: [{
        name: 'ミオ', entityType: 'character', freeDescription: null, structuredFields: {},
        changes: [
          { name: '頬の異変', description: '頬に赤い傷', quote: '左頬に赤い傷' },
          { name: '目の変化', description: '右目が青く光る', quote: 'ミオの左頬に赤い傷があり、右目が青く光る。' },
        ],
      }],
    });
    expect(retry.characters).toEqual([{ entity_id: existingId, name: 'ミオ', created: false, states_added: 1 }]);
    const retriedStates = await pool.query<{ name: string; extra_note: string }>(
      'SELECT name,extra_note FROM entity_states WHERE entity_id=$1', [existingId],
    );
    expect(retriedStates.rows).toHaveLength(2);
    expect(retriedStates.rows).toEqual(expect.arrayContaining([
      { name: '負傷', extra_note: 'ミオの左頬に赤い傷があり、右目が青く光る。' },
      { name: '目の変化', extra_note: 'ミオの左頬に赤い傷があり、右目が青く光る。' },
    ]));
  });

  it('検証済み短名だけで既存人物を再利用し、手入力の本体を保持する', async () => {
    const ids = await fixture();
    const existingId = randomUUID();
    await pool.query(
      `INSERT INTO entities (id,work_id,user_id,entity_type,name,free_description,structured_fields)
       VALUES ($1,$2,$3,'character','大臣','手入力の正本','{"character_identity":{"aliases":["別名"]}}')`,
      [existingId, ids.work, ids.user],
    );
    await pool.query("INSERT INTO reference_sets (entity_id,status) VALUES ($1,'empty')", [existingId]);

    const result = await repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      requiredNames: ['カブ大臣'],
      candidates: [{
        name: 'カブ大臣', entityType: 'character', freeDescription: 'AIの説明', structuredFields: {}, changes: [],
        verifiedAliases: ['大臣'],
      }],
    });

    expect(result.characters).toEqual([{ entity_id: existingId, name: 'カブ大臣', created: false, states_added: 0 }]);
    expect((await pool.query<{ name: string; free_description: string; structured_fields: unknown }>(
      'SELECT name,free_description,structured_fields FROM entities WHERE work_id=$1', [ids.work],
    )).rows).toEqual([{
      name: '大臣', free_description: '手入力の正本', structured_fields: { character_identity: { aliases: ['別名'] } },
    }]);
  });

  it('canonical名と検証済み別名が別IDまたはobjectへ衝突すると全保存をロールバックする', async () => {
    const ids = await fixture();
    const canonicalId = randomUUID();
    const aliasId = randomUUID();
    await pool.query(
      `INSERT INTO entities (id,work_id,user_id,entity_type,name) VALUES
       ($1,$3,$4,'character','カブ大臣'),
       ($2,$3,$4,'object','大臣')`,
      [canonicalId, aliasId, ids.work, ids.user],
    );
    await pool.query("INSERT INTO reference_sets (entity_id,status) VALUES ($1,'empty'),($2,'empty')", [canonicalId, aliasId]);

    await expect(repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      requiredNames: ['カブ大臣'],
      candidates: [{
        name: 'カブ大臣', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [],
        verifiedAliases: ['大臣'],
      }],
    })).rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' });
    expect((await pool.query('SELECT id FROM entities WHERE work_id=$1', [ids.work])).rows).toHaveLength(2);
  });

  it('分割された同一canonical候補の全verified aliasを照合し、object衝突をロールバックする', async () => {
    const ids = await fixture();
    const objectId = randomUUID();
    await pool.query(
      "INSERT INTO entities (id,work_id,user_id,entity_type,name) VALUES ($1,$2,$3,'object','短名A')",
      [objectId, ids.work, ids.user],
    );
    await pool.query("INSERT INTO reference_sets (entity_id,status) VALUES ($1,'empty')", [objectId]);

    await expect(repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      requiredNames: ['正式名'],
      candidates: [
        { name: '正式名', entityType: 'character', verifiedAliases: ['短名A'], freeDescription: null, structuredFields: {}, changes: [] },
        { name: '正式名', entityType: 'character', verifiedAliases: ['短名B'], freeDescription: null, structuredFields: {}, changes: [] },
      ],
    })).rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' });
    expect((await pool.query('SELECT id FROM entities WHERE work_id=$1', [ids.work])).rows).toEqual([{ id: objectId }]);
  });

  it('別canonical候補のaliasが他候補のcanonical名と重なる場合は保存しない', async () => {
    const ids = await fixture();
    await expect(repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      candidates: [
        { name: '甲', entityType: 'character', verifiedAliases: ['乙'], freeDescription: null, structuredFields: {}, changes: [] },
        { name: '乙', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [] },
      ],
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('記号差分のverified aliasが既存人物名に一意一致すると同じIDを再利用する', async () => {
    const ids = await fixture();
    const existingId = randomUUID();
    await pool.query(
      "INSERT INTO entities (id,work_id,user_id,entity_type,name,free_description) VALUES ($1,$2,$3,'character','A B','手入力')",
      [existingId, ids.work, ids.user],
    );
    await pool.query("INSERT INTO reference_sets (entity_id,status) VALUES ($1,'empty')", [existingId]);

    const result = await repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      requiredNames: ['Canonical'],
      candidates: [{ name: 'Canonical', entityType: 'character', verifiedAliases: ['A-B'], freeDescription: 'AI', structuredFields: {}, changes: [] }],
    });
    expect(result.characters).toEqual([{ entity_id: existingId, name: 'Canonical', created: false, states_added: 0 }]);
    expect((await pool.query('SELECT id FROM entities WHERE work_id=$1', [ids.work])).rows).toEqual([{ id: existingId }]);
  });

  it('記号差分で同一視されるrosterの複数IDはrequired保存をロールバックする', async () => {
    const ids = await fixture();
    const firstId = randomUUID();
    const secondId = randomUUID();
    await pool.query(
      "INSERT INTO entities (id,work_id,user_id,entity_type,name) VALUES ($1,$3,$4,'character','A-B'),($2,$3,$4,'character','A B')",
      [firstId, secondId, ids.work, ids.user],
    );
    await pool.query("INSERT INTO reference_sets (entity_id,status) VALUES ($1,'empty'),($2,'empty')", [firstId, secondId]);

    await expect(repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      requiredNames: ['Canonical'],
      candidates: [{ name: 'Canonical', entityType: 'character', verifiedAliases: ['A-B'], freeDescription: null, structuredFields: {}, changes: [] }],
    })).rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' });
    expect((await pool.query('SELECT id FROM entities WHERE work_id=$1', [ids.work])).rows).toHaveLength(2);
  });

  it('記号差分で同一視されるcandidate canonical名はalias所有の衝突として拒否する', async () => {
    const ids = await fixture();
    await expect(repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      candidates: [
        { name: 'A-B', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [] },
        { name: 'A B', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [] },
      ],
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('同名で分割された新規候補は非競合の基本欄と残余を一人に統合して保存する', async () => {
    const ids = await fixture();
    const result = await repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      candidates: [
        { name: 'ミオ', entityType: 'character', freeDescription: '左頜に星形の傷', structuredFields: { hair: { color: 'black' } }, changes: [] },
        { name: 'ミオ', entityType: 'character', freeDescription: '右耳に金のピアス', structuredFields: { eyes: { color: 'green' }, clothing: { category: 'school' } }, changes: [] },
      ],
    });
    expect(result.characters).toHaveLength(1);
    const saved = await pool.query<{ free_description: string | null; structured_fields: unknown }>(
      'SELECT free_description,structured_fields FROM entities WHERE work_id=$1', [ids.work],
    );
    expect(saved.rows).toEqual([{
      free_description: '左頜に星形の傷 / 右耳に金のピアス',
      structured_fields: { hair: { color: 'black' }, eyes: { color: 'green' }, clothing: { category: 'school' } },
    }]);
  });

  it('レビュー指定時だけ既存人物の空の選択欄を引用付きで提案し、保存済み欄は上書きしない', async () => {
    const ids = await fixture();
    const existingId = randomUUID();
    await pool.query(
      `INSERT INTO entities (id,work_id,user_id,entity_type,name,structured_fields)
       VALUES ($1,$2,$3,'character','ミオ','{"hair":{"color":"black"}}')`,
      [existingId, ids.work, ids.user],
    );
    await pool.query("INSERT INTO reference_sets (entity_id,status) VALUES ($1,'empty')", [existingId]);
    const before = await pool.query<{ updated_at: Date }>('SELECT updated_at FROM entities WHERE id=$1', [existingId]);
    const unresolved = [{ quote: '彼女の髪は明るい。', reason: 'ambiguous_character' as const }];

    const result = await repository.saveCandidates({
      userId: ids.user, episodeId: ids.episode, version: 1, organizationId: null,
      review: { unresolved },
      candidates: [{
        name: 'ミオ', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [],
        choiceEvidence: [
          { field: 'hair.color', value: 'blonde', quote: 'ミオは金髪' },
          { field: 'eyes.color', value: 'green', quote: '目は緑色' },
          { field: 'clothing.category', value: 'school', quote: '服は制服' },
        ],
      }],
    });

    expect(result.appearance_review).toEqual({
      unresolved,
      suggestions: [
        { entity_id: existingId, name: 'ミオ', field: 'eyes.color', value: 'green', quote: '目は緑色', expected_updated_at: before.rows[0]?.updated_at.toISOString() },
        { entity_id: existingId, name: 'ミオ', field: 'clothing.category', value: 'school', quote: '服は制服', expected_updated_at: before.rows[0]?.updated_at.toISOString() },
      ],
    });
    expect((await pool.query<{ structured_fields: unknown; updated_at: Date }>(
      'SELECT structured_fields,updated_at FROM entities WHERE id=$1', [existingId],
    )).rows).toEqual([{ structured_fields: { hair: { color: 'black' } }, updated_at: before.rows[0]?.updated_at }]);
  });

  it('同名が複数ある曖昧候補と種別不明の新規候補は書き込まず名前を報告する', async () => {
    const ids = await fixture();
    const ambiguousIds = [randomUUID(), randomUUID()];
    for (const id of ambiguousIds) {
      await pool.query(
        "INSERT INTO entities (id,work_id,user_id,entity_type,name) VALUES ($1,$2,$3,'character','レン')",
        [id, ids.work, ids.user],
      );
      await pool.query("INSERT INTO reference_sets (entity_id,status) VALUES ($1,'empty')", [id]);
    }
    const result = await repository.saveCandidates({
      userId: ids.user,
      episodeId: ids.episode,
      version: 1,
      organizationId: null,
      candidates: [
        { name: 'レン', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [
          { name: '変化', description: '髪が光る', quote: 'レンの髪が光る。' },
        ] },
        { name: '正体不明', entityType: null, freeDescription: null, structuredFields: {}, changes: [] },
      ],
    });
    expect(result).toEqual({ version: 1, characters: [], skipped_names: ['レン', '正体不明'] });
    expect((await pool.query('SELECT id FROM entity_states WHERE entity_id = ANY($1::uuid[])', [ambiguousIds])).rows).toEqual([]);
    expect((await pool.query('SELECT COUNT(*)::int AS count FROM entities WHERE work_id=$1', [ids.work])).rows[0])
      .toEqual({ count: 2 });
  });

  it('組織作品は保存時点のedit_workロールをロックして再確認する', async () => {
    const ids = await fixture();
    const organizationId = randomUUID();
    await pool.query(
      "INSERT INTO organizations (id,name,created_by_user_id,status) VALUES ($1,'org',$2,'active')",
      [organizationId, ids.user],
    );
    await pool.query(
      "INSERT INTO organization_members (organization_id,user_id,role,status) VALUES ($1,$2,'editor','active')",
      [organizationId, ids.user],
    );
    await pool.query('UPDATE works SET organization_id=$1 WHERE id=$2', [organizationId, ids.work]);
    const input = {
      userId: ids.user,
      episodeId: ids.episode,
      version: 1,
      organizationId,
      candidates: [{
        name: 'ミオ', entityType: 'character' as const, freeDescription: null,
        structuredFields: {}, changes: [],
      }],
    };

    await expect(repository.saveCandidates(input)).resolves.toMatchObject({
      characters: [{ name: 'ミオ', created: true }],
    });
    await pool.query(
      "UPDATE organization_members SET role='viewer' WHERE organization_id=$1 AND user_id=$2",
      [organizationId, ids.user],
    );
    await expect(repository.saveCandidates(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await pool.query('SELECT COUNT(*)::int AS count FROM entities WHERE work_id=$1', [ids.work])).rows[0])
      .toEqual({ count: 1 });
  });

  it('保存トランザクション内でepisode versionが変わっていれば一件も書かない', async () => {
    const ids = await fixture();
    await pool.query('UPDATE episodes SET version=2 WHERE id=$1', [ids.episode]);
    await expect(repository.saveCandidates({
      userId: ids.user,
      episodeId: ids.episode,
      version: 1,
      organizationId: null,
      candidates: [{
        name: 'ミオ', entityType: 'character', freeDescription: null,
        structuredFields: {}, changes: [],
      }],
    })).rejects.toMatchObject({ code: 'RESOURCE_STALE' });
    expect((await pool.query('SELECT COUNT(*)::int AS count FROM entities WHERE work_id=$1', [ids.work])).rows[0])
      .toEqual({ count: 0 });
  });
});

class TestDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}

  public query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, values === undefined ? undefined : [...values]);
  }

  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work({
        query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) =>
          client.query<R>(text, values === undefined ? undefined : [...values]),
      });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
