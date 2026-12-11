import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { requiredStoryEstimateCommand, buildAgentPlannerRequest, effectiveAgentChat, resolveAgentExecutionProtocol, shouldAutomaticallyApplyAgentPlan } from '../../../../src/services/agent/AgentRunProcessor.js';

describe('AgentRunProcessor の実行プロトコル境界', () => {
  it('保存済み脚本の次には既存推定actionを要求し推定action自体では再要求しない', () => {
    const target_id = randomUUID();
    const next = requiredStoryEstimateCommand({ operation:'update_story', target_id,
      payload:{layer:'episode',fields:{story_input_mode:'full',story_full_draft:'保存された脚本'}} });
    expect(next).toEqual({operation:'execute_work_action',target_id,payload:{action:'estimate_episode_pages',language:'ja'}});
    expect(requiredStoryEstimateCommand(next!)).toBeNull();
    expect(requiredStoryEstimateCommand({operation:'update_story',target_id,payload:{layer:'episode',fields:{title:'新しい名前'}}})).toBeNull();
  });
  it('脚本本文を入力する前はv2でもユーザーの確認を待つ', () => {
    const plan = { kind: 'propose' as const, message: '脚本案', summary: '入力案', impact: '本文を更新', operations: [{
      id: randomUUID(), label: '脚本入力', dependsOn: [], command: { operation: 'update_story' as const, target_id: randomUUID(),
      payload: { layer: 'episode' as const, fields: { story_input_mode: 'full' as const, story_full_draft: '脚本案' } } },
    }] };
    expect(shouldAutomaticallyApplyAgentPlan(plan, resolveAgentExecutionProtocol({ origin: 'orihime_v2' }))).toBe(false);
    expect(shouldAutomaticallyApplyAgentPlan({ ...plan, operations: [] }, resolveAgentExecutionProtocol({ origin: 'orihime_v2' }))).toBe(true);
    expect(shouldAutomaticallyApplyAgentPlan({ ...plan, operations: [] }, resolveAgentExecutionProtocol({}))).toBe(false);
  });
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
