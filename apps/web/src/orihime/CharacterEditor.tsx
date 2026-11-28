import type React from 'react';
import { useState } from 'react';

import { humanAppearanceChoices } from '../../../../packages/api-contract/src/characterAppearanceCatalog.js';
import type { EntityRecord } from '../types/api.js';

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
  name: string;
  freeDescription: string;
  structuredFields: Record<string, unknown>;
  promptSupplement: string;
};

type StateDraft = { name: string; description: string };

type AppearanceChoice = { value: string; labelJa: string; labelEn: string };
const appearanceChoices = humanAppearanceChoices as Record<string, readonly AppearanceChoice[]>;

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
};

function createDraft(entity: EntityRecord): Draft {
  return {
    name: entity.name,
    freeDescription: entity.free_description ?? '',
    structuredFields: structuredClone(entity.structured_fields),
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

  const updateAppearance = (field: string, value: string): void => {
    setDraft((current) => ({ ...current, structuredFields: writeNestedString(current.structuredFields, field, value) }));
  };

  const saveAndRegenerate = async (): Promise<void> => {
    setSubmitPending(true);
    try {
      await props.onSaveAndRegenerate({
        name: draft.name.trim(),
        free_description: draft.freeDescription.trim() || null,
        structured_fields: draft.structuredFields,
        speech_profile: props.entity.speech_profile,
        prompt_supplement: draft.promptSupplement.trim() || null,
      });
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
    const value = readNestedString(draft.structuredFields, field);
    const hasCustomValue = value.length > 0 && !choices.some(choice=>choice.value===value);
    return <label key={field}>{FIELD_LABELS[field] ?? field}<select value={value} onChange={event=>updateAppearance(field,event.target.value)}>
      <option value="">未指定</option>{hasCustomValue && <option value={value}>{value}</option>}
      {choices.map(choice=><option key={choice.value} value={choice.value}>{choice.labelJa}</option>)}
    </select></label>;
  };
  const commonFields = new Set(['gender_expression','age_range','height','build','hair.color','hair.length','hair.style','clothing.category','clothing.main_color','art_style']);

  return (
    <section aria-label="キャラクター編集">
      <p>キャラの見た目を変えたければ、内容を更新してから再生成してください。</p>
      <fieldset disabled={locked}>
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
          {Object.entries(appearanceChoices).filter(([field])=>commonFields.has(field)).map(appearanceField)}
        </div>
        <details><summary>見た目をさらに細かく調整する</summary><div className="orihime-character-appearance-fields">{Object.entries(appearanceChoices).filter(([field])=>!commonFields.has(field)).map(appearanceField)}</div></details>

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
