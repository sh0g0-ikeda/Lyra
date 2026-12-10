import { createHash } from 'node:crypto';
import type { RuntimeSchemaCatalog } from './runtimeSchemaAttestation.js';

export const ORIHIME_BUDGET_MIGRATION = '062_add_orihime_budget.sql';
export const ORIHIME_BUDGET_POLICY_MIGRATION = '064_expand_orihime_budget_policy.sql';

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
export const PRE_ORIHIME_BUDGET_SOURCE_CREDITS_CONSTRAINT = Object.freeze({
  relation: 'orihime_budget_funding_lots',
  name: 'orihime_budget_funding_lots_source_credits_check',
  type: 'c',
  validated: true,
  definitionSha256: 'fbca395541dcc023fa69c78fc7d996989d79c5d430c0f2ef1bd8b6f259a17737',
});
export const ORIHIME_BUDGET_POLICY_COLUMN = Object.freeze({
  relation: 'agent_runs',
  name: 'orihime_budget_policy_version',
  type: 'smallint',
  nullable: false,
  defaultExpressionSha256: '6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b',
  identityGeneration: null,
  generatedExpressionSha256: null,
});
export const ORIHIME_BUDGET_POLICY_CONSTRAINT = Object.freeze({
  relation: 'agent_runs',
  name: 'agent_runs_orihime_budget_policy_version_check',
  type: 'c',
  validated: true,
  definitionSha256: 'e363f5a320cc6176fd034b4365c355cb9837c31baf30017cd2df2acf3114ef42',
});
export const ORIHIME_BUDGET_POLICY_SOURCE_CREDITS_CONSTRAINT = Object.freeze({
  relation: 'orihime_budget_funding_lots',
  name: 'orihime_budget_funding_lots_source_credits_check',
  type: 'c',
  validated: true,
  definitionSha256: '532e18c9d826f6fa88194677c90d883641e4eb9e47024bef22c460a2c9fe9e25',
});

// PostgreSQL 18 exposes NOT NULL as native constraints while 16/17 do not.
// Column nullability is fingerprinted, so native `n` rows are intentionally
// excluded to keep this additive proof portable across supported versions.
export const ORIHIME_BUDGET_SCHEMA_FINGERPRINT = 'c85161b652855aa468a265cdaf6a9184fa513c12f9d1e8adb4853a646d57ddb3';
export const PRE_ORIHIME_BUDGET_POLICY_SCHEMA_FINGERPRINT = '5d7aecdf4089efdfe25669ff07c8610f65bae0c8a489b16643ee29aaeb16feeb';

export function ownsOrihimeBudgetRelation(name: string): boolean {
  return ORIHIME_BUDGET_RELATIONS.includes(name as typeof ORIHIME_BUDGET_RELATIONS[number]);
}

export function ownsOrihimeArtifactConstraint(row: { relation: string; name: string }): boolean {
  return row.relation === 'agent_image_artifacts' && row.name === ORIHIME_ARTIFACT_SIZE_CONSTRAINT;
}

export function ownsOrihimeBudgetPolicyColumn(row: { relation: string; name: string }): boolean {
  return row.relation === ORIHIME_BUDGET_POLICY_COLUMN.relation
    && row.name === ORIHIME_BUDGET_POLICY_COLUMN.name;
}

export function ownsOrihimeBudgetPolicyConstraint(row: { relation: string; name: string }): boolean {
  return (row.relation === ORIHIME_BUDGET_POLICY_CONSTRAINT.relation
      && row.name.startsWith('agent_runs_orihime_budget_policy_version_'))
    || (row.relation === ORIHIME_BUDGET_POLICY_SOURCE_CREDITS_CONSTRAINT.relation
      && row.name === ORIHIME_BUDGET_POLICY_SOURCE_CREDITS_CONSTRAINT.name);
}

export function matchesOrihimeBudgetPolicySchema(catalog: RuntimeSchemaCatalog): boolean {
  const columns = catalog.columns.filter(ownsOrihimeBudgetPolicyColumn);
  const constraints = catalog.constraints.filter((row) => ownsOrihimeBudgetPolicyConstraint(row) && row.type !== 'n');
  return columns.length === 1 && constraints.length === 2
    && sameRow(columns[0], ORIHIME_BUDGET_POLICY_COLUMN)
    && constraints.some((row) => sameRow(row, ORIHIME_BUDGET_POLICY_CONSTRAINT))
    && constraints.some((row) => sameRow(row, ORIHIME_BUDGET_POLICY_SOURCE_CREDITS_CONSTRAINT));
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

function sameRow(actual: object | undefined, expected: object): boolean {
  if (actual === undefined) return false;
  const signature = (row: object): string => JSON.stringify(
    Object.entries(row).sort(([left], [right]) => left.localeCompare(right)),
  );
  return signature(actual) === signature(expected);
}
