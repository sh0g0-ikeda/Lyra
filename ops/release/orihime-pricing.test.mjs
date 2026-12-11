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
      frozenSha256: 'd96e48953cb7baeab597b152b6a77feb77782f74f311b81bd426ad4acb2f8b76',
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
