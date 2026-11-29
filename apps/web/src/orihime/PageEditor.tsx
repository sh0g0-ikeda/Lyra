import { useEffect, useMemo, useState } from 'react';

import type { EntityStateEditorRecord, LyraApiClient } from '../lib/api';
import type { CompositionRecord, EntityRecord, PageRecord, PanelFrameRecord, PanelRecord } from '../types/api';
import { findCurrentFrameTemplate, frameTemplateChoices } from './frameTemplateChoices';
import './pageEditor.css';

type Props = {
  api: LyraApiClient;
  page: PageRecord;
  entities: EntityRecord[];
  organizationId?: string | null;
  busy: boolean;
  onRegenerate: () => Promise<void>;
  onChanged: () => Promise<void>;
};

const nullable = (value: string): string | null => value.trim() === '' ? null : value.trim();
const shots = ['', 'full_body', 'half_body', 'close_up', 'wide', 'extreme_close_up'] as const;
const angles = ['', 'front', 'side', 'three_quarter', 'bird_eye', 'worm_eye', 'dutch_angle'] as const;
const expressions = ['determined', 'calm', 'angry', 'sad', 'surprised', 'custom'] as const;
const actions = ['standing_firm', 'attacking', 'defending', 'running', 'custom'] as const;
const positions = ['left', 'center', 'right', 'background'] as const;
const facings = ['', 'front', 'left', 'right', 'away', 'three_quarter_left', 'three_quarter_right'] as const;
const dialogueTypes = ['speech', 'thought', 'narration', 'shout', 'whisper', 'sfx'] as const;
const dialoguePositions = ['top', 'bottom', 'left', 'right', 'center'] as const;
const optionLabels: Record<string,string> = {
  full_body:'全身',half_body:'上半身',close_up:'顔のアップ',wide:'引き',extreme_close_up:'大きく寄る',
  front:'正面',side:'横',three_quarter:'斜め',bird_eye:'見下ろす',worm_eye:'見上げる',dutch_angle:'傾ける',
  determined:'決意',calm:'落ち着き',angry:'怒り',sad:'悲しみ',surprised:'驚き',custom:'自由に指定',
  standing_firm:'立つ',attacking:'攻撃する',defending:'守る',running:'走る',left:'左',center:'中央',right:'右',background:'背景',
  away:'後ろ向き',three_quarter_left:'左斜め',three_quarter_right:'右斜め',speech:'セリフ',thought:'心の声',narration:'ナレーション',shout:'叫び',whisper:'ささやき',sfx:'効果音',top:'上',bottom:'下',
  primary:'主役',secondary:'脇役',establish:'場面紹介',action:'行動',reaction:'反応',emphasis:'強調',transition:'場面転換',pause:'間',impact:'見せ場',standard:'通常',large:'大きめ',narrow:'細め',splash:'全面',
};

