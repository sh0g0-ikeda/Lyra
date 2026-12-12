import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Release binding: Orihime image adoption candidate; schema remains through 065.
// Tariffs, model catalog, admission safeguards and installed clients are unchanged.
export const FROZEN_SERVER_SOURCE_SHA256 = '88684b760d00869dc40c2b68dff9a65a059344c8e7606f1667460896b4f8059b';
// Reviewed 2026-12-12: documentation and healthcare-model additions. Existing
// Orihime tariffs/catalog remain unchanged; retain the full-document exact-match guard.
export const FROZEN_OFFICIAL_PRICING_SHA256 = '2301e924118d49f37bc8260114bde9bef306e20ba1676746f84f9ac4d80bebde';
export const FROZEN_MODEL_CATALOG_SHA256 = '66d6b7daf4ea01b23f463949c52a94a8ac68e1777400ffdc6e77098626c75847';
export const DEFAULT_VALIDITY_MS = 48 * 60 * 60 * 1000;
export const MAX_VALIDITY_MS = 72 * 60 * 60 * 1000;

const ROLE_ORDER = Object.freeze(['api', 'generation', 'agent_generation', 'agent']);
const CORE_ROLES = Object.freeze(['api', 'generation', 'agent_generation']);
const SHA256 = /^[a-f0-9]{64}$/u;
const PINNED_IMAGE = /@sha256:[a-f0-9]{64}$/u;
const FX_RESERVE_BASIS_POINTS = 1_000;
const FX_FLOOR_MICRO_JPY_PER_USD = 180_000_000n;
const TAX_SURCHARGE_BASIS_POINTS = 1_000;
const REVENUE_FLOOR_MICRO_JPY_PER_CREDIT = 10_000_000n;
const MARGIN_BASIS_POINTS = 1_500;

const PRICING_ENV = Object.freeze({
  ORIHIME_CREDIT_REVENUE_FLOOR_MICRO_JPY: (manifest) => manifest.revenueFloor.microJpyPerCredit,
  ORIHIME_PROVIDER_FX_MICRO_JPY_PER_USD: (manifest) => manifest.fx.adoptedMicroJpyPerUsd,
  ORIHIME_PROVIDER_SURCHARGE_BPS: (manifest) => String(manifest.tax.surchargeBasisPoints),
  ORIHIME_PRICING_VERSION: (manifest) => manifest.identitySha256,
  ORIHIME_PRICING_VERIFIED_AT: (manifest) => manifest.verifiedAt,
  ORIHIME_PRICING_VALID_UNTIL: (manifest) => manifest.validUntil,
});
const ADMISSION_ENV = Object.freeze(['ORIHIME_ENABLED', 'ORIHIME_DRAIN_ENABLED', 'ORIHIME_PRICING_SAFETY_REASON']);
const MUTABLE_ENV = new Set([...Object.keys(PRICING_ENV), ...ADMISSION_ENV]);

export function sha256Hex(value) {
  const bytes = requiredBytes(value, 'HASH_INPUT_REQUIRED');
  return createHash('sha256').update(bytes).digest('hex');
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value));
}

/**
 * Creates a bounded immutable pricing snapshot. It does not parse a provider
 * page: renewal is deliberately conservative and succeeds only when the exact
 * fetched bytes still match the separately frozen, reviewed hash.
 */
