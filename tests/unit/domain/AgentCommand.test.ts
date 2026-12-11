import { describe, expect, it } from 'vitest';
import { agentPresentationOperation, describeAgentToolInput, parseAgentCommand } from '../../../src/domain/agent/AgentCommand.js';
const id = '11111111-1111-4111-8111-111111111111';
describe('作品専用のエージェント操作', () => {
  it('編集ボタンの入力を問い合わせた場合に実際の検証スキーマとactionの包みを返す', () => {
    const result = describeAgentToolInput('update_entity_state');
    expect(result).toMatchObject({ operation: 'execute_work_action', action: 'update_entity_state',
      command_schema: { properties: { target_id: { format: 'uuid' }, payload: {
        properties: { action: { const: 'update_entity_state' }, state_id: { format: 'uuid' }, input: { type: 'object' } },
        required: ['action', 'state_id', 'input'], additionalProperties: false,
      } } } });
    const catalog = describeAgentToolInput('');
    expect(catalog.actions).toContain('update_entity_state');
    for (const name of [...catalog.operations as string[], ...catalog.actions as string[]]) {
      expect(() => describeAgentToolInput(name)).not.toThrow();
    }
    expect(() => describeAgentToolInput('sql')).toThrow();
    expect(describeAgentToolInput('create_episode')).toMatchObject({ target_kind: 'chapter' });
    expect(describeAgentToolInput('update_entity_state')).toMatchObject({ target_kind: 'entity' });
    expect(describeAgentToolInput('autofill_episode_pages_from_story')).toMatchObject({
      operation: 'autofill_episode_pages_from_story', command_schema: { properties: { payload: {
        properties: { production_notes_version: { const: 'v1' }, state_autofill_enabled: { type: 'boolean' } },
      } } },
    });
  });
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
  it('本文更新とキャラクター自動入力だけに、境界付きの原稿根拠を添えられる', () => {
    const storySetup = { characters: [{ name: '愛', name_quote: '愛は黒髪だ。', entity_type: 'character',
      appearance: [{ field: 'hair.color', value: '黒髪', quote: '愛は黒髪だ。' }] }] };
    expect(parseAgentCommand({ operation: 'update_story', target_id: id,
      payload: { layer: 'episode', fields: { story_full_draft: '愛は黒髪だ。' }, story_setup: storySetup } }))
      .toMatchObject({ payload: { story_setup: storySetup } });
    expect(parseAgentCommand({ operation: 'autofill_episode_characters', target_id: id,
      payload: { include_appearance_review: true, story_setup: storySetup } })).toMatchObject({ payload: { story_setup: storySetup } });
    expect(() => parseAgentCommand({ operation: 'autofill_episode_characters', target_id: id,
      payload: { story_setup: { characters: [] } } })).toThrow();
  });
  it('ページ構造に対象外のIDや重複を渡した場合に拒否する', () => {
    expect(() => parseAgentCommand({ operation: 'page_structure', target_id: id, payload: { type: 'reorder', page_ids: [id, id] } })).toThrow();
    expect(parseAgentCommand({ operation: 'page_structure', target_id: id, payload: { type: 'append', panel_count: 4 } })).toMatchObject({ operation: 'page_structure' });
  });
  it('新キャラの生成参照は既存IDまたは先行作成操作だけを指せる', () => {
    expect(parseAgentCommand({ operation: 'generate_reference', target_id: id, payload: { instructions: '正面', source_artifact_ids: [], created_by_item: id } })).toMatchObject({ operation: 'generate_reference' });
  });
  it('既存画面の4つの自動入力を内部ツールとして検証する', () => {
    const commands = [
      { operation: 'autofill_episode_characters', target_id: id, payload: { include_appearance_review: true } },
      { operation: 'generate_episode_page_skeleton', target_id: id, payload: { overwrite_existing: true, preserve_generated_images: true, apply_production_notes: false, language: 'ja' } },
      { operation: 'autofill_episode_pages_from_story', target_id: id, payload: { language: 'ja', state_autofill_enabled: true } },
      { operation: 'autofill_page_from_scenes', target_id: id, payload: { language: 'ja' } },
    ] as const;
    expect(commands.map((command) => parseAgentCommand(command).operation)).toEqual(commands.map((command) => command.operation));
  });
  it('内部自動入力の正式コマンドを旧APKが読める表示操作と区別する', () => {
    expect(agentPresentationOperation(parseAgentCommand({ operation: 'autofill_episode_characters', target_id: id, payload: { include_appearance_review: true } }))).toBe('create_entity');
    expect(agentPresentationOperation(parseAgentCommand({ operation: 'generate_episode_page_skeleton', target_id: id, payload: { overwrite_existing: false, preserve_generated_images: true, apply_production_notes: false, language: 'ja' } }))).toBe('page_structure');
    expect(agentPresentationOperation(parseAgentCommand({ operation: 'autofill_episode_pages_from_story', target_id: id, payload: { language: 'ja' } }))).toBe('update_panel');
    expect(agentPresentationOperation(parseAgentCommand({ operation: 'autofill_page_from_scenes', target_id: id, payload: { language: 'ja' } }))).toBe('update_panel');
  });
  it('章話・状態・シーン・ページ管理をexact work actionとして検証する', () => {
    expect(parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'create_episode', input: { order: 1, estimated_pages: 8 } } })).toMatchObject({
      operation: 'execute_work_action', payload: { action: 'create_episode' },
    });
    expect(parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'replace_panel_entities', panel_id: id, input: { entities: [] } } })).toMatchObject({
      operation: 'execute_work_action', payload: { action: 'replace_panel_entities' },
    });
    expect(() => parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'update_entity_state', state_id: 'not-an-id', input: { name: '戦闘' } } })).toThrow();
  });
  it('添付referenceはartifact IDとserver解決対象だけを受理する', () => {
    expect(parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'analyze_reference_attachment', artifact_id: id } })).toMatchObject({
      payload: { action: 'analyze_reference_attachment', artifact_id: id },
    });
    expect(parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'confirm_reference_attachment', artifact_id: id, artifact_revision: 1,
        keep_ref_ids: ['official-ref'], primary: { source: 'attachment' } } })).toMatchObject({
      payload: { action: 'confirm_reference_attachment', artifact_revision: 1 },
    });
    expect(() => parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'confirm_reference_attachment', artifact_id: id, artifact_revision: 1,
        keep_ref_ids: [], primary: { source: 'existing', ref_id: 'private/key.png' }, s3_key: 'private/key.png' } })).toThrow();
  });
  it('外見解析の自由記述と配列候補を値を変えずに承認対象へ保持する', () => {
    expect(parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'apply_entity_appearance_review', field: 'hair.color', value: 'dark auburn streaks' } }))
      .toMatchObject({ payload: { field: 'hair.color', value: 'dark auburn streaks' } });
    expect(parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'apply_entity_appearance_review', field: 'character_identity.aliases', value: ['リラ', 'Lyla'] } }))
      .toMatchObject({ payload: { field: 'character_identity.aliases', value: ['リラ', 'Lyla'] } });
    expect(() => parseAgentCommand({ operation: 'execute_work_action', target_id: id,
      payload: { action: 'apply_entity_appearance_review', field: 'hair.color', value: 'x'.repeat(501) } })).toThrow();
  });
});
