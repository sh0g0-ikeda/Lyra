import { useEffect, useMemo, useState } from 'react';

import type { EntityStateEditorRecord, LyraApiClient } from '../lib/api';
import type { CompositionRecord, EntityRecord, PageRecord, PanelFrameRecord, PanelRecord } from '../types/api';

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
  const [selectedPanelId, setSelectedPanelId] = useState<string>('');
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
      setLoading(true); setError(null);
      try {
      const [nextPanels, nextFrames, nextStates, nextCompositions] = await Promise.all([
      props.api.getPanels(props.page.id, props.organizationId),
      props.api.getFrames(props.page.id, props.organizationId),
      Promise.all(props.entities.map(async (entity) => [entity.id, (await props.api.getEntityStates(entity.id, props.organizationId)).entity_states] as const)),
      props.api.getCompositions(),
    ]);
      if (!live) return;
      const sorted = [...nextPanels.panels].sort((a, b) => a.order - b.order);
      setPanels(sorted);
      setFrames([...nextFrames.frames].sort((a, b) => a.reading_order - b.reading_order));
      setSelectedPanelId((current) => sorted.some((panel) => panel.id === current) ? current : (sorted[0]?.id ?? ''));
      setDialogueMode(props.page.dialogue_mode);
      setDialogueToggle(props.page.page_dialogue_toggle);
      setStates(Object.fromEntries(nextStates)); setCompositions(nextCompositions.compositions);
    } catch (cause: unknown) {
      if (live) setError(cause instanceof Error ? cause.message : 'ページ編集データを取得できませんでした。');
    } finally { if (live) setLoading(false); }
    };
    void load();
    return () => { live = false; };
  }, [props.api, props.entities, props.organizationId, props.page.id, props.page.dialogue_mode, props.page.page_dialogue_toggle]);

  const selected = useMemo(() => panels.find((panel) => panel.id === selectedPanelId) ?? null, [panels, selectedPanelId]);
  const updatePanel = (id: string, patch: Partial<PanelRecord>): void => setPanels((current) => current.map((panel) => panel.id === id ? { ...panel, ...patch } : panel));
  const updateSelected = (patch: Partial<PanelRecord>): void => { if (selected !== null) updatePanel(selected.id, patch); };

  const changeStructure = async (operation: {type:'append'} | {type:'delete';panel_id:string} | {type:'reorder';panel_ids:string[]}): Promise<void> => {
    if(disabled || !window.confirm('コマ構成を変更します。未保存のコマ編集は破棄されます。続けますか？')) return;
    setSaving(true);setError(null);
    try {
      if(props.page.status==='confirmed') await props.api.reopenPage(props.page.id,props.organizationId);
      const ordered=[...panels].sort((a,b)=>a.order-b.order);
      const result=await props.api.updatePanelStructure(props.page.id,{expected_panel_ids:ordered.map(p=>p.id),operation},props.organizationId);
      const fresh=await props.api.getPanels(props.page.id,props.organizationId);
      setPanels(fresh.panels);setFrames(result.frames);setSelectedPanelId(result.created_panel_id ?? fresh.panels[0]?.id ?? '');
      await props.onChanged();
    } catch(cause) {setError(cause instanceof Error?cause.message:'コマ構成を変更できませんでした。');}
    finally {setSaving(false);}
  };

  const saveAndRegenerate = async (): Promise<void> => {
    if (disabled) return;
    setSaving(true); setError(null);
    try {
      if (props.page.status === 'confirmed') await props.api.reopenPage(props.page.id, props.organizationId);
      await props.api.updatePage(props.page.id, {
        dialogue_mode: dialogueMode,
        page_dialogue_toggle: dialogueToggle,
      }, props.organizationId);
      const ordered = [...panels].sort((a, b) => a.order - b.order);
      await props.api.reorderPanels(props.page.id, ordered.map((panel) => panel.id), props.organizationId);
      for (const panel of ordered) {
        await props.api.updatePanel(panel.id, panelPayload(panel), props.organizationId);
        await props.api.replacePanelAssignments(panel.id, { entities: panel.entities }, props.organizationId);
      }
      await props.api.replaceFrames(props.page.id, {
        frames: [...frames].sort((a, b) => a.reading_order - b.reading_order).map((frame, index) => ({
          id: frame.id, panel_id: frame.panel_id, vertices: frame.vertices,
          border_style: frame.border_style, border_width: frame.border_width,
          border_color: frame.border_color, z_index: frame.z_index, reading_order: index + 1,
        })),
      }, props.organizationId);
      await props.onRegenerate();
      await props.onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存に失敗しました。画像生成は開始していません。');
    } finally { setSaving(false); }
  };

  return <section className="orihime-page-editor" aria-busy={disabled}>
    <header><h2>ページ {props.page.page_number}</h2><p>コマの内容を保存してからカラーで再生成します。</p></header>
    {error !== null ? <p role="alert">{error}</p> : null}
    <fieldset disabled={disabled}>
      <label>台詞の扱い <select value={dialogueMode} onChange={(event) => setDialogueMode(event.target.value as PageRecord['dialogue_mode'])}>
        <option value="image_baked">画像に含める</option><option value="balloon_only">吹き出しのみ</option><option value="mixed">混在</option>
      </select></label>
      <label><input type="checkbox" checked={dialogueToggle} onChange={(event) => setDialogueToggle(event.target.checked)} /> ページの台詞を有効にする</label>
      <div><strong>コマ</strong>{panels.map((panel) => <button key={panel.id} type="button" onClick={() => setSelectedPanelId(panel.id)} aria-pressed={selectedPanelId === panel.id}>{panel.order}</button>)}</div>
      <details><summary>コマ数・順序を変える</summary><div className="toolbar">
        <button type="button" disabled={disabled || panels.length>=8} onClick={()=>void changeStructure({type:'append'})}>コマを追加</button>
        <button type="button" disabled={disabled || panels.length<=1 || selected===null} onClick={()=>selected && void changeStructure({type:'delete',panel_id:selected.id})}>選択したコマを削除</button>
        {selected && [-1,1].map(offset=><button key={offset} type="button" disabled={disabled || panels.indexOf(selected)+offset<0 || panels.indexOf(selected)+offset>=panels.length} onClick={()=>{const ids=panels.map(p=>p.id);const index=ids.indexOf(selected.id);[ids[index],ids[index+offset]]=[ids[index+offset],ids[index]];void changeStructure({type:'reorder',panel_ids:ids});}}>{offset<0?'前のコマへ移動':'後のコマへ移動'}</button>)}
      </div></details>
      {selected !== null ? <PanelForm panel={selected} entities={props.entities} states={states} compositions={compositions} disabled={disabled} onChange={updateSelected} /> : <p>コマがありません。</p>}
      <details><summary>コマ枠の配置を調整する</summary><FrameEditor frames={frames} panels={panels} disabled={disabled} onChange={setFrames} /></details>
    </fieldset>
    <button type="button" disabled={disabled || panels.length === 0 || frames.length === 0} onClick={() => void saveAndRegenerate()}>保存してカラーで再生成</button>
  </section>;
}