export function preparePricingManifest(input) {
  requireRecord(input, 'MANIFEST_INPUT_REQUIRED');
  if (input.sourceBuildSha256 !== FROZEN_SERVER_SOURCE_SHA256) fail('SERVER_SOURCE_MISMATCH');
  assertPinnedImage(input.pinnedImage);

  const verifiedAt = canonicalTimestamp(input.verifiedAt, 'VERIFIED_AT_INVALID');
  const validUntil = canonicalTimestamp(
    input.validUntil ?? new Date(Date.parse(verifiedAt) + DEFAULT_VALIDITY_MS).toISOString(),
    'VALID_UNTIL_INVALID',
  );
  assertValidityWindow(verifiedAt, validUntil);

  const provider = requireRecord(input.officialPricing, 'OFFICIAL_PRICING_EVIDENCE_REQUIRED');
  const pricingBytes = requiredBytes(provider.bytes, 'OFFICIAL_PRICING_DOCUMENT_REQUIRED');
  const pricingHash = sha256Hex(pricingBytes);
  const frozenPricingHash = requiredSha(provider.frozenSha256, 'OFFICIAL_PRICING_FROZEN_HASH_INVALID');
  if (frozenPricingHash !== FROZEN_OFFICIAL_PRICING_SHA256) fail('OFFICIAL_PRICING_FROZEN_HASH_MISMATCH');
  if (pricingHash !== frozenPricingHash) fail('OFFICIAL_PRICING_DOCUMENT_CHANGED');
  const pricingRetrievedAt = canonicalTimestamp(provider.retrievedAt, 'OFFICIAL_PRICING_RETRIEVED_AT_INVALID');
  assertEvidenceTime(pricingRetrievedAt, verifiedAt, 60 * 60 * 1000, 'OFFICIAL_PRICING_EVIDENCE_TIME_INVALID');

  const catalog = requireRecord(input.compiledModelCatalog, 'MODEL_CATALOG_EVIDENCE_REQUIRED');
  const catalogBytes = requiredBytes(catalog.bytes, 'MODEL_CATALOG_REQUIRED');
  const catalogHash = sha256Hex(catalogBytes);
  const frozenCatalogHash = requiredSha(catalog.frozenSha256, 'MODEL_CATALOG_FROZEN_HASH_INVALID');
  if (frozenCatalogHash !== FROZEN_MODEL_CATALOG_SHA256) fail('MODEL_CATALOG_FROZEN_HASH_MISMATCH');
  if (catalogHash !== frozenCatalogHash) fail('MODEL_CATALOG_CHANGED');

  const fx = requireRecord(input.fx, 'FX_EVIDENCE_REQUIRED');
  const fxObservedAt = canonicalTimestamp(fx.observedAt, 'FX_OBSERVED_AT_INVALID');
  assertEvidenceTime(fxObservedAt, verifiedAt, 7 * 24 * 60 * 60 * 1000, 'FX_EVIDENCE_TIME_INVALID');
  const observedFx = positiveInteger(fx.observedMicroJpyPerUsd, 'FX_OBSERVATION_INVALID');
  const reservedFx = ceilDiv(BigInt(observedFx) * BigInt(10_000 + FX_RESERVE_BASIS_POINTS), 10_000n);
  const roundedFx = ceilDiv(reservedFx, 10_000_000n) * 10_000_000n;
  const adoptedFx = roundedFx > FX_FLOOR_MICRO_JPY_PER_USD ? roundedFx : FX_FLOOR_MICRO_JPY_PER_USD;

  const tax = requireRecord(input.tax, 'TAX_EVIDENCE_REQUIRED');
  if (tax.surchargeBasisPoints !== TAX_SURCHARGE_BASIS_POINTS) fail('TAX_SURCHARGE_MISMATCH');
  const taxObservedAt = canonicalTimestamp(tax.observedAt, 'TAX_OBSERVED_AT_INVALID');
  assertEvidenceTime(taxObservedAt, verifiedAt, Number.POSITIVE_INFINITY, 'TAX_EVIDENCE_TIME_INVALID');
  const revenue = requireRecord(input.revenueFloor, 'REVENUE_FLOOR_EVIDENCE_REQUIRED');
  if (BigInt(positiveInteger(revenue.microJpyPerCredit, 'REVENUE_FLOOR_INVALID')) !== REVENUE_FLOOR_MICRO_JPY_PER_CREDIT) {
    fail('REVENUE_FLOOR_MISMATCH');
  }
  const revenueObservedAt = canonicalTimestamp(revenue.observedAt, 'REVENUE_FLOOR_OBSERVED_AT_INVALID');
  assertEvidenceTime(revenueObservedAt, verifiedAt, Number.POSITIVE_INFINITY, 'REVENUE_FLOOR_EVIDENCE_TIME_INVALID');

  const withoutIdentity = {
    schemaVersion: 1,
    verifiedAt,
    validUntil,
    runtime: {
      sourceBuildSha256: FROZEN_SERVER_SOURCE_SHA256,
      pinnedImage: input.pinnedImage,
    },
    providerPricing: {
      sourceUrl: requiredUrl(provider.url, 'OFFICIAL_PRICING_URL_INVALID'),
      retrievedAt: pricingRetrievedAt,
      documentSha256: pricingHash,
      frozenDocumentSha256: frozenPricingHash,
      modelCatalogSha256: catalogHash,
      frozenModelCatalogSha256: frozenCatalogHash,
    },
    fx: {
      sourceUrl: requiredUrl(fx.sourceUrl, 'FX_SOURCE_URL_INVALID'),
      observedAt: fxObservedAt,
      sourceDocumentSha256: sha256Hex(requiredBytes(fx.sourceBytes, 'FX_SOURCE_DOCUMENT_REQUIRED')),
      observedMicroJpyPerUsd: String(observedFx),
      reserveBasisPoints: FX_RESERVE_BASIS_POINTS,
      floorMicroJpyPerUsd: FX_FLOOR_MICRO_JPY_PER_USD.toString(),
      adoptedMicroJpyPerUsd: adoptedFx.toString(),
    },
    tax: {
      sourceUrl: requiredUrl(tax.sourceUrl, 'TAX_SOURCE_URL_INVALID'),
      observedAt: taxObservedAt,
      sourceDocumentSha256: sha256Hex(requiredBytes(tax.sourceBytes, 'TAX_SOURCE_DOCUMENT_REQUIRED')),
      surchargeBasisPoints: TAX_SURCHARGE_BASIS_POINTS,
    },
    revenueFloor: {
      sourceUrl: requiredEvidenceUrl(revenue.sourceUrl, 'REVENUE_FLOOR_SOURCE_URL_INVALID'),
      observedAt: revenueObservedAt,
      sourceDocumentSha256: sha256Hex(requiredBytes(revenue.sourceBytes, 'REVENUE_FLOOR_SOURCE_DOCUMENT_REQUIRED')),
      microJpyPerCredit: REVENUE_FLOOR_MICRO_JPY_PER_CREDIT.toString(),
    },
    policy: { marginBasisPoints: MARGIN_BASIS_POINTS },
  };
  const manifest = { ...withoutIdentity, identitySha256: sha256Hex(canonicalJson(withoutIdentity)) };
  validatePricingManifest(manifest, new Date(verifiedAt));
  return manifest;
}

