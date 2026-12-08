import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentHumanActionRepository } from '../../src/repositories/AgentHumanActionRepository.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { AgentProposalContextRepository } from '../../src/repositories/AgentProposalContextRepository.js';
import { PostgresAgentWorkRepository, snapshotFingerprint } from '../../src/repositories/AgentWorkRepository.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import { AgentOperationService, type AgentGenerationExecutionPort } from '../../src/services/agent/AgentOperationService.js';
import type { AgentPlan, AgentPlannerPort } from '../../src/services/agent/AgentPlanner.js';
import { AgentProposalService } from '../../src/services/agent/AgentProposalService.js';
import type { AgentActorScope, AgentRunClaim } from '../../src/services/agent/AgentRepository.js';
import { AgentRunProcessor } from '../../src/services/agent/AgentRunProcessor.js';
import { AgentUndoService } from '../../src/services/agent/AgentUndoService.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;

pgDescribe('作品チャットagentの構造編集承認経路', () => {
  const schema = `agent_structure_acceptance_${process.pid}_${Date.now()}`;
  let admin: Pool; let pool: Pool; let database: TestDatabase; let repository: PostgresAgentRepository;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 8 });
    database = new TestDatabase(pool);
    repository = new PostgresAgentRepository(database);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
  }, 120000);

  afterAll(async () => {
    await pool?.end();
    if (admin) { await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
  });

  it('複数のコマ構造編集を人間の承認後だけ順次実行し、依頼単位でundoできる', async () => {
    const fixture = await createFixture(pool, repository);
    const work = new PostgresAgentWorkRepository(database);
    const before = await work.snapshot(fixture, 'page', fixture.pageId);
    const plan = structurePlan(fixture);
    const harness = buildHarness(database, pool, repository, plan);
    const claim = await enqueue(repository, fixture, 'コマを並べ替え、1つ追加して不要なコマを削除して');

    await harness.processor.process(claim);
    expect(snapshotFingerprint(await work.snapshot(fixture, 'page', fixture.pageId))).toBe(snapshotFingerprint(before));
    const proposal = await repository.findLatestProposal({ ...fixture, runId: claim.run.id });
    if (proposal === null) throw new Error('proposal missing');
    expect(proposal).toMatchObject({ status: 'pending', outsideScope: false, amountCredits: 0 });
    expect(proposal.digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(proposal.items.map((item) => item.dependsOn)).toEqual([[], [proposal.items[0]!.id], [proposal.items[1]!.id]]);

    await repository.decideProposal({ ...fixture, proposalId: proposal.id, decision: 'approve', expectedVersion: proposal.version,
      proposalDigest: proposal.digest, idempotencyKey: randomUUID() },
    (client, current) => harness.proposals.preflight(client, fixture, current));
    const resumed = await repository.claimNextRun({ workerId: 'structure-acceptance', leaseDurationMs: 120_000 });
    if (resumed === null) throw new Error('approved run not claimable');
    await harness.processor.process(resumed);

    expect(await repository.findRun({ ...fixture, runId: claim.run.id })).toMatchObject({ status: 'completed' });
    expect((await repository.listChanges({ ...fixture, runId: claim.run.id }))).toHaveLength(3);
    const finalPanels = (await pool.query<{ id: string; order: number }>(
      'SELECT id,"order" FROM panels WHERE page_id=$1 ORDER BY "order"', [fixture.pageId])).rows;
    expect(finalPanels).toHaveLength(3);
    expect(finalPanels.slice(0, 2)).toEqual([{ id: fixture.thirdPanelId, order: 1 }, { id: fixture.firstPanelId, order: 2 }]);
    expect(finalPanels.some((panel) => panel.id === fixture.secondPanelId)).toBe(false);

    const undo = new AgentUndoService({ database, repository,
      humanRepository: new PostgresAgentHumanActionRepository(), mutationService: new AgentMutationService() });
    const preview = await undo.preview(fixture, claim.run.id);
    expect(preview.changes).toHaveLength(3);
    expect(preview.changes.every((change) => change.status === 'safe')).toBe(true);
    await undo.confirm(fixture, preview.undo_id, { digest: preview.digest,
      selected_change_ids: preview.changes.map((change) => change.change_id), idempotency_key: randomUUID() });
    expect(snapshotFingerprint(await work.snapshot(fixture, 'page', fixture.pageId))).toBe(snapshotFingerprint(before));

    const rejectedHarness = buildHarness(database, pool, repository, structurePlan(fixture));
    const rejectedClaim = await enqueue(repository, fixture, '同じ構造編集をもう一度行って');
    await rejectedHarness.processor.process(rejectedClaim);
    const rejected = await repository.findLatestProposal({ ...fixture, runId: rejectedClaim.run.id });
    if (rejected === null) throw new Error('rejected proposal missing');
    await repository.decideProposal({ ...fixture, proposalId: rejected.id, decision: 'reject', expectedVersion: rejected.version,
      proposalDigest: rejected.digest, idempotencyKey: randomUUID() }, async () => 'valid');
    const rejectedResume = await repository.claimNextRun({ workerId: 'structure-acceptance', leaseDurationMs: 120_000 });
    if (rejectedResume === null) throw new Error('rejected run not claimable');
    await rejectedHarness.processor.process(rejectedResume);
    expect(snapshotFingerprint(await work.snapshot(fixture, 'page', fixture.pageId))).toBe(snapshotFingerprint(before));
  });
});

