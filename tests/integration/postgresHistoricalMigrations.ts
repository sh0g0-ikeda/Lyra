import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';

/** Reproduce a historical boundary without leaving newer tables or receipts. */
export async function runCanonicalMigrationsThrough(
  database: DatabaseClient & TransactionRunner,
  lastFilename: string,
): Promise<void> {
  const temporaryRoot = resolve(tmpdir());
  const migrationsDir = await mkdtemp(join(temporaryRoot, 'lyra-historical-migrations-'));
  if (dirname(resolve(migrationsDir)) !== temporaryRoot) throw new Error('Unexpected temporary migration directory');
  try {
    const source = join(process.cwd(), 'migrations');
    const filenames = (await readdir(source)).filter(filename => /^\d{3}_.*\.sql$/u.test(filename) && filename <= lastFilename);
    if (!filenames.includes(lastFilename)) throw new Error('Unknown historical migration boundary');
    await Promise.all(filenames.map(filename => copyFile(join(source, filename), join(migrationsDir, filename))));
    await runPendingMigrations(database, { migrationsDir });
  } finally {
    await rm(migrationsDir, { recursive: true, force: true });
  }
}