function PanelForm({ panel, entities, states, compositions, disabled, onChange }: { panel: PanelRecord; entities: EntityRecord[]; states: Record<string, EntityStateEditorRecord[]>; compositions: CompositionRecord[]; disabled: boolean; onChange: (patch: Partial<PanelRecord>) => void }): React.JSX.Element {
  const composition = panel.composition;
  const updateComposition = (patch: Partial<PanelRecord['composition']>): void => onChange({ composition: { ...composition, ...patch } });
  const updateDialogue = (index: number, patch: Partial<PanelRecord['dialogue'][number]>): void => onChange({ dialogue: panel.dialogue.map((line, lineIndex) => lineIndex === index ? { ...line, ...patch } : line) });
  const updateAssignment = (index: number, patch: Partial<PanelRecord['entities'][number]>): void => onChange({ entities: panel.entities.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) });
  return <div className="orihime-panel-form">
    <label>状況<textarea value={panel.situation_text ?? ''} onChange={(event) => onChange({ situation_text: nullable(event.target.value) })} /></label>
    <label>構図の出所<select value={composition.source} onChange={(event) => updateComposition({ source: event.target.value as PanelRecord['composition']['source'] })}><option value="custom">指定</option><option value="ai_auto">AI自動</option><option value="gallery">ギャラリー</option></select></label>{composition.source === 'gallery' ? <label>ギャラリー<Select value={composition.gallery_item_id ?? ''} values={['', ...compositions.map((item) => item.id)]} labels={['選択してください', ...compositions.map((item) => item.name)]} onChange={(value) => updateComposition({ gallery_item_id: nullable(value) })} /></label> : null}
    <label>コマの役割<Select value={panel.panel_role} values={['establish', 'action', 'reaction', 'emphasis', 'transition', 'pause', 'impact']} onChange={(value) => onChange({ panel_role: value as PanelRecord['panel_role'] })} /></label><label>コマの大きさ<Select value={panel.panel_size} values={['standard', 'large', 'wide', 'narrow', 'splash']} onChange={(value) => onChange({ panel_size: value as PanelRecord['panel_size'] })} /></label><label><input type="checkbox" checked={panel.dialogue_in_panel} onChange={(event) => onChange({ dialogue_in_panel: event.target.checked })} /> コマ内に台詞を含める</label>
    <label>構図プロンプト<textarea value={composition.composition_prompt ?? ''} onChange={(event) => updateComposition({ composition_prompt: nullable(event.target.value) })} /></label>
    <label>ショット<Select value={composition.shot_type ?? ''} values={shots} onChange={(value) => updateComposition({ shot_type: nullable(value) })} /></label>
    <label>アングル<Select value={composition.angle ?? ''} values={angles} onChange={(value) => updateComposition({ angle: nullable(value) })} /></label>
    <label>追加演出<textarea value={composition.custom_note ?? ''} onChange={(event) => updateComposition({ custom_note: nullable(event.target.value) })} /></label>
    <label>背景<textarea value={panel.background_note ?? ''} onChange={(event) => onChange({ background_note: nullable(event.target.value) })} /></label>
    <label>効果音<input value={panel.sfx_text ?? ''} onChange={(event) => onChange({ sfx_text: nullable(event.target.value) })} /></label>
    <label>メモ<textarea value={panel.panel_notes ?? ''} onChange={(event) => onChange({ panel_notes: nullable(event.target.value) })} /></label>
    <h3>台詞</h3>{panel.dialogue.map((line, index) => <div key={index}><Select value={line.entity_id ?? ''} values={['', ...entities.map((entity) => entity.id)]} labels={['語り手 / 効果音', ...entities.map((entity) => entity.name)]} onChange={(value) => updateDialogue(index, { entity_id: nullable(value) })} /><Select value={line.type} values={dialogueTypes} onChange={(value) => updateDialogue(index, { type: value as typeof line.type })} /><Select value={line.position} values={dialoguePositions} onChange={(value) => updateDialogue(index, { position: value as typeof line.position })} /><input value={line.text} onChange={(event) => updateDialogue(index, { text: event.target.value })} /><button type="button" disabled={disabled} onClick={() => onChange({ dialogue: panel.dialogue.filter((_, itemIndex) => itemIndex !== index) })}>削除</button></div>)}<button type="button" disabled={disabled || panel.dialogue.length >= 20} onClick={() => onChange({ dialogue: [...panel.dialogue, { entity_id: null, text: '台詞', type: 'narration', position: 'top' }] })}>台詞を追加</button>
    <h3>キャラクター割当</h3>{panel.entities.map((item, index) => <div key={`${item.entity_id}-${index}`}><Select value={item.entity_id} values={entities.map((entity) => entity.id)} labels={entities.map((entity) => entity.name)} onChange={(value) => updateAssignment(index, { entity_id: value, state_id: null })} /><Select value={item.role} values={['primary', 'secondary', 'background']} onChange={(value) => updateAssignment(index, { role: value as typeof item.role })} /><Select value={item.expression} values={expressions} onChange={(value) => updateAssignment(index, { expression: value as typeof item.expression, custom_expression: value === 'custom' ? item.custom_expression : null })} />{item.expression === 'custom' ? <input placeholder="表情の指定" value={item.custom_expression ?? ''} onChange={(event) => updateAssignment(index, { custom_expression: nullable(event.target.value) })} /> : null}<Select value={item.action} values={actions} onChange={(value) => updateAssignment(index, { action: value as typeof item.action, custom_action: value === 'custom' ? item.custom_action : null })} />{item.action === 'custom' ? <input placeholder="動作の指定" value={item.custom_action ?? ''} onChange={(event) => updateAssignment(index, { custom_action: nullable(event.target.value) })} /> : null}<Select value={item.position} values={positions} onChange={(value) => updateAssignment(index, { position: value as typeof item.position })} /><Select value={item.facing_direction ?? ''} values={facings} onChange={(value) => updateAssignment(index, { facing_direction: nullable(value) as typeof item.facing_direction })} /><Select value={item.state_id ?? ''} values={['', ...(states[item.entity_id] ?? []).map((state) => state.id)]} labels={['通常', ...(states[item.entity_id] ?? []).map((state) => state.name ?? '名称未設定')]} onChange={(value) => updateAssignment(index, { state_id: nullable(value) })} /><input placeholder="演出メモ" value={item.effect_note ?? ''} onChange={(event) => updateAssignment(index, { effect_note: nullable(event.target.value) })} /><button type="button" disabled={disabled} onClick={() => onChange({ entities: panel.entities.filter((_, itemIndex) => itemIndex !== index) })}>解除</button></div>)}<select defaultValue="" disabled={disabled} onChange={(event) => { const id = event.target.value; if (id !== '' && !panel.entities.some((item) => item.entity_id === id)) onChange({ entities: [...panel.entities, { entity_id: id, role: 'primary', expression: 'calm', custom_expression: null, action: 'standing_firm', custom_action: null, position: 'center', facing_direction: null, effect_note: null, state_id: null }] }); event.currentTarget.value = ''; }}><option value="">キャラクターを追加</option>{entities.map((entity) => <option key={entity.id} value={entity.id}>{entity.name}</option>)}</select>
  </div>;
}