export function validatePricingManifest(manifest, now = new Date()) {
  requireRecord(manifest, 'MANIFEST_REQUIRED');
  if (manifest.schemaVersion !== 1) fail('MANIFEST_SCHEMA_UNSUPPORTED');
  const identity = requiredSha(manifest.identitySha256, 'MANIFEST_DIGEST_INVALID');
  const { identitySha256: ignored, ...content } = manifest;
  void ignored;
  if (sha256Hex(canonicalJson(content)) !== identity) fail('MANIFEST_DIGEST_MISMATCH');

  const verifiedAt = canonicalTimestamp(manifest.verifiedAt, 'VERIFIED_AT_INVALID');
  const validUntil = canonicalTimestamp(manifest.validUntil, 'VALID_UNTIL_INVALID');
  assertValidityWindow(verifiedAt, validUntil);
  const nowMs = now instanceof Date ? now.getTime() : Number.NaN;
  if (!Number.isFinite(nowMs)) fail('MANIFEST_NOW_INVALID');
  if (nowMs < Date.parse(verifiedAt)) fail('MANIFEST_NOT_YET_VALID');
  if (nowMs >= Date.parse(validUntil)) fail('MANIFEST_EXPIRED');

  const runtime = requireRecord(manifest.runtime, 'MANIFEST_RUNTIME_INVALID');
  if (runtime.sourceBuildSha256 !== FROZEN_SERVER_SOURCE_SHA256) fail('SERVER_SOURCE_MISMATCH');
  assertPinnedImage(runtime.pinnedImage);

  const provider = requireRecord(manifest.providerPricing, 'MANIFEST_PROVIDER_INVALID');
  requiredUrl(provider.sourceUrl, 'OFFICIAL_PRICING_URL_INVALID');
  const pricingRetrievedAt = canonicalTimestamp(provider.retrievedAt, 'OFFICIAL_PRICING_RETRIEVED_AT_INVALID');
  assertEvidenceTime(pricingRetrievedAt, verifiedAt, 60 * 60 * 1000, 'OFFICIAL_PRICING_EVIDENCE_TIME_INVALID');
  if (requiredSha(provider.documentSha256, 'OFFICIAL_PRICING_HASH_INVALID')
    !== requiredSha(provider.frozenDocumentSha256, 'OFFICIAL_PRICING_FROZEN_HASH_INVALID')) fail('OFFICIAL_PRICING_DOCUMENT_CHANGED');
  if (provider.frozenDocumentSha256 !== FROZEN_OFFICIAL_PRICING_SHA256) fail('OFFICIAL_PRICING_FROZEN_HASH_MISMATCH');
  if (requiredSha(provider.modelCatalogSha256, 'MODEL_CATALOG_HASH_INVALID')
    !== requiredSha(provider.frozenModelCatalogSha256, 'MODEL_CATALOG_FROZEN_HASH_INVALID')) fail('MODEL_CATALOG_CHANGED');
  if (provider.frozenModelCatalogSha256 !== FROZEN_MODEL_CATALOG_SHA256) fail('MODEL_CATALOG_FROZEN_HASH_MISMATCH');

  const fx = requireRecord(manifest.fx, 'MANIFEST_FX_INVALID');
  requiredUrl(fx.sourceUrl, 'FX_SOURCE_URL_INVALID');
  const fxObservedAt = canonicalTimestamp(fx.observedAt, 'FX_OBSERVED_AT_INVALID');
  assertEvidenceTime(fxObservedAt, verifiedAt, 7 * 24 * 60 * 60 * 1000, 'FX_EVIDENCE_TIME_INVALID');
  requiredSha(fx.sourceDocumentSha256, 'FX_SOURCE_HASH_INVALID');
  const observed = positiveBigIntString(fx.observedMicroJpyPerUsd, 'FX_OBSERVATION_INVALID');
  if (fx.reserveBasisPoints !== FX_RESERVE_BASIS_POINTS
    || fx.floorMicroJpyPerUsd !== FX_FLOOR_MICRO_JPY_PER_USD.toString()) fail('FX_POLICY_MISMATCH');
  const reserved = ceilDiv(observed * BigInt(10_000 + FX_RESERVE_BASIS_POINTS), 10_000n);
  const rounded = ceilDiv(reserved, 10_000_000n) * 10_000_000n;
  const adopted = rounded > FX_FLOOR_MICRO_JPY_PER_USD ? rounded : FX_FLOOR_MICRO_JPY_PER_USD;
  if (fx.adoptedMicroJpyPerUsd !== adopted.toString()) fail('FX_ADOPTED_VALUE_MISMATCH');

  const tax = requireRecord(manifest.tax, 'MANIFEST_TAX_INVALID');
  requiredUrl(tax.sourceUrl, 'TAX_SOURCE_URL_INVALID');
  const taxObservedAt = canonicalTimestamp(tax.observedAt, 'TAX_OBSERVED_AT_INVALID');
  assertEvidenceTime(taxObservedAt, verifiedAt, Number.POSITIVE_INFINITY, 'TAX_EVIDENCE_TIME_INVALID');
  requiredSha(tax.sourceDocumentSha256, 'TAX_SOURCE_HASH_INVALID');
  if (tax.surchargeBasisPoints !== TAX_SURCHARGE_BASIS_POINTS) fail('TAX_SURCHARGE_MISMATCH');

  const revenue = requireRecord(manifest.revenueFloor, 'MANIFEST_REVENUE_FLOOR_INVALID');
  requiredEvidenceUrl(revenue.sourceUrl, 'REVENUE_FLOOR_SOURCE_URL_INVALID');
  const revenueObservedAt = canonicalTimestamp(revenue.observedAt, 'REVENUE_FLOOR_OBSERVED_AT_INVALID');
  assertEvidenceTime(revenueObservedAt, verifiedAt, Number.POSITIVE_INFINITY, 'REVENUE_FLOOR_EVIDENCE_TIME_INVALID');
  requiredSha(revenue.sourceDocumentSha256, 'REVENUE_FLOOR_SOURCE_HASH_INVALID');
  if (revenue.microJpyPerCredit !== REVENUE_FLOOR_MICRO_JPY_PER_CREDIT.toString()) fail('REVENUE_FLOOR_MISMATCH');
  if (manifest.policy?.marginBasisPoints !== MARGIN_BASIS_POINTS) fail('MARGIN_POLICY_MISMATCH');
  return identity;
}

