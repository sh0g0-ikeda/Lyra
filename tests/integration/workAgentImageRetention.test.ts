import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import type { DatabaseClient } from '../../src/lib/db.js';
import { PostgresAccountDeletionRepository } from '../../src/repositories/AccountDeletionRepository.js';
import { PostgresImageStorageReferenceRepository } from '../../src/repositories/ImageStorageReferenceRepository.js';
import { PostgresAgentPageImageSourceRepository } from '../../src/repositories/AgentPageImageSourceRepository.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { PostgresPageImageSourceAccess, matchesAdoptedPageImageProof } from '../../src/services/storage/PageImageSourceAccess.js';
import { PostgresWorkDeletionRepository } from '../../src/repositories/WorkDeletionRepository.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl = process.env.DATABASE_URL;
const suite = process.env.APP_ENV === 'test' && databaseUrl !== undefined ? describe : describe.skip;

suite('work agent画像の保持と明示削除', () => {
  let admin: Pool;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl, max: 1 });
    schema = `agent_image_retention_${process.pid}_${Date.now()}`;
    if (!/^agent_image_retention_[0-9]+_[0-9]+$/u.test(schema)) throw new Error('Invalid test schema');
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: databaseUrl, max: 4, options: `-c search_path=${schema},public` });
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database(pool), {
      migrationLockPollMs: 1, migrationLockMaxAttempts: 20,
    }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin !== undefined && schema !== undefined) {
      if (!/^agent_image_retention_[0-9]+_[0-9]+$/u.test(schema)) throw new Error('Invalid test schema');
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 120_000);

  it('artifact・thumbnail・undo前後画像をprune対象から保護する', async () => {
    const fixture = await insertFixture(pool);
    const keys = await new PostgresImageStorageReferenceRepository(database(pool), {
      agentImageStorageSchemaAvailable: true,
    }).findProtectedImageS3Keys({ protectRecentCandidateHours: 1 });

    expect(keys).toEqual(expect.objectContaining({
      has: expect.any(Function),
    }));
    expect([...keys]).toEqual(expect.arrayContaining([
      fixture.artifactKey, fixture.thumbnailKey, fixture.beforeKey, fixture.afterKey,
    ]));
    expect(keys.has(fixture.foreignArtifactKey)).toBe(true);
  });

  it('採用済みの現在画像は会話リセット後も利用でき、他人・別ページ・未採用・差し替え後は拒否する', async () => {
    const fixture = await insertFixture(pool);
    const page = (await pool.query<{ id: string }>("SELECT id FROM pages WHERE generated_image->>'s3_key'=$1", [fixture.artifactKey])).rows[0]!;
    const access = new PostgresPageImageSourceAccess(new PostgresAgentPageImageSourceRepository(database(pool)), true);
    const scope = { userId: fixture.userId, pageId: page.id, organizationId: null,
      workId: fixture.workId, s3Key: fixture.artifactKey };
    await pool.query('UPDATE agent_chats SET retired_at=NOW(),retired_by_user_id=$2 WHERE work_id=$1', [fixture.workId, fixture.userId]);
    expect(matchesAdoptedPageImageProof(await access.authorize(scope), scope)).toBe(true);
    await expect(access.authorize({ ...scope, userId: randomUUID() })).rejects.toThrow();
    await expect(access.authorize({ ...scope, pageId: randomUUID() })).rejects.toThrow();
    await expect(access.authorize({ ...scope, workId: randomUUID() })).rejects.toThrow();
    await expect(access.authorize({ ...scope, organizationId: randomUUID() })).rejects.toThrow();
    await pool.query("UPDATE agent_image_artifacts SET status='candidate',adoption_key=NULL,adopted_at=NULL WHERE s3_key=$1", [fixture.artifactKey]);
    await expect(access.authorize(scope)).rejects.toThrow();
    await pool.query("UPDATE agent_image_artifacts SET status='adopted',adoption_key=$2,adopted_at=NOW() WHERE s3_key=$1", [fixture.artifactKey, randomUUID()]);
    await pool.query("UPDATE pages SET generated_image=jsonb_build_object('s3_key',$2::text) WHERE id=$1", [page.id, fixture.beforeKey]);
    await expect(access.authorize(scope)).rejects.toThrow();
    const retained = await new PostgresImageStorageReferenceRepository(database(pool), { agentImageStorageSchemaAvailable: true }).findProtectedImageS3Keys({ protectRecentCandidateHours: 1 });
    expect(retained.has(fixture.artifactKey)).toBe(true);
    expect(retained.has(fixture.beforeKey)).toBe(true);
  });

  it('組織の採用画像は現在有効なメンバーだけが利用できる', async () => {
    const fixture = await insertFixture(pool);
    const viewer = await insertFixture(pool);
    const organizationId = randomUUID();
    await pool.query("INSERT INTO organizations(id,name,created_by_user_id,status) VALUES($1,'Image access',$2,'active')", [organizationId, fixture.userId]);
    await pool.query("INSERT INTO organization_members(organization_id,user_id,role,status) VALUES($1,$2,'owner','active'),($1,$3,'viewer','active')", [organizationId, fixture.userId, viewer.userId]);
    await pool.query('UPDATE works SET organization_id=$2 WHERE id=$1', [fixture.workId, organizationId]);
    await pool.query('UPDATE agent_image_artifacts SET organization_id=$2 WHERE work_id=$1', [fixture.workId, organizationId]);
    const page = (await pool.query<{ id: string }>("SELECT id FROM pages WHERE generated_image->>'s3_key'=$1", [fixture.artifactKey])).rows[0]!;
    const access = new PostgresPageImageSourceAccess(new PostgresAgentPageImageSourceRepository(database(pool)), true);
    const scope = { userId: viewer.userId, pageId: page.id, organizationId, s3Key: fixture.artifactKey };
    expect(matchesAdoptedPageImageProof(await access.authorize(scope), scope)).toBe(true);
    await expect(access.authorize({ ...scope, organizationId: null })).rejects.toThrow();
    await pool.query("UPDATE organization_members SET status='removed' WHERE organization_id=$1 AND user_id=$2", [organizationId, viewer.userId]);
    await expect(access.authorize(scope)).rejects.toThrow();
  });

  it('画像採用後の確定処理はモデルの採用ラベルと区別して表示し、保存済みの履歴を変更しない', async () => {
    const fixture = await insertFixture(pool, true);
    const artifact = (await pool.query<{ run_id: string; step_id: string; target_id: string }>('SELECT run_id,step_id,target_id FROM agent_image_artifacts WHERE s3_key=$1', [fixture.artifactKey])).rows[0]!;
    const steps = await new PostgresAgentRepository(database(pool)).listSteps({ actorUserId: fixture.userId, organizationId: null, runId: artifact.run_id });
    expect(steps[0]?.label).toBe('ページを確定');
    expect((await pool.query('SELECT label FROM agent_run_steps WHERE id=$1', [artifact.step_id])).rows[0].label).toBe('3ページ目を採用');
  });

  it('作品削除manifestは対象作品のagent画像とundo元画像だけを含む', async () => {
    const fixture = await insertFixture(pool);
    const repository = new PostgresWorkDeletionRepository(database(pool), 'canonical', {
      agentImageStorageSchemaAvailable: true,
    });
    const request = await repository.request(fixture.userId, fixture.workId, null);
    const rows = await pool.query<{ s3_key: string }>(
      'SELECT s3_key FROM work_deletion_assets WHERE request_id=$1::uuid ORDER BY s3_key', [request.id],
    );
    const keys = rows.rows.map((row) => row.s3_key);
    const prefixes = await pool.query<{ prefix: string }>(
      'SELECT prefix FROM work_deletion_prefixes WHERE request_id=$1::uuid', [request.id],
    );

    expect(keys).toEqual(expect.arrayContaining([
      fixture.artifactKey, fixture.thumbnailKey, fixture.beforeKey, fixture.afterKey,
    ]));
    expect(keys).not.toContain(fixture.foreignArtifactKey);
    expect(prefixes.rows.map((row) => row.prefix)).toContain(
      `saved/${fixture.userId}/agent/${fixture.workId}/`,
    );
  });

  it('account削除inventoryはpersonal作品のagent画像を網羅し他user画像を混ぜない', async () => {
    const fixture = await insertFixture(pool);
    const foreign = await insertFixture(pool);
    const flight = await new PostgresAccountDeletionRepository(
      database(pool), database(pool), 'canonical', { agentImageStorageSchemaAvailable: true },
    ).getFlight(fixture.userId);

    expect(flight.personalAssetKeys).toEqual(expect.arrayContaining([
      fixture.artifactKey, fixture.thumbnailKey, fixture.beforeKey, fixture.afterKey,
      fixture.foreignArtifactKey,
    ]));
    expect(flight.personalAssetKeys).not.toContain(foreign.artifactKey);
  });

  it('画像schema capabilityを渡さない旧構成ではagent tableを参照しない', async () => {
    const queries: string[] = [];
    const client: DatabaseClient = { query: async <Row extends QueryResultRow>(sql: string) => {
      queries.push(sql);
      return { command: 'SELECT', rowCount: 0, oid: 0, fields: [], rows: [] as Row[] };
    } };
    await new PostgresImageStorageReferenceRepository(client).findProtectedImageS3Keys({
      protectRecentCandidateHours: 1,
    });
    expect(queries.join('\n')).not.toContain('agent_image_artifacts');
    expect(queries.join('\n')).not.toContain('agent_change_items');
  });

  it('agent画像uploadが未確定の作品は削除受付しない', async () => {
    const fixture = await insertFixture(pool);
    await pool.query(`UPDATE agent_image_artifacts SET kind='reference',status='available',upload_state='pending',
      s3_key=NULL,thumbnail_s3_key=NULL,target_type=NULL,target_id=NULL,target_revision=NULL,
      review=NULL,adoption_key=NULL,adopted_at=NULL WHERE work_id=$1::uuid`, [fixture.workId]);
    const artifact = (await pool.query<{ id: string }>('SELECT id FROM agent_image_artifacts WHERE work_id=$1', [fixture.workId])).rows[0]!;
    await pool.query("INSERT INTO work_storage_operations(id,work_id,status) VALUES($1,$2,'executing')", [artifact.id, fixture.workId]);
    const repository = new PostgresWorkDeletionRepository(database(pool), 'canonical', {
      agentImageStorageSchemaAvailable: true,
    });

    await expect(repository.request(fixture.userId, fixture.workId, null)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await pool.query('SELECT deletion_started_at FROM works WHERE id=$1', [fixture.workId])).rows[0].deletion_started_at).toBeNull();
  });

  it('app消失後のstale uploadは決定的keyを削除manifestに載せて永久blockしない', async () => {
    const fixture = await insertFixture(pool);
    await pool.query(`UPDATE agent_image_artifacts SET kind='reference',status='available',upload_state='pending',
      s3_key=NULL,thumbnail_s3_key=NULL,target_type=NULL,target_id=NULL,target_revision=NULL,
      review=NULL,adoption_key=NULL,adopted_at=NULL WHERE work_id=$1::uuid`, [fixture.workId]);
    const artifact = (await pool.query<{ id: string; mime_type: string }>(
      'SELECT id,mime_type FROM agent_image_artifacts WHERE work_id=$1', [fixture.workId],
    )).rows[0]!;
    await pool.query("INSERT INTO work_storage_operations(id,work_id,status,updated_at) VALUES($1,$2,'executing',NOW()-INTERVAL '11 minutes')", [artifact.id, fixture.workId]);
    const request = await new PostgresWorkDeletionRepository(database(pool), 'canonical', {
      agentImageStorageSchemaAvailable: true,
    }).request(fixture.userId, fixture.workId, null);
    const keys = (await pool.query<{ s3_key: string }>(
      'SELECT s3_key FROM work_deletion_assets WHERE request_id=$1', [request.id],
    )).rows.map((row) => row.s3_key);

    expect(keys).toEqual(expect.arrayContaining([
      `saved/${fixture.userId}/agent/${fixture.workId}/${artifact.id}/reference.png`,
      `saved/${fixture.userId}/agent/${fixture.workId}/${artifact.id}/thumbnail.webp`,
    ]));
  });

  it('account削除は実行中uploadだけを待ち、失敗確定後は決定的keyを回収できる', async () => {
    const fixture = await insertFixture(pool);
    await pool.query(`UPDATE agent_image_artifacts SET kind='reference',status='available',upload_state='pending',
      s3_key=NULL,thumbnail_s3_key=NULL,target_type=NULL,target_id=NULL,target_revision=NULL,
      review=NULL,adoption_key=NULL,adopted_at=NULL WHERE work_id=$1::uuid`, [fixture.workId]);
    const artifact = (await pool.query<{ id: string }>(
      'SELECT id FROM agent_image_artifacts WHERE work_id=$1', [fixture.workId],
    )).rows[0]!;
    await pool.query("INSERT INTO work_storage_operations(id,work_id,status) VALUES($1,$2,'executing')", [artifact.id, fixture.workId]);
    const repository = new PostgresAccountDeletionRepository(
      database(pool), database(pool), 'canonical', { agentImageStorageSchemaAvailable: true },
    );

    expect((await repository.getFlight(fixture.userId)).activePersonalGenerationJobCount).toBe(1);
    await pool.query("UPDATE work_storage_operations SET updated_at=NOW()-INTERVAL '11 minutes' WHERE id=$1", [artifact.id]);
    const recovered = await repository.getFlight(fixture.userId);
    expect(recovered.activePersonalGenerationJobCount).toBe(0);
    expect(recovered.personalAssetKeys).toEqual(expect.arrayContaining([
      `saved/${fixture.userId}/agent/${fixture.workId}/${artifact.id}/reference.png`,
      `saved/${fixture.userId}/agent/${fixture.workId}/${artifact.id}/thumbnail.webp`,
    ]));
    await expect(repository.claimRequest({
      userId:fixture.userId,identityId:fixture.userId,identityKey:'f'.repeat(43),processingToken:randomUUID(),
      acknowledgePersonalSubscriptions:true,acknowledgeStoreBilling:true,acknowledgePersonalAssets:true,
    })).resolves.toMatchObject({kind:'claimed'});
    expect((await pool.query('SELECT status FROM work_storage_operations WHERE id=$1',[artifact.id])).rows[0].status).toBe('unresolved');
  });
});

