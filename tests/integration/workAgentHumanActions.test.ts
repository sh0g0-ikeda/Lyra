import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentArtifactRepository } from '../../src/repositories/AgentArtifactRepository.js';
import { PostgresAgentHumanActionRepository } from '../../src/repositories/AgentHumanActionRepository.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { PostgresEntityRepository } from '../../src/repositories/EntityRepository.js';
import { PostgresGenerationJobRepository } from '../../src/repositories/GenerationJobRepository.js';
import { PostgresAgentWorkRepository, snapshotFingerprint, snapshotRevision } from '../../src/repositories/AgentWorkRepository.js';
import { AgentArtifactService } from '../../src/services/agent/AgentArtifactService.js';
import { AgentHumanActionService } from '../../src/services/agent/AgentHumanActionService.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { AgentUndoService } from '../../src/services/agent/AgentUndoService.js';
import { EntityReferenceService } from '../../src/services/entity/EntityReferenceService.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';
import { computeStateReferenceFingerprint } from '../../src/domain/state/StateReferenceFingerprint.js';

const databaseUrl = process.env.DATABASE_URL;
const dbDescribe = process.env.APP_ENV === 'test' && databaseUrl ? describe : describe.skip;

dbDescribe('work agent human actions', () => {
  let admin: Pool;
  let pool: Pool;
  let database: DatabaseClient & TransactionRunner;
  const schema = `work_agent_human_${process.pid}_${Date.now()}`;

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema},public`, max: 10 });
    database = testDatabase(pool);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
  }, 120_000);

  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
  });

  it('ページ候補の採用・journal・run再開を原子的かつ再送安全にし、後続手動編集後のundoを拒否する', async () => {
    const fixture = await createFixture(pool);
    const artifactRepository = new PostgresAgentArtifactRepository(database);
    const artifactService = new AgentArtifactService(artifactRepository, {
      store: async () => ({ s3Key: 'unused', thumbnailS3Key: null }),
      signedUrl: async (key) => `https://signed.invalid/${key}`,
    });
    const core = new PostgresAgentRepository(database);
    const humanRepository = new PostgresAgentHumanActionRepository();
    const undo = new AgentUndoService({ database, repository: core, humanRepository,
      mutationService: new AgentMutationService() });
    const actions = new AgentHumanActionService({ repository: humanRepository, artifacts: artifactService,
      artifactRepository, references: rejectingReferences(), undo });
    const scope = { actorUserId: fixture.userId, organizationId: null };
    const artifactScope = { ...scope, chatId: fixture.chatId, workId: fixture.workId };
    const targetRevision = await artifactRepository.readPageTargetRevision(artifactScope, fixture.pageId);
    const artifactId = randomUUID(), generationJobId = randomUUID();
    await insertCompletedGeneration(pool, fixture, generationJobId, 'page_generate');
    await pool.query(`INSERT INTO agent_image_artifacts(
      id,chat_id,run_id,step_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key,
      target_type,target_id,target_revision,provenance,generation_job_id,review)
      VALUES($1,$2,$3,$4,$5,$6,'candidate','candidate','result','image/png',10,'agent/candidate.png',
        'page',$7,$8,$9::jsonb,$10,$11::jsonb)`, [artifactId, fixture.chatId, fixture.runId, fixture.stepId, fixture.userId,
      fixture.workId, fixture.pageId, targetRevision, JSON.stringify({ generation_mode: 'standard' }), generationJobId,
      JSON.stringify({ passed: false, issues: ['構図を確認してください'] })]);
    const adoptionKey = randomUUID();
    const request = { expected_candidate_revision: 1, expected_target_revision: targetRevision, idempotency_key: adoptionKey };

    await expect(actions.adopt(scope, artifactId, request)).resolves.toMatchObject({ id: artifactId, status: 'adopted' });
    await expect(actions.adopt(scope, artifactId, request)).resolves.toMatchObject({ id: artifactId, status: 'adopted' });
    expect((await pool.query('SELECT COUNT(*)::int AS count FROM agent_change_items WHERE id=$1', [artifactId])).rows[0].count).toBe(1);
    expect((await pool.query('SELECT status,wait_reason FROM agent_runs WHERE id=$1', [fixture.runId])).rows[0])
      .toEqual({ status: 'queued', wait_reason: null });

    await pool.query(`UPDATE agent_runs SET status='completed',completed_at=NOW() WHERE id=$1`, [fixture.runId]);
    const preview = await actions.previewUndo(scope, fixture.runId);
    expect(preview.changes).toEqual([expect.objectContaining({ change_id: artifactId, status: 'safe' })]);
    await pool.query(`UPDATE pages SET generated_image='{"s3_key":"manual.png"}'::jsonb,
      updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$1`, [fixture.pageId]);
    await expect(actions.confirmUndo(scope, preview.undo_id, {
      digest: preview.digest, selected_change_ids: [artifactId], idempotency_key: randomUUID(),
    })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await pool.query(`SELECT generated_image->>'s3_key' AS key FROM pages WHERE id=$1`, [fixture.pageId])).rows[0].key)
      .toBe('manual.png');
  });

  // Design: a reviewed image remains an explicit candidate. A new Orihime
  // instruction may end only this precisely bound image-decision wait; it
  // must not adopt, discard, approve, charge, or interrupt any other wait.
  it('Orihimeの採用待ち中に新しい依頼を送ると候補を保持したまま旧runだけを完了する', async () => {
    const fixture = await createFixture(pool);
    const scope = { actorUserId: fixture.userId, organizationId: null };
    const artifactRepository = new PostgresAgentArtifactRepository(database);
    const artifactScope = { ...scope, chatId: fixture.chatId, workId: fixture.workId };
    const targetRevision = await artifactRepository.readPageTargetRevision(artifactScope, fixture.pageId);
    const artifactId = randomUUID(), generationJobId = randomUUID();
    await pool.query("UPDATE agent_chat_messages SET context='{\"origin\":\"orihime_v2\"}'::jsonb WHERE id=(SELECT request_message_id FROM agent_runs WHERE id=$1)", [fixture.runId]);
    await insertCompletedGeneration(pool, fixture, generationJobId, 'page_generate');
    await pool.query(`INSERT INTO agent_image_artifacts(
      id,chat_id,run_id,step_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key,
      target_type,target_id,target_revision,provenance,generation_job_id,review)
      VALUES($1,$2,$3,$4,$5,$6,'candidate','candidate','result','image/png',10,'agent/kept-candidate.png',
        'page',$7,$8,$9::jsonb,$10,$11::jsonb)`, [artifactId, fixture.chatId, fixture.runId, fixture.stepId, fixture.userId,
      fixture.workId, fixture.pageId, targetRevision, JSON.stringify({ generation_mode: 'standard' }), generationJobId,
      JSON.stringify({ passed: true, issues: [] })]);
    await pool.query("UPDATE agent_runs SET partial_info=jsonb_build_object('waiting_step_id',$2::text,'artifact_id',$3::text) WHERE id=$1", [fixture.runId, fixture.stepId, artifactId]);

    const repository = new PostgresAgentRepository(database);
    await expect(repository.enqueueUserMessage({ ...scope, chatId: fixture.chatId, clientRequestId: randomUUID(),
      text: '旧クライアントの依頼', attachmentIds: [], context: {}, rejectWhileBusy: false }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    const request = { ...scope, chatId: fixture.chatId, clientRequestId: randomUUID(),
      text: 'この候補は後で考える。先に物語を相談したい', attachmentIds: [],
      context: { origin: 'orihime_v2' }, rejectWhileBusy: true, budgetPolicyVersion: 2 as const };
    const next = await repository.enqueueUserMessage(request);

    expect(await repository.findRun({ ...scope, runId: fixture.runId })).toMatchObject({ status: 'completed', waitReason: null });
    expect(next).toMatchObject({ replayed: false, run: { status: 'queued' } });
    await expect(repository.enqueueUserMessage(request)).resolves.toMatchObject({ replayed: true, run: { id: next.run.id } });
    expect((await pool.query('SELECT status,adoption_key FROM agent_image_artifacts WHERE id=$1', [artifactId])).rows[0])
      .toEqual({ status: 'candidate', adoption_key: null });
    expect((await pool.query('SELECT COUNT(*)::int AS count FROM agent_proposal_decisions WHERE proposal_id=(SELECT proposal_id FROM agent_proposal_items WHERE id=(SELECT proposal_item_id FROM agent_run_steps WHERE id=$1))', [fixture.stepId])).rows[0].count).toBe(0);
  });

  it('画像と無関係な承認待ちは新規v2依頼で終了させない', async () => {
    const fixture = await createFixture(pool);
    const scope = { actorUserId: fixture.userId, organizationId: null };
    await pool.query("UPDATE agent_chat_messages SET context='{\"origin\":\"orihime_v2\"}'::jsonb WHERE id=(SELECT request_message_id FROM agent_runs WHERE id=$1)", [fixture.runId]);
    await pool.query("UPDATE agent_runs SET wait_reason='approval',partial_info='{}'::jsonb WHERE id=$1", [fixture.runId]);
    const repository = new PostgresAgentRepository(database);

    await expect(repository.enqueueUserMessage({ ...scope, chatId: fixture.chatId, clientRequestId: randomUUID(),
      text: '別の相談', attachmentIds: [], context: { origin: 'orihime_v2' }, rejectWhileBusy: true,
      budgetPolicyVersion: 2 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await repository.findRun({ ...scope, runId: fixture.runId })).toMatchObject({
      status: 'waiting_user', waitReason: 'approval',
    });
  });

  it('再生成承認待ちで元候補を採用すると未承認の再生成だけを無効化し会話を再開できる', async () => {
    const fixture = await createFixture(pool);
    const scope = { actorUserId: fixture.userId, organizationId: null };
    const artifactRepository = new PostgresAgentArtifactRepository(database);
    const artifactService = new AgentArtifactService(artifactRepository, {
      store: async () => ({ s3Key: 'unused', thumbnailS3Key: null }),
      signedUrl: async (key) => `https://signed.invalid/${key}`,
    });
    const repository = new PostgresAgentRepository(database);
    const humanRepository = new PostgresAgentHumanActionRepository();
    const undo = new AgentUndoService({ database, repository, humanRepository, mutationService: new AgentMutationService() });
    const actions = new AgentHumanActionService({ repository: humanRepository, artifacts: artifactService,
      artifactRepository, references: rejectingReferences(), undo });
    const artifactScope = { ...scope, chatId: fixture.chatId, workId: fixture.workId };
    const targetRevision = await artifactRepository.readPageTargetRevision(artifactScope, fixture.pageId);
    const artifactId = randomUUID(), generationJobId = randomUUID(), regenerationProposalId = randomUUID();
    const regenerationItemId = randomUUID();
    await pool.query("UPDATE agent_chat_messages SET context='{\"origin\":\"orihime_v2\"}'::jsonb WHERE id=(SELECT request_message_id FROM agent_runs WHERE id=$1)", [fixture.runId]);
    await insertCompletedGeneration(pool, fixture, generationJobId, 'page_generate');
    await pool.query(`INSERT INTO agent_image_artifacts(
      id,chat_id,run_id,step_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key,
      target_type,target_id,target_revision,provenance,generation_job_id,review)
      VALUES($1,$2,$3,$4,$5,$6,'candidate','candidate','result','image/png',10,'agent/reviewed-candidate.png',
        'page',$7,$8,$9::jsonb,$10,$11::jsonb)`, [artifactId, fixture.chatId, fixture.runId, fixture.stepId, fixture.userId,
      fixture.workId, fixture.pageId, targetRevision, JSON.stringify({ generation_mode: 'standard' }), generationJobId,
      JSON.stringify({ passed: false, issues: ['構図を再確認'] })]);
    await pool.query("UPDATE agent_proposals SET status='approved' WHERE run_id=$1", [fixture.runId]);
    await pool.query("UPDATE agent_run_steps SET status='waiting_job',completed_at=NULL,result=jsonb_build_object('artifact_id',$2::text) WHERE id=$1", [fixture.stepId, artifactId]);
    await pool.query("UPDATE agent_runs SET status='waiting_user',wait_reason='approval',completed_at=NULL,partial_info='{}'::jsonb WHERE id=$1", [fixture.runId]);
    await pool.query(`INSERT INTO agent_proposals(id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at)
      VALUES($1,$2,2,$3,'pending','再生成','同じページ',false,3,NOW()+INTERVAL '1 hour')`, [regenerationProposalId, fixture.runId, 'c'.repeat(64)]);
    await pool.query(`INSERT INTO agent_proposal_items(id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,
      before_summary,after_summary,amount_credits,depends_on,command)
      VALUES($1,$2,0,'generate_page','page',$3,$4,'再生成','','',3,'{}'::uuid[],$5::jsonb)`,
    [regenerationItemId, regenerationProposalId, fixture.pageId, targetRevision, JSON.stringify({
      approved_command: { operation: 'generate_page', target_id: fixture.pageId,
        payload: { instructions: '修正', source_artifact_ids: [artifactId], source_candidate_items: [], render_style: 'color' } },
      before_values: {}, continues_step_id: fixture.stepId,
    })]);

    await expect(actions.adopt(scope, artifactId, { expected_candidate_revision: 1,
      expected_target_revision: targetRevision, idempotency_key: randomUUID() })).resolves.toMatchObject({ status: 'adopted' });
    expect(await repository.findRun({ ...scope, runId: fixture.runId })).toMatchObject({ status: 'completed', waitReason: null });
    expect((await pool.query('SELECT status FROM agent_proposals WHERE id=$1', [regenerationProposalId])).rows[0].status).toBe('superseded');
    expect((await pool.query('SELECT status FROM agent_run_steps WHERE id=$1', [fixture.stepId])).rows[0].status).toBe('completed');
    await expect(repository.enqueueUserMessage({ ...scope, chatId: fixture.chatId, clientRequestId: randomUUID(),
      text: '採用済みの画像で次の相談', attachmentIds: [], context: { origin: 'orihime_v2' },
      rejectWhileBusy: true, budgetPolicyVersion: 2 })).resolves.toMatchObject({ run: { status: 'queued' } });
  });

  it('再生成承認待ちで新しい依頼を送ると追加課金せず候補を保持し会話を切り替える', async () => {
    const fixture = await createFixture(pool);
    const scope = { actorUserId: fixture.userId, organizationId: null };
    const artifactRepository = new PostgresAgentArtifactRepository(database);
    const targetRevision = await artifactRepository.readPageTargetRevision(
      { ...scope, chatId: fixture.chatId, workId: fixture.workId }, fixture.pageId,
    );
    const artifactId = randomUUID(), generationJobId = randomUUID(), proposalId = randomUUID();
    await pool.query("UPDATE agent_chat_messages SET context='{\"origin\":\"orihime_v2\"}'::jsonb WHERE id=(SELECT request_message_id FROM agent_runs WHERE id=$1)", [fixture.runId]);
    await insertCompletedGeneration(pool, fixture, generationJobId, 'page_generate');
    await pool.query(`INSERT INTO agent_image_artifacts(
      id,chat_id,run_id,step_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key,
      target_type,target_id,target_revision,provenance,generation_job_id,review)
      VALUES($1,$2,$3,$4,$5,$6,'candidate','candidate','result','image/png',10,'agent/deferred-regeneration.png',
        'page',$7,$8,$9::jsonb,$10,$11::jsonb)`, [artifactId, fixture.chatId, fixture.runId, fixture.stepId, fixture.userId,
      fixture.workId, fixture.pageId, targetRevision, JSON.stringify({ generation_mode: 'standard' }), generationJobId,
      JSON.stringify({ passed: false, issues: ['修正候補'] })]);
    await pool.query("UPDATE agent_proposals SET status='approved' WHERE run_id=$1", [fixture.runId]);
    await pool.query("UPDATE agent_run_steps SET status='waiting_job',completed_at=NULL,result=jsonb_build_object('artifact_id',$2::text) WHERE id=$1", [fixture.stepId, artifactId]);
    await pool.query("UPDATE agent_runs SET status='waiting_user',wait_reason='approval',completed_at=NULL,partial_info='{}'::jsonb WHERE id=$1", [fixture.runId]);
    await pool.query(`INSERT INTO agent_proposals(id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at)
      VALUES($1,$2,2,$3,'pending','再生成','同じページ',false,3,NOW()+INTERVAL '1 hour')`, [proposalId, fixture.runId, 'd'.repeat(64)]);
    await pool.query(`INSERT INTO agent_proposal_items(id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,
      before_summary,after_summary,amount_credits,depends_on,command)
      VALUES($1,$2,0,'generate_page','page',$3,$4,'再生成','','',3,'{}'::uuid[],$5::jsonb)`,
    [randomUUID(), proposalId, fixture.pageId, targetRevision, JSON.stringify({
      approved_command: { operation: 'generate_page', target_id: fixture.pageId,
        payload: { instructions: '修正', source_artifact_ids: [artifactId], source_candidate_items: [], render_style: 'color' } },
      before_values: {}, continues_step_id: fixture.stepId,
    })]);

    const repository = new PostgresAgentRepository(database);
    const next = await repository.enqueueUserMessage({ ...scope, chatId: fixture.chatId, clientRequestId: randomUUID(),
      text: '再生成は後で考える。物語の相談を続けたい', attachmentIds: [], context: { origin: 'orihime_v2' },
      rejectWhileBusy: true, budgetPolicyVersion: 2 });
    expect(await repository.findRun({ ...scope, runId: fixture.runId })).toMatchObject({ status: 'completed', waitReason: null });
    expect(next.run.status).toBe('queued');
    expect((await pool.query('SELECT status FROM agent_proposals WHERE id=$1', [proposalId])).rows[0].status).toBe('superseded');
    expect((await pool.query('SELECT status,adoption_key FROM agent_image_artifacts WHERE id=$1', [artifactId])).rows[0])
      .toEqual({ status: 'candidate', adoption_key: null });
    expect((await pool.query('SELECT COUNT(*)::int AS count FROM agent_proposal_decisions WHERE proposal_id=$1', [proposalId])).rows[0].count).toBe(0);
  });

  it('同じ資源の連続変更を逆順undoし、後続を残す部分選択を拒否する', async () => {
    const fixture = await createFixture(pool);
    const scope = { actorUserId: fixture.userId, organizationId: null };
    const workScope = { ...scope, workId: fixture.workId };
    const work = new PostgresAgentWorkRepository(database);
    const before = await work.snapshot(workScope, 'page', fixture.pageId);
    await pool.query(`UPDATE pages SET generated_image='{"s3_key":"first.png"}'::jsonb,
      updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$1`, [fixture.pageId]);
    const first = await work.snapshot(workScope, 'page', fixture.pageId);
    await pool.query(`UPDATE pages SET generated_image='{"s3_key":"second.png"}'::jsonb,
      updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond') WHERE id=$1`, [fixture.pageId]);
    const second = await work.snapshot(workScope, 'page', fixture.pageId);
    const firstId = randomUUID(), secondId = randomUUID();
    await insertSnapshotChange(pool, fixture.stepId, 0, firstId, before, first);
    await insertSnapshotChange(pool, fixture.stepId, 1, secondId, first, second);
    await pool.query(`UPDATE agent_runs SET status='completed',wait_reason=NULL,completed_at=NOW() WHERE id=$1`, [fixture.runId]);
    const actions = buildActions(database);
    const preview = await actions.previewUndo(scope, fixture.runId);
    expect(preview.changes.map((change) => [change.change_id, change.status])).toEqual([
      [secondId, 'safe'], [firstId, 'safe'],
    ]);
    await expect(actions.confirmUndo(scope, preview.undo_id, { digest: preview.digest,
      selected_change_ids: [firstId], idempotency_key: randomUUID() })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(actions.confirmUndo(scope, preview.undo_id, { digest: preview.digest,
      selected_change_ids: [secondId], idempotency_key: randomUUID() })).rejects.toMatchObject({
        code: 'CONFLICT', message: '同じ対象の変更はすべて一緒に元に戻してください',
      });
    expect((await pool.query(`SELECT generated_image->>'s3_key' AS key FROM pages WHERE id=$1`, [fixture.pageId])).rows[0].key)
      .toBe('second.png');
    const confirmKey = randomUUID();
    const selection = [secondId, firstId];
    await expect(actions.confirmUndo(scope, preview.undo_id, { digest: preview.digest,
      selected_change_ids: selection, idempotency_key: confirmKey })).resolves.toEqual({ runId: fixture.runId });
    await expect(actions.confirmUndo(scope, preview.undo_id, { digest: preview.digest,
      selected_change_ids: selection, idempotency_key: confirmKey })).resolves.toEqual({ runId: fixture.runId });
    expect((await pool.query(`SELECT generated_image->>'s3_key' AS key FROM pages WHERE id=$1`, [fixture.pageId])).rows[0].key)
      .toBe('official.png');
    expect((await pool.query(`SELECT undo_status FROM agent_change_items WHERE id=ANY($1::uuid[]) ORDER BY ordinal`, [selection])).rows)
      .toEqual([{ undo_status: 'undone' }, { undo_status: 'undone' }]);
    expect((await pool.query(`SELECT status FROM agent_run_steps WHERE id=$1`, [fixture.stepId])).rows[0].status)
      .toBe('undo_completed');
  });

  it('settingsの連続変更を値の鎖でundoし、settings_versionは巻き戻さない', async () => {
    const fixture = await createFixture(pool);
    const firstId = randomUUID(), secondId = randomUUID();
    await pool.query(`UPDATE agent_chats SET max_self_regenerations=4,settings_version=3 WHERE id=$1`, [fixture.chatId]);
    await insertSettingsChange(pool, fixture.stepId, 0, firstId, fixture.chatId,
      { max_self_regenerations: 2, settings_version: 1 }, { max_self_regenerations: 3, settings_version: 2 });
    await insertSettingsChange(pool, fixture.stepId, 1, secondId, fixture.chatId,
      { max_self_regenerations: 3, settings_version: 2 }, { max_self_regenerations: 4, settings_version: 3 });
    await pool.query(`UPDATE agent_runs SET status='completed',wait_reason=NULL,completed_at=NOW() WHERE id=$1`, [fixture.runId]);
    const scope = { actorUserId: fixture.userId, organizationId: null };
    const actions = buildActions(database);
    const preview = await actions.previewUndo(scope, fixture.runId);
    expect(preview.changes.every((change) => change.status === 'safe')).toBe(true);
    await expect(actions.confirmUndo(scope, preview.undo_id, { digest: preview.digest,
      selected_change_ids: [secondId], idempotency_key: randomUUID() })).rejects.toMatchObject({
        code: 'CONFLICT', message: '同じ対象の変更はすべて一緒に元に戻してください',
      });
    expect((await pool.query(`SELECT max_self_regenerations,settings_version FROM agent_chats WHERE id=$1`, [fixture.chatId])).rows[0])
      .toEqual({ max_self_regenerations: 4, settings_version: 3 });
    await actions.confirmUndo(scope, preview.undo_id, { digest: preview.digest,
      selected_change_ids: [secondId, firstId], idempotency_key: randomUUID() });
    expect((await pool.query(`SELECT max_self_regenerations,settings_version FROM agent_chats WHERE id=$1`, [fixture.chatId])).rows[0])
      .toEqual({ max_self_regenerations: 2, settings_version: 5 });
  });

  it('参照画像候補の採用をjournal化し、明示undoで元のreference setへ戻す', async () => {
    const fixture = await createFixture(pool);
    const entityId = randomUUID();
    await pool.query(`INSERT INTO entities(id,work_id,user_id,entity_type,name) VALUES($1,$2,$3,'character','Aoi')`,
      [entityId, fixture.workId, fixture.userId]);
    const originalRefId = randomUUID();
    const originalS3Key = `saved/${fixture.userId}/entities/${entityId}/${originalRefId}.png`;
    const originalReference = {
      ref_id: originalRefId,
      s3_key: originalS3Key,
      cdn_url: `https://cdn.invalid/${originalRefId}.png`,
      source: 'generated',
      created_at: '2026-12-09T00:00:00.000Z',
    };
    await pool.query(`INSERT INTO reference_sets(entity_id,reference_images,primary_ref_id,status)
      VALUES($1,$2::jsonb,$3,'partial')`, [entityId, JSON.stringify([originalReference]), originalRefId]);
    const stateId = randomUUID();
    const stateS3Key = `saved/${fixture.userId}/entities/${entityId}/states/${stateId}/winter.png`;
    const stateDescriptor = {
      ref_id: randomUUID(),
      s3_key: stateS3Key,
      storage_owner_user_id: fixture.userId,
      image_model: 'gpt-image-2',
      base_ref_id: originalRefId,
      created_at: '2026-12-09T00:00:00.000Z',
      input_fingerprint: computeStateReferenceFingerprint({
        entityId,
        stateId,
        name: 'winter',
        description: 'winter uniform',
        baseRefId: originalRefId,
      }),
    };
    await pool.query(`INSERT INTO entity_states(id,entity_id,name,description,reference_image)
      VALUES($1,$2,'winter','winter uniform',$3::jsonb)`, [stateId, entityId, JSON.stringify(stateDescriptor)]);
    const references = buildReferenceService(database);
    const entityRepository = new PostgresEntityRepository(database);
    await expect(entityRepository.findResolvedReferenceImagesByAssignmentsAndUserId?.(
      [{ entityId, stateId }], fixture.workId, fixture.userId, null,
    )).resolves.toEqual([expect.objectContaining({ refId: stateDescriptor.ref_id, s3Key: stateS3Key })]);
    const targetRevision = await references.readAdoptionTargetRevision(fixture.userId, entityId, null);
    const artifactId = randomUUID(), generationJobId = randomUUID();
    await insertCompletedGeneration(pool, fixture, generationJobId, 'entity_generate');
    const sourceKey = `tmp/${fixture.userId}/entities/imports/source.png`;
    await pool.query(`INSERT INTO agent_image_artifacts(
      id,chat_id,run_id,step_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key,
      target_type,target_id,target_revision,generation_job_id,review)
      VALUES($1,$2,$3,$4,$5,$6,'candidate','candidate','character','image/png',10,$7,'entity',$8,$9,$10,$11::jsonb)`,
    [artifactId, fixture.chatId, fixture.runId, fixture.stepId, fixture.userId, fixture.workId, sourceKey, entityId,
      targetRevision, generationJobId, JSON.stringify({ passed: false, issues: ['髪型を確認してください'] })]);
    const artifactRepository = new PostgresAgentArtifactRepository(database);
    const artifacts = new AgentArtifactService(artifactRepository, { store: async () => ({ s3Key: 'unused', thumbnailS3Key: null }),
      signedUrl: async (key) => `https://signed.invalid/${key}` });
    const humanRepository = new PostgresAgentHumanActionRepository();
    const core = new PostgresAgentRepository(database);
    const undo = new AgentUndoService({ database, repository: core, humanRepository, mutationService: new AgentMutationService() });
    const actions = new AgentHumanActionService({ repository: humanRepository, artifacts, artifactRepository, references, undo });
    const scope = { actorUserId: fixture.userId, organizationId: null };
    await pool.query(`UPDATE agent_runs SET status='failed',wait_reason=NULL,completed_at=NOW() WHERE id=$1`, [fixture.runId]);
    await actions.adopt(scope, artifactId, { expected_candidate_revision: 1,
      expected_target_revision: targetRevision, idempotency_key: randomUUID() });
    expect((await pool.query(`SELECT reference_images,primary_ref_id FROM reference_sets WHERE entity_id=$1`, [entityId])).rows[0])
      .toMatchObject({ reference_images: [expect.objectContaining({ ref_id: artifactId })], primary_ref_id: artifactId });
    expect((await pool.query(`SELECT reference_image FROM entity_states WHERE id=$1`, [stateId])).rows[0].reference_image)
      .toEqual(stateDescriptor);
    await expect(entityRepository.findResolvedReferenceImagesByAssignmentsAndUserId?.(
      [{ entityId, stateId }], fixture.workId, fixture.userId, null,
    )).resolves.toEqual([expect.objectContaining({ refId: null, s3Key: null })]);
    const preview = await actions.previewUndo(scope, fixture.runId);
    await actions.confirmUndo(scope, preview.undo_id, { digest: preview.digest,
      selected_change_ids: [artifactId], idempotency_key: randomUUID() });
    expect((await pool.query(`SELECT reference_images,primary_ref_id,status FROM reference_sets WHERE entity_id=$1`, [entityId])).rows[0])
      .toEqual({ reference_images: [originalReference], primary_ref_id: originalRefId, status: 'partial' });
    await expect(entityRepository.findResolvedReferenceImagesByAssignmentsAndUserId?.(
      [{ entityId, stateId }], fixture.workId, fixture.userId, null,
    )).resolves.toEqual([expect.objectContaining({ refId: stateDescriptor.ref_id, s3Key: stateS3Key })]);
  });
});

async function createFixture(pool: Pool): Promise<{
  userId: string; workId: string; chapterId: string; episodeId: string; pageId: string;
  chatId: string; runId: string; stepId: string;
}> {
  const userId = randomUUID(), workId = randomUUID(), chapterId = randomUUID(), episodeId = randomUUID();
  const pageId = randomUUID(), chatId = randomUUID(), messageId = randomUUID(), runId = randomUUID();
  const proposalId = randomUUID(), itemId = randomUUID(), stepId = randomUUID();
  await pool.query(`INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2::text)`, [userId, `${userId}@example.invalid`]);
  await pool.query(`INSERT INTO works(id,user_id,title) VALUES($1,$2,'Human action fixture')`, [workId, userId]);
  await pool.query(`INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)`, [chapterId, workId]);
  await pool.query(`INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)`, [episodeId, chapterId]);
  await pool.query(`INSERT INTO pages(id,episode_id,page_number,status,generated_image,generation_mode)
    VALUES($1,$2,1,'generated','{"s3_key":"official.png"}','standard')`, [pageId, episodeId]);
  await pool.query(`INSERT INTO agent_chats(id,work_id,scope_type,created_by_user_id) VALUES($1,$2,'work',$3)`, [chatId, workId, userId]);
  await pool.query(`INSERT INTO agent_chat_messages(id,chat_id,sequence,role,actor_user_id,text,client_request_id,request_hash)
    VALUES($1,$2,1,'user',$3,'generate',$4,$5)`, [messageId, chatId, userId, randomUUID(), 'a'.repeat(64)]);
  await pool.query('UPDATE agent_chats SET latest_sequence=1 WHERE id=$1', [chatId]);
  await pool.query(`INSERT INTO agent_runs(id,chat_id,request_message_id,actor_user_id,status,wait_reason,partial_info)
    VALUES($1,$2,$3,$4,'waiting_user','image_adoption',$5::jsonb)`, [runId, chatId, messageId, userId, '{}']);
  await pool.query(`INSERT INTO agent_proposals(id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at)
    VALUES($1,$2,1,$3,'executed','generate','',false,3,NOW()+INTERVAL '1 hour')`, [proposalId, runId, 'b'.repeat(64)]);
  await pool.query(`INSERT INTO agent_proposal_items(id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,
    before_summary,after_summary,amount_credits,command) VALUES($1,$2,0,'generate_page','page',$3,'base','generate','','',3,'{}')`,
  [itemId, proposalId, pageId]);
  await pool.query(`INSERT INTO agent_run_steps(id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,
    idempotency_key,status,before_revision,after_revision,result,completed_at)
    VALUES($1,$2,$3,0,'generate','generate_page','page',$4,$5,'completed','base','candidate:1','{}',NOW())`,
  [stepId, runId, itemId, pageId, randomUUID()]);
  return { userId, workId, chapterId, episodeId, pageId, chatId, runId, stepId };
}

async function insertCompletedGeneration(
  pool: Pool,
  fixture: { userId: string; stepId: string; pageId: string },
  jobId: string,
  jobType: 'page_generate' | 'entity_generate',
): Promise<void> {
  const params = jobType === 'page_generate' ? { page_id: fixture.pageId } : {};
  await pool.query(`INSERT INTO generation_jobs(id,user_id,job_type,status,credit_cost,params,result,completed_at)
    VALUES($1,$2,$3,'completed',0,$4::jsonb,'{}'::jsonb,NOW())`, [jobId, fixture.userId, jobType, JSON.stringify(params)]);
  await pool.query(`INSERT INTO agent_step_generation_jobs(step_id,job_id,attempt_number,purpose)
    VALUES($1,$2,0,'initial')`, [fixture.stepId, jobId]);
}

function rejectingReferences() {
  return {
    getReferenceSet: async () => { throw new Error('not used'); },
    readAdoptionTargetRevision: async () => { throw new Error('not used'); },
    prepareReferences: async () => { throw new Error('not used'); },
    commitPreparedReferences: async () => { throw new Error('not used'); },
  };
}

function buildActions(database: DatabaseClient & TransactionRunner): AgentHumanActionService {
  const artifactRepository = new PostgresAgentArtifactRepository(database);
  const artifacts = new AgentArtifactService(artifactRepository, {
    store: async () => ({ s3Key: 'unused', thumbnailS3Key: null }),
    signedUrl: async (key) => `https://signed.invalid/${key}`,
  });
  const humanRepository = new PostgresAgentHumanActionRepository();
  const undo = new AgentUndoService({ database, repository: new PostgresAgentRepository(database), humanRepository,
    mutationService: new AgentMutationService() });
  return new AgentHumanActionService({ repository: humanRepository, artifacts, artifactRepository,
    references: rejectingReferences(), undo });
}

async function insertSnapshotChange(
  pool: Pool,
  stepId: string,
  ordinal: number,
  id: string,
  before: Awaited<ReturnType<PostgresAgentWorkRepository['snapshot']>>,
  after: Awaited<ReturnType<PostgresAgentWorkRepository['snapshot']>>,
): Promise<void> {
  await pool.query(`INSERT INTO agent_change_items(id,step_id,ordinal,label,resource_type,resource_id,
    before_revision,after_revision,before_fingerprint,after_fingerprint,before_snapshot,after_snapshot,inverse_command)
    VALUES($1,$2,$3,$4,'page',$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb)`,
  [id, stepId, ordinal, `page change ${ordinal}`, after.id, snapshotRevision(before), snapshotRevision(after),
    snapshotFingerprint(before), snapshotFingerprint(after), JSON.stringify(before), JSON.stringify(after),
    JSON.stringify({ operation: 'restore_snapshot', resource_id: after.id })]);
}

async function insertSettingsChange(
  pool: Pool,
  stepId: string,
  ordinal: number,
  id: string,
  chatId: string,
  before: { max_self_regenerations: number; settings_version: number },
  after: { max_self_regenerations: number; settings_version: number },
): Promise<void> {
  const { canonicalHash } = await import('../../src/domain/agent/AgentPolicy.js');
  await pool.query(`INSERT INTO agent_change_items(id,step_id,ordinal,label,resource_type,resource_id,
    before_revision,after_revision,before_fingerprint,after_fingerprint,before_snapshot,after_snapshot,inverse_command)
    VALUES($1,$2,$3,$4,'chat',$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb)`,
  [id, stepId, ordinal, `settings change ${ordinal}`, chatId, `settings:${before.settings_version}`,
    `settings:${after.settings_version}`, canonicalHash(before), canonicalHash(after), JSON.stringify(before), JSON.stringify(after),
    JSON.stringify({ operation: 'update_settings', target_id: chatId,
      payload: { max_self_regenerations: before.max_self_regenerations } })]);
}

function buildReferenceService(database: DatabaseClient & TransactionRunner): EntityReferenceService {
  return new EntityReferenceService(
    new PostgresEntityRepository(database), new PostgresGenerationJobRepository(database),
    { consumeCredits: async () => {}, refundCredits: async () => {},
      getBalance: async () => ({ monthlyCredits: 0, purchasedCredits: 0, totalCredits: 0 }) } as never,
    { analyze: async () => ({ suggestedFields: {}, promptSupplement: '' }) },
    {
      storeImportedImage: async () => ({ s3Key: 'unused', cdnUrl: 'https://example.invalid/unused' }),
      storeGeneratedCandidate: async () => ({ s3Key: 'unused', cdnUrl: 'https://example.invalid/unused' }),
      finalizeReferenceImage: async ({ userId, entityId, refId }: { userId: string; entityId: string; refId: string }) => ({
        s3Key: `users/${userId}/entities/${entityId}/references/${refId}.png`, cdnUrl: `https://example.invalid/${refId}.png`,
      }),
    },
    { enqueue: async () => ({ messageId: null }) },
  );
}

function testDatabase(pool: Pool): DatabaseClient & TransactionRunner {
  return {
    query: <T extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]) => pool.query<T>(sql, values as unknown[] | undefined),
    transaction: async <T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]) => client.query<R>(sql, values as unknown[] | undefined) });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
  };
}