export function projectPricingTaskDefinition(taskDefinition, containerName, manifest, options = {}) {
  validatePricingManifest(manifest, new Date(manifest.verifiedAt));
  const admission = options.admission ?? 'drain';
  if (admission !== 'drain' && admission !== 'enabled') fail('ADMISSION_MODE_INVALID');
  const projected = structuredClone(requireRecord(taskDefinition, 'TASK_DEFINITION_REQUIRED'));
  const container = exactContainer(projected, containerName);
  if (container.image !== manifest.runtime.pinnedImage || !PINNED_IMAGE.test(container.image)) fail('PINNED_IMAGE_REQUIRED');
  const values = Object.fromEntries(Object.entries(PRICING_ENV).map(([name, resolveValue]) => [name, resolveValue(manifest)]));
  values.ORIHIME_ENABLED = admission === 'enabled' ? 'true' : 'false';
  values.ORIHIME_DRAIN_ENABLED = admission === 'enabled' ? 'false' : 'true';
  container.environment = replaceEnvironment(container.environment, values);
  assertProjectedTaskDefinition(taskDefinition, projected, containerName);
  return projected;
}

export function assertProjectedTaskDefinition(before, after, containerName) {
  const left = structuredClone(requireRecord(before, 'TASK_DEFINITION_REQUIRED'));
  const right = structuredClone(requireRecord(after, 'TASK_DEFINITION_REQUIRED'));
  const leftContainer = exactContainer(left, containerName);
  const rightContainer = exactContainer(right, containerName);
  leftContainer.environment = withoutMutableEnvironment(leftContainer.environment);
  rightContainer.environment = withoutMutableEnvironment(rightContainer.environment);
  if (canonicalJson(left) !== canonicalJson(right)) fail('TASK_DEFINITION_NON_PRICING_FIELD_CHANGED');
  return true;
}

