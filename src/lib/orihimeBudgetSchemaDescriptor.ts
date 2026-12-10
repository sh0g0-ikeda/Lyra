import { createHash } from 'node:crypto';
import type { RuntimeSchemaCatalog } from './runtimeSchemaAttestation.js';

export const ORIHIME_BUDGET_MIGRATION = '062_add_orihime_budget.sql';

export const ORIHIME_BUDGET_RELATIONS = [
  'orihime_budget_accounts',
  'orihime_budget_funding_lots',
  'orihime_budget_events',
  'orihime_budget_reservations',
  'orihime_budget_reservation_allocations',
  'orihime_job_provider_results',
  'orihime_step_provider_results',
] as const;
export const ORIHIME_ARTIFACT_SIZE_CONSTRAINT = 'agent_image_artifacts_size_bytes_check';
export const PRE_ORIHIME_ARTIFACT_SIZE_CONSTRAINT = Object.freeze({
  relation: 'agent_image_artifacts', name: ORIHIME_ARTIFACT_SIZE_CONSTRAINT,
  type: 'c', validated: true,
  definitionSha256: '94255d8dfe551fa0abb40ff6770a044678dfba3beada9e95c52a09258e46f6fa',
});

// PostgreSQL 18 exposes NOT NULL as native constraints while 16/17 do not.
// Column nullability is fingerprinted, so native `n` rows are intentionally
// excluded to keep this additive proof portable across supported versions.
export const ORIHIME_BUDGET_SCHEMA_FINGERPRINT = '5d7aecdf4089efdfe25669ff07c8610f65bae0c8a489b16643ee29aaeb16feeb';

export function ownsOrihimeBudgetRelation(name: string): boolean {
  return ORIHIME_BUDGET_RELATIONS.includes(name as typeof ORIHIME_BUDGET_RELATIONS[number]);
}

export function ownsOrihimeArtifactConstraint(row: { relation: string; name: string }): boolean {
  return row.relation === 'agent_image_artifacts' && row.name === ORIHIME_ARTIFACT_SIZE_CONSTRAINT;
}

export function fingerprintOrihimeBudgetSchema(catalog: RuntimeSchemaCatalog): string {
  const owns = (row: { relation: string }): boolean => ownsOrihimeBudgetRelation(row.relation);
  const signatures = (rows: readonly object[]): string[] => rows
    .map((row) => JSON.stringify(Object.entries(row).sort(([left], [right]) => left.localeCompare(right))))
    .sort();
  return createHash('sha256').update(JSON.stringify({
    relations: signatures(catalog.relations.filter((row) => ownsOrihimeBudgetRelation(row.name))),
    columns: signatures(catalog.columns.filter(owns)),
    constraints: signatures(catalog.constraints.filter((row) =>
      (owns(row) || ownsOrihimeArtifactConstraint(row)) && row.type !== 'n')),
    indexes: signatures(catalog.indexes.filter(owns)),
    triggers: signatures(catalog.triggers.filter(owns)),
  })).digest('hex');
}
