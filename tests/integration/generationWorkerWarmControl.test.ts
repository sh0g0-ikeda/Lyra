import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresGenerationWorkerWarmRepository } from '../../src/repositories/GenerationWorkerWarmRepository.js';
import {
  GenerationWorkerWarmService,
  type GenerationWorkerFloorPort,
} from '../../src/services/generation/GenerationWorkerWarmService.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl = process.env.DATABASE_URL;
const shouldRunPostgresTest = process.env.APP_ENV === 'test' && databaseUrl !== undefined;
const describePostgres = shouldRunPostgresTest ? describe : describe.skip;
const resourceId = 'integration/test/generation-worker';

interface WarmControlRow extends QueryResultRow {
  lease_until: Date | null;
  last_applied_floor: 0 | 1 | null;
}

class MemoryFloor implements GenerationWorkerFloorPort {
  public readonly calls: Array<{ resourceId: string; floor: 0 | 1; previousFloor: 0 | 1 | null }> = [];

  public constructor(private failuresRemaining = 0) {}

  public async applyFloor(resourceId: string, floor: 0 | 1, previousFloor: 0 | 1 | null): Promise<void> {
    this.calls.push({ resourceId, floor, previousFloor });
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      throw new Error('simulated capacity update failure');
    }
  }
}

describePostgres('generation worker warm control', () => {
  let adminPool: Pool;
  let pool: Pool;
  let schemaName: string;

  beforeAll(async () => {
    adminPool = createPool();
    schemaName = `generation_warm_${process.pid}_${Date.now()}`;
    assertSafeSchemaName(schemaName);
    await adminPool.query(`CREATE SCHEMA ${schemaName}`);
    pool = createPool(schemaName);
    const applied = await withPostgresTestMigrationLock(adminPool, () => runPendingMigrations(
      new PoolTransactionDatabase(pool),
      { migrationLockPollMs: 1, migrationLockMaxAttempts: 10 },
    ));
    expect(applied.slice(-12)).toEqual(['054_add_episode_production_note_list.sql', '055_add_generation_batches.sql', '056_add_work_creation_metadata.sql', '057_add_work_bootstrap_request_ledger.sql', '058_preserve_work_bootstrap_request_scope.sql', '059_add_work_chat_agent.sql', '060_add_agent_image_artifacts.sql', '061_add_agent_worker_notifications.sql', '062_add_orihime_budget.sql', '063_add_stripe_credit_grant_evidence.sql', '064_expand_orihime_budget_policy.sql', '065_retire_agent_chats.sql']);
  }, 120_000);

  beforeEach(async () => {
    await pool.query('DELETE FROM generation_worker_warm_controls WHERE resource_id = $1', [resourceId]);
  });

  afterAll(async () => {
    if (pool !== undefined) await pool.end();
    if (adminPool !== undefined && schemaName !== undefined) {
      assertSafeSchemaName(schemaName);
      await adminPool.query(`DROP SCHEMA ${schemaName} CASCADE`);
      await adminPool.end();
    }
  });

  it('別APIの同時予熱でも共有leaseとfloorをtransactionで維持する', async () => {
    const floor = new MemoryFloor();
    const first = createService(floor);
    const second = createService(floor);

    await Promise.all([first.requestWarm(), second.requestWarm()]);

    const state = await readWarmControl();
    expect(state.last_applied_floor).toBe(1);
    expect(state.lease_until).not.toBeNull();
    expect(state.lease_until?.getTime()).toBeGreaterThanOrEqual(Date.now() + (19 * 60 * 1000));
    expect(floor.calls).toHaveLength(2);
    expect(floor.calls.every((call) => call.resourceId === resourceId && call.floor === 1)).toBe(true);
  });

  it('AWS floor更新が失敗してもleaseをcommitし、次reconcileでfloorを記録する', async () => {
    const failureReports: string[] = [];
    const failingFloor = new MemoryFloor(1);
    const failedService = createService(failingFloor, () => failureReports.push('reported'));

    await failedService.requestWarm();
    const afterFailure = await readWarmControl();
    expect(afterFailure.lease_until).not.toBeNull();
    expect(afterFailure.lease_until?.getTime()).toBeGreaterThanOrEqual(Date.now() + (19 * 60 * 1000));
    expect(afterFailure.last_applied_floor).toBeNull();
    expect(failureReports).toEqual(['reported']);

    const succeedingFloor = new MemoryFloor();
    await createService(succeedingFloor).reconcile();

    const afterReconcile = await readWarmControl();
    expect(afterReconcile.last_applied_floor).toBe(1);
    expect(succeedingFloor.calls).toEqual([{ resourceId, floor: 1, previousFloor: null }]);
  });

  it('import analysisがqueuedの場合もworkerを停止可能と判定しない', async () => {
    const userId = randomUUID();
    const jobId = randomUUID();
    await pool.query('INSERT INTO users (id, supabase_id, email, display_name) VALUES ($1, $2, $3, $4)',
      [userId, randomUUID(), userId + '@example.test', 'Warm test']);
    try {
      await pool.query("INSERT INTO generation_jobs (id, user_id, job_type, status, credit_cost, params) VALUES ($1, $2, 'entity_import_analysis', 'queued', 0, '{}'::jsonb)", [jobId, userId]);
      const repository = new PostgresGenerationWorkerWarmRepository(new PoolTransactionDatabase(pool));
      await repository.withLock(resourceId, async state => {
        expect(await state.hasActiveJobs()).toBe(true);
      });
    } finally {
      await pool.query('DELETE FROM generation_jobs WHERE id = $1', [jobId]);
      await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    }
  });

  it.each([
    { status: 'queued', expired: false, include: true, expected: 1 },
    { status: 'processing', expired: false, include: true, expected: 1 },
    { status: 'queued', expired: true, include: true, expected: 0 },
    { status: 'processing', expired: true, include: true, expected: 0 },
    { status: 'canceled', expired: false, include: true, expected: 0 },
    { status: 'queued', expired: false, include: false, expected: 0 },
  ] as const)('export $status / expired=$expired / include=$include の場合は最低台数$expectedになる', async ({ status, expired, include, expected }) => {
    const userId = randomUUID(); const workId = randomUUID(); const chapterId = randomUUID(); const episodeId = randomUUID();
    const jobId = randomUUID(); const pageId = randomUUID();
    await pool.query('INSERT INTO users (id, supabase_id, email, display_name) VALUES ($1, $2, $3, $4)',
      [userId, randomUUID(), userId + '@example.test', 'Export warm test']);
    try {
      await pool.query('INSERT INTO works (id, user_id, title) VALUES ($1, $2, $3)', [workId, userId, 'Export warm']);
      await pool.query('INSERT INTO chapters (id, work_id, "order") VALUES ($1, $2, 1)', [chapterId, workId]);
      await pool.query('INSERT INTO episodes (id, chapter_id, "order") VALUES ($1, $2, 1)', [episodeId, chapterId]);
      await pool.query(`INSERT INTO episode_export_jobs
        (id, user_id, episode_id, format, filename, page_ids, page_snapshot, request_fingerprint, idempotency_key, created_at, expires_at)
        VALUES ($1::uuid, $2, $3, 'pdf', 'test.pdf', $4::uuid[], $5::jsonb, $6, $1::uuid::text,
          NOW() - INTERVAL '2 hours', NOW() + $7::int * INTERVAL '1 hour')`,
      [jobId, userId, episodeId, [pageId], JSON.stringify([{ pageId, pageNumber: 1, s3Key: 'fixture.png', mimeType: 'image/png' }]), 'a'.repeat(64), expired ? -1 : 1]);
      if (status === 'processing') await pool.query(`UPDATE episode_export_jobs SET status = 'processing', progress_stage = 'loading_images', progress_percent = 1,
        started_at = NOW(), updated_at = NOW(), processing_lease_token = $2, last_heartbeat_at = NOW(), processing_lease_expires_at = NOW() + INTERVAL '15 minutes' WHERE id = $1`, [jobId, randomUUID()]);
      if (status === 'canceled') await pool.query("UPDATE episode_export_jobs SET status = 'canceled', progress_stage = 'canceled', completed_at = NOW(), updated_at = NOW() WHERE id = $1", [jobId]);
      const floor = new MemoryFloor();
      await new GenerationWorkerWarmService(new PostgresGenerationWorkerWarmRepository(new PoolTransactionDatabase(pool), { includeEpisodeExports: include }), floor, resourceId).reconcile();
      expect(floor.calls.map(call => call.floor)).toEqual([expected]);
    } finally {
      await pool.query('DELETE FROM episode_export_jobs WHERE id = $1', [jobId]);
      await pool.query('DELETE FROM works WHERE id = $1', [workId]);
      await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    }
  });

  function createService(floor: GenerationWorkerFloorPort, reportFailure?: () => void): GenerationWorkerWarmService {
    return new GenerationWorkerWarmService(
      new PostgresGenerationWorkerWarmRepository(new PoolTransactionDatabase(pool)),
      floor,
      resourceId,
      reportFailure,
    );
  }

  async function readWarmControl(): Promise<WarmControlRow> {
    const result = await pool.query<WarmControlRow>(
      'SELECT lease_until, last_applied_floor FROM generation_worker_warm_controls WHERE resource_id = $1',
      [resourceId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error('generation worker warm control row was not created');
    return row;
  }
});

function createPool(schemaName?: string): Pool {
  if (databaseUrl === undefined) throw new Error('DATABASE_URL is required for generation worker warm integration tests');
  return new Pool({
    connectionString: databaseUrl,
    max: 4,
    ...(schemaName === undefined ? {} : { options: `-c search_path=${schemaName},public` }),
  });
}

function assertSafeSchemaName(schemaName: string): void {
  if (!/^generation_warm_[0-9]+_[0-9]+$/u.test(schemaName)) throw new Error('Unsafe PostgreSQL test schema name');
}

class PoolTransactionDatabase implements DatabaseClient, TransactionRunner {
  public constructor(private readonly pool: Pool) {}

  public async query<T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, values === undefined ? undefined : [...values]);
  }

  public async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work({
        query: async <R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> =>
          client.query<R>(text, values === undefined ? undefined : [...values]),
      });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await rollbackIfOpen(client);
      throw error;
    } finally {
      client.release();
    }
  }
}

async function rollbackIfOpen(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // The connection may already be outside a transaction after COMMIT.
  }
}
