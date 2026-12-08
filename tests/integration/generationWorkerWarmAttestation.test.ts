import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations, runProduction44Expansion } from '../../src/lib/migrations.js';
import { attestRuntimeSchema, describeRuntimeSchema, readRuntimeSchemaCatalog } from '../../src/lib/runtimeSchemaAttestation.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const url = process.env.DATABASE_URL;
const migration = '052_add_generation_worker_warm_control.sql';
const notesMigration = '053_add_episode_production_notes.sql';
const noteListMigration = '054_add_episode_production_note_list.sql';
// This suite attests the historical 052–054 boundary. Apply only migrations
// through 054 rather than deleting a growing subset of later schema objects.
async function applyCanonical054(database: DatabaseClient & TransactionRunner): Promise<void> {
  const temporaryRoot = resolve(tmpdir());
  const migrationsDir = await mkdtemp(join(temporaryRoot, 'lyra-warm-054-'));
  if (dirname(resolve(migrationsDir)) !== temporaryRoot) throw new Error('Unexpected temporary migration directory');
  try {
    const source = join(process.cwd(), 'migrations');
    const filenames = (await readdir(source)).filter(filename => /^\d{3}_.*\.sql$/u.test(filename) && filename <= noteListMigration);
    await Promise.all(filenames.map(filename => copyFile(join(source, filename), join(migrationsDir, filename))));
    await runPendingMigrations(database, { migrationsDir });
  } finally {
    await rm(migrationsDir, { recursive: true, force: true });
  }
}
function isSyntheticTarget(): boolean {
  if (process.env.APP_ENV !== 'test' || url === undefined) return false;
  const address = new URL(url);
  return ['postgres:', 'postgresql:'].includes(address.protocol)
    && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(address.hostname)
    && address.pathname === '/lyra_test' && address.search === '' && address.hash === ''
    && (['15432', '15433', '15435', '15436'].includes(address.port)
      || (process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true' && ['5432', '5433'].includes(address.port)));
}

// Select suites before registration: Vitest hook contexts are interpreted as
// done callbacks by Bun. Keep PG16's exact-PG18 fixture visibly skipped in both.
async function readSyntheticPostgresVersion(): Promise<number> {
  const probe = new Pool({
    connectionString: url,
    max: 1,
    connectionTimeoutMillis: 5_000,
    query_timeout: 5_000,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000',
  });
  try {
    const result = await probe.query<{ version: string }>("SELECT current_setting('server_version_num') AS version");
    const raw = result.rows[0]?.version;
    const version = Number(raw);
    if (result.rows.length !== 1 || raw === undefined || !/^\d+$/u.test(raw)
      || !Number.isSafeInteger(version) || version < 160000) {
      throw new Error('Unsupported PostgreSQL version for warm attestation tests');
    }
    return version;
  } finally { await probe.end(); }
}

const postgresVersion = isSyntheticTarget() ? await readSyntheticPostgresVersion() : null;
const suites = {
  canonical: postgresVersion !== null ? describe : describe.skip,
  expanded: postgresVersion !== null && postgresVersion >= 180000 ? describe : describe.skip,
};
for (const profile of ['canonical', 'expanded'] as const) suites[profile](`generation worker warm attestation ${profile}`, () => {
  const schema = 'warm_attest_' + randomUUID().replaceAll('-', '');
  let admin: Pool | undefined;
  let pool: Pool | undefined;
  let database: DatabaseClient & TransactionRunner;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url, max: 1 });
    await admin.query('CREATE SCHEMA ' + schema);
    const schemaPool = new Pool({ connectionString: url, options: '-c search_path=' + schema + ',public', max: 3 });
    pool = schemaPool;
    database = {
      query: schemaPool.query.bind(schemaPool),
      transaction: async <T>(operation: (client: DatabaseClient) => Promise<T>): Promise<T> => {
        const client = await schemaPool.connect();
        try {
          await client.query('BEGIN');
          const result = await operation({ query: client.query.bind(client) });
          await client.query('COMMIT');
          return result;
        } catch (error) { await client.query('ROLLBACK'); throw error; }
        finally { client.release(); }
      },
    };
    await withPostgresTestMigrationLock(admin, async () => {
      if (profile === 'canonical') {
        await applyCanonical054(database);
      }
      if (profile === 'expanded') {
        await runPendingMigrations(database, { migrationsDir: join(process.cwd(), 'tests/fixtures/production44-pg18') });
        await runProduction44Expansion(schemaPool);
        for (const filename of ['051_add_google_link_recovery.sql', migration, notesMigration, noteListMigration]) {
          await database.transaction(async client => {
            await client.query(await readFile(join(process.cwd(), 'migrations', filename), 'utf8'));
            await client.query('INSERT INTO schema_migrations(filename) VALUES($1)', [filename]);
          });
        }
      }
    });
  }, 180_000);

  afterAll(async () => {
    if (pool !== undefined) await pool.end();
    if (admin !== undefined) {
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
    }
  });

  async function withChangedSchema(sql: string, operation: (runner: TransactionRunner) => Promise<void>): Promise<void> {
    if (pool === undefined) throw new Error('Test schema is not initialized');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await operation({ transaction: work => work({ query: client.query.bind(client) }) });
    } finally { await client.query('ROLLBACK'); client.release(); }
  }

  it('実DDLの052を追加した場合に既存profileと全capabilityを維持する', async () => {
    const withoutNotes = `ALTER TABLE episodes DROP COLUMN production_notes_enabled CASCADE;
      ALTER TABLE episodes DROP COLUMN production_notes CASCADE;
      DELETE FROM schema_migrations WHERE filename IN ('${notesMigration}', '${noteListMigration}')`;
    let beforeNotes: Awaited<ReturnType<typeof attestRuntimeSchema>> | undefined;
    await withChangedSchema(withoutNotes, async runner => {
      beforeNotes = await attestRuntimeSchema(runner);
      expect(beforeNotes.repositoryProfile).toBe(profile === 'canonical' ? 'canonical' : 'production44_expanded_pg18_v1');
      expect(beforeNotes.capabilities).toEqual({ entityStateMonotonicRevision: true, stripeCreditRecovery: true, workDeletion: true, googleIdentityRecovery: true });
    });
    await withChangedSchema(`${withoutNotes}; DROP TABLE generation_worker_warm_controls;
      DELETE FROM schema_migrations WHERE filename='${migration}'`, async runner => {
      expect(await attestRuntimeSchema(runner)).toEqual(beforeNotes);
    });
  });

  it('053だけの互換schemaは認定し054適用後だけ演出指示の保存を有効にする', async () => {
    await withChangedSchema(`ALTER TABLE episodes DROP COLUMN production_notes CASCADE;
      DELETE FROM schema_migrations WHERE filename='${noteListMigration}'`, async runner => {
      const pre054 = await attestRuntimeSchema(runner);
      expect(pre054.capabilities.productionNotes).toBeUndefined();
    });
    const proof = await attestRuntimeSchema(database);
    expect(proof.repositoryProfile).toBe(profile === 'canonical' ? 'canonical' : 'production44_expanded_pg18_v1');
    expect(proof.capabilities.productionNotes).toBe(true);
    await withChangedSchema('ALTER TABLE episodes ALTER COLUMN production_notes_enabled SET DEFAULT true', async runner => {
      const failure = await attestRuntimeSchema(runner).then(() => null, (error: unknown) => error);
      expect(failure).toHaveProperty('message', 'Runtime schema attestation failed: SCHEMA_UNSUPPORTED');
    });
    await withChangedSchema("ALTER TABLE episodes ALTER COLUMN production_notes SET DEFAULT '[\"unexpected\"]'::jsonb", async runner => {
      const failure = await attestRuntimeSchema(runner).then(() => null, (error: unknown) => error);
      expect(failure).toHaveProperty('message', 'Runtime schema attestation failed: SCHEMA_UNSUPPORTED');
    });
    await withChangedSchema(`ALTER TABLE episodes DROP CONSTRAINT episodes_production_notes_shape_check;
      ALTER TABLE episodes ADD CONSTRAINT episodes_production_notes_shape_check CHECK (true)`, async runner => {
      const failure = await attestRuntimeSchema(runner).then(() => null, (error: unknown) => error);
      expect(failure).toHaveProperty('message', 'Runtime schema attestation failed: SCHEMA_UNSUPPORTED');
    });
  });

  it('カタログを複製して同一transactionのversion証跡を失った場合に拒否する', async () => {
    const catalog = await readRuntimeSchemaCatalog(database, { includeFunctionBodies: true, includeLegacyAttributes: true });
    expect(describeRuntimeSchema({ ...catalog })).toEqual({ kind: 'unsupported', failures: ['EPISODE_PRODUCTION_NOTES_SCHEMA_MISMATCH'] });
  });

  const mutations = [
    ['table欠落', 'DROP TABLE generation_worker_warm_controls'],
    ['別名table', 'ALTER TABLE generation_worker_warm_controls RENAME TO other_warm_controls'],
    ['view偽装', 'DROP TABLE generation_worker_warm_controls; CREATE VIEW generation_worker_warm_controls AS SELECT NULL::text AS resource_id'],
    ['列欠落', 'ALTER TABLE generation_worker_warm_controls DROP COLUMN lease_until'],
    ['追加列', 'ALTER TABLE generation_worker_warm_controls ADD COLUMN unexpected text'],
    ['列型変更', 'ALTER TABLE generation_worker_warm_controls ALTER COLUMN resource_id TYPE varchar(200)'],
    ['domain型偽装', 'CREATE DOMAIN warm_resource_domain AS text; ALTER TABLE generation_worker_warm_controls ALTER COLUMN resource_id TYPE warm_resource_domain'],
    ['default変更', 'ALTER TABLE generation_worker_warm_controls ALTER COLUMN updated_at SET DEFAULT now()'],
    ['NULL許可', 'ALTER TABLE generation_worker_warm_controls ALTER COLUMN updated_at DROP NOT NULL'],
    ['CHECK欠落', 'ALTER TABLE generation_worker_warm_controls DROP CONSTRAINT generation_worker_warm_controls_resource_id_check'],
    ['CHECK変更', 'ALTER TABLE generation_worker_warm_controls DROP CONSTRAINT generation_worker_warm_controls_last_applied_floor_check; ALTER TABLE generation_worker_warm_controls ADD CONSTRAINT generation_worker_warm_controls_last_applied_floor_check CHECK(last_applied_floor IN (0,1,2))'],
    ['CHECK未検証', 'ALTER TABLE generation_worker_warm_controls DROP CONSTRAINT generation_worker_warm_controls_resource_id_check; ALTER TABLE generation_worker_warm_controls ADD CONSTRAINT generation_worker_warm_controls_resource_id_check CHECK(length(resource_id) BETWEEN 1 AND 200) NOT VALID'],
    ['PK欠落', 'ALTER TABLE generation_worker_warm_controls DROP CONSTRAINT generation_worker_warm_controls_pkey'],
    ['追加index', 'CREATE INDEX warm_extra_index ON generation_worker_warm_controls(lease_until)'],
    ['PK INCLUDE変更', 'ALTER TABLE generation_worker_warm_controls DROP CONSTRAINT generation_worker_warm_controls_pkey; ALTER TABLE generation_worker_warm_controls ADD PRIMARY KEY(resource_id) INCLUDE(lease_until)'],
    ['追加trigger', 'CREATE TRIGGER unexpected_warm_trigger BEFORE UPDATE ON generation_worker_warm_controls FOR EACH ROW EXECUTE FUNCTION lyra_advance_entity_state_revision()'],
    ['RLS変更', 'ALTER TABLE generation_worker_warm_controls ENABLE ROW LEVEL SECURITY'],
    ['追加policy', 'CREATE POLICY unexpected_warm_policy ON generation_worker_warm_controls USING(true)'],
    ['追加rule', 'CREATE RULE unexpected_warm_rule AS ON DELETE TO generation_worker_warm_controls DO INSTEAD NOTHING'],
    ['UNLOGGED変更', 'ALTER TABLE generation_worker_warm_controls SET UNLOGGED'],
    ['履歴欠落', `DELETE FROM schema_migrations WHERE filename='${migration}'`],
    ['履歴重複', `ALTER TABLE schema_migrations DROP CONSTRAINT schema_migrations_pkey; INSERT INTO schema_migrations(filename) VALUES('${migration}')`],
    ['051履歴欠落', "DELETE FROM schema_migrations WHERE filename='051_add_google_link_recovery.sql'"],
    ['追加warm名前空間artifact', "CREATE TYPE generation_worker_warm_controls_extra AS ENUM ('invalid')"],
    ['既存guard変更', 'ALTER TABLE entity_states DISABLE TRIGGER entity_states_monotonic_revision'],
  ] as const;
  for (const [contextName, sql] of mutations) {
    it(`${contextName}の場合に認定を拒否する`, async () => {
      await withChangedSchema(sql, async runner => {
        // Await database I/O outside the matcher: Bun 1.3 on Windows can stall
        // a pg promise inside rejects.toThrow while its transaction holds locks.
        const failure = await attestRuntimeSchema(runner).then(
          () => null,
          (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(Error);
        expect(failure).toHaveProperty('message', 'Runtime schema attestation failed: SCHEMA_UNSUPPORTED');
      });
    });
  }
});