export function buildPricingRolloutPlan({ manifest, roles }) {
  validatePricingManifest(manifest, new Date(manifest.verifiedAt));
  assertExactRoles(roles);
  const inventory = Object.fromEntries(ROLE_ORDER.map((role) => {
    const entry = requireRecord(roles[role], 'ROLE_INVENTORY_INVALID');
    if (typeof entry.serviceName !== 'string' || entry.serviceName.length === 0
      || typeof entry.containerName !== 'string' || entry.containerName.length === 0
      || typeof entry.taskDefinitionArn !== 'string' || entry.taskDefinitionArn.length === 0) fail('ROLE_INVENTORY_INVALID');
    const definition = requireRecord(entry.taskDefinition, 'TASK_DEFINITION_REQUIRED');
    const container = exactContainer(definition, entry.containerName);
    if (container.image !== manifest.runtime.pinnedImage || !PINNED_IMAGE.test(container.image)) fail('PINNED_IMAGE_REQUIRED');
    return [role, entry];
  }));

  const apiDrain = projectAdmissionOnly(inventory.api.taskDefinition, inventory.api.containerName, 'drain');
  const projected = Object.fromEntries(ROLE_ORDER.map((role) => [role, projectPricingTaskDefinition(
    inventory[role].taskDefinition,
    inventory[role].containerName,
    manifest,
    { admission: 'drain' },
  )]));
  const apiEnabled = projectPricingTaskDefinition(inventory.api.taskDefinition, inventory.api.containerName, manifest, { admission: 'enabled' });

  const deploy = (type, role, taskDefinition) => ({ type, role, serviceName: inventory[role].serviceName,
    previousTaskDefinitionArn: inventory[role].taskDefinitionArn, taskDefinition });
  const steps = [
    deploy('deploy_drain', 'api', apiDrain), { type: 'wait_stable', role: 'api' }, { type: 'assert_drained', role: 'api' },
    deploy('deploy_manifest', 'api', projected.api), { type: 'wait_stable', role: 'api' }, { type: 'retire_old', role: 'api' },
    deploy('deploy_manifest', 'generation', projected.generation), { type: 'wait_stable', role: 'generation' }, { type: 'retire_old', role: 'generation' },
    deploy('deploy_manifest', 'agent_generation', projected.agent_generation), { type: 'wait_stable', role: 'agent_generation' }, { type: 'retire_old', role: 'agent_generation' },
    { type: 'assert_core_roles' },
    deploy('deploy_manifest', 'agent', projected.agent), { type: 'wait_stable', role: 'agent' }, { type: 'retire_old', role: 'agent' },
    { type: 'assert_all_roles' },
    deploy('enable_api', 'api', apiEnabled), { type: 'wait_stable', role: 'api' }, { type: 'assert_enabled' },
  ];
  return { schemaVersion: 1, manifestIdentitySha256: manifest.identitySha256, manifest: structuredClone(manifest),
    pinnedImage: manifest.runtime.pinnedImage, dryRunDefault: true, failureMode: 'ensure_api_drained', steps };
}

/** The scheduled refresher must not turn a manual hold back on. */
export function assertAutomaticRefreshEligible({ roles, activeManifest }) {
  assertExactRoles(roles);
  validatePricingManifest(activeManifest, new Date(activeManifest.verifiedAt));
  for (const role of ROLE_ORDER) {
    const entry = requireRecord(roles[role], 'ROLE_INVENTORY_INVALID');
    const container = exactContainer(requireRecord(entry.taskDefinition, 'TASK_DEFINITION_REQUIRED'), entry.containerName);
    if (container.image !== activeManifest.runtime.pinnedImage) fail('ACTIVE_IMAGE_MISMATCH');
    const environment = environmentMap(container.environment);
    if (environment.get('ORIHIME_PRICING_VERSION') !== activeManifest.identitySha256
      || environment.get('ORIHIME_PRICING_VERIFIED_AT') !== activeManifest.verifiedAt
      || environment.get('ORIHIME_PRICING_VALID_UNTIL') !== activeManifest.validUntil) fail('ACTIVE_MANIFEST_MISMATCH');
    if (role === 'api') {
      if (environment.get('ORIHIME_ENABLED') !== 'true' || environment.get('ORIHIME_DRAIN_ENABLED') !== 'false') {
        fail('AUTOMATIC_REFRESH_MANUAL_HOLD');
      }
    } else if (environment.get('ORIHIME_ENABLED') !== 'false' || environment.get('ORIHIME_DRAIN_ENABLED') !== 'true') {
      fail('ACTIVE_WORKER_DRAIN_STATE_MISMATCH');
    }
  }
  return true;
}

/** Safe response to changed/unavailable public evidence. It preserves the last
 * verified identity while expiring its window on every provider-capable role. */
