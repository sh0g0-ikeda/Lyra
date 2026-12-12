import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

import {
  DEFAULT_VALIDITY_MS,
  FROZEN_SERVER_SOURCE_SHA256,
  MAX_VALIDITY_MS,
  buildPricingSafetyDrainPlan,
  assertAutomaticRefreshEligible,
  assertPricingRolloutCheckpoint,
  assertProjectedTaskDefinition,
  buildPricingRolloutPlan,
  canonicalJson,
  executePricingRollout,
  executePricingSafetyDrain,
  preparePricingManifest,
  projectPricingTaskDefinition,
  sha256Hex,
  validatePricingManifest,
} from './orihime-pricing.mjs';

const IMAGE = `452284481392.dkr.ecr.ap-northeast-1.amazonaws.com/lyra-prod-api@sha256:${'a'.repeat(64)}`;
const NOW = '2026-12-10T09:00:00.000Z';
const PRICING_BYTES = gunzipSync(Buffer.from(
  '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',
  'base64',
));
const CATALOG_BYTES = Buffer.from(canonicalJson(frozenCatalog()), 'utf8');

function rate(maximumInputTokens, input, output, cached, write30m, write12h) {
  const micro = (value) => value === null ? null : String(Math.round(value * 1_000_000));
  return { maximumInputTokens, uncachedInputMicroUsdPerMillion: micro(input),
    outputMicroUsdPerMillion: micro(output), cachedReadMicroUsdPerMillion: micro(cached),
    cacheWrite30mMicroUsdPerMillion: micro(write30m), cacheWrite12hMicroUsdPerMillion: micro(write12h) };
}

function twoBand(shortInput, shortOutput, shortCached, short30, short12, longInput, longOutput, longCached, long30, long12) {
  return { bands: [rate(272_000, shortInput, shortOutput, shortCached, short30, short12),
    rate(null, longInput, longOutput, longCached, long30, long12)] };
}

function legacy(input, output, cached) {
  return { bands: [rate(null, input, output, cached, null, null)] };
}

function frozenCatalog() {
  return {
    'gpt-6.1-terra': twoBand(1, 5, 0.05, 1.25, 2.5, 2, 7.5, 0.1, 2.5, 5),
    'gpt-6.1-sol': twoBand(2, 10, 0.1, 2.5, 5, 4, 15, 0.2, 5, 10),
    'gpt-6-luna': twoBand(0.1, 0.5, 0.01, 0.125, 0.25, 0.2, 0.75, 0.02, 0.25, 0.5),
    'gpt-5.6-terra': twoBand(2, 12, 0.2, 2.5, 5, 4, 18, 0.4, 5, 10),
    'gpt-5.6-luna': twoBand(0.2, 1.2, 0.02, 0.25, 0.5, 0.4, 1.8, 0.04, 0.5, 1),
    'gpt-5': legacy(1.25, 10, 0.125),
    'gpt-5.4-mini': legacy(0.75, 4.5, 0.075),
    'gpt-4o-2024-08-06': legacy(2.5, 10, 1.25),
  };
}

function evidenceInput(overrides = {}) {
  return {
    verifiedAt: NOW,
    sourceBuildSha256: FROZEN_SERVER_SOURCE_SHA256,
    pinnedImage: IMAGE,
    officialPricing: {
      url: 'https://example.test/pricing.md',
      retrievedAt: NOW,
      bytes: PRICING_BYTES,
      frozenSha256: '2301e924118d49f37bc8260114bde9bef306e20ba1676746f84f9ac4d80bebde',
    },
    compiledModelCatalog: {
      bytes: CATALOG_BYTES,
      frozenSha256: sha256Hex(CATALOG_BYTES),
    },
    fx: {
      sourceUrl: 'https://example.test/boj.csv',
      observedAt: '2026-12-09T06:00:00.000Z',
      sourceBytes: Buffer.from('2026-12-09,161.32\n', 'utf8'),
      observedMicroJpyPerUsd: 161_320_000,
    },
    tax: {
      sourceUrl: 'https://example.test/jct.html',
      observedAt: NOW,
      sourceBytes: Buffer.from('Japan consumption tax 10%\n', 'utf8'),
      surchargeBasisPoints: 1_000,
    },
    revenueFloor: {
      sourceUrl: 'stripe-read-only://orihime-prices',
      observedAt: NOW,
      sourceBytes: Buffer.from('minimum verified paid price 10 JPY per credit\n', 'utf8'),
      microJpyPerCredit: 10_000_000,
    },
    ...overrides,
  };
}

