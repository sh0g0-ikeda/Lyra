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
  'H4sIAAAAAAACCu1dT4/bOJa/61M8THp2UjsllSRbLqfR20Clu5PJToIJkmr0ITuL0BJtE5FJj0iVU4065LrHAfbS9/1k+SQLUiRFyZItu6rSwaAKqJRNke8f/7yf+B6ZR/C6ICmhC8/7Hp6xAsQSQ8pW6xwLDBlLyxWmAgnCKBCa4Y+nwDGGd3m+4oH4KP7++Mx8PAngFSo+ZGxD4QoXnDDKgc1bRNZogTmgAgO6QiRHsxzD7BrQeo1pRugC3ger7D0IpiSRteHnNy8Dz/sOAcn+4w+IiwL94fvvztD3pihHAnPhr1iGc64feR6A/JX/PsvRgi/JGqoa9pn3do1xVteUlsAc1riA6BUI9gFTHlSP3wpEM1RkXlUTwHv06BGYUlhXNoQMCeR5N/BKMoIbeLtkhYCUUYE/CiB0XYqtUlaKruIUpUuc9bQZhSvYFETgrSdRvLRPXjK62GLeKLS8G6Ut1o1nLufGA4exdwO+78Ot/vVuYLEW/iSIfdXjcAPfTIMwlH/Hof4QBmP1NzIFsfkQTfSHSV132qyiqTiMOMtVDUOjbhpVTYNE/U0MBVMxsRXjRoWoyaLWxJJOrMDmr2ESJ22dzm2J+Zs0qVhVontXJYh8gQutjJHCNg2TqjxOXF5GmHP9vVsWa6y8pMitFtpmYaTLK/phYP/qCuf6exg3nycu/X4TxUNNNN5hoiSwLEyFUc2iIj3RktlOt0KMkz3jwuFiOyKu6w5UZTpYlbo3Yi2XMXaXkZ2pqaddGIRj93nUZJDA4+/i8/ivdjnJMV2I5cku8/n6t99qukbNxV8XbAcnyyGahg0KFR+7lsTn248tk/EOBrafnWmWuCzsFI+tHZMuTcb3qYnjwF5oH/A34yh+aPgGb9/6LSVdEUrceTmuJ7IscGpSRFlrkDkz2VaMq2cVtWhcL20NcrEykdTRzqHJ1Cprq0UuI3edjB1iQ+o4epp1z66HjXq1lmHiThVJ162nxbdjJYrDtvjjSnzDadqYIHUdRzQzKyfOEmwqssYQrT2TI/2YObQiLf6k1Z1sZE1viEwborPRDqk1aKv/BfCeIpEum9hLFT0Ary8CvMZtKNKDDuq+HO2DaNuw655ghFUiaaOm/V54dN7wVr1e2EFc96OFC7dCSyFxlxc1EePmSmXUqAFRhywdgCts4arQFIQTU2SxlwFnI8ujC521Ude2maJwmJnifjM5kKvP0X4zMnKZXu/zuO1h0QW4jBaTgVo82YnLOtGWMe9kKPZ9Eu7Fvrvh1p1hlH1oyzJ40gFROn4HISxjemdejVzhrXY1tnC1GwywdgrvwK9R8gXxlZ6DcT1xR70Iyw6s2Jm3TYgVBtNzbUy7mE27MVZkZs103AOxLCdnZZy0MdbeSi76aC5yUoE+mNWeI2ETkGkdzJCZ9MGsqPn65PdArNjdb/Bb8CpqLjt+N7IKzWI6ckGTY+zmRoiLqjqE7EJUz3L8sQmoZMkDnro3PPUARB6AyAMQeQAiD0DkPoDI1wsxOr2yWYyM//W8//r3ygEXeIUI5U5wjFEVCatiV5ATLnAGSywDaBw2GDaEZqCCbrLaDAsUwC8YNox+/vSbgBkGlKnAmqIvGFC80dRkxc+ffstzWJeznPClIlFgQQosI3YSBmAgFeV3GiCwFHMu6S1KkuG/P14Ksebfnp1l+ArnbI0LHrA1pogEKVudoTU5y1jKz1RtfjbP8Ue/JnICjKYy4EjnpFjhLKhN0gVaEBct0IK4eAAtX2QTyIbUpvtCavDNKG7vWdotx3FrS3B7I+ged5tqbWq5wnBPWM2ROaqLtgJ4YV8Q7j53z6KO6M+dhy23Yz/hwNhPsj/2M9lhpvFgM013mcmBY7bG5IDA65NwWOC1AcmsOuPB6kyGq1N3yVhLNt5h6prkqMZvU/d5PDwcZw11njQiBLdGTPvifF107wnBmJFb4+QoaYOSkRkvdfxitAVJ7KAKm47fASR7qrixm6TVheOkvUVhhHKiYi5Qam5UnOuun3bEz6rdirF59Ti34yTqiwa1sVLUAEC9gnX5+Z9zUaC5cvaOr7elDw7/C+xS2AVyZB3kpJ2IUrvD2s+PnbKtaqNeJ2krOwk7k6absuuCXVKfODHKZhVNxfMa3fUtfP6f/1PLT2VsneLVsOy38P12Dc/zZG7c89eXEqjAhTISopktecvyU2eApowLDiMQZIW5Qs82VayQkFosC1YulvAMz4oSFdcQT08hDuPzU0V10tuQC1QIOfRfoSJdQlS1gsevUUrmJFXtToLeacNWrErCe5hAXwAx23HqouDugQrfjKftjA3r1CftWbaNmSfbvnPU2K9ysgjayTJ9E83rGUbyFfRhBH2ZwPvULnl7BwV888SOgnpUGSgZhy1KHQH4e1qCVQKtWT8/f/qnXUFPnQK1gJqvEVxKGH1qllhZCC9Lik6rjYtqWVYrIoc5K+AdzsmCqFRilH5YFKykGRT4HyXmgh+6RVGTeFRy7GeEp6ykAme+zosmjPpy14Vt+InKZB6Ff4QZztmmXq3nOpU6/vzpn0tWFlC3haqtUm7c33La2zLwvDd4QRhFubsf81jORSgwJxmm6fUJYJqtGaGiSrdOl6hY4AwQROEfoVznZC4UM72zVOAcI44zueHECkBzgQvtZhLlZiYBPMPZm4tXr1uUUc5ZJ/lAplSzgohrV84NkswoWuGs2r+RAkiu/1nm1zAKNTOpZNWBpjHOYEPEUhK9ks7wBZ3jAsv9I0LTsgCkzKk1c7fNPn/6jUvXWRnYGTyBSnlHqaR+qiY2SgVcS6v/bY3pxQv5THY+CIxWOhdc/cgPr8pckBXLUN7ILO9KI4eS5phzoEyoTS6vkaD+YiWT4s1MaSamd2eePy9YucaZSd6HS7VV2F6MX0nZpPVv8XbUWJyIFNSP5ft0SWdlwSUlJX3ne3njrbKz7aVcSBvh0FbCWd1qnsuxdgQ703Awr+QW2iVHaZccq11ysHYH89hN22uMo3pFfv76UvOJLVB+YYQGRnN15CO/lhvSihGHBaZYEtCzXM7eN5ivGeWYw8XrFwG8e4lRQWHFioP3nStlNAvC6KPK5ftKbl+jGYOc92cffpXzb2tjLxo8/+J6q8VESPZPwKH82kN0P7PkFvolx+mXHKtfcrh+BzPZQ/xfbhJWP9I3qyZQN1Gv1oC5ICup5imUHFfhqRTlaZkjIRtVvn+r7VERqw6hK0aELnz1on/iOPSLMiPMwQjS5C/JFa5K5NKxe8m4SAW5wtXL/k0FCmfX+qvXvzDk5Ar7kQmDhgmcwYrQUhGp9unrgkaTQQ3kj1EEZiTPOVwxkmLgEtLJY34S7HCcMuqCmzcYSYCE4d/AMcvvuHwWWiA/VpZSQjXCVZPmZn13MzMTe3b4uxvZ+e760EYyhNvAbKtaCbdPuFUv+DvaGjHNS5wTIpjsbGhFrVPYTMBgq9VRVjzChodZMAqSYwSrmrVFiyYDGh0g3LFde1S3HtylR9jtYJsNsheSUuztSb+zfstXWhO3a+/tip4GPX3Qqn2I4IOE1uEWXwju0PbdvZu+yi2J67CcENx3F7UKhpzJN1f5Ro9SgQu+3cJfZk6j6v2hv5H2B5cFojwtyFq60UOdwc8cQ4o47nIGP2k4kFXo4GB3IKRgeeVylY8zBRI0ONlUMo9p3ONJhVZu1iRi1G2Ric63yVhxNkvCpUM9kk5DkssdjWX8cKv1mO0msH1ATP6ddBKqBuBOaq18aEVstEcqPyOoIL9u0/szVE/QIbL+Yq2901aTFiCq3xLfrnFKUE5+xdmRNwwcvdHzAxJ4wYprGBwGb2xnH7mD7d2AvnkhvZ7honHxwg+yBD5/+l+4LEqVqnahdte+hXc/outZgdGHGoA7qDvTD89kKkAVilTE4TF3d/tPDszdkTa6c4lyJwpwckR+0J1JJDNBeq3Um6ch13idAzmyO0T3IVPbTt2JIXfIOak4++sCXxG8OcgqX0agYSYx95qQOfZ5SuQWN2/MspdkjuGtftIt6hvGUU5oVou6xPnafdHF9EwGk9Mc87M4DMMoejLylSPSTf05K/ymEAXmWIYE6jlhKncae/A1F570dV+hTltT/aDbOL4alWxV86Crt/rOpdTj8mvWZ9jM+vo0UOHFK1xc/6t0iaPQYasdXqC8WuV8lQ++KKsNN7Pmyec6/tt8Dq3IuZ+jzrV/8P1B0q4HcttaKA66gWg/t92a9S60zkA5iMXwdW+rH5fyNWaZogLv6My/2ErDbFwTvW3H3obz7Tp5OGfO8j0aD0z2vhXXbZg7PHF8INdBvTtgcB/P7piBPtSk0S068i64De5AB/sukZBRoxu5kSP86ma9AcnZsinL8EeLfEd+qr/33tTjtH1bOXGT8lx5Fh+tya6Ld5z2P61muDrkdANSWx+bAn/k8xXKc+e8wrYH2tk8l3ktHSf4BjVHGfJDc0oiCjubyzf3wmxZsBUlat2sSuoeeFZg3JUArzJQdUaqjPm9RJvTVqJqsxgMHmhXqwfaqZvXul3eUb/OhY1abeqsU5WtVO1iEPeAG5KnAGQekMmK/RGn0oIFjCKTePR75TuxQucN5Yzi7fSntkl17FWyl0zRjF1hfaNmUagwqhomi5zNUK5TkAaedLvrjaABe6R366T7zo/dtU/uPXt2xy6451jX3brcnhNhd+xhezfU7ta19m6T3bFPvX3PRLfpmV5H2Hdi6HfK5nSyFC4ZU7vWgyIysjLcwI9YIJJLm5lqfQkKv+AZcOPhnS+PCU3zQGeeOFDvDKIPkCKZZvBnAw2U6ak5kKGSEKT2Qvejzubcxc3uwRUYcUalwJWtvhxnJpa4cLnGyUCussvnBcaBHmFUIEKrINtfmHrdf7vEea78sBx/8IIKXKwLLFRkI4LnT6vw1SmM9ecoPoVoor+Mp6cwqZ5EwZNYRSji0NcBD53moUpTw1tJ8ozkuNb5rWCFDTRHUrHnT1WjDF1XMswVitlqqIZUqmGaeoVxbCKrXyykMf5KlB9bIiE/zSUJqXCV51Ouc4Yy4B0y+G3+8udSJ+bKSSInzqwkufBl6pCcDMridV8rH75kHNOq+/6kgji+m0rsPX8KBZ7LThEMZoTKcz0LskCza4kJHqss6Q9UHtRHHBZkRtSDk1PYqNP8Sj7CIf7vUQjqUeBZtVUGsxLe6IfynG2QTH6WKVxER5VMuvJajTMqloHnOSOxY1TpjwUWBcFX0hYFWyl9dRt167ey8xxn5l7uauxLVLSQC1SVMi2R3loSt1lkgCggyje4CFQ213snMPhe0XzvHkt8XyedUUbtrvmmVkD2zekObUyPcUAwJx9xBrOcpR/kNeTT0zAMG8e6qvGM8jzwPHc8CjsaDV41JtbaNzLiVB5d4Nk5WYNcmuZlhjm8c6fooelnajT6XDZ9tFR0qi/+P0qSflDnwU6UJd+15/1xnKS38klN5STwfjKHK+q5bxO/NiTP5R0T2vCz62p4qHXjtOpOBIlZSGQnr8qVThdTJJx8sR9yVmawzpGYs2Klo6g6D1+7NUbhYoV+ZRSe4qyQPStVf0XSgnE2F3DxaykPJNQjwbxTCDl5gePiSkZgje/z4V2LnO682nZowwOk6iijzap6Z7re2Ymk0ea/TUQWBytTTW+6+iW3dLLKm1Y1/aqXzk7aBwWeEYp9UVJ1X39VtuPS+urcTd1Eri5pzng1jeU1ICWXYwJ++ki4OlWovkOKqOpqQkuVfUBU43n9nwNUvpOKJQ8sfRv81leYOC94c5WSac5qlFSQXFIiBcxkQoduJjstw+sCp0idkXj3o/4iPY/Mi8gJHZ68mdWN+aNyLS8y8QXThuU+x/ncl6MB+/PaQCfBAUcwdqerXBqz3VXuolwj4zBO/HDsR+NGUGC0fe93x5nvVutk62aAuImV9VIdh/HYD6e+zC5r8DxPWmnLjYPmzPIc++G5H01dQc3hxPoS8SgZfvPv12P4yN7QtePe5V6777yKuc/ucRC3LomrbtoaaPfOK5v/H+DGga8EZAAA',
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
      frozenSha256: 'c78ae71a88b175dad7559ac2afe9a6eddf60f3ef320c51db43527d22303a6aca',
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
