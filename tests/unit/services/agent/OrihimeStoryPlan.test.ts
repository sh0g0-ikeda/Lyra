import { describe, expect, it, vi } from 'vitest';
import { parseAgentCommand } from '../../../../src/domain/agent/AgentCommand.js';
import { validateOrihimeStoryOperations } from '../../../../src/services/agent/OrihimeStoryPlan.js';

const id = '11111111-1111-4111-8111-111111111111';
function operation(value: unknown) {
  return { id, label: '話を設定', dependsOn: [], command: parseAgentCommand(value) };
}

describe('Orihimeのページ設定提案', () => {
  it('本文を含まないページ数だけの直書き提案も拒否する', async () => {
    const load = vi.fn();
    await expect(validateOrihimeStoryOperations([operation({
      operation: 'update_story', target_id: id,
      payload: { layer: 'episode', fields: { estimated_pages: 4 } },
    })], load)).rejects.toThrow('Orihimeはページ数を直接指定できません');
    expect(load).not.toHaveBeenCalled();
  });
  it('本文保存後に既存の推定処理を実行する提案は許可する', async () => {
    await expect(validateOrihimeStoryOperations([operation({
      operation: 'execute_work_action', target_id: id,
      payload: { action: 'estimate_episode_pages', language: 'ja' },
    })], vi.fn())).resolves.toBeUndefined();
  });
});
