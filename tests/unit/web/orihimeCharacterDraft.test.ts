import { describe, expect, it } from 'vitest';
import { buildCharacterUpdatePayload } from '../../../apps/web/src/orihime/characterDraft.js';
import { parseStructuredFields, updateEntityBodySchema } from '../../../src/lib/validators/entity.schema.js';
import type { EntityRecord } from '../../../apps/web/src/types/api.js';
import { renderCharacterEditor } from '../../../apps/web/e2e/orihimeEditorRendering.js';

const revision = '2026-11-29T00:00:00.000Z';
const entity = (type: EntityRecord['entity_type']): EntityRecord => ({
  id:'entity-1', work_id:'work-1', entity_type:type, name:'人物', free_description:null,
  structured_fields:{}, prompt_supplement:null, speech_profile:{tone:'calm'}, status:'ready', created_at:revision, updated_at:revision,
});
const draft = (type: EntityRecord['entity_type'], fields: Record<string,unknown>) => ({
  entityType:type, name:'人物', freeDescription:'説明', promptSupplement:'', structuredFields:fields,
});

describe('Orihimeの種類別キャラ保存', () => {
  it('人外の編集では人間の髪色入力を表示しない', () => {
    const html = renderCharacterEditor(entity('nonhuman'));
    expect(html).toContain('基本の姿');
    expect(html).not.toContain('髪色');
    expect(html).toContain('キャラの種類');
  });
  it('物の編集では素材を表示し人間の髪色入力を表示しない', () => {
    const html = renderCharacterEditor(entity('object'));
    expect(html).toContain('素材');
    expect(html).not.toContain('髪色');
  });
  it('人外に人間用の項目が混在していても人外の契約に合う内容を保存する', () => {
    const body = buildCharacterUpdatePayload(entity('nonhuman'), draft('nonhuman', {base_form:'wolf',size:'human_scale',gender_expression:'male',hair:{color:'black'}}));
    const parsed = updateEntityBodySchema.parse(body);
    expect(parsed.expected_updated_at).toBe(revision);
    expect(parseStructuredFields('nonhuman', parsed.structured_fields!)).toEqual({base_form:'wolf',size:'human_scale'});
  });
  it('物に人間用の項目が混在していても物の項目と説明を維持する', () => {
    const body = buildCharacterUpdatePayload(entity('object'), draft('object', {category:'tool',material:'wood',distinctive_features:'赤い取っ手',eyes:{color:'blue'}}));
    const parsed = updateEntityBodySchema.parse(body);
    expect(parseStructuredFields('object', parsed.structured_fields!)).toEqual({category:'tool',material:'wood',distinctive_features:'赤い取っ手'});
  });
  it('人間では自由な外見説明と既存の詳細設定を失わない', () => {
    const fields = {hair:{color:'青緑'},character_identity:{visual_anchor:'赤い眼鏡'},style_reference:{title:'絵柄',compiled_brief:'線の説明'}};
    const body = buildCharacterUpdatePayload(entity('character'), draft('character', fields));
    expect(parseStructuredFields('character', body.structured_fields)).toEqual(fields);
    expect(body.speech_profile).toEqual({tone:'calm'});
  });
  it('誤分類を人間に訂正した場合は人外の項目を送らず人間の編集を保存する', () => {
    const body = buildCharacterUpdatePayload(entity('nonhuman'), draft('character', {base_form:'wolf',movement:'bipedal',hair:{color:'black'}}));
    expect(body.entity_type).toBe('character');
    expect(parseStructuredFields('character', body.structured_fields)).toEqual({hair:{color:'black'}});
  });
});