export function buildPricingSafetyDrainPlan({ roles, manifest, reason, cutoffAt, detectedAt }) {
  assertExactRoles(roles);
  validatePricingManifest(manifest, new Date(manifest.verifiedAt));
  if (!['official_pricing_changed', 'fx_headroom_exceeded', 'evidence_unavailable', 'manifest_expiring'].includes(reason)) {
    fail('SAFETY_DRAIN_REASON_INVALID');
  }
  const cutoff = canonicalTimestamp(cutoffAt, 'SAFETY_CUTOFF_INVALID');
  const detected = canonicalTimestamp(detectedAt, 'SAFETY_DETECTED_AT_INVALID');
  if (Date.parse(detected) < Date.parse(manifest.verifiedAt)
    || Date.parse(cutoff) < Date.parse(manifest.verifiedAt)
    || Date.parse(cutoff) > Date.parse(detected)) fail('SAFETY_CUTOFF_INVALID');
  const inventory = Object.fromEntries(ROLE_ORDER.map((role) => {
    const entry = requireRecord(roles[role], 'ROLE_INVENTORY_INVALID');
    if (typeof entry.serviceName !== 'string' || entry.serviceName.length === 0
      || typeof entry.containerName !== 'string' || entry.containerName.length === 0
      || typeof entry.taskDefinitionArn !== 'string' || entry.taskDefinitionArn.length === 0) fail('ROLE_INVENTORY_INVALID');
    const definition = requireRecord(entry.taskDefinition, 'TASK_DEFINITION_REQUIRED');
    const container = exactContainer(definition, entry.containerName);
    if (container.image !== manifest.runtime.pinnedImage || !PINNED_IMAGE.test(container.image)) fail('PINNED_IMAGE_REQUIRED');
    return [role, entry];
  }));
  const deploy = (role) => ({ type: 'deploy_expired', role, serviceName: inventory[role].serviceName,
    previousTaskDefinitionArn: inventory[role].taskDefinitionArn,
    taskDefinition: projectExpiredTaskDefinition(inventory[role].taskDefinition, inventory[role].containerName, manifest, cutoff, reason) });
  const steps = [];
  for (const role of ROLE_ORDER) steps.push(deploy(role), { type: 'wait_stable', role }, { type: 'retire_old', role });
  steps.push({ type: 'assert_safety_expired' });
  return {
    schemaVersion: 1,
    kind: 'pricing_safety_drain',
    reason,
    cutoffAt: cutoff,
    detectedAt: detected,
    manifestIdentitySha256: manifest.identitySha256,
    manifest: structuredClone(manifest),
    dryRunDefault: true,
    failureMode: 'ensure_pricing_expired',
    steps,
  };
}

export function assertPricingRolloutCheckpoint(checkpoint, roles, manifest) {
  validatePricingManifest(manifest, new Date(manifest.verifiedAt));
  assertExactRoles(roles);
  const api = requireRecord(roles.api, 'ROLE_ATTESTATION_INVALID');
  if (!api.serviceStable || api.orihimeEnabled !== (checkpoint === 'enabled')
    || api.orihimeDrainEnabled !== (checkpoint !== 'enabled')) fail('API_ADMISSION_STATE_MISMATCH');
  if (checkpoint === 'drained') return true;
  const requiredRoles = checkpoint === 'core_roles' ? CORE_ROLES : ROLE_ORDER;
  for (const role of requiredRoles) assertRoleAttestation(role, roles[role], manifest,
    checkpoint === 'core_roles' ? 'CORE_ROLE_VERSION_MISMATCH' : 'ROLE_VERSION_MISMATCH');
  if (checkpoint === 'core_roles') {
    if (roles.agent?.pricingVersion === manifest.identitySha256) fail('AGENT_RECOVERY_UPDATED_TOO_EARLY');
    return true;
  }
  if (checkpoint !== 'all_roles' && checkpoint !== 'enabled') fail('ROLLOUT_CHECKPOINT_INVALID');
  return true;
}

/**
 * The adapter is injected by the operator wrapper. `apply(step)` may register a
 * task definition/update a service or wait/retire as described by the step;
 * `observe(checkpoint)` returns the four-role attestation; and
 * `ensureApiDrained()` is the normal failure fence. Safety plans additionally
 * require `ensurePricingExpired(plan)` for all four roles. No AWS implementation
 * is embedded here, so the CLI remains dry-run-only until the parent wrapper owns it.
 */
export async function executePricingRollout(plan, adapter, options = {}) {
  if (options.execute !== true) return { status: 'dry_run', apiAdmission: 'off', plan };
  if (typeof adapter?.apply !== 'function' || typeof adapter?.observe !== 'function'
    || typeof adapter?.ensureApiDrained !== 'function'
    || (plan.kind === 'pricing_safety_drain' && typeof adapter?.ensurePricingExpired !== 'function')) fail('ROLLOUT_ADAPTER_REQUIRED');
  try {
    for (const step of plan.steps) {
      const checkpoint = checkpointForStep(step.type);
      if (checkpoint === null) {
        if (step.type === 'enable_api' && options.beforeEnable !== undefined) {
          if (typeof options.beforeEnable !== 'function') fail('BEFORE_ENABLE_HOOK_INVALID');
          await options.beforeEnable({ manifest: plan.manifest, plan });
        }
        await adapter.apply(step);
      }
      else if (plan.kind === 'pricing_safety_drain') assertDrainObservation(await adapter.observe(checkpoint), plan);
      else assertPricingRolloutCheckpoint(checkpoint, await adapter.observe(checkpoint), plan.manifest);
    }
    return { status: 'completed', apiAdmission: plan.kind === 'pricing_safety_drain' ? 'off' : 'on',
      manifestIdentitySha256: plan.manifestIdentitySha256 };
  } catch (error) {
    try {
      if (plan.kind === 'pricing_safety_drain') await adapter.ensurePricingExpired(plan);
      else await adapter.ensureApiDrained();
    } catch (drainError) {
      throw new AggregateError([error, drainError], 'ROLLOUT_FAILURE_AND_API_DRAIN_FAILURE');
    }
    return { status: 'failed', apiAdmission: 'off', errorCode: safeErrorCode(error) };
  }
}