export function PageEditor(props: Props): React.JSX.Element {
  const [panels, setPanels] = useState<PanelRecord[]>([]);
  const [frames, setFrames] = useState<PanelFrameRecord[]>([]);
  const [selectedPanelId, setSelectedPanelId] = useState('');
  const [pendingTemplateId, setPendingTemplateId] = useState<string | null>(null);
  const [dialogueMode, setDialogueMode] = useState<PageRecord['dialogue_mode']>(props.page.dialogue_mode);
  const [dialogueToggle, setDialogueToggle] = useState(props.page.page_dialogue_toggle);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [states, setStates] = useState<Record<string, EntityStateEditorRecord[]>>({});
  const [compositions, setCompositions] = useState<CompositionRecord[]>([]);
  const disabled = props.busy || saving || loading;

  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const [nextPanels, nextFrames, nextStates, nextCompositions] = await Promise.all([
          props.api.getPanels(props.page.id, props.organizationId),
          props.api.getFrames(props.page.id, props.organizationId),
          Promise.all(props.entities.map(async (entity) => [entity.id, (await props.api.getEntityStates(entity.id, props.organizationId)).entity_states] as const)),
          props.api.getCompositions(),
        ]);
        if (!live) return;
        const sorted = [...nextPanels.panels].sort((left, right) => left.order - right.order);
        setPanels(sorted);
        setFrames([...nextFrames.frames].sort((left, right) => left.reading_order - right.reading_order));
        setSelectedPanelId((current) => sorted.some((panel) => panel.id === current) ? current : (sorted[0]?.id ?? ''));
        setPendingTemplateId(null);
        setDialogueMode(props.page.dialogue_mode);
        setDialogueToggle(props.page.page_dialogue_toggle);
        setStates(Object.fromEntries(nextStates));
        setCompositions(nextCompositions.compositions);
      } catch (cause: unknown) {
        if (live) setError(cause instanceof Error ? cause.message : 'ページ編集データを取得できませんでした。');
      } finally { if (live) setLoading(false); }
    };
    void load();
    return () => { live = false; };
  }, [props.api, props.entities, props.organizationId, props.page.id, props.page.dialogue_mode, props.page.page_dialogue_toggle]);

  const selected = useMemo(() => panels.find((panel) => panel.id === selectedPanelId) ?? null, [panels, selectedPanelId]);
  const currentTemplate = findCurrentFrameTemplate(props.page.layout_config, frames, panels.length);
  const availableTemplates = frameTemplateChoices.filter((choice) => choice.panelCount === panels.length);
  const pendingTemplate = availableTemplates.find((choice) => choice.id === pendingTemplateId);
  const activeTemplateId = pendingTemplateId ?? currentTemplate?.id ?? '__current__';
  const hasLayout = pendingTemplate !== undefined || frames.length > 0;
  const updateSelected = (patch: Partial<PanelRecord>): void => {
    if (selected !== null) setPanels((current) => current.map((panel) => panel.id === selected.id ? { ...panel, ...patch } : panel));
  };

  const saveAndRegenerate = async (): Promise<void> => {
    if (disabled || !hasLayout) return;
    setSaving(true);
    setError(null);
    try {
      if (pendingTemplateId !== null && pendingTemplate === undefined) throw new Error('現在のコマ数に対応するコマ割りを選択してください。');
      if (props.page.status === 'confirmed') await props.api.reopenPage(props.page.id, props.organizationId);
      await props.api.updatePage(props.page.id, { dialogue_mode: dialogueMode, page_dialogue_toggle: dialogueToggle }, props.organizationId);
      const ordered = [...panels].sort((left, right) => left.order - right.order);
      await props.api.reorderPanels(props.page.id, ordered.map((panel) => panel.id), props.organizationId);
      for (const panel of ordered) {
        await props.api.updatePanel(panel.id, panelPayload(panel), props.organizationId);
        await props.api.replacePanelAssignments(panel.id, { entities: panel.entities }, props.organizationId);
      }
      if (pendingTemplate !== undefined) {
        const applied = await props.api.applyPageLayoutTemplate(props.page.id, pendingTemplate.id, false, props.organizationId);
        if (applied.template_id !== pendingTemplate.id || applied.panel_count !== ordered.length || applied.frames.length !== ordered.length || applied.created_panel_count !== 0 || applied.deleted_panel_count !== 0) throw new Error('コマ割りの適用結果を確認できませんでした。画像生成は開始していません。');
        setFrames(applied.frames);
        setPendingTemplateId(null);
      } else {
        await props.api.replaceFrames(props.page.id, {
          frames: [...frames].sort((left, right) => left.reading_order - right.reading_order).map((frame, index) => ({
            id: frame.id, panel_id: frame.panel_id, vertices: frame.vertices,
            border_style: frame.border_style, border_width: frame.border_width,
            border_color: frame.border_color, z_index: frame.z_index, reading_order: index + 1,
          })),
        }, props.organizationId);
      }
      await props.onRegenerate();
      await props.onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存に失敗しました。画像生成は開始していません。');
    } finally { setSaving(false); }
  };

  return <section className="orihime-page-editor" aria-busy={disabled}>
    <header className="ori-page-editor-heading"><h2>{props.page.page_number}ページ目</h2><p>ページのコマ割りを選び、各コマの内容を編集します。</p></header>
    {error !== null ? <p role="alert">{error}</p> : null}
    <fieldset disabled={disabled} className="ori-page-edit-fields">
      <section className="ori-layout-section" aria-labelledby={'ori-layout-' + props.page.id}>
        <h3 id={'ori-layout-' + props.page.id}>コマ割りの選択</h3>
        <p className="ori-editor-help">{panels.length}コマの内容を残したまま、配置を選べます。変更は「保存してカラーで再生成」で反映します。</p>
        <div className="ori-template-choices" role="group" aria-label="コマ割り">
          {currentTemplate === undefined && <button type="button" className="ori-template-choice" aria-label="現在のコマ割り" aria-pressed={activeTemplateId === '__current__'} disabled={frames.length === 0} onClick={() => setPendingTemplateId(null)}>
            <FramePreview frames={frames} /><span>現在のコマ割り</span>
          </button>}
          {availableTemplates.map((choice) => <button type="button" key={choice.id} className="ori-template-choice" data-template-id={choice.id} aria-label={choice.label} aria-pressed={activeTemplateId === choice.id} onClick={() => setPendingTemplateId(choice.id === currentTemplate?.id ? null : choice.id)}>
            <FramePreview frames={choice.frames} /><span>{choice.label}</span>{choice.id === currentTemplate?.id && <small>現在の配置</small>}
          </button>)}
        </div>
        {pendingTemplate !== undefined && <p className="ori-layout-pending" role="status">選択中：{pendingTemplate.label}（未保存）</p>}
      </section>
      <details className="ori-page-dialogue-options">
        <summary>ページ全体のセリフ設定</summary>
        <div className="ori-page-fields-grid">
          <label><span>セリフの表示方法</span><Select label="セリフの表示方法" value={dialogueMode} values={['image_baked', 'balloon_only', 'mixed']} labels={['画像に含める', '吹き出しのみ', '混在']} onChange={(value) => setDialogueMode(value as PageRecord['dialogue_mode'])} /></label>
          <label className="ori-checkbox-label"><input type="checkbox" checked={dialogueToggle} onChange={(event) => setDialogueToggle(event.target.checked)} /> ページ全体にセリフを表示する</label>
        </div>
      </details>
      <section className="ori-panel-selection" aria-label="コマの選択">
        <h3>コマを選ぶ</h3>
        <div className="ori-panel-tabs">{panels.map((panel) => <button key={panel.id} type="button" onClick={() => setSelectedPanelId(panel.id)} aria-pressed={selectedPanelId === panel.id}>{panel.order}コマ目</button>)}</div>
      </section>
      {selected !== null ? <section className="ori-selected-panel" aria-labelledby={'ori-panel-' + selected.id}>
        <h3 id={'ori-panel-' + selected.id}>{selected.order}コマ目</h3>
        <PanelForm panel={selected} entities={props.entities} states={states} compositions={compositions} disabled={disabled} onChange={updateSelected} />
      </section> : <p>コマがありません。</p>}
    </fieldset>
    <button className="ori-primary" type="button" disabled={disabled || panels.length === 0 || !hasLayout} onClick={() => void saveAndRegenerate()}>保存してカラーで再生成</button>
  </section>;
}

