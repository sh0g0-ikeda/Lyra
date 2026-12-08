import { describe, expect, it } from 'vitest';
import { parseAgentCommand } from '../../../src/domain/agent/AgentCommand.js';
const id = '11111111-1111-4111-8111-111111111111';
describe('作品専用のエージェント操作', () => {
  it('キャラ更新の場合に既存の入力検証を適用する', () => {
    expect(parseAgentCommand({ operation: 'update_entity', target_id: id, payload: { structured_fields: { hair_color: 'red' } } })).toMatchObject({ operation: 'update_entity' });
    expect(() => parseAgentCommand({ operation: 'update_entity', target_id: id, payload: { name: '' } })).toThrow();
  });
  it('任意SQL・承認操作や対象外の章話作成の場合に拒否する', () => {
    for (const operation of ['sql', 'approve', 'adopt', 'create_work', 'create_episode', 'create_chapter']) {
      expect(() => parseAgentCommand({ operation, target_id: id, payload: {} })).toThrow();
    }
  });
  it('ストーリー修正で章話の並び替えを混ぜた場合に拒否する', () => {
    expect(() => parseAgentCommand({ operation: 'update_story', target_id: id, payload: { layer: 'episode', fields: { order: 2 } } })).toThrow();
    expect(parseAgentCommand({ operation: 'update_story', target_id: id, payload: { layer: 'episode', fields: { story_full_draft: '物語' } } })).toMatchObject({ operation: 'update_story' });
  });
  it('ページ構造に対象外のIDや重複を渡した場合に拒否する', () => {
    expect(() => parseAgentCommand({ operation: 'page_structure', target_id: id, payload: { type: 'reorder', page_ids: [id, id] } })).toThrow();
    expect(parseAgentCommand({ operation: 'page_structure', target_id: id, payload: { type: 'append', panel_count: 4 } })).toMatchObject({ operation: 'page_structure' });
  });
  it('新キャラの生成参照は既存IDまたは先行作成操作だけを指せる', () => {
    expect(parseAgentCommand({ operation: 'generate_reference', target_id: id, payload: { instructions: '正面', source_artifact_ids: [], created_by_item: id } })).toMatchObject({ operation: 'generate_reference' });
  });
});
