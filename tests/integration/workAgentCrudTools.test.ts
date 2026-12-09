import { randomUUID } from 'node:crypto';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { snapshotRevision } from '../../src/repositories/AgentWorkRepository.js';
import { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import {
  AgentProposalService,
  readCommandSnapshot,
} from '../../src/services/agent/AgentProposalService.js';
import { AgentOperationService, type AgentActionExecutionContext } from '../../src/services/agent/AgentOperationService.js';
import { AgentCreativeToolService } from '../../src/services/agent/AgentCreativeToolService.js';
import { createAgentCrudToolService } from '../../src/infrastructure/agent/AgentCreativeRuntime.js';
import type { AgentWorkActionCommand } from '../../src/domain/agent/AgentCommand.js';
import type { AgentPlan } from '../../src/services/agent/AgentPlanner.js';

const url = process.env.DATABASE_URL;
const pgDescribe = process.env.APP_ENV === 'test' && url ? describe : describe.skip;

pgDescribe('Orihime CRUD toolのtransaction境界', () => {
  const schema = `agent_crud_${process.pid}_${Date.now()}`;
  let admin: Pool;
  let pool: Pool;
  let database: TestDatabase;
  let repository: PostgresAgentRepository;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 6 });
    database = new TestDatabase(pool);
    repository = new PostgresAgentRepository(database);
    await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin !== undefined) {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });

  async function fixture() {
    const actorUserId = randomUUID();
    const workId = randomUUID();
    const chapterId = randomUUID();
    const episodeId = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)',
      [actorUserId, `${actorUserId}@example.invalid`]);
    await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'CRUD tool')", [workId, actorUserId]);
    await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
    await pool.query('INSERT INTO episodes(id,chapter_id,"order") VALUES($1,$2,1)', [episodeId, chapterId]);
    return { actorUserId, organizationId: null, workId, chapterId, episodeId } as const;
  }

  function crud() {
    const mutation = new AgentMutationService();
    const handler = createAgentCrudToolService({
      database,
      revisions: {
        read: async (scope, command, client) => snapshotRevision(
          await readCommandSnapshot(client ?? database, scope, command, mutation),
        ),
        readEpisodeVersion: async () => 1,
      },
      storedImageLoader: { loadByS3Key: async () => { throw new Error('unexpected image load'); } },
      pageBalloonComposer: { compose: async () => { throw new Error('unexpected image compose'); } },
      finalPageImageStorage: {
        finalizePageImage: async () => { throw new Error('unexpected image finalize'); },
        storeFinalPageImage: async () => { throw new Error('unexpected image store'); },
      },
    });
    const actions = new AgentCreativeToolService({
      existingActions: handler,
      revisions: {
        read: async (scope, command, client) => snapshotRevision(
          await readCommandSnapshot(client ?? database, scope, command, mutation),
        ),
        readEpisodeVersion: async () => 1,
      },
      characterAutofill: {} as never,
      pageSkeleton: {} as never,
      storyAutofill: {} as never,
      page: {} as never,
      jobs: { read: vi.fn() },
      admission: { persist: vi.fn() },
    });
    return { handler, mutation, actions };
  }

  it('receipt失敗時にrollbackし、再実行後のreplayで二重作成しない', async () => {
    const f = await fixture();
    const chat = await repository.resolveChat({ ...f, scope: { type: 'work', id: f.workId } });
    await repository.enqueueUserMessage({ ...f, chatId: chat.id, clientRequestId: randomUUID(),
      text: '場面を追加', attachmentIds: [], context: { origin: 'orihime_v2' } });
    const claim = await repository.claimNextRun({ workerId: 'crud-test', leaseDurationMs: 120_000 });
    if (claim === null) throw new Error('run was not claimed');
    const { mutation, actions } = crud();
    const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: f.episodeId,
      payload: { action: 'create_scene', input: { order: 1 } } };
    const plan: AgentPlan = { kind: 'propose', message: '場面を追加します', summary: '場面追加', impact: '現在の話へ追加',
      operations: [{ id: randomUUID(), label: '場面を追加', dependsOn: [], command }] };
    const proposals = new AgentProposalService(repository, database, mutation,
      { quote: async () => ({ amountCredits: 0 }) },
      { isOutsideScope: async () => false },
      { read: async () => ({ settingsVersion: 1, maxSelfRegenerations: 2 }) });
    const proposal = await proposals.create({ scope: f, chat, claim, plan, automatic: true, protocolVersion: 2 });
    const operation = new AgentOperationService(repository, mutation, { execute: vi.fn() }, actions);
    const input = { scope: f, chat, claim, proposal };

    await pool.query("ALTER TABLE agent_run_steps ADD CONSTRAINT test_crud_receipt_failure CHECK (status <> 'completed') NOT VALID");
    try {
      await expect(operation.executeApproved(input)).rejects.toThrow();
      expect((await pool.query('SELECT id FROM scenes WHERE episode_id=$1', [f.episodeId])).rowCount).toBe(0);
    } finally {
      await pool.query('ALTER TABLE agent_run_steps DROP CONSTRAINT test_crud_receipt_failure');
    }

    await expect(operation.executeApproved(input)).resolves.toMatchObject({ kind: 'completed' });
    await expect(operation.executeApproved(input)).resolves.toMatchObject({ kind: 'completed' });
    expect((await pool.query('SELECT id FROM scenes WHERE episode_id=$1', [f.episodeId])).rowCount).toBe(1);
  });

  it('別actorのworkはapply直前にpermission拒否する', async () => {
    const f = await fixture();
    const otherActor = randomUUID();
    await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)',
      [otherActor, `${otherActor}@example.invalid`]);
    const { handler } = crud();
    const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: f.episodeId,
      payload: { action: 'create_scene', input: { order: 1 } } };
    const revision = snapshotRevision(await readCommandSnapshot(database, f, command, new AgentMutationService()));
    const executionContext: AgentActionExecutionContext & { command: AgentWorkActionCommand } = {
      command, expectedRevision: revision, scope: { ...f, actorUserId: otherActor },
    } as never;
    const action = await handler.execute(executionContext);
    if (action.kind !== 'prepared') throw new Error('prepared action expected');

    await expect(database.transaction((client) => action.apply(client))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await pool.query('SELECT id FROM scenes WHERE episode_id=$1', [f.episodeId])).rowCount).toBe(0);
  });

  it('承認後に対象episodeが変わればstale拒否する', async () => {
    const f = await fixture();
    const { handler } = crud();
    const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: f.episodeId,
      payload: { action: 'create_scene', input: { order: 1 } } };
    const revision = snapshotRevision(await readCommandSnapshot(database, f, command, new AgentMutationService()));
    const executionContext: AgentActionExecutionContext & { command: AgentWorkActionCommand } = {
      command, expectedRevision: revision, scope: f,
    } as never;
    const action = await handler.execute(executionContext);
    await pool.query("UPDATE episodes SET title='同時編集',updated_at=clock_timestamp() WHERE id=$1", [f.episodeId]);
    if (action.kind !== 'prepared') throw new Error('prepared action expected');

    await expect(database.transaction((client) => action.apply(client))).rejects.toMatchObject({ code: 'RESOURCE_STALE' });
    expect((await pool.query('SELECT id FROM scenes WHERE episode_id=$1', [f.episodeId])).rowCount).toBe(0);
  });
});

class TestDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}
  public query<T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, values as unknown[] | undefined);
  }
  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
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