function taskDefinition(role) {
  return {
    family: `lyra-prod-${role}`,
    taskRoleArn: `arn:aws:iam::452284481392:role/${role}`,
    executionRoleArn: 'arn:aws:iam::452284481392:role/execution',
    networkMode: 'awsvpc',
    cpu: '1024',
    memory: '2048',
    containerDefinitions: [{
      name: role,
      image: IMAGE,
      essential: true,
      environment: [
        { name: 'UNCHANGED', value: `${role}-value` },
        { name: 'ORIHIME_PRICING_VERSION', value: 'old-version' },
      ],
      secrets: [{ name: 'DATABASE_URL', valueFrom: 'arn:aws:secretsmanager:region:account:secret:db' }],
      logConfiguration: { logDriver: 'awslogs', options: { 'awslogs-group': `/ecs/${role}` } },
    }],
    volumes: [{ name: 'unchanged-volume' }],
    tags: [{ key: 'Owner', value: 'Lyra' }],
  };
}

function roleInventory() {
  return Object.fromEntries(['api', 'generation', 'agent_generation', 'agent'].map((role) => [role, {
    serviceName: `lyra-prod-${role}`,
    containerName: role,
    taskDefinitionArn: `arn:aws:ecs:region:account:task-definition/${role}:1`,
    taskDefinition: taskDefinition(role),
  }]));
}

function activeRoleInventory(manifest) {
  const roles = roleInventory();
  for (const role of Object.keys(roles)) {
    roles[role].taskDefinition = projectPricingTaskDefinition(
      roles[role].taskDefinition,
      roles[role].containerName,
      manifest,
      { admission: role === 'api' ? 'enabled' : 'drain' },
    );
  }
  return roles;
}

function attestedRoles(manifest, apiEnabled = false, agentVersion = manifest.identitySha256) {
  return Object.fromEntries(['api', 'generation', 'agent_generation', 'agent'].map((role) => [role, {
    serviceStable: true,
    oldTaskCount: 0,
    pinnedImage: IMAGE,
    pricingVersion: role === 'agent' ? agentVersion : manifest.identitySha256,
    orihimeEnabled: role === 'api' ? apiEnabled : false,
    orihimeDrainEnabled: role === 'api' ? !apiEnabled : true,
  }]));
}

test('manifestは完全一致した公式文書とcompiled catalogから48時間の証拠を作る', () => {
  const manifest = preparePricingManifest(evidenceInput());
  assert.equal(Date.parse(manifest.validUntil) - Date.parse(manifest.verifiedAt), DEFAULT_VALIDITY_MS);
  assert.equal(manifest.providerPricing.documentSha256, sha256Hex(PRICING_BYTES));
  assert.equal(manifest.providerPricing.modelCatalogSha256, sha256Hex(CATALOG_BYTES));
  assert.equal(manifest.fx.adoptedMicroJpyPerUsd, '180000000');
  assert.equal(manifest.fx.reserveBasisPoints, 1_000);
  assert.equal(manifest.policy.marginBasisPoints, 1_500);
  assert.equal(validatePricingManifest(manifest, new Date(NOW)), manifest.identitySha256);
});

test('公式pricing本文が凍結済みhashと1byteでも異なる場合は期限を更新しない', () => {
  const input = evidenceInput();
  input.officialPricing.bytes = Buffer.concat([PRICING_BYTES, Buffer.from('changed')]);
  assert.throws(() => preparePricingManifest(input), /OFFICIAL_PRICING_DOCUMENT_CHANGED/);
});

test('公式pricing取得失敗はlabelだけで検証済みにせず拒否する', () => {
  const input = evidenceInput();
  input.officialPricing.bytes = null;
  assert.throws(() => preparePricingManifest(input), /OFFICIAL_PRICING_DOCUMENT_REQUIRED/);
});

