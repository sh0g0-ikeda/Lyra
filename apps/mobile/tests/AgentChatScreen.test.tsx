import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentChatScreen } from '@/screens/AgentChatScreen';
import { encodeUint8ArrayToBase64 } from '@/lib/encodeUint8ArrayToBase64';

const mocks = vi.hoisted(() => ({ request: vi.fn(), queries: vi.fn(), pickImage: vi.fn(), prepareImage: vi.fn(), routeParams: undefined as { agentChatId?: string; agentRunId?: string } | undefined, setParams: vi.fn(), workspaceChapterId: null as string | null, workspaceWorkId: '' }));
const id = '11111111-1111-4111-8111-111111111111';
const candidateId = '22222222-2222-4222-8222-222222222222';
vi.mock('expo-crypto', () => ({ randomUUID: () => id }));
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: mocks.pickImage }));
vi.mock('@/lib/prepareEntityReferenceImage', () => ({ prepareEntityReferenceImage: mocks.prepareImage }));
vi.mock('@tanstack/react-query', () => ({ useQuery: mocks.queries }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ setParams: mocks.setParams }), useRoute: () => ({ params: mocks.routeParams }) }));
vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove: vi.fn() }) }, FlatList: ({ data, renderItem, ListFooterComponent }: { data: unknown[]; renderItem: (input: { item: unknown }) => React.ReactNode; ListFooterComponent: React.ReactNode }) => <>{data.map((item) => renderItem({ item }))}{ListFooterComponent}</>, Image: 'image', Pressable: 'button', StyleSheet: { create: <T,>(value: T): T => value }, Text: 'text', TextInput: 'input', View: 'view' }));
vi.mock('@/components/Screen', () => ({ Screen: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/components/PrimaryButton', () => ({ PrimaryButton: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) => <button disabled={disabled} onClick={onPress}>{label}</button> }));
vi.mock('@/components/WorkspaceContextPicker', () => ({ WorkspaceContextPicker: () => null, useWorkspaceContextSelection: () => ({ selectedWorkId: mocks.workspaceWorkId || id, selectedChapterId: mocks.workspaceChapterId, selectedEpisodeId: null }) }));
vi.mock('@/components/RecordPicker', () => ({ RecordPicker: () => null }));
vi.mock('@/components/ImagePreviewModal', () => ({ ImagePreviewModal: () => null }));
vi.mock('@/state/appState', () => ({ useAppState: () => ({ api: { agentRequest: mocks.request, getEntities: vi.fn(), getPages: vi.fn(), getPanels: vi.fn() }, selection: { organizationId: null, workId: mocks.workspaceWorkId || id, chapterId: mocks.workspaceChapterId, episodeId: null }, language: 'ja' }) }));

const at = '2026-12-09T00:00:00.000Z';
const chat = { id, work_id: id, scope: { type: 'work', id }, created_at: at, updated_at: at, max_self_regenerations: 2 };
const proposal = { id, run_id: id, version: 1, digest: 'a'.repeat(64), status: 'pending', summary: '赤髪に変更します', impact: '全ページ', outside_scope: true, amount_credits: 3, changes: [{ id, operation: 'update_entity', label: '髪色', target_type: 'entity', target_id: id, base_revision: '1', before_summary: '黒', after_summary: '赤', amount_credits: 3, depends_on: [], change_details: '{"変更前":{"entity_type":"character"},"変更内容":{"free_description":"赤い髪"}}' }], created_at: at, expires_at: at };
const artifact = { id: candidateId, chat_id: id, run_id: id, kind: 'candidate', status: 'candidate', purpose: 'result', mime_type: 'image/png', size_bytes: 10, image_url: 'https://signed.example/candidate.png', thumbnail_url: null, revision: 2, target_type: 'page', target_id: id, target_revision: 'page-v2', source_artifact_ids: [], regeneration_count: 1, review: { passed: true, issues: [] }, created_at: at, retained_until: null };
const run = { id, chat_id: id, request_message_id: id, status: 'waiting_user', wait_reason: 'additional_credit', state_version: 1, created_at: at, updated_at: at, proposal, steps: [], candidates: [artifact], error: null, can_undo: true };

describe('encodeUint8ArrayToBase64', () => {
  it.each([
    [[], ''],
    [[0], 'AA=='],
    [[0, 1], 'AAE='],
    [[0, 1, 2], 'AAEC'],
  ])('入力%jをpadding込みでbase64へ変換する', (input, expected) => {
    expect(encodeUint8ArrayToBase64(Uint8Array.from(input))).toBe(expected);
  });
  it('添付上限の5MBを分割してもバイトを欠落させない', () => {
    const bytes = Uint8Array.from({ length: 5 * 1024 * 1024 }, (_, index) => index % 256);
    expect(encodeUint8ArrayToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
  });
});

async function render(): Promise<ReactTestRenderer> { let renderer: ReactTestRenderer | null = null; await act(async () => { renderer = create(<AgentChatScreen />); }); return renderer as ReactTestRenderer; }
function button(renderer: ReactTestRenderer, label: string): { props: { onClick: () => void } } { const result = renderer.root.findAll((node) => node.type === 'button' && node.children.join('') === label)[0]; if (result === undefined) throw new Error(`missing button ${label}`); return result as unknown as { props: { onClick: () => void } }; }

describe('AgentChatScreen 操作受入', () => {
  beforeEach(() => {
    mocks.request.mockReset(); mocks.queries.mockReset(); mocks.pickImage.mockReset(); mocks.prepareImage.mockReset(); mocks.setParams.mockReset(); mocks.routeParams = undefined; mocks.workspaceWorkId = id; mocks.workspaceChapterId = null;
    mocks.queries.mockImplementation(({ queryKey }: { queryKey: unknown[] }) => {
      const key = String(queryKey[0]);
      if (key === 'agent-capabilities') return { data: { enabled: true, contract_version: 1, max_self_regenerations: 5, max_upload_bytes: 5 * 1024 * 1024 }, refetch: vi.fn() };
      if (key === 'agent-chat') return { data: { chat }, refetch: vi.fn() };
      if (key === 'agent-messages') return { data: { chat, messages: [], runs: [run], artifacts: [], next_cursor: null }, refetch: vi.fn() };
      return { data: { entities: [] }, refetch: vi.fn() };
    });
    mocks.request.mockResolvedValue({ run, artifact, message: { id, chat_id: id, sequence: 1, role: 'user', text: '', run_id: id, attachment_ids: [], created_at: at } });
  });

  it('追加費用の提案は明示承認または却下まで決定APIを送らない', async () => {
    const renderer = await render();
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/decision'))).toBe(false);
    await act(async () => { button(renderer, '承認').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/decision'))).toBe(true);
  });

  it('範囲外の変更を含む提案では承認前に固定の影響警告を表示し、範囲内だけなら表示しない', async () => {
    const renderer = await render();
    const warning = '選択中の範囲外にも変更が含まれます。影響先を確認して承認してください。';
    const texts = renderer.root.findAllByType('text').map((node) => node.children.join(''));
    expect(texts).toContain(warning);
    const nodes = renderer.root.findAll(() => true);
    const warningIndex = nodes.findIndex((node) => node.type === 'text' && node.children.join('') === warning);
    const approveIndex = nodes.findIndex((node) => node.type === 'button' && node.children.join('') === '承認');
    expect(warningIndex).toBeLessThan(approveIndex);

    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run, proposal: { ...proposal, outside_scope: false } }] }, refetch: vi.fn() }
      : prior(input));
    const withinScope = await render();
    expect(withinScope.root.findAllByType('text').map((node) => node.children.join(''))).not.toContain(warning);
  });

  it('HEIC選択時は変換済みJPEGの実bytesとMIMEを一致させて添付する', async () => {
    const dispose = vi.fn();
    mocks.pickImage.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///photo.heic', mimeType: 'image/heic' }] });
    mocks.prepareImage.mockResolvedValue({
      file: { readBytes: async () => Uint8Array.from([0xff, 0xd8, 0xff]) },
      mimeType: 'image/jpeg', sizeBytes: 3, dispose,
    });
    const renderer = await render();
    await act(async () => { button(renderer, '画像').props.onClick(); });
    expect(mocks.prepareImage).toHaveBeenCalledWith('file:///photo.heic');
    const upload = mocks.request.mock.calls.find(([path]) => String(path).includes('/attachments'));
    expect(upload?.[2]).toMatchObject({ body: { data_url: 'data:image/jpeg;base64,/9j/', purpose: 'composition' } });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('画像準備中に画面を離れた場合は古い会話へ添付せず変換cacheを破棄する', async () => {
    const dispose = vi.fn();
    let finishPreparation: ((value: unknown) => void) | undefined;
    mocks.pickImage.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///photo.heic', mimeType: 'image/heic' }] });
    mocks.prepareImage.mockImplementation(() => new Promise((resolve) => { finishPreparation = resolve; }));
    const renderer = await render();
    await act(async () => { button(renderer, '画像').props.onClick(); await Promise.resolve(); });
    await act(async () => { renderer.unmount(); });
    await act(async () => {
      finishPreparation?.({
        file: { readBytes: async () => Uint8Array.from([0xff, 0xd8, 0xff]) },
        mimeType: 'image/jpeg', sizeBytes: 3, dispose,
      });
      await Promise.resolve();
    });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/attachments'))).toBe(false);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('途中失敗した依頼で完了・失敗・未実行の対象と理由を区別して表示する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run,
        status: 'partially_completed', wait_reason: null, proposal: null, candidates: [],
        error: '後続の作業を停止しました。',
        steps: [
          { id: 'step-3', ordinal: 2, label: '2ページ目の生成', operation: 'generate_page', status: 'pending', job_id: null, error: null },
          { id: 'step-1', ordinal: 0, label: '主人公の髪色変更', operation: 'update_entity', status: 'completed', job_id: null, error: null },
          { id: 'step-2', ordinal: 1, label: '1ページ目の生成', operation: 'generate_page', status: 'failed', job_id: null, error: '対象が更新されています。内容を確認してください。' },
        ],
      }] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    const texts = renderer.root.findAllByType('text').map(node => node.children.join(''));
    expect(texts).toContain('主人公の髪色変更：完了');
    expect(texts).toContain('1ページ目の生成：失敗');
    expect(texts).toContain('2ページ目の生成：未実行');
    expect(texts).toContain('対象が更新されています。内容を確認してください。');
    expect(texts).toContain('後続の作業を停止しました。');
    expect(texts.indexOf('主人公の髪色変更：完了')).toBeLessThan(texts.indexOf('2ページ目の生成：未実行'));
    expect(button(renderer, '元に戻す')).toBeDefined();
  });

  it('却下も同じ提案の明示決定として送る', async () => {
    const renderer = await render();
    await act(async () => { button(renderer, '却下').props.onClick(); });
    const decision = mocks.request.mock.calls.find(([path]) => String(path).includes('/decision'));
    expect(decision?.[2]).toMatchObject({ body: { decision: 'reject', proposal_digest: proposal.digest } });
  });

  it('承認通信が失敗した場合は画面に表示し、二重送信せず同じ冪等キーで再試行する', async () => {
    let rejectRequest: ((reason?: unknown) => void) | undefined;
    mocks.request.mockImplementation((path: string) => String(path).includes('/decision')
      ? new Promise((_, reject) => { rejectRequest = reject; })
      : Promise.resolve({ run, artifact, message: { id, chat_id: id, sequence: 1, role: 'user', text: '', run_id: id, attachment_ids: [], created_at: at } }));
    const renderer = await render();
    await act(async () => { button(renderer, '承認').props.onClick(); button(renderer, '承認').props.onClick(); });
    expect(mocks.request.mock.calls.filter(([path]) => String(path).includes('/decision'))).toHaveLength(1);
    rejectRequest?.(new Error('network unavailable'));
    await act(async () => { await Promise.resolve(); });
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('通信に失敗しました'))).toBe(true);
    await act(async () => { button(renderer, '承認').props.onClick(); });
    const decisions = mocks.request.mock.calls.filter(([path]) => String(path).includes('/decision'));
    expect(decisions).toHaveLength(2);
    expect((decisions[0]?.[2] as { body: { idempotency_key: string } }).body.idempotency_key)
      .toBe((decisions[1]?.[2] as { body: { idempotency_key: string } }).body.idempotency_key);
  });

  it('候補採用と再生成設定は専用の承認待ちAPIへ送る', async () => {
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); button(renderer, '設定を提案').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/candidates/${candidateId}/adopt`))).toBe(true);
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/settings'))).toBe(true);
  });

  it('提案の全文詳細を展開し、waiting_userでも停止できる', async () => {
    const renderer = await render();
    const detail = renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityRole === 'button')[0];
    if (detail === undefined) throw new Error('missing detail toggle');
    await act(async () => { detail.props.onPress(); });
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('キャラクター種別'))).toBe(true);
    await act(async () => { button(renderer, '停止').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/runs/${id}/cancel`))).toBe(true);
  });

  it('画像未確認または画像URL未発行の候補は採用できない', async () => {
    const mutable = artifact as { review: { passed: boolean; issues: string[] } | null; image_url: string | null };
    const originalReview = mutable.review; const originalUrl = mutable.image_url;
    mutable.review = null; mutable.image_url = null;
    const renderer = await render();
    expect((button(renderer, 'この候補を採用') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    mutable.review = originalReview; mutable.image_url = originalUrl;
  });

  it('AIが挙げた課題を見たうえでユーザー自身が候補を採用できる', async () => {
    const original = artifact.review;
    artifact.review = {passed:false,issues:['髪色に青みが残っています']};
    try {
      const renderer = await render();
      expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('髪色に青み'))).toBe(true);
      expect(button(renderer,'課題を確認して採用').props).toMatchObject({disabled:false});
      await act(async () => { button(renderer,'課題を確認して採用').props.onClick(); });
      expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/candidates/${candidateId}/adopt`))).toBe(true);
    } finally { artifact.review = original; }
  });

  it('ユーザーが送った画像を該当メッセージの本文と一緒に表示する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: {queryKey:unknown[]}) => input.queryKey[0] === 'agent-messages'
      ? {data:{chat,messages:[{id,chat_id:id,sequence:1,role:'user',text:'この構図にして',attachment_ids:[candidateId],created_at:at,run_id:id}],
        runs:[],artifacts:[{...artifact,kind:'reference',status:'available'}],next_cursor:null},refetch:vi.fn()}
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findAllByType('image').some((node) => node.props.source?.uri === artifact.image_url)).toBe(true);
  });

  it('undo previewは競合を除外して安全な変更を個別に選択して確認する', async () => {
    mocks.request.mockImplementation((path: string) => path.includes('undo-preview') ? Promise.resolve({ undo_id: id, run_id: id, digest: 'a'.repeat(64), expires_at: at, changes: [{ change_id: id, label: '髪色', status: 'safe', reason: null }, { change_id: candidateId, label: '後続編集', status: 'conflict', reason: '更新済み' }] }) : Promise.resolve({ run }));
    const renderer = await render();
    await act(async () => { button(renderer, '元に戻す').props.onClick(); });
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('競合のため戻せません: 後続編集'))).toBe(true);
    const undoChoice = renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityRole === 'checkbox')[0];
    if (undoChoice === undefined) throw new Error('missing undo choice');
    await act(async () => { undoChoice.props.onPress(); });
    expect((button(renderer, '選択した変更を戻す') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    await act(async () => { undoChoice.props.onPress(); });
    await act(async () => { button(renderer, '選択した変更を戻す').props.onClick(); });
    const confirm = mocks.request.mock.calls.find(([path]) => String(path).includes(`/undos/${id}/confirm`));
    expect(confirm?.[2]).toMatchObject({ body: { selected_change_ids: [id] } });
  });

  it('capabilityがないサーバーでは既存編集を妨げずチャット操作だけを無効化する', async () => {
    mocks.queries.mockImplementation(({ queryKey }: { queryKey: unknown[] }) => String(queryKey[0]) === 'agent-capabilities' ? { data: null, refetch: vi.fn() } : { data: undefined, refetch: vi.fn() });
    const renderer = await render();
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('既存の機能はそのまま使えます'))).toBe(true);
    expect(button(renderer, '送信').props).toMatchObject({ disabled: true });
  });

  it('保存済み自己再生成回数を再表示する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat: { ...chat, max_self_regenerations: 0 }, messages: [], runs: [], artifacts: [], next_cursor: null }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findAllByType('text').map((node) => node.children.join(''))).toContain('画像の自己再生成: 0 回（初回を含め最大 1 回）');
  });

  it('pushで開いた会話は後から作品を切り替えた時だけrouteを解除する', async () => {
    mocks.routeParams = { agentChatId: candidateId, agentRunId: id };
    const renderer = await render();
    expect(mocks.setParams).not.toHaveBeenCalled();
    mocks.workspaceWorkId = candidateId;
    await act(async () => { renderer.update(<AgentChatScreen />); });
    expect(mocks.setParams).toHaveBeenCalledWith({ agentChatId: undefined, agentRunId: undefined });
  });

  it('pushで開いた会話は同一作品内の章変更でも送信を即時無効化する', async () => {
    mocks.routeParams = { agentChatId: candidateId, agentRunId: id };
    const renderer = await render();
    mocks.workspaceChapterId = candidateId;
    await act(async () => { renderer.update(<AgentChatScreen />); });
    expect(renderer.root.findByType('input').props.editable).toBe(false);
    expect(mocks.setParams).toHaveBeenCalledWith({ agentChatId: undefined, agentRunId: undefined });
  });

  it('drain中は既存会話の操作を残し新規入力だけ無効化する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-capabilities'
      ? { data: { enabled: false, drain_enabled: true, contract_version: 1, max_self_regenerations: 5, max_upload_bytes: 5 * 1024 * 1024 }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findByType('input').props.editable).toBe(false);
    expect((button(renderer, '停止') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(false);
  });
});
