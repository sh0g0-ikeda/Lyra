import { describe, expect, it } from 'vitest';
import { assertOrihimePageCountPolicy } from '../../../src/domain/agent/OrihimePageCountPolicy.js';
import { parseAgentCommand } from '../../../src/domain/agent/AgentCommand.js';

const id = '11111111-1111-4111-8111-111111111111';

describe('Orihimeページ数ポリシー', () => {
  it('モデルがepisode更新でページ数を直書きした場合は安定した日本語エラーで拒否する', () => {
    const command = parseAgentCommand({ operation: 'update_story', target_id: id,
      payload: { layer: 'episode', fields: { story_full_draft: '本文', estimated_pages: 8 } } });
    expect(() => assertOrihimePageCountPolicy(command)).toThrow('Orihimeはページ数を直接指定できません。本文保存後にページ数を推定してください。');
  });

  it('本文だけの更新と既存見積action、無関係なlayout操作は許可する', () => {
    const story = parseAgentCommand({ operation: 'update_story', target_id: id,
      payload: { layer: 'episode', fields: { story_full_draft: '本文だけを保存' } } });
    const estimate = parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'estimate_episode_pages', language: 'ja' } });
    const layout = parseAgentCommand({ operation: 'page_structure', target_id: id,
      payload: { type: 'append', panel_count: 2 } });
    expect(() => assertOrihimePageCountPolicy(story)).not.toThrow();
    expect(() => assertOrihimePageCountPolicy(estimate)).not.toThrow();
    expect(() => assertOrihimePageCountPolicy(layout)).not.toThrow();
  });

  it('create_episodeのサーバー初期値は拒否しない', () => {
    const create = parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'create_episode', input: { order: 1 } } });
    expect(() => assertOrihimePageCountPolicy(create)).not.toThrow();
  });
});