test('未来時刻や古すぎる公開価格・FX証拠で新しい期限を作らない', () => {
  const futurePricing = evidenceInput();
  futurePricing.officialPricing.retrievedAt = '2026-12-10T09:00:01.000Z';
  assert.throws(() => preparePricingManifest(futurePricing), /OFFICIAL_PRICING_EVIDENCE_TIME_INVALID/);
  const stalePricing = evidenceInput();
  stalePricing.officialPricing.retrievedAt = '2026-12-10T07:59:59.999Z';
  assert.throws(() => preparePricingManifest(stalePricing), /OFFICIAL_PRICING_EVIDENCE_TIME_INVALID/);
  const staleFx = evidenceInput();
  staleFx.fx.observedAt = '2026-12-03T08:59:59.999Z';
  assert.throws(() => preparePricingManifest(staleFx), /FX_EVIDENCE_TIME_INVALID/);
  const futureRevenue = evidenceInput();
  futureRevenue.revenueFloor.observedAt = '2026-12-10T09:00:01.000Z';
  assert.throws(() => preparePricingManifest(futureRevenue), /REVENUE_FLOOR_EVIDENCE_TIME_INVALID/);
});

test('FXは10% reserve後に10円単位で切り上げ、180円を下限にする', () => {
  assert.equal(preparePricingManifest(evidenceInput()).fx.adoptedMicroJpyPerUsd, '180000000');
  const higher = evidenceInput();
  higher.fx.observedMicroJpyPerUsd = 181_000_000;
  assert.equal(preparePricingManifest(higher).fx.adoptedMicroJpyPerUsd, '200000000');
});

test('compiled catalog差分とserver source差分を拒否する', () => {
  const catalog = evidenceInput();
  catalog.compiledModelCatalog.bytes = Buffer.from('different');
  assert.throws(() => preparePricingManifest(catalog), /MODEL_CATALOG_CHANGED/);
  assert.throws(() => preparePricingManifest(evidenceInput({ sourceBuildSha256: 'b'.repeat(64) })), /SERVER_SOURCE_MISMATCH/);
});

test('manifest改竄、期限切れ、72時間超過を拒否する', () => {
  const manifest = preparePricingManifest(evidenceInput());
  assert.throws(() => validatePricingManifest({ ...manifest, fx: { ...manifest.fx, adoptedMicroJpyPerUsd: '1' } }, new Date(NOW)), /MANIFEST_DIGEST_MISMATCH/);
  assert.throws(() => validatePricingManifest(manifest, new Date(manifest.validUntil)), /MANIFEST_EXPIRED/);
  assert.throws(() => preparePricingManifest(evidenceInput({ validUntil: new Date(Date.parse(NOW) + MAX_VALIDITY_MS + 1).toISOString() })), /MANIFEST_VALIDITY_TOO_LONG/);
});

test('task definitionはpricing env以外とsecretをbyte-equivalentに保持する', () => {
  const manifest = preparePricingManifest(evidenceInput());
  const before = taskDefinition('api');
  const after = projectPricingTaskDefinition(before, 'api', manifest, { admission: 'drain' });
  assert.equal(assertProjectedTaskDefinition(before, after, 'api'), true);
  assert.deepEqual(after.containerDefinitions[0].secrets, before.containerDefinitions[0].secrets);
  assert.deepEqual(after.volumes, before.volumes);
  assert.equal(after.containerDefinitions[0].environment.find((entry) => entry.name === 'UNCHANGED')?.value, 'api-value');
  assert.equal(after.containerDefinitions[0].environment.find((entry) => entry.name === 'ORIHIME_ENABLED')?.value, 'false');
  assert.equal(after.containerDefinitions[0].environment.find((entry) => entry.name === 'ORIHIME_DRAIN_ENABLED')?.value, 'true');
});

test('rollout planはAPI drain後に3 roleを退役しagent recoveryを最後、enableを最終にする', () => {
  const manifest = preparePricingManifest(evidenceInput());
  const plan = buildPricingRolloutPlan({ manifest, roles: roleInventory() });
  const actions = plan.steps.map((step) => `${step.type}:${step.role ?? 'all'}`);
  assert.deepEqual(actions, [
    'deploy_drain:api', 'wait_stable:api', 'assert_drained:api',
    'deploy_manifest:api', 'wait_stable:api', 'retire_old:api',
    'deploy_manifest:generation', 'wait_stable:generation', 'retire_old:generation',
    'deploy_manifest:agent_generation', 'wait_stable:agent_generation', 'retire_old:agent_generation',
    'assert_core_roles:all',
    'deploy_manifest:agent', 'wait_stable:agent', 'retire_old:agent',
    'assert_all_roles:all',
    'enable_api:api', 'wait_stable:api', 'assert_enabled:all',
  ]);
});