async function insertFixture(pool: Pool, confirmPage = false): Promise<{
  userId: string; workId: string; artifactKey: string; thumbnailKey: string;
  beforeKey: string; afterKey: string; foreignArtifactKey: string;
}> {
  const userId = randomUUID();
  const workId = randomUUID();
  const otherWorkId = randomUUID();
  await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [userId, `${userId}@example.invalid`]);
  await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'agent image retention'),($3,$2,'other work')", [workId, userId, otherWorkId]);
  const own = await insertAgentGraph(pool, userId, workId, confirmPage);
  const foreign = await insertAgentGraph(pool, userId, otherWorkId);
  return { userId, workId, ...own, foreignArtifactKey: foreign.artifactKey };
}

async function insertAgentGraph(pool: Pool, userId: string, workId: string, confirmPage = false): Promise<{
  artifactKey: string; thumbnailKey: string; beforeKey: string; afterKey: string;
}> {
  const chatId = randomUUID();
  const messageId = randomUUID();
  const runId = randomUUID();
  const proposalId = randomUUID();
  const itemId = randomUUID();
  const stepId = randomUUID();
  const artifactId = randomUUID();
  const pageId = randomUUID();
  const chapterId = randomUUID();
  const episodeId = randomUUID();
  const artifactKey = `saved/${userId}/agent/${workId}/${artifactId}/reference.png`;
  const thumbnailKey = `saved/${userId}/agent/${workId}/${artifactId}/thumbnail.webp`;
  const beforeKey = `saved/${userId}/pages/${pageId}_final.png`;
  const afterKey = artifactKey;
  await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
  await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
  await pool.query("INSERT INTO pages(id,episode_id,page_number,status,generated_image) VALUES($1,$2,1,'generated',$3::jsonb)", [pageId, episodeId, JSON.stringify({ s3_key: afterKey })]);
  await pool.query("INSERT INTO agent_chats(id,work_id,scope_type,created_by_user_id) VALUES($1,$2,'work',$3)", [chatId, workId, userId]);
  await pool.query("INSERT INTO agent_chat_messages(id,chat_id,sequence,role,actor_user_id,text,client_request_id,request_hash) VALUES($1,$2,1,'user',$3,'edit',$4,$5)", [messageId, chatId, userId, randomUUID(), 'a'.repeat(64)]);
  await pool.query("INSERT INTO agent_runs(id,chat_id,request_message_id,actor_user_id,status,completed_at) VALUES($1,$2,$3,$4,'completed',NOW())", [runId, chatId, messageId, userId]);
  await pool.query("INSERT INTO agent_proposals(id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at) VALUES($1,$2,1,$3,'approved','edit','',false,0,NOW()+INTERVAL '1 hour')", [proposalId, runId, 'b'.repeat(64)]);
  await pool.query("INSERT INTO agent_proposal_decisions(proposal_id,actor_user_id,decision,proposal_version,proposal_digest,idempotency_key) VALUES($1,$2,'approve',1,$3,$4)", [proposalId, userId, 'b'.repeat(64), randomUUID()]);
  const operation = confirmPage ? 'update_page' : 'generate_page';
  const label = confirmPage ? '3ページ目を採用' : 'edit';
  const command = confirmPage ? { approved_command: { operation: 'execute_work_action', target_id: pageId, payload: { action: 'confirm_page' } } } : {};
  await pool.query("INSERT INTO agent_proposal_items(id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,before_summary,after_summary,amount_credits,command) VALUES($1,$2,0,$4,'page',$3,'r1',$5,'','',0,$6::jsonb)", [itemId, proposalId, pageId, operation, label, JSON.stringify(command)]);
  await pool.query("INSERT INTO agent_run_steps(id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,idempotency_key,status,completed_at) VALUES($1,$2,$3,0,$6,$7,'page',$4,$5,'completed',NOW())", [stepId, runId, itemId, pageId, randomUUID(), label, operation]);
  await pool.query(`INSERT INTO agent_image_artifacts(
    id,chat_id,run_id,step_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key,thumbnail_s3_key,
    target_type,target_id,target_revision,review,adoption_key,adopted_at
  ) VALUES($1,$2,$3,$4,$5,$6,'candidate','adopted','result','image/png',10,$7,$8,'page',$9,'r1','{}'::jsonb,$10,NOW())`,
  [artifactId, chatId, runId, stepId, userId, workId, artifactKey, thumbnailKey, pageId, randomUUID()]);
  const before = { kind: 'page', id: pageId, workId, tables: { pages: [{ id: pageId, generated_image: { s3_key: beforeKey } }] } };
  const after = { kind: 'page', id: pageId, workId, tables: { pages: [{ id: pageId, generated_image: { s3_key: afterKey } }] } };
  await pool.query(`INSERT INTO agent_change_items(
    id,step_id,ordinal,label,resource_type,resource_id,before_revision,after_revision,before_fingerprint,after_fingerprint,
    before_snapshot,after_snapshot,inverse_command
  ) VALUES($1,$2,0,'adopt','page',$3,'r1','r2',$4,$5,$6::jsonb,$7::jsonb,'{}'::jsonb)`,
  [randomUUID(), stepId, pageId, 'c'.repeat(64), 'd'.repeat(64), JSON.stringify(before), JSON.stringify(after)]);
  return { artifactKey, thumbnailKey, beforeKey, afterKey };
}

function database(pool: Pool) {
  return {
    query: (sql: string, values?: readonly unknown[]) => pool.query(sql, values === undefined ? undefined : [...values]),
    transaction: async <T>(work: (client: { query: typeof pool.query }) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({ query: client.query.bind(client) });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
  };
}