export async function executePricingSafetyDrain(plan, adapter, options = {}) {
  if (plan?.kind !== 'pricing_safety_drain') fail('SAFETY_DRAIN_PLAN_REQUIRED');
  return executePricingRollout(plan, adapter, options);
}

function projectAdmissionOnly(taskDefinition, containerName, admission) {
  const projected = structuredClone(requireRecord(taskDefinition, 'TASK_DEFINITION_REQUIRED'));
  const container = exactContainer(projected, containerName);
  container.environment = replaceEnvironment(container.environment, {
    ORIHIME_ENABLED: admission === 'enabled' ? 'true' : 'false',
    ORIHIME_DRAIN_ENABLED: admission === 'enabled' ? 'false' : 'true',
  });
  assertProjectedTaskDefinition(taskDefinition, projected, containerName);
  return projected;
}

function projectExpiredTaskDefinition(taskDefinition, containerName, manifest, cutoffAt, reason) {
  const projected = projectPricingTaskDefinition(taskDefinition, containerName, manifest, { admission: 'drain' });
  const container = exactContainer(projected, containerName);
  container.environment = replaceEnvironment(container.environment, {
    ORIHIME_PRICING_VALID_UNTIL: cutoffAt,
    ORIHIME_PRICING_SAFETY_REASON: reason,
  });
  assertProjectedTaskDefinition(taskDefinition, projected, containerName);
  return projected;
}

function checkpointForStep(type) {
  if (type === 'assert_drained') return 'drained';
  if (type === 'assert_core_roles') return 'core_roles';
  if (type === 'assert_all_roles') return 'all_roles';
  if (type === 'assert_enabled') return 'enabled';
  if (type === 'assert_safety_expired') return 'safety_expired';
  return null;
}

function assertDrainObservation(roles, plan) {
  assertExactRoles(roles);
  for (const role of ROLE_ORDER) {
    const entry = requireRecord(roles[role], 'ROLE_ATTESTATION_INVALID');
    if (entry.serviceStable !== true || entry.oldTaskCount !== 0
      || entry.pinnedImage !== plan.manifest.runtime.pinnedImage
      || entry.pricingVersion !== plan.manifestIdentitySha256
      || entry.pricingValidUntil !== plan.cutoffAt
      || entry.pricingSafetyReason !== plan.reason
      || entry.orihimeEnabled !== false || entry.orihimeDrainEnabled !== true) {
      fail('PRICING_SAFETY_EXPIRY_MISMATCH');
    }
  }
  return true;
}

function assertRoleAttestation(role, value, manifest, mismatchCode) {
  const entry = requireRecord(value, 'ROLE_ATTESTATION_INVALID');
  if (entry.serviceStable !== true || entry.oldTaskCount !== 0
    || entry.pinnedImage !== manifest.runtime.pinnedImage
    || entry.pricingVersion !== manifest.identitySha256) fail(mismatchCode);
  if (role !== 'api' && (entry.orihimeEnabled !== false || entry.orihimeDrainEnabled !== true)) fail('WORKER_DRAIN_STATE_MISMATCH');
}

function assertExactRoles(roles) {
  requireRecord(roles, 'EXACT_ROLES_REQUIRED');
  const actual = Object.keys(roles).sort();
  const expected = [...ROLE_ORDER].sort();
  if (canonicalJson(actual) !== canonicalJson(expected)) fail('EXACT_ROLES_REQUIRED');
}

function exactContainer(taskDefinition, containerName) {
  if (!Array.isArray(taskDefinition.containerDefinitions)) fail('TASK_DEFINITION_CONTAINERS_REQUIRED');
  const matches = taskDefinition.containerDefinitions.filter((container) => container?.name === containerName);
  if (matches.length !== 1) fail('EXACT_CONTAINER_REQUIRED');
  return matches[0];
}

function replaceEnvironment(environment, values) {
  const source = environment === undefined ? [] : environment;
  if (!Array.isArray(source)) fail('TASK_ENVIRONMENT_INVALID');
  const seen = new Set();
  for (const entry of source) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string' || seen.has(entry.name)) fail('TASK_ENVIRONMENT_INVALID');
    seen.add(entry.name);
  }
  const pending = new Map(Object.entries(values));
  const result = source.map((entry) => pending.has(entry.name)
    ? { ...entry, value: pending.get(entry.name) }
    : structuredClone(entry));
  for (const [name, value] of pending) {
    if (!seen.has(name)) result.push({ name, value });
  }
  return result;
}

function withoutMutableEnvironment(environment) {
  if (environment === undefined) return [];
  if (!Array.isArray(environment)) fail('TASK_ENVIRONMENT_INVALID');
  return environment.filter((entry) => !MUTABLE_ENV.has(entry?.name));
}