test('rollout inventoryはexact 4 roleとfull digest pinned imageを要求する', () => {
  const manifest = preparePricingManifest(evidenceInput());
  const missing = roleInventory();
  delete missing.agent;
  assert.throws(() => buildPricingRolloutPlan({ manifest, roles: missing }), /EXACT_ROLES_REQUIRED/);
  const floating = roleInventory();
  floating.api.taskDefinition.containerDefinitions[0].image = 'repo:latest';
  assert.throws(() => buildPricingRolloutPlan({ manifest, roles: floating }), /PINNED_IMAGE_REQUIRED/);
});

test('価格変更時のsafety planは全roleを同じcutoffで失効しagentを最後にする', () => {
  const manifest = preparePricingManifest(evidenceInput());
  const plan = buildPricingSafetyDrainPlan({ roles: roleInventory(), manifest,
    reason: 'official_pricing_changed', cutoffAt: NOW, detectedAt: NOW });
  assert.deepEqual(plan.steps.map((step) => `${step.type}:${step.role ?? 'all'}`), [
    'deploy_expired:api', 'wait_stable:api', 'retire_old:api',
    'deploy_expired:generation', 'wait_stable:generation', 'retire_old:generation',
    'deploy_expired:agent_generation', 'wait_stable:agent_generation', 'retire_old:agent_generation',
    'deploy_expired:agent', 'wait_stable:agent', 'retire_old:agent',
    'assert_safety_expired:all',
  ]);
  for (const step of plan.steps.filter((candidate) => candidate.type === 'deploy_expired')) {
    const environment = step.taskDefinition.containerDefinitions[0].environment;
    assert.equal(environment.find((entry) => entry.name === 'ORIHIME_PRICING_VALID_UNTIL')?.value, NOW);
    assert.equal(environment.find((entry) => entry.name === 'ORIHIME_PRICING_SAFETY_REASON')?.value, 'official_pricing_changed');
    assert.equal(environment.find((entry) => entry.name === 'ORIHIME_ENABLED')?.value, 'false');
    assert.equal(environment.find((entry) => entry.name === 'ORIHIME_DRAIN_ENABLED')?.value, 'true');
  }
});

test('checkpointはmismatched roleとagent recovery先行を拒否する', () => {
  const manifest = preparePricingManifest(evidenceInput());
  const core = attestedRoles(manifest, false, 'old-agent-version');
  assert.equal(assertPricingRolloutCheckpoint('core_roles', core, manifest), true);
  const agentFirst = attestedRoles(manifest, false);
  agentFirst.generation.pricingVersion = 'old-generation-version';
  assert.throws(() => assertPricingRolloutCheckpoint('core_roles', agentFirst, manifest), /CORE_ROLE_VERSION_MISMATCH/);
  const all = attestedRoles(manifest, false);
  all.agent.pricingVersion = 'wrong-version';
  assert.throws(() => assertPricingRolloutCheckpoint('all_roles', all, manifest), /ROLE_VERSION_MISMATCH/);
});

test('scheduled refreshはactive manifest完全一致を要求しmanual API holdを再enableしない', () => {
  const manifest = preparePricingManifest(evidenceInput());
  const active = activeRoleInventory(manifest);
  assert.equal(assertAutomaticRefreshEligible({ roles: active, activeManifest: manifest }), true);
  const apiEnvironment = active.api.taskDefinition.containerDefinitions[0].environment;
  apiEnvironment.find((entry) => entry.name === 'ORIHIME_ENABLED').value = 'false';
  apiEnvironment.find((entry) => entry.name === 'ORIHIME_DRAIN_ENABLED').value = 'true';
  assert.throws(() => assertAutomaticRefreshEligible({ roles: active, activeManifest: manifest }), /AUTOMATIC_REFRESH_MANUAL_HOLD/);
});

