import type React from 'react';
import { useState } from 'react';

import { humanAppearanceChoices } from '../../../../packages/api-contract/src/characterAppearanceCatalog.js';
import type { EntityRecord } from '../types/api.js';
import { buildCharacterUpdatePayload } from './characterDraft';

/** The state fields accepted by the existing entity-state save endpoint. */
export interface EntityStateEditorRecord {
  id: string;
  name: string | null;
  description: string | null;
  updated_at?: string;
}

export interface CharacterEditorProps {
  entity: EntityRecord;
  states: EntityStateEditorRecord[];
  busy: boolean;
  onSaveAndRegenerate: (patch: Record<string, unknown>) => Promise<void>;
  onSaveState: (stateId: string, patch: Record<string, unknown>) => Promise<void>;
}

type Draft = {
  entityType: EntityRecord['entity_type'];
  name: string;
  freeDescription: string;
  fieldsByType: Partial<Record<EntityRecord['entity_type'], Record<string, unknown>>>;
  promptSupplement: string;
};

type StateDraft = { name: string; description: string };

type AppearanceChoice = { value: string; labelJa: string };
const choices = (values: Record<string,string>): readonly AppearanceChoice[] => Object.entries(values).map(([value,labelJa])=>({value,labelJa}));
const appearanceByType: Record<EntityRecord['entity_type'], Record<string, readonly AppearanceChoice[]>> = {
  character: humanAppearanceChoices,
  nonhuman: {
    base_form: choices({dragon:'ドラゴン',wolf:'オオカミ',spirit:'精霊',robot:'ロボット',zombie:'ゾンビ',deity:'神',custom:'その他'}),
    size: choices({tiny:'極小',small:'小型',human_scale:'人間くらい',large:'大型',enormous:'巨大'}),
    movement: choices({bipedal:'二足歩行',quadruped:'四足歩行',flying:'飛行',floating:'浮遊',slithering:'這う',custom:'その他'}),
    threat_level: choices({harmless:'無害',low:'低い',medium:'中程度',high:'高い',catastrophic:'壊滅的'}),
    art_style: choices({anime:'アニメ',semi_realistic:'半写実',manga:'漫画',painterly:'絵画風'}),
  },
  object: {
    category: choices({weapon:'武器',tool:'道具',vehicle:'乗り物',structure:'建造物',consumable:'消耗品',magical:'魔法の品',custom:'その他'}),
    material: choices({metal:'金属',wood:'木',stone:'石',crystal:'結晶',organic:'有機物',energy:'エネルギー',custom:'その他'}),
    size: choices({small:'小型',medium:'中型',large:'大型',enormous:'巨大'}),
  },
};

const FIELD_LABELS: Record<string, string> = {
  gender_expression: '性別表現', age_range: '年齢層', skin_tone: '肌の色',
  first_impression: '第一印象', standing_style: '立ち姿', default_expression: '基本表情',
  height: '身長', build: '体格', art_style: '絵柄', face_shape: '顔の形',
  eyebrow_shape: '眉', nose_shape: '鼻', mouth_shape: '口元', 'eyes.color': '目の色',
  'eyes.shape': '目の形', 'eyes.eyelid_type': 'まぶた', 'face_detail.eye_size': '目の大きさ',
  'face_detail.eye_angle': '目尻', 'face_detail.pupil_style': '瞳', 'face_detail.under_eye_detail': '目元',
  'face_detail.mouth_default': '口の表情', 'hair.color': '髪色', 'hair.length': '髪の長さ',
  'hair.style': '髪型', 'hair.arrangement': '髪のまとめ方', 'hair.bangs': '前髪',
  'hair_detail.front_shape': '前髪の形', 'hair_detail.side_hair': '横髪', 'hair_detail.back_shape': '後ろ髪',
  'clothing.category': '服装', 'clothing.main_color': '服の主な色', 'clothing.impression': '服の印象',
  'outfit_detail.collar_shape': '襟', 'outfit_detail.sleeve_length': '袖',
  'outfit_detail.skirt_or_pants_shape': 'ボトムス', 'outfit_detail.shoes': '靴',
  'outfit_detail.socks_or_legwear': '靴下・脚まわり',
  base_form:'基本の姿',size:'大きさ',movement:'動き方',threat_level:'脅威度',category:'分類',material:'素材',
};

function createDraft(entity: EntityRecord): Draft {
  return {
    entityType: entity.entity_type,
    name: entity.name,
    freeDescription: entity.free_description ?? '',
    fieldsByType: { [entity.entity_type]: structuredClone(entity.structured_fields) },
    promptSupplement: entity.prompt_supplement ?? '',
  };
}

function createStateDrafts(states: EntityStateEditorRecord[]): Record<string, StateDraft> {
  return Object.fromEntries(states.map((state) => [state.id, {
    name: state.name ?? '', description: state.description ?? '',
  }]));
}

function readNestedString(source: Record<string, unknown>, path: string): string {
  let current: unknown = source;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) return '';
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === 'string' ? current : '';
}

function writeNestedString(source: Record<string, unknown>, path: string, value: string): Record<string, unknown> {
  const result = structuredClone(source);
  const parts = path.split('.');
  let current = result;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  if (value === '') delete current[parts.at(-1)!];
  else current[parts.at(-1)!] = value;
  return result;
}

/**
 * Keying the inner editor by server revisions resets drafts after an external
 * save or entity switch without copying props into state from an effect.
 */
