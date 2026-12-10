import { describe, expect, it } from 'vitest';
import { OrihimeExecutionContext, createOrihimeRuntimeConfig } from '../../../../src/infrastructure/agent/OrihimeExecutionContext.js';
import { currentOpenAIMetering } from '../../../../src/infrastructure/openai/OpenAIMetering.js';
import { parseEnv } from '../../../../src/lib/env.js';
import type { OrihimeBudgetService } from '../../../../src/services/agent/OrihimeBudgetService.js';
const context = { actorUserId: 'user', organizationId: null, workId: 'work', chatId: 'chat', runId: 'run', stepId: null,
  phase: 'planning' as const, protocolVersion: 2 as const, metered: true, trustedOrigin: 'orihime_v2' as const };
const pricing = { fxMicroJpyPerUsd: 150000000n, surchargeBasisPoints: 0, verifiedAt: new Date('2026-12-10'), validUntil: new Date('2026-12-11'), version: 'test' };
describe('Orihime実行コンテキスト', () => {
  it('信頼済みv2のモデルと入れ子tool実行だけに計測を適用する', async () => {
    const execution = new OrihimeExecutionContext({} as OrihimeBudgetService, pricing);
    await execution.run(context, async () => { expect(currentOpenAIMetering()).toBeDefined(); });
    expect(currentOpenAIMetering()).toBeUndefined();
    await execution.run({ ...context, protocolVersion: 1, metered: false, trustedOrigin: null }, async () => {
      expect(currentOpenAIMetering()).toBeUndefined();
    });
  });
  it('v2計測設定が欠落または偽装されている場合に無料AI呼び出しへ降格しない', async () => {
    const execution = new OrihimeExecutionContext(undefined, undefined);
    await expect(execution.run(context, async () => 'called')).rejects.toThrow();
    await expect(execution.run({ ...context, metered: false }, async () => 'called')).rejects.toThrow();
  });
  it('未有効の環境の場合に旧版起動へ新しいpricing要件を追加しない', () => {
    const environment = parseEnv({});
    expect(environment.ORIHIME_ENABLED).toBe(false);
    expect(createOrihimeRuntimeConfig(environment)).toBeUndefined();
  });
  it('有効化時は価格と為替の検証情報を必須にするが期限切れで旧APIの起動を止めない', () => {
    expect(() => createOrihimeRuntimeConfig(parseEnv({ ORIHIME_ENABLED: 'true' }))).toThrow();
    const config = createOrihimeRuntimeConfig(parseEnv({ ORIHIME_ENABLED: 'true', WORK_CHAT_AGENT_ENABLED: 'true',
      ORIHIME_CREDIT_REVENUE_FLOOR_MICRO_JPY: '10000000', ORIHIME_PROVIDER_FX_MICRO_JPY_PER_USD: '150000000',
      ORIHIME_PRICING_VERSION: 'verified-test', ORIHIME_PRICING_VERIFIED_AT: '2026-01-01T00:00:00Z', ORIHIME_PRICING_VALID_UNTIL: '2026-01-02T00:00:00Z' }));
    expect(config?.budget.marginBasisPoints).toBe(1500);
    expect(config?.budget.initialPromoCredits).toBe(50);
    expect(config?.provider.fxMicroJpyPerUsd).toBe(150000000n);
  });
});