test('部分失敗時はAPIを再度drainし、成功を返さない', async () => {
  const manifest = preparePricingManifest(evidenceInput());
  const plan = buildPricingRolloutPlan({ manifest, roles: roleInventory() });
  const applied = [];
  let drainCount = 0;
  const result = await executePricingRollout(plan, {
    apply: async (step) => {
      applied.push(step.type);
      if (step.type === 'deploy_manifest' && step.role === 'generation') throw new Error('simulated partial failure');
    },
    observe: async (checkpoint) => checkpoint === 'drained'
      ? attestedRoles(manifest, false, 'old-agent-version')
      : attestedRoles(manifest, false),
    ensureApiDrained: async () => { drainCount += 1; },
  }, { execute: true });
  assert.equal(result.status, 'failed');
  assert.equal(result.apiAdmission, 'off');
  assert.equal(drainCount, 1);
  assert.ok(applied.includes('deploy_manifest'));
  assert.ok(!applied.includes('enable_api'));
});

test('safety rolloutの部分失敗は全role expiry fallbackを要求する', async () => {
  const manifest = preparePricingManifest(evidenceInput());
  const plan = buildPricingSafetyDrainPlan({ roles: roleInventory(), manifest,
    reason: 'fx_headroom_exceeded', cutoffAt: NOW, detectedAt: NOW });
  let expiredFallbacks = 0;
  const result = await executePricingSafetyDrain(plan, {
    apply: async (step) => { if (step.type === 'deploy_expired' && step.role === 'agent_generation') throw new Error('provider outage'); },
    observe: async () => ({}),
    ensureApiDrained: async () => {},
    ensurePricingExpired: async () => { expiredFallbacks += 1; },
  }, { execute: true });
  assert.equal(result.status, 'failed');
  assert.equal(result.apiAdmission, 'off');
  assert.equal(expiredFallbacks, 1);
});

test('beforeEnableは全role attestation後・API enable前にactive pointerを確定する', async () => {
  const manifest = preparePricingManifest(evidenceInput());
  const plan = buildPricingRolloutPlan({ manifest, roles: roleInventory() });
  const order = [];
  const result = await executePricingRollout(plan, {
    apply: async (step) => { order.push(`apply:${step.type}`); },
    observe: async (checkpoint) => {
      order.push(`observe:${checkpoint}`);
      if (checkpoint === 'drained') return attestedRoles(manifest, false, 'old-agent-version');
      if (checkpoint === 'core_roles') return attestedRoles(manifest, false, 'old-agent-version');
      if (checkpoint === 'all_roles') return attestedRoles(manifest, false);
      return attestedRoles(manifest, true);
    },
    ensureApiDrained: async () => { order.push('fallback:drain'); },
  }, { execute: true, beforeEnable: async () => { order.push('hook:beforeEnable'); } });
  assert.equal(result.status, 'completed');
  assert.ok(order.indexOf('observe:all_roles') < order.indexOf('hook:beforeEnable'));
  assert.ok(order.indexOf('hook:beforeEnable') < order.indexOf('apply:enable_api'));
  assert.ok(!order.includes('fallback:drain'));
});

test('active pointer hook失敗はAPI enableを実行せずdrainへ戻す', async () => {
  const manifest = preparePricingManifest(evidenceInput());
  const plan = buildPricingRolloutPlan({ manifest, roles: roleInventory() });
  const applied = [];
  let drains = 0;
  const result = await executePricingRollout(plan, {
    apply: async (step) => { applied.push(step.type); },
    observe: async (checkpoint) => checkpoint === 'core_roles'
      ? attestedRoles(manifest, false, 'old-agent-version')
      : checkpoint === 'enabled' ? attestedRoles(manifest, true) : attestedRoles(manifest, false),
    ensureApiDrained: async () => { drains += 1; },
  }, { execute: true, beforeEnable: async () => { throw new Error('conditional pointer write failed'); } });
  assert.equal(result.status, 'failed');
  assert.equal(drains, 1);
  assert.ok(!applied.includes('enable_api'));
});

test('dry-runはAWS adapterを一度も呼ばない', async () => {
  const manifest = preparePricingManifest(evidenceInput());
  const plan = buildPricingRolloutPlan({ manifest, roles: roleInventory() });
  let calls = 0;
  const result = await executePricingRollout(plan, {
    apply: async () => { calls += 1; },
    observe: async () => { calls += 1; return {}; },
    ensureApiDrained: async () => { calls += 1; },
  });
  assert.equal(result.status, 'dry_run');
  assert.equal(calls, 0);
});