function PanelForm({ panel, entities, states, compositions, disabled, onChange }: {
  panel: PanelRecord; entities: EntityRecord[]; states: Record<string, EntityStateEditorRecord[]>;
  compositions: CompositionRecord[]; disabled: boolean; onChange: (patch: Partial<PanelRecord>) => void;
}): React.JSX.Element {
  const composition = panel.composition;
  const updateComposition = (patch: Partial<PanelRecord['composition']>): void => onChange({ composition: { ...composition, ...patch } });
  const updateDialogue = (index: number, patch: Partial<PanelRecord['dialogue'][number]>): void => onChange({ dialogue: panel.dialogue.map((line, lineIndex) => lineIndex === index ? { ...line, ...patch } : line) });
  const updateAssignment = (index: number, patch: Partial<PanelRecord['entities'][number]>): void => onChange({ entities: panel.entities.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) });
  return <section className="ori-panel-fields">
    <div className="ori-page-fields-grid">
      <label className="ori-field-wide"><span>状況</span><textarea aria-label="状況" value={panel.situation_text ?? ''} onChange={(event) => onChange({ situation_text: nullable(event.target.value) })} rows={3} /></label>
      <label><span>コマの役割</span><Select label="コマの役割" value={panel.panel_role} values={['establish', 'action', 'reaction', 'emphasis', 'transition', 'pause', 'impact']} onChange={(value) => onChange({ panel_role: value as PanelRecord['panel_role'] })} /></label>
      <label><span>コマの大きさ</span><Select label="コマの大きさ" value={panel.panel_size} values={['standard', 'large', 'wide', 'narrow', 'splash']} onChange={(value) => onChange({ panel_size: value as PanelRecord['panel_size'] })} /></label>
      <label><span>構図の指定方法</span><Select label="構図の指定方法" value={composition.source} values={['custom', 'ai_auto', 'gallery']} labels={['自分で指定', 'AI自動', 'ギャラリー']} onChange={(value) => updateComposition({ source: value as PanelRecord['composition']['source'] })} /></label>
      {composition.source === 'gallery' && <label><span>構図ギャラリー</span><Select label="構図ギャラリー" value={composition.gallery_item_id ?? ''} values={['', ...compositions.map((item) => item.id)]} labels={['選択してください', ...compositions.map((item) => item.name)]} onChange={(value) => updateComposition({ gallery_item_id: nullable(value) })} /></label>}
      <label className="ori-field-wide"><span>構図の説明</span><textarea aria-label="構図の説明" value={composition.composition_prompt ?? ''} onChange={(event) => updateComposition({ composition_prompt: nullable(event.target.value) })} rows={2} /></label>
      <label><span>ショット</span><Select label="ショット" value={composition.shot_type ?? ''} values={shots} onChange={(value) => updateComposition({ shot_type: nullable(value) })} /></label>
      <label><span>アングル</span><Select label="アングル" value={composition.angle ?? ''} values={angles} onChange={(value) => updateComposition({ angle: nullable(value) })} /></label>
      <label className="ori-field-wide"><span>追加演出</span><textarea aria-label="追加演出" value={composition.custom_note ?? ''} onChange={(event) => updateComposition({ custom_note: nullable(event.target.value) })} rows={2} /></label>
      <label><span>背景</span><textarea aria-label="背景" value={panel.background_note ?? ''} onChange={(event) => onChange({ background_note: nullable(event.target.value) })} rows={2} /></label>
      <label><span>効果音</span><input aria-label="効果音" value={panel.sfx_text ?? ''} onChange={(event) => onChange({ sfx_text: nullable(event.target.value) })} /></label>
      <label className="ori-field-wide"><span>コマのメモ</span><textarea aria-label="コマのメモ" value={panel.panel_notes ?? ''} onChange={(event) => onChange({ panel_notes: nullable(event.target.value) })} rows={2} /></label>
    </div>

    <section className="ori-panel-character-section" aria-label="キャラ割り当て">
      <h4>キャラ割り当て</h4>
      {panel.entities.length === 0 && <p className="ori-editor-help">このコマに登場するキャラを追加してください。</p>}
      {panel.entities.map((item, index) => <fieldset className="ori-assignment-card" key={item.entity_id + '-' + index}>
        <legend>キャラ{index + 1}</legend>
        <div className="ori-page-fields-grid">
          <label><span>キャラ</span><Select label="キャラ" value={item.entity_id} values={entities.map((entity) => entity.id)} labels={entities.map((entity) => entity.name)} onChange={(value) => updateAssignment(index, { entity_id: value, state_id: null })} /></label>
          <label><span>役割</span><Select label="役割" value={item.role} values={['primary', 'secondary', 'background']} onChange={(value) => updateAssignment(index, { role: value as typeof item.role })} /></label>
          <label><span>表情</span><Select label="表情" value={item.expression} values={expressions} onChange={(value) => updateAssignment(index, { expression: value as typeof item.expression, custom_expression: value === 'custom' ? item.custom_expression : null })} /></label>
          {item.expression === 'custom' && <label><span>表情の指定</span><input aria-label="表情の指定" value={item.custom_expression ?? ''} onChange={(event) => updateAssignment(index, { custom_expression: nullable(event.target.value) })} /></label>}
          <label><span>動作</span><Select label="動作" value={item.action} values={actions} onChange={(value) => updateAssignment(index, { action: value as typeof item.action, custom_action: value === 'custom' ? item.custom_action : null })} /></label>
          {item.action === 'custom' && <label className="ori-field-wide"><span>動作の指定</span><input aria-label="動作の指定" value={item.custom_action ?? ''} onChange={(event) => updateAssignment(index, { custom_action: nullable(event.target.value) })} /></label>}
          <label><span>位置</span><Select label="位置" value={item.position} values={positions} onChange={(value) => updateAssignment(index, { position: value as typeof item.position })} /></label>
          <label><span>向き</span><Select label="向き" value={item.facing_direction ?? ''} values={facings} onChange={(value) => updateAssignment(index, { facing_direction: nullable(value) as typeof item.facing_direction })} /></label>
          <label><span>状態</span><Select label="状態" value={item.state_id ?? ''} values={['', ...(states[item.entity_id] ?? []).map((state) => state.id)]} labels={['通常', ...(states[item.entity_id] ?? []).map((state) => state.name ?? '名称未設定')]} onChange={(value) => updateAssignment(index, { state_id: nullable(value) })} /></label>
          <label className="ori-field-wide"><span>演出メモ</span><input aria-label="演出メモ" value={item.effect_note ?? ''} onChange={(event) => updateAssignment(index, { effect_note: nullable(event.target.value) })} /></label>
        </div>
        <button type="button" disabled={disabled} onClick={() => onChange({ entities: panel.entities.filter((_, itemIndex) => itemIndex !== index) })}>このキャラの割り当てを解除</button>
      </fieldset>)}
      <label className="ori-add-character"><span>登場キャラを追加</span><select aria-label="登場キャラを追加" value="" disabled={disabled} onChange={(event) => {
        const id = event.target.value;
        if (id !== '' && !panel.entities.some((item) => item.entity_id === id)) onChange({ entities: [...panel.entities, {
          entity_id: id, role: 'primary', expression: 'calm', custom_expression: null, action: 'standing_firm',
          custom_action: null, position: 'center', facing_direction: null, effect_note: null, state_id: null,
        }] });
      }}><option value="">キャラを選択してください</option>{entities.map((entity) => <option key={entity.id} value={entity.id}>{entity.name}</option>)}</select></label>
    </section>

    <section className="ori-panel-dialogue-section" aria-label="セリフ">
      <h4>セリフ</h4>
      {panel.dialogue.length === 0 && <p className="ori-editor-help">このコマのセリフやナレーションを追加できます。</p>}
      {panel.dialogue.map((line, index) => <fieldset className="ori-dialogue-card" key={index}>
        <legend>セリフ{index + 1}</legend>
        <div className="ori-page-fields-grid">
          <label><span>話すキャラ</span><Select label="話すキャラ" value={line.entity_id ?? ''} values={['', ...entities.map((entity) => entity.id)]} labels={['語り手 / 効果音', ...entities.map((entity) => entity.name)]} onChange={(value) => updateDialogue(index, { entity_id: nullable(value) })} /></label>
          <label><span>セリフの種類</span><Select label="セリフの種類" value={line.type} values={dialogueTypes} onChange={(value) => updateDialogue(index, { type: value as typeof line.type })} /></label>
          <label><span>表示位置</span><Select label="表示位置" value={line.position} values={dialoguePositions} onChange={(value) => updateDialogue(index, { position: value as typeof line.position })} /></label>
          <label className="ori-field-wide"><span>セリフ本文</span><textarea aria-label="セリフ本文" value={line.text} onChange={(event) => updateDialogue(index, { text: event.target.value })} rows={2} /></label>
        </div>
        <button type="button" disabled={disabled} onClick={() => onChange({ dialogue: panel.dialogue.filter((_, itemIndex) => itemIndex !== index) })}>このセリフを削除</button>
      </fieldset>)}
      <button type="button" disabled={disabled || panel.dialogue.length >= 20} onClick={() => onChange({ dialogue: [...panel.dialogue, { entity_id: null, text: 'セリフ', type: 'narration', position: 'top' }] })}>セリフを追加</button>
    </section>
  </section>;
}