function FrameEditor({ frames, panels, disabled, onChange }: { frames: PanelFrameRecord[]; panels: PanelRecord[]; disabled: boolean; onChange: (frames: PanelFrameRecord[]) => void }): React.JSX.Element {
  const update = (id: string, patch: Partial<PanelFrameRecord>): void => onChange(frames.map((frame) => frame.id === id ? { ...frame, ...patch } : frame));
  const move = (index: number, offset: -1 | 1): void => { const next = [...frames]; const target = index + offset; if (target < 0 || target >= next.length) return; [next[index], next[target]] = [next[target]!, next[index]!]; onChange(next.map((frame, order) => ({ ...frame, reading_order: order + 1 }))); };
  return <div><h3>コマ枠</h3><svg viewBox="0 0 100 100" width="260" height="260" aria-label="コマ枠プレビュー">{frames.map((frame) => <polygon key={frame.id} points={frame.vertices.map((vertex) => `${vertex.x * 100},${vertex.y * 100}`).join(' ')} fill="none" stroke={frame.border_color} strokeWidth={Math.max(1, frame.border_width / 2)} />)}</svg>{frames.map((frame, index) => <fieldset key={frame.id}><legend>枠 {index + 1}</legend><select value={frame.panel_id ?? ''} disabled={disabled} onChange={(event) => update(frame.id, { panel_id: nullable(event.target.value) })}><option value="">未割当</option>{panels.map((panel) => <option key={panel.id} value={panel.id}>コマ {panel.order}</option>)}</select>{frame.vertices.map((vertex, vertexIndex) => <span key={vertexIndex}><input aria-label={`枠${index + 1}頂点${vertexIndex + 1} X`} type="number" min="0" max="100" step="1" value={vertex.x * 100} disabled={disabled} onChange={(event) => update(frame.id, { vertices: frame.vertices.map((item, itemIndex) => itemIndex === vertexIndex ? { ...item, x: clamp(event.target.value) } : item) })} /><input aria-label={`枠${index + 1}頂点${vertexIndex + 1} Y`} type="number" min="0" max="100" step="1" value={vertex.y * 100} disabled={disabled} onChange={(event) => update(frame.id, { vertices: frame.vertices.map((item, itemIndex) => itemIndex === vertexIndex ? { ...item, y: clamp(event.target.value) } : item) })} /></span>)}<button type="button" disabled={disabled || index === 0} onClick={() => move(index, -1)}>前へ</button><button type="button" disabled={disabled || index === frames.length - 1} onClick={() => move(index, 1)}>後へ</button></fieldset>)}</div>;
}

function Select({ value, values, labels, onChange }: { value: string; values: readonly string[]; labels?: readonly string[]; onChange: (value: string) => void }): React.JSX.Element { return <select value={value} onChange={(event) => onChange(event.target.value)}>{values.map((item, index) => <option key={item || 'empty'} value={item}>{(labels?.[index] ?? optionLabels[item] ?? item) || '未指定'}</option>)}</select>; }
function clamp(value: string): number { return Math.min(1, Math.max(0, Number.isFinite(Number(value)) ? Number(value) / 100 : 0)); }
function panelPayload(panel: PanelRecord): Record<string, unknown> { return { order: panel.order, panel_role: panel.panel_role, panel_size: panel.panel_size, situation_text: panel.situation_text, composition: panel.composition, dialogue_in_panel: panel.dialogue_in_panel, dialogue: panel.dialogue.map((line) => ({ ...line, text: line.text.trim() })), sfx_text: panel.sfx_text, background_note: panel.background_note, panel_notes: panel.panel_notes }; }