function environmentMap(environment) {
  if (!Array.isArray(environment)) fail('TASK_ENVIRONMENT_INVALID');
  const result = new Map();
  for (const entry of environment) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string' || result.has(entry.name)) fail('TASK_ENVIRONMENT_INVALID');
    result.set(entry.name, entry.value);
  }
  return result;
}

function assertValidityWindow(verifiedAt, validUntil) {
  const duration = Date.parse(validUntil) - Date.parse(verifiedAt);
  if (duration <= 0) fail('MANIFEST_VALIDITY_INVALID');
  if (duration > MAX_VALIDITY_MS) fail('MANIFEST_VALIDITY_TOO_LONG');
}

function assertEvidenceTime(observedAt, verifiedAt, maximumAgeMs, code) {
  const age = Date.parse(verifiedAt) - Date.parse(observedAt);
  if (age < 0 || age > maximumAgeMs) fail(code);
}

function assertPinnedImage(value) {
  if (typeof value !== 'string' || !PINNED_IMAGE.test(value)) fail('PINNED_IMAGE_REQUIRED');
}

function canonicalTimestamp(value, code) {
  if (typeof value !== 'string') fail(code);
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) fail(code);
  return value;
}

function requiredUrl(value, code) {
  if (typeof value !== 'string') fail(code);
  let url;
  try { url = new URL(value); } catch { fail(code); }
  if (url.protocol !== 'https:') fail(code);
  return value;
}

function requiredEvidenceUrl(value, code) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 500 || /\s/u.test(value)) fail(code);
  return value;
}

function requiredSha(value, code) {
  if (typeof value !== 'string' || !SHA256.test(value)) fail(code);
  return value;
}

function requiredBytes(value, code) {
  if (typeof value === 'string') {
    if (value.length === 0) fail(code);
    return Buffer.from(value, 'utf8');
  }
  if (!(value instanceof Uint8Array) || value.byteLength === 0) fail(code);
  return value;
}

function positiveInteger(value, code) {
  if (!Number.isSafeInteger(value) || value <= 0) fail(code);
  return value;
}

function positiveBigIntString(value, code) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value)) fail(code);
  return BigInt(value);
}

function requireRecord(value, code) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(code);
  return value;
}

function ceilDiv(value, divisor) {
  return (value + divisor - 1n) / divisor;
}

function canonicalValue(value) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') fail('CANONICAL_VALUE_INVALID');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('CANONICAL_VALUE_INVALID');
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (typeof value === 'object') {
    const output = {};
    for (const key of Object.keys(value).sort()) output[key] = canonicalValue(value[key]);
    return output;
  }
  fail('CANONICAL_VALUE_INVALID');
}

function safeErrorCode(error) {
  return error instanceof Error && /^[A-Z0-9_]+$/u.test(error.message) ? error.message : 'ROLLOUT_STEP_FAILED';
}

function fail(code) {
  throw new Error(code);
}

async function loadPrepareInput(path) {
  const input = JSON.parse(await readFile(path, 'utf8'));
  for (const [section, pathKey, bytesKey] of [
    ['officialPricing', 'path', 'bytes'],
    ['compiledModelCatalog', 'path', 'bytes'],
    ['fx', 'sourcePath', 'sourceBytes'],
    ['tax', 'sourcePath', 'sourceBytes'],
    ['revenueFloor', 'sourcePath', 'sourceBytes'],
  ]) {
    if (typeof input[section]?.[pathKey] !== 'string') fail('EVIDENCE_PATH_REQUIRED');
    input[section][bytesKey] = await readFile(resolve(input[section][pathKey]));
    delete input[section][pathKey];
  }
  return input;
}

async function main(argv) {
  const [command, path, ...flags] = argv;
  if (flags.includes('--execute')) fail('EXECUTE_ADAPTER_REQUIRED');
  if (command === 'prepare' && typeof path === 'string') {
    process.stdout.write(`${JSON.stringify(preparePricingManifest(await loadPrepareInput(path)), null, 2)}\n`);
    return;
  }
  if (command === 'validate' && typeof path === 'string') {
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    process.stdout.write(`${JSON.stringify({ identitySha256: validatePricingManifest(manifest) })}\n`);
    return;
  }
  if (command === 'plan' && typeof path === 'string' && typeof flags[0] === 'string') {
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    const roles = JSON.parse(await readFile(flags[0], 'utf8'));
    process.stdout.write(`${JSON.stringify(buildPricingRolloutPlan({ manifest, roles }), null, 2)}\n`);
    return;
  }
  fail('USAGE_PREPARE_VALIDATE_OR_PLAN');
}

const invokedPath = process.argv[1] === undefined ? null : resolve(process.argv[1]);
if (invokedPath !== null && fileURLToPath(import.meta.url) === invokedPath) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(safeErrorCode(error));
    process.exitCode = 1;
  });
}