interface Fixture extends AgentActorScope {
  workId: string;
  episodeId: string;
  pageId: string;
  firstPanelId: string;
  secondPanelId: string;
  thirdPanelId: string;
  chatId: string;
}

async function createFixture(pool: Pool, repository: PostgresAgentRepository): Promise<Fixture> {
  const actorUserId = randomUUID(), workId = randomUUID(), chapterId = randomUUID(), episodeId = randomUUID(), pageId = randomUUID();
  const firstPanelId = randomUUID(), secondPanelId = randomUUID(), thirdPanelId = randomUUID();
  await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [actorUserId, `${actorUserId}@example.invalid`]);
  await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Structure acceptance')", [workId, actorUserId]);
  await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
  await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
  await pool.query("INSERT INTO pages(id,episode_id,page_number,status) VALUES($1,$2,1,'designing')", [pageId, episodeId]);
  for (const [index, panelId] of [firstPanelId, secondPanelId, thirdPanelId].entries()) {
    await pool.query('INSERT INTO panels(id,page_id,"order",situation_text) VALUES($1,$2,$3,$4)',
      [panelId, pageId, index + 1, `コマ${index + 1}`]);
    await pool.query('INSERT INTO panel_frames(page_id,panel_id,vertices,reading_order) VALUES($1,$2,$3,$4)', [pageId, panelId,
      JSON.stringify([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]), index + 1]);
  }
  const scope = { actorUserId, organizationId: null };
  const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: episodeId } });
  return { ...scope, workId, episodeId, pageId, firstPanelId, secondPanelId, thirdPanelId, chatId: chat.id };
}

function structurePlan(fixture: Fixture): AgentPlan {
  const reorderId = randomUUID(), insertId = randomUUID(), deleteId = randomUUID();
  return { kind: 'propose', message: '構造編集案です。', summary: 'コマの順序・追加・削除', impact: '選択中の話の1ページ', operations: [
    { id: reorderId, label: 'コマを並べ替える', dependsOn: [], command: { operation: 'panel_structure', target_id: fixture.pageId,
      payload: { type: 'reorder', panel_ids: [fixture.thirdPanelId, fixture.firstPanelId, fixture.secondPanelId] } } },
    { id: insertId, label: 'コマを追加する', dependsOn: [], command: { operation: 'panel_structure', target_id: fixture.pageId,
      payload: { type: 'insert_after', panel_id: fixture.firstPanelId } } },
    { id: deleteId, label: '不要なコマを削除する', dependsOn: [], command: { operation: 'panel_structure', target_id: fixture.pageId,
      payload: { type: 'delete', panel_id: fixture.secondPanelId } } },
  ] };
}

function buildHarness(
  database: TestDatabase,
  pool: Pool,
  repository: PostgresAgentRepository,
  plan: AgentPlan,
): { processor: AgentRunProcessor; proposals: AgentProposalService } {
  const mutation = new AgentMutationService();
  const proposalContext = new AgentProposalContextRepository(database);
  const proposals = new AgentProposalService(repository, database, mutation, { quote: async () => ({ amountCredits: 0 }) },
    { isOutsideScope: async () => false, readGenerationBase: (input) => proposalContext.readGenerationBase(input) },
    { read: async (client, input) => {
      const row = (await client.query<{ settings_version: number; max_self_regenerations: number }>(
        'SELECT settings_version,max_self_regenerations FROM agent_chats WHERE id=$1', [input.chatId])).rows[0];
      return row === undefined ? null : { settingsVersion: row.settings_version, maxSelfRegenerations: row.max_self_regenerations };
    } });
  const planner: AgentPlannerPort = { plan: vi.fn(async () => plan), review: async () => ({ passed: true, issues: [], correction: '' }) };
  const generation: AgentGenerationExecutionPort = { execute: async () => { throw new Error('unexpected generation'); } };
  const operations = new AgentOperationService(repository, mutation, generation);
  return { proposals, processor: new AgentRunProcessor(repository, planner,
    { read: async () => ({ data: {}, images: [] }) }, proposals, operations,
    { recoverIfRequested: async (claim) => {
      const row = (await pool.query<{ status: string }>('SELECT status FROM agent_runs WHERE id=$1 AND processing_token=$2',
        [claim.run.id, claim.leaseToken])).rows[0];
      return row?.status === 'cancel_requested' ? { stepIds: [], completedSteps: 0, totalSteps: 0 } : null;
    } }) };
}

async function enqueue(repository: PostgresAgentRepository, fixture: Fixture, text: string): Promise<AgentRunClaim> {
  await repository.enqueueUserMessage({ ...fixture, chatId: fixture.chatId, clientRequestId: randomUUID(), text,
    attachmentIds: [], context: {} });
  const claim = await repository.claimNextRun({ workerId: 'structure-acceptance', leaseDurationMs: 120_000 });
  if (claim === null) throw new Error('run was not claimable');
  return claim;
}

class TestDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}
  public query<T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, values ? [...values] : undefined);
  }
  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> =>
        client.query<R>(text, values ? [...values] : undefined) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
}
