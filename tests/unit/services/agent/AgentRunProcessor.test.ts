import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { effectiveAgentChat, resolveAgentExecutionProtocol } from '../../../../src/services/agent/AgentRunProcessor.js';

describe('AgentRunProcessor の実行プロトコル境界', () => {
  it('永続化された v2 origin の場合だけ課金対象になる', () => {
    expect(resolveAgentExecutionProtocol({ origin: 'orihime_v2' })).toEqual({
      protocolVersion: 2,
      metered: true,
      trustedOrigin: 'orihime_v2',
    });
  });

  it('旧クライアントや任意の origin を課金対象に昇格しない', () => {
    expect(resolveAgentExecutionProtocol({})).toEqual({
      protocolVersion: 1,
      metered: false,
      trustedOrigin: null,
    });
    expect(resolveAgentExecutionProtocol({ origin: 'model_claimed_v2' })).toEqual({
      protocolVersion: 1,
      metered: false,
      trustedOrigin: null,
    });
  });

  it('旧chatの保存値5を変更せずv2実行時だけ再生成上限2に丸める', () => {
    const chat = { id: randomUUID(), workId: randomUUID(), scope: { type: 'episode' as const, id: randomUUID() },
      maxSelfRegenerations: 5, settingsVersion: 3, createdAt: new Date(), updatedAt: new Date() };
    const v2 = effectiveAgentChat(chat, resolveAgentExecutionProtocol({ origin: 'orihime_v2' }));
    const v1 = effectiveAgentChat(chat, resolveAgentExecutionProtocol({}));
    expect(v2.maxSelfRegenerations).toBe(2);
    expect(v1.maxSelfRegenerations).toBe(5);
    expect(chat.maxSelfRegenerations).toBe(5);
  });
});
