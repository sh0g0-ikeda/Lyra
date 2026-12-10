import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildAgentPlannerRequest, effectiveAgentChat, resolveAgentExecutionProtocol } from '../../../../src/services/agent/AgentRunProcessor.js';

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

  it('元の目的とbutton/freeformの連続follow-upを現在指示として分離する', () => {
    const request = message(1, '物語の方向を決めたい', { origin: 'orihime_v2' });
    const button = message(3, '王道', { origin: 'orihime_choice', choice_id: randomUUID(), option_id: randomUUID(), value: '冒険を広げたい' });
    const freeform = message(5, '二人の対立から考えたい', { origin: 'orihime_choice', choice_id: randomUUID(), reply_text: '二人の対立から考えたい', value: '二人の対立から考えたい' });
    const built = buildAgentPlannerRequest(request, [button, freeform]);
    expect(built.instruction).toContain(request.text);
    expect(built.instruction).toContain('冒険を広げたい');
    expect(built.instruction).toContain('二人の対立から考えたい');
    expect(built.followUps).toEqual([
      expect.objectContaining({ sequence: 3, display_text: '王道', value: '冒険を広げたい', authority: 'current_user_followup' }),
      expect.objectContaining({ sequence: 5, display_text: '二人の対立から考えたい', value: '二人の対立から考えたい', authority: 'current_user_followup' }),
    ]);
  });
});

function message(sequence: number, text: string, context: Record<string, string>) {
  return { id: randomUUID(), chatId: randomUUID(), sequence, role: 'user' as const, actorUserId: randomUUID(), runId: randomUUID(),
    text, attachmentIds: [], context, createdAt: new Date() };
}
