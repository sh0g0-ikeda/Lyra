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
      frozenSha256: 'c6c9c17e954a943539af5515df40d85abedecccf7297084bbea4b8b2d197b0dc',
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
