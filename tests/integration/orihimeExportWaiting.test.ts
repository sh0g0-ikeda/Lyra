import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { PostgresAgentAssistantAttachmentRepository } from '../../src/repositories/AgentAssistantAttachmentRepository.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { AgentProposalService } from '../../src/services/agent/AgentProposalService.js';
import { AgentOperationService, type AgentActionExecutionContext } from '../../src/services/agent/AgentOperationService.js';
import { AgentEpisodeExportAdmissionService } from '../../src/services/agent/AgentEpisodeExportAdmissionService.js';
import { EpisodeExportService } from '../../src/services/export/EpisodeExportService.js';
import { AgentCancellationRecoveryService } from '../../src/services/agent/AgentCancellationRecoveryService.js';
import { PostgresEpisodeExportJobRepository } from '../../src/repositories/EpisodeExportJobRepository.js';
import type { AgentPlan } from '../../src/services/agent/AgentPlanner.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;
pgDescribe('Orihimeの書き出し待機', () => {
  const schema = `orihime_exports_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool; let database: TestDatabase; let repository: PostgresAgentRepository;
  beforeAll(async () => {
    admin = new Pool({ connectionString: url }); await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 4 });
    database = new TestDatabase(pool); repository = new PostgresAgentRepository(database);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
  }, 120000);
  afterAll(async () => { await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); } });

  it.each(['completed', 'queued_cancel', 'processing_cancel', 'atomic_admission'] as const)('export専用jobの完了・停止をscope内で処理する（%s）', async (mode) => {
    const actorUserId = randomUUID(), workId = randomUUID(), chapterId = randomUUID(), episodeId = randomUUID(), pageId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [actorUserId, `${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Export')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
    await pool.query('INSERT INTO pages(id,episode_id,page_number) VALUES($1,$2,1)', [pageId, episodeId]);
    await pool.query(`UPDATE pages SET generated_image=$2::jsonb WHERE id=$1`, [pageId, JSON.stringify({ s3_key: 'saved/page.png' })]);
    const scope = { actorUserId, organizationId: null, workId };
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: episodeId } });
    await repository.enqueueUserMessage({ ...scope, chatId: chat.id, clientRequestId: randomUUID(), text: 'PDFにして', attachmentIds: [], context: { origin: 'orihime_v2' } });
    let claim = (await repository.claimNextRun({ workerId: 'export-test', leaseDurationMs: 120000 }))!;
    const mutation = new AgentMutationService();
    const proposals = new AgentProposalService(repository, database, mutation, { quote: async () => ({ amountCredits: 0 }) },
      { isOutsideScope: async () => false }, { read: async () => ({ settingsVersion: 1, maxSelfRegenerations: 2 }) });
    const plan: AgentPlan = { kind: 'propose', message: 'PDFを書き出します', summary: 'PDF', impact: '現在の話', operations: [{
      id: randomUUID(), label: 'PDF', dependsOn: [], command: { operation: 'execute_work_action', target_id: episodeId,
        payload: { action: 'export_episode', input: { format: 'pdf', page_ids: [pageId] } } },
    }] };
    let proposal = await proposals.create({ scope, chat, claim, plan, protocolVersion: 2 });
    await repository.decideProposal({ ...scope, proposalId: proposal.id, decision: 'approve', expectedVersion: proposal.version,
      proposalDigest: proposal.digest, idempotencyKey: randomUUID() }, (client, current) => proposals.preflight(client, scope, current));
    proposal = (await repository.findLatestProposal({ ...scope, runId: claim.run.id }))!;
    claim = (await repository.claimNextRun({ workerId: 'export-test', leaseDurationMs: 120000 }))!;
    const itemId = proposal.items[0]!.id;
    let jobId: string = randomUUID();
    if (mode !== 'atomic_admission') await pool.query(`INSERT INTO episode_export_jobs(id,user_id,episode_id,format,filename,page_ids,page_snapshot,request_fingerprint,idempotency_key,expires_at)
      VALUES($1,$2,$3,'pdf','story.pdf',$4,$5,$6,$7,NOW()+INTERVAL '1 day')`,
    [jobId, actorUserId, episodeId, [pageId], JSON.stringify([{ page_id: pageId, page_number: 1, s3_key: 'saved/page.png', mime_type: 'image/png' }]), 'a'.repeat(64), itemId]);
    let failAfterJob = true;
    const admission = new AgentEpisodeExportAdmissionService(repository, (client, transactionTime) => {
      const service = new EpisodeExportService(new PostgresEpisodeExportJobRepository(client, { transaction: (callback) => callback(client) }),
        { dispatchJob: async () => undefined }, { sign: async () => { throw new Error('not used'); } }, { now: () => transactionTime });
      return { createExport: async (...args) => {
        const accepted = await service.createExport(...args);
        if (failAfterJob) { failAfterJob = false; throw new Error('injected after export insertion'); }
        return accepted;
      } };
    });
    const action = vi.fn(async (context: AgentActionExecutionContext) => {
      if (mode === 'atomic_admission') {
        const accepted = await admission.create(context, { audience: 'mobile', format: 'pdf', pageIds: [pageId], idempotencyKey: itemId });
        jobId = accepted.jobId;
      }
      return { kind: 'waiting_job' as const, jobKind: 'episode_export' as const, jobId,
        ...(mode === 'atomic_admission' ? { durablyLinked: true } : {}),
        result: { workflow: 'export_episode', job_id: jobId, status: 'queued' } };
    });
    const operations = new AgentOperationService(repository, mutation, { execute: vi.fn() }, { execute: action });
    if (mode === 'atomic_admission') {
      await expect(operations.executeApproved({ scope, chat, claim, proposal })).rejects.toThrow('injected after export insertion');
      expect((await pool.query('SELECT id FROM episode_export_jobs WHERE user_id=$1', [actorUserId])).rowCount).toBe(0);
      expect((await pool.query("SELECT status FROM agent_run_steps WHERE id=$1", [itemId])).rows[0]?.status).toBe('pending');
    }
    await expect(operations.executeApproved({ scope, chat, claim, proposal })).resolves.toMatchObject({ kind: 'waiting_job' });
    expect((await pool.query('SELECT * FROM agent_step_generation_jobs WHERE step_id=$1', [itemId])).rowCount).toBe(0);
    await expect(repository.listStepJobs({ ...scope, runId: claim.run.id })).resolves.toMatchObject([{ jobId, status: 'queued', jobKind: 'episode_export' }]);
    if (mode === 'queued_cancel' || mode === 'processing_cancel') {
      const exportRepository = new PostgresEpisodeExportJobRepository(database, database);
      const exportLease = randomUUID();
      if (mode === 'processing_cancel') {
        expect(await exportRepository.claim({ jobId, leaseToken: exportLease, leaseDurationSeconds: 120, maxAttempts: 3 })).not.toBeNull();
      }
      const unrelatedJob = randomUUID();
      await pool.query(`INSERT INTO episode_export_jobs(id,user_id,episode_id,format,filename,page_ids,page_snapshot,request_fingerprint,idempotency_key,expires_at)
        VALUES($1,$2,$3,'zip','other.zip',$4,$5,$6,$7,NOW()+INTERVAL '1 day')`,
      [unrelatedJob, actorUserId, episodeId, [pageId], JSON.stringify([{ id: pageId }]), 'b'.repeat(64), randomUUID()]);
      await repository.requestCancellation({ ...scope, runId: claim.run.id, idempotencyKey: randomUUID() });
      const cancelClaim = (await repository.claimNextRun({ workerId: 'cancel-export', leaseDurationMs: 120000 }))!;
      const jobs = { cancel: vi.fn() };
      const recovery = new AgentCancellationRecoveryService(database, jobs);
      await expect(recovery.recoverIfRequested(cancelClaim)).resolves.toMatchObject({ stepIds: [itemId], completedSteps: 0 });
      expect((await pool.query('SELECT status,processing_lease_token FROM episode_export_jobs WHERE id=$1', [jobId])).rows[0])
        .toMatchObject({ status: 'canceled', processing_lease_token: null });
      expect((await pool.query('SELECT status FROM episode_export_jobs WHERE id=$1', [unrelatedJob])).rows[0]?.status).toBe('queued');
      expect(jobs.cancel).not.toHaveBeenCalled();
      expect(await exportRepository.heartbeat({ jobId, leaseToken: exportLease, leaseDurationSeconds: 120 })).toBe(false);
      return;
    }
    expect(await repository.wakeCompletedJobRuns(10)).toBe(0);
    await pool.query("UPDATE episode_export_jobs SET status='failed',progress_stage='failed',completed_at=NOW(),updated_at=NOW(),error_code='TEST',error_message='failed' WHERE id=$1", [jobId]);
    expect(await repository.wakeCompletedJobRuns(10)).toBe(1);
    expect(await repository.wakeCompletedJobRuns(10)).toBe(0);
    const resumed = (await repository.claimNextRun({ workerId: 'export-test', leaseDurationMs: 120000 }))!;
    const artifactId = randomUUID();
    await pool.query(`INSERT INTO agent_image_artifacts(id,chat_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key)
      VALUES($1,$2,$3,$4,'reference','available','composition','image/png',10,'private/image.png')`, [artifactId, chat.id, actorUserId, workId]);
    const attachments = new PostgresAgentAssistantAttachmentRepository(repository);
    const attachment = { scope, chatId: chat.id, runId: resumed.run.id, leaseToken: resumed.leaseToken, stepId: itemId,
      idempotencyKey: itemId, text: '現在の画像です。', attachmentId: artifactId };
    await attachments.appendAttachment(attachment); await attachments.appendAttachment(attachment);
    expect((await pool.query("SELECT id FROM agent_chat_messages WHERE run_id=$1 AND role='assistant' AND $2::uuid=ANY(attachment_ids)", [resumed.run.id, artifactId])).rowCount).toBe(1);
    await expect(attachments.appendAttachment({ ...attachment, attachmentId: randomUUID() })).rejects.toThrow();
    await expect(attachments.appendAttachment({ ...attachment, leaseToken: randomUUID() })).rejects.toThrow();
    const other = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [other, `${other}@example.invalid`]);
    await pool.query('UPDATE episode_export_jobs SET user_id=$2 WHERE id=$1', [jobId, other]);
    await expect(repository.listStepJobs({ ...scope, runId: claim.run.id })).resolves.toEqual([]);
  }, 30000);
});

class TestDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}
  public query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>> { return this.pool.query<T>(text, params); }
  public async transaction<T>(callback: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await callback(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
}