function FramePreview({ frames }: { frames: ReadonlyArray<{ vertices: ReadonlyArray<{ x: number; y: number }> }> }): React.JSX.Element {
  return <svg className="ori-layout-preview" viewBox="0 0 100 140" aria-hidden="true">
    {frames.map((frame, index) => {
      const centerX = frame.vertices.reduce((sum, vertex) => sum + vertex.x, 0) / (frame.vertices.length || 1) * 100;
      const centerY = frame.vertices.reduce((sum, vertex) => sum + vertex.y, 0) / (frame.vertices.length || 1) * 140;
      return <g key={index}>
        <polygon points={frame.vertices.map((vertex) => vertex.x * 100 + ',' + vertex.y * 140).join(' ')} />
        <text x={centerX} y={centerY} textAnchor="middle" dominantBaseline="central">{index + 1}</text>
      </g>;
    })}
  </svg>;
}

function Select({ label, value, values, labels, onChange }: {
  label: string; value: string; values: readonly string[]; labels?: readonly string[]; onChange: (value: string) => void;
}): React.JSX.Element {
  return <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
    {values.map((item, index) => <option key={item || 'empty'} value={item}>{(labels?.[index] ?? optionLabels[item] ?? item) || '未指定'}</option>)}
  </select>;
}

function panelPayload(panel: PanelRecord): Record<string, unknown> {
  return {
    order: panel.order, panel_role: panel.panel_role, panel_size: panel.panel_size, situation_text: panel.situation_text,
    composition: panel.composition, dialogue_in_panel: panel.dialogue_in_panel,
    dialogue: panel.dialogue.map((line) => ({ ...line, text: line.text.trim() })),
    sfx_text: panel.sfx_text, background_note: panel.background_note, panel_notes: panel.panel_notes,
  };
}
