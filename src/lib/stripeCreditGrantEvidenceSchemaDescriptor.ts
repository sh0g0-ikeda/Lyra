import { createHash } from 'node:crypto';
import type { RuntimeSchemaCatalog } from './runtimeSchemaAttestation.js';

export const STRIPE_CREDIT_GRANT_EVIDENCE_MIGRATION = '063_add_stripe_credit_grant_evidence.sql';
export const STRIPE_CREDIT_GRANT_EVIDENCE_RELATION = 'stripe_credit_grant_evidence';
export const STRIPE_CREDIT_GRANT_EVIDENCE_FUNCTION = 'lyra_guard_stripe_credit_grant_evidence';
export const PRE_STRIPE_EVIDENCE_LEDGER_CONSTRAINTS = [
  { relation: 'credit_ledger', name: 'credit_ledger_amount_sign_check', type: 'c', validated: true,
    definitionSha256: 'd1f459f1ac29c5bfa349617921dca6dcbe832c9fc67b59434ce9417fbe010e4a' },
  { relation: 'credit_ledger', name: 'credit_ledger_type_check', type: 'c', validated: true,
    definitionSha256: 'f114bbe7a9a802eeeda75fddffa4ae40b125f9efff23731e41ffa1697c0671a6' },
] as const;
// Native PG18 NOT NULL constraints are excluded; column nullability is included.
export const STRIPE_CREDIT_GRANT_EVIDENCE_FINGERPRINT = 'db21a77cd24cbc1345c0e209b6a9089a9ff7e8494b9c799ffd3713c4cbf36180';

export function ownsStripeCreditGrantEvidenceFunction(name: string): boolean {
  return name.startsWith(STRIPE_CREDIT_GRANT_EVIDENCE_FUNCTION);
}

export function ownsStripeEvidenceLedgerConstraint(row: { relation: string; name: string }): boolean {
  return row.relation === 'credit_ledger'
    && PRE_STRIPE_EVIDENCE_LEDGER_CONSTRAINTS.some((constraint) => constraint.name === row.name);
}

export function fingerprintStripeCreditGrantEvidence(catalog: RuntimeSchemaCatalog): string {
  const owns = (row: { relation: string }): boolean => row.relation === STRIPE_CREDIT_GRANT_EVIDENCE_RELATION;
  const signatures = (rows: readonly object[]): string[] => rows
    .map((row) => JSON.stringify(Object.entries(row).sort(([left], [right]) => left.localeCompare(right))))
    .sort();
  return createHash('sha256').update(JSON.stringify({
    relations: signatures(catalog.relations.filter((row) => row.name === STRIPE_CREDIT_GRANT_EVIDENCE_RELATION)),
    columns: signatures(catalog.columns.filter(owns)),
    constraints: signatures(catalog.constraints.filter((row) =>
      (owns(row) || ownsStripeEvidenceLedgerConstraint(row)) && row.type !== 'n')),
    indexes: signatures(catalog.indexes.filter(owns)),
    triggers: signatures(catalog.triggers.filter(owns)),
    functions: signatures((catalog.functions ?? []).filter((row) => ownsStripeCreditGrantEvidenceFunction(row.name))),
    namespaceArtifacts: signatures(catalog.namespaceArtifacts.filter((row) => ownsStripeCreditGrantEvidenceFunction(row.name))),
  })).digest('hex');
}