export function CharacterEditor(props: CharacterEditorProps): React.JSX.Element {
  const revisionKey = [
    props.entity.id,
    props.entity.updated_at,
    ...props.states.map((state) => `${state.id}:${state.updated_at ?? ''}`),
  ].join('|');
  return <CharacterEditorForm {...props} key={revisionKey} />;
}

function CharacterEditorForm(props: CharacterEditorProps): React.JSX.Element {
  const [draft, setDraft] = useState<Draft>(() => createDraft(props.entity));
  const [stateDrafts, setStateDrafts] = useState<Record<string, StateDraft>>(() => createStateDrafts(props.states));
  const [submitPending, setSubmitPending] = useState(false);
  const locked = props.busy || submitPending;
  const structuredFields = draft.fieldsByType[draft.entityType] ?? {};
  const appearanceChoices = appearanceByType[draft.entityType];

  const updateAppearance = (field: string, value: string): void => {
    setDraft(current=>({...current,fieldsByType:{...current.fieldsByType,[current.entityType]:writeNestedString(current.fieldsByType[current.entityType]??{},field,value)}}));
  };

  const saveAndRegenerate = async (): Promise<void> => {
    setSubmitPending(true);
    try {
      await props.onSaveAndRegenerate(buildCharacterUpdatePayload(props.entity,{...draft,structuredFields}));
    } finally {
      setSubmitPending(false);
    }
  };

  const saveState = async (stateId: string): Promise<void> => {
    const state = stateDrafts[stateId];
    if (state === undefined) return;
    setSubmitPending(true);
    try {
      await props.onSaveState(stateId, { name: state.name.trim(), description: state.description.trim() });
    } finally {
      setSubmitPending(false);
    }
  };

  const appearanceField = ([field, choices]: [string, readonly AppearanceChoice[]]): React.JSX.Element => {
    const value = readNestedString(structuredFields, field);
    const hasCustomValue = value.length > 0 && !choices.some(choice=>choice.value===value);
    return <label key={field}>{FIELD_LABELS[field] ?? field}<select aria-label={FIELD_LABELS[field] ?? field} value={value} onChange={event=>updateAppearance(field,event.target.value)}>
      <option value="">未指定</option>{hasCustomValue && <option value={value}>{value}</option>}
      {choices.map(choice=><option key={choice.value} value={choice.value}>{choice.labelJa}</option>)}
    </select></label>;
  };
  const commonFields = new Set(['gender_expression','age_range','height','build','hair.color','hair.length','hair.style','clothing.category','clothing.main_color','art_style']);

  return (
    <section aria-label="キャラクター編集">
      <p>キャラの見た目を変えたければ、内容を更新してから再生成してください。</p>
      <fieldset disabled={locked}>
        <label>キャラの種類<select aria-label="キャラの種類" value={draft.entityType} onChange={event=>setDraft(current=>({...current,entityType:event.target.value as EntityRecord['entity_type']}))}>
          <option value="character">人間</option><option value="nonhuman">人外・動物</option><option value="object">物・アイテム</option>
        </select></label>
        <p>種類の判定が違う場合は、ここで直せます。変更した種類の見た目設定が保存されます。</p>
        <label>
          名前
          <input value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} required />
        </label>
        <label>
          自由な説明
          <textarea value={draft.freeDescription} onChange={(event) => setDraft((current) => ({ ...current, freeDescription: event.target.value }))} rows={3} />
        </label>

        <h3>見た目</h3>
        <div className="orihime-character-appearance-fields">
          {Object.entries(appearanceChoices).filter(([field])=>draft.entityType!=='character'||commonFields.has(field)).map(appearanceField)}
        </div>
        {draft.entityType==='character' && <details><summary>見た目をさらに細かく調整する</summary><div className="orihime-character-appearance-fields">{Object.entries(appearanceChoices).filter(([field])=>!commonFields.has(field)).map(appearanceField)}</div></details>}
        <label>特徴<textarea value={readNestedString(structuredFields,draft.entityType==='character'?'distinguishing_features':'distinctive_features')} onChange={event=>updateAppearance(draft.entityType==='character'?'distinguishing_features':'distinctive_features',event.target.value)} rows={3}/></label>

        <label>
          追加指示
          <textarea value={draft.promptSupplement} onChange={(event) => setDraft((current) => ({ ...current, promptSupplement: event.target.value }))} rows={3} />
        </label>
        <button type="button" onClick={() => void saveAndRegenerate()}>
          保存して再生成
        </button>
      </fieldset>

      {props.states.length > 0 ? <section aria-label="状態編集">
        <h3>状態</h3>
        {props.states.map((state) => {
          const stateDraft = stateDrafts[state.id] ?? { name: '', description: '' };
          return <fieldset disabled={locked} key={state.id}>
            <label>
              状態名
              <input value={stateDraft.name} onChange={(event) => setStateDrafts((current) => ({ ...current, [state.id]: { ...stateDraft, name: event.target.value } }))} />
            </label>
            <label>
              状態の説明
              <textarea value={stateDraft.description} onChange={(event) => setStateDrafts((current) => ({ ...current, [state.id]: { ...stateDraft, description: event.target.value } }))} rows={2} />
            </label>
            <button type="button" onClick={() => void saveState(state.id)}>保存して再生成</button>
          </fieldset>;
        })}
      </section> : null}
    </section>
  );
}
