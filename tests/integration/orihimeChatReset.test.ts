import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentArtifactRepository } from '../../src/repositories/AgentArtifactRepository.js';
import { PostgresAgentContextRepository } from '../../src/repositories/AgentContextRepository.js';
import { PostgresAgentNotificationRepository } from '../../src/repositories/AgentNotificationRepository.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { AgentChatResetService } from '../../src/services/agent/AgentChatResetService.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const url = process.env.DATABASE_URL;
const suite = process.env.APP_ENV === 'test' && url && new URL(url).hostname === '127.0.0.1'
  && new URL(url).pathname === '/lyra_test' ? describe : describe.skip;

/**
 * Design contract: reset atomically retires one episode chat and creates one
 * empty replacement. Retired content remains only as internal audit evidence;
 * user/model reads, workers, choices, runs and artifacts treat it as nonexistent.
 * Works, manuscripts, official images and balances remain outside this boundary.
 */
suite('Orihime会話リセット', () => {
  const schema = 'orihime_reset_' + randomUUID().replaceAll('-', '');
  let admin: Pool; let pool: Pool; let database: DatabaseClient & TransactionRunner;
  let repository: PostgresAgentRepository; let reset: AgentChatResetService;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url }); await admin.query('CREATE SCHEMA ' + schema);
    pool = new Pool({ connectionString: url, options: '-c search_path=' + schema + ',public', max: 4 });
    database = {
      query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> =>
        pool.query<R>(text, values ? [...values] : undefined),
      transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> =>
            client.query<R>(text, values ? [...values] : undefined) });
          await client.query('COMMIT'); return result;
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      },
    };
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
    repository = new PostgresAgentRepository(database); reset = new AgentChatResetService(repository);
  }, 120_000);
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); } });

  async function fixture(terminal = true) {
    const actorUserId = randomUUID(), workId = randomUUID(), chapterId = randomUUID(), episodeId = randomUUID(), pageId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$2,$3)',
      [actorUserId, actorUserId, actorUserId + '@example.invalid']);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'reset work')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query("INSERT INTO episodes(id,chapter_id,\"order\",story_input_mode,story_full_draft) VALUES($1,$2,1,'full','保存原稿')", [episodeId, chapterId]);
    await pool.query('INSERT INTO pages(id,episode_id,page_number,generated_image) VALUES($1,$2,1,$3::jsonb)',
      [pageId, episodeId, JSON.stringify({ s3_key: 'official/adopted.webp', width: 1000, height: 1400 })]);
    await pool.query('INSERT INTO credit_balances(user_id,monthly_credits,purchased_credits) VALUES($1,7,11)', [actorUserId]);
    const scope = { actorUserId, organizationId: null }, workScope = { ...scope, workId };
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: episodeId } });
    await pool.query('UPDATE agent_chats SET max_self_regenerations=1,settings_version=3 WHERE id=$1', [chat.id]);
    const receipt = await repository.enqueueUserMessage({ ...scope, chatId: chat.id, clientRequestId: randomUUID(),
      text: '旧会話だけにある秘密の相談', attachmentIds: [], context: { origin: 'orihime_v2' } });
    if (terminal) await pool.query("UPDATE agent_runs SET status='completed',completed_at=NOW() WHERE id=$1", [receipt.run.id]);
    const artifactId = randomUUID();
    await pool.query(`INSERT INTO agent_image_artifacts(id,chat_id,run_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key)
      VALUES($1,$2,$3,$4,$5,'reference','available','character','image/webp',10,'chat/reference.webp')`,
    [artifactId, chat.id, receipt.run.id, actorUserId, workId]);
    const choiceId = randomUUID();
    await pool.query('UPDATE agent_chats SET latest_sequence=latest_sequence+1 WHERE id=$1::uuid', [chat.id]);
    await pool.query(`INSERT INTO agent_chat_messages(chat_id,sequence,role,text,attachment_ids,context)
      SELECT $1::uuid,latest_sequence,'assistant','旧選択','{}'::uuid[],jsonb_build_object('choice_card',$2::text)
      FROM agent_chats WHERE id=$1::uuid`, [chat.id, JSON.stringify({ id: choiceId })]);
    return { actorUserId, workId, episodeId, pageId, scope, workScope, chat, runId: receipt.run.id, artifactId, choiceId };
  }

  it('旧会話を監査専用に退役し、同じ設定の空会話へ一度だけ切り替える', async () => {
    const f = await fixture(), key = randomUUID();
    const artifacts = new PostgresAgentArtifactRepository(database);
    const replacement = await reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: key });
    expect(replacement).toMatchObject({ scope: { type: 'episode', id: f.episodeId }, maxSelfRegenerations: 1 });
    expect(replacement.id).not.toBe(f.chat.id);
    await expect(reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: key })).resolves.toMatchObject({ id: replacement.id });
    await expect(reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await repository.findChat({ ...f.scope, chatId: f.chat.id })).toBeNull();
    expect(await repository.findRun({ ...f.scope, runId: f.runId })).toBeNull();
    expect(await repository.listMessages({ ...f.scope, chatId: replacement.id, limit: 10 })).toEqual([]);
    expect((await repository.resolveChat({ ...f.scope, scope: { type: 'episode', id: f.episodeId } })).id).toBe(replacement.id);
    await expect(repository.decideChoice({ ...f.scope, choiceId: f.choiceId, optionId: randomUUID(), expectedVersion: 1,
      digest: 'a'.repeat(64), idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(artifacts.findForActor(f.scope, f.artifactId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(artifacts.listByIds(f.workScope, [f.artifactId])).resolves.toEqual([]);
    expect((await new PostgresAgentContextRepository(database).searchChats(f.workScope, null, '秘密の相談', null)).items).toEqual([]);
    expect((await pool.query('SELECT story_full_draft FROM episodes WHERE id=$1', [f.episodeId])).rows[0]?.story_full_draft).toBe('保存原稿');
    expect((await pool.query('SELECT generated_image FROM pages WHERE id=$1', [f.pageId])).rows[0]?.generated_image).toMatchObject({ s3_key: 'official/adopted.webp' });
    expect((await pool.query('SELECT monthly_credits,purchased_credits FROM credit_balances WHERE user_id=$1', [f.actorUserId])).rows[0]).toMatchObject({ monthly_credits: 7, purchased_credits: 11 });
    expect(Number((await pool.query('SELECT COUNT(*) AS count FROM agent_chat_messages WHERE chat_id=$1', [f.chat.id])).rows[0]?.count)).toBeGreaterThan(0);
  });

  it('保存中uploadはresetを止め、finalize後だけresetでき、退役後のlate finalizeを拒否する', async () => {
    const f = await fixture(), artifacts = new PostgresAgentArtifactRepository(database), artifactId = randomUUID();
    const upload = { ...f.scope, workId: f.workId, chatId: f.chat.id, id: artifactId,
      clientRequestId: randomUUID(), purpose: 'appearance' as const, mimeType: 'image/png' as const,
      sizeBytes: 9, contentSha256: 'c'.repeat(64) };
    const reserved = await artifacts.reserveUpload(upload);
    expect(reserved).toMatchObject({ shouldStore: true, artifact: { uploadState: 'pending' } });
    await expect(reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: randomUUID() }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('処理を停止し') });
    await artifacts.markUploadUnresolved({ artifactId, workId: f.workId });
    await expect(reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: randomUUID() }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('処理を停止し') });
    await expect(artifacts.reserveUpload({ ...upload, id: randomUUID() })).resolves.toMatchObject({ shouldStore: true });
    const stored = { s3Key: `saved/${f.actorUserId}/agent/${f.workId}/${artifactId}/reference.png`,
      thumbnailS3Key: `saved/${f.actorUserId}/agent/${f.workId}/${artifactId}/thumbnail.webp` };
    await expect(artifacts.finalizeUpload(upload, artifactId, stored)).resolves.toMatchObject({ uploadState: 'ready' });
    await expect(reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: randomUUID() })).resolves.toMatchObject({
      scope: { type: 'episode', id: f.episodeId },
    });
    await expect(artifacts.finalizeUpload(upload, artifactId, stored)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('processing通知の送信中はresetを止め、settle後はresetでき、退役通知を再claimしない', async () => {
    const f = await fixture(), notifications = new PostgresAgentNotificationRepository(database);
    const tokenId = randomUUID(), installationId = randomUUID();
    await pool.query(`INSERT INTO mobile_push_tokens(id,user_id,installation_id,platform,locale,token_hash,token_ciphertext,encryption_key_id)
      VALUES($1,$2,$3,'android','ja',$4,$5,'test-v1')`, [tokenId, f.actorUserId, installationId,
      tokenId.replaceAll('-', '').repeat(2), `v1.${'c'.repeat(16)}.${'d'.repeat(40)}.${'e'.repeat(22)}`]);
    await notifications.setWorkChatAgentV1(f.actorUserId, installationId, true);
    await expect(notifications.enqueueForRun(f.runId)).resolves.toMatchObject({ deliveryCount: 1 });
    const [claimed] = await notifications.claimPending(1);
    expect(claimed).toBeDefined();
    await expect(reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: randomUUID() }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('処理を停止し') });
    await expect(notifications.markSent(claimed!.deliveryId, claimed!.leaseToken)).resolves.toBe(true);
    await expect(reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: randomUUID() })).resolves.toBeDefined();
    await pool.query(`UPDATE agent_notification_deliveries SET status='pending',sent_at=NULL,available_at=NOW()
      WHERE id=$1::uuid`, [claimed!.deliveryId]);
    await expect(notifications.claimPending(1)).resolves.toEqual([]);
    expect((await pool.query('SELECT status FROM agent_notification_deliveries WHERE id=$1::uuid',
      [claimed!.deliveryId])).rows[0]?.status).toBe('cancelled');
  });

  it('認可を冪等receiptより先に確認し、他人には存在を隠す', async () => {
    const f = await fixture(), key = randomUUID(); await reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: key });
    const stranger = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$2,$3)',
      [stranger, stranger, stranger + '@example.invalid']);
    await expect(reset.reset({ actorUserId: stranger, organizationId: null }, f.chat.id,
      { confirm: true, idempotency_key: key })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('リセット後も明示的な作品削除のcascadeを妨げない', async () => {
    const f = await fixture();
    await reset.reset(f.scope, f.chat.id, { confirm: true, idempotency_key: randomUUID() });
    await expect(pool.query('DELETE FROM works WHERE id=$1::uuid', [f.workId])).resolves.toMatchObject({ rowCount: 1 });
    expect((await pool.query('SELECT COUNT(*) AS count FROM agent_chat_resets WHERE old_chat_id=$1::uuid',
      [f.chat.id])).rows[0]?.count).toBe('0');
  });

  it('退会で複数receiptのactorがNULLになっても冪等制約が衝突しない', async () => {
    const first = await fixture(), second = await fixture(), key = randomUUID();
    await reset.reset(first.scope, first.chat.id, { confirm: true, idempotency_key: key });
    await reset.reset(second.scope, second.chat.id, { confirm: true, idempotency_key: key });
    await expect(pool.query(`UPDATE agent_chat_resets SET actor_user_id=NULL
      WHERE old_chat_id=ANY($1::uuid[])`, [[first.chat.id, second.chat.id]])).resolves.toMatchObject({ rowCount: 2 });
  });

  it('非終端run、未精算provider予約、実行中jobがあれば409で止める', async () => {
    const active = await fixture(false);
    await expect(reset.reset(active.scope, active.chat.id, { confirm: true, idempotency_key: randomUUID() }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('処理を停止し') });
    const reserved = await fixture(), accountId = randomUUID();
    await pool.query('INSERT INTO orihime_budget_accounts(id,user_id) VALUES($1,$2)', [accountId, reserved.actorUserId]);
    await pool.query(`INSERT INTO orihime_budget_reservations(account_id,run_id,call_id,attempt,status,maximum_cost_micro_jpy,model,rate_metadata)
      VALUES($1,$2,'reset-provider',1,'reserved',100,'test-model','{}'::jsonb)`, [accountId, reserved.runId]);
    await expect(reset.reset(reserved.scope, reserved.chat.id, { confirm: true, idempotency_key: randomUUID() })).rejects.toMatchObject({ code: 'CONFLICT' });
    const generating = await fixture(), jobId = randomUUID();
    await pool.query("INSERT INTO generation_jobs(id,user_id,job_type,status,credit_cost,params) VALUES($1,$2,'entity_generate','queued',0,'{}'::jsonb)", [jobId, generating.actorUserId]);
    await pool.query('UPDATE agent_image_artifacts SET generation_job_id=$2 WHERE id=$1', [generating.artifactId, jobId]);
    await expect(reset.reset(generating.scope, generating.chat.id, { confirm: true, idempotency_key: randomUUID() })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
