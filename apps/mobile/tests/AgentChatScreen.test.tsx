import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentChatScreen } from '@/screens/AgentChatScreen';
import { ImagePreviewModal } from '@/components/ImagePreviewModal';
import { orihimeAvatar } from '@/components/agent/OrihimeAvatar';
import { ApiError } from '@/lib/api';
import { encodeUint8ArrayToBase64 } from '@/lib/encodeUint8ArrayToBase64';

const mocks = vi.hoisted(() => ({ request: vi.fn(), queries: vi.fn(), balanceRefetch: vi.fn(), pickImage: vi.fn(), prepareImage: vi.fn(), routeParams: undefined as { agentChatId?: string; agentRunId?: string } | undefined, setParams: vi.fn(), navigate: vi.fn(), updateSelection: vi.fn(), workspaceChapterId: null as string | null, workspaceEpisodeId: '', workspaceWorkId: '' }));
const id = '11111111-1111-4111-8111-111111111111';
const candidateId = '22222222-2222-4222-8222-222222222222';
const choiceId = '33333333-3333-4333-8333-333333333333';
const secondChoiceId = '44444444-4444-4444-8444-444444444444';
vi.mock('expo-crypto', () => ({ randomUUID: () => id }));
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: mocks.pickImage }));
vi.mock('@/lib/prepareEntityReferenceImage', () => ({ prepareEntityReferenceImage: mocks.prepareImage }));
vi.mock('@/lib/download', () => ({ downloadAuthenticatedFile: vi.fn() }));
const cacheMocks = vi.hoisted(() => ({ invalidate: vi.fn(async (input: unknown) => { void input; }), remove: vi.fn(), set: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQuery: mocks.queries, useQueryClient: () => ({ invalidateQueries: cacheMocks.invalidate, removeQueries: cacheMocks.remove, setQueryData: cacheMocks.set }) }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ setParams: mocks.setParams, navigate: mocks.navigate }), useRoute: () => ({ params: mocks.routeParams }) }));
vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove: vi.fn() }) }, FlatList: ({ data, renderItem, ListFooterComponent, ListEmptyComponent }: { data: unknown[]; renderItem: (input: { item: unknown }) => React.ReactNode; ListFooterComponent?: React.ReactNode; ListEmptyComponent?: React.ReactNode }) => <>{data.map((item) => renderItem({ item }))}{data.length === 0 ? ListEmptyComponent : null}{ListFooterComponent}</>, Image: 'image', Modal: ({ children, visible }: { children: React.ReactNode; visible: boolean }) => visible ? <>{children}</> : null, Pressable: ({ children, onPress, ...props }: { children: React.ReactNode; onPress?: () => void }) => <button {...props} onClick={onPress}>{children}</button>, ScrollView: 'scroll-view', StyleSheet: { create: <T,>(value: T): T => value }, Switch: ({ accessibilityLabel, disabled, onValueChange, value }: { accessibilityLabel: string; disabled?: boolean; onValueChange: (value: boolean) => void; value: boolean }) => <button {...{ accessibilityLabel }} disabled={disabled} onClick={() => onValueChange(!value)}>{value ? 'オン' : 'オフ'}</button>, Text: 'text', TextInput: 'input', View: 'view' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('@/components/agent/AgentTypingIndicator', () => ({ AgentTypingIndicator: () => <text>● ● ●</text> }));
vi.mock('@/components/agent/OrihimeAvatar', () => ({ orihimeAvatar: 1 }));
vi.mock('@/components/Screen', () => ({ Screen: ({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) => <>{children}{footer}</> }));
vi.mock('@/components/PrimaryButton', () => ({ PrimaryButton: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) => <button disabled={disabled} onClick={onPress}>{label}</button> }));
vi.mock('@/components/WorkspaceContextPicker', () => ({ useWorkspaceContextSelection: () => ({ selectedWorkId: mocks.workspaceWorkId || id, selectedChapterId: mocks.workspaceChapterId, selectedEpisodeId: mocks.workspaceEpisodeId || id }) }));
vi.mock('@/components/RecordPicker', () => ({ RecordPicker: () => null }));
vi.mock('@/components/ImagePreviewModal', () => ({ ImagePreviewModal: () => null }));
vi.mock('@/state/appState', () => ({ useAppState: () => ({ api: { agentRequest: mocks.request }, updateSelection: mocks.updateSelection, selection: { organizationId: null, workId: mocks.workspaceWorkId || id, chapterId: mocks.workspaceChapterId, episodeId: mocks.workspaceEpisodeId || id }, language: 'ja', sessionKey: 'session' }) }));

const at = '2026-12-09T00:00:00.000Z';
const chat = { id, work_id: id, scope: { type: 'episode', id }, created_at: at, updated_at: at, max_self_regenerations: 2 };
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
function button(renderer: ReactTestRenderer, label: string): { props: { onClick: () => void } } { const result = renderer.root.findAll((node) => node.type === 'button' && (node.children.join('') === label || node.props.accessibilityLabel === label))[0]; if (result === undefined) throw new Error(`missing button ${label}`); return result as unknown as { props: { onClick: () => void } }; }

function idleConversation(): void {
  const prior = mocks.queries.getMockImplementation()!;
  mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
    ? { data: { chat, messages: [], artifacts: [], runs: [], next_cursor: null, choice_cards: [] }, refetch: vi.fn() }
    : prior(input));
}

describe('AgentChatScreen 操作受入', () => {
  beforeEach(() => {
    cacheMocks.invalidate.mockClear(); cacheMocks.remove.mockClear(); cacheMocks.set.mockClear();
    mocks.request.mockReset(); mocks.queries.mockReset(); mocks.balanceRefetch.mockReset(); mocks.pickImage.mockReset(); mocks.prepareImage.mockReset(); mocks.setParams.mockReset(); mocks.navigate.mockReset(); mocks.updateSelection.mockReset(); mocks.updateSelection.mockResolvedValue(true); mocks.routeParams = undefined; mocks.workspaceWorkId = id; mocks.workspaceChapterId = null; mocks.workspaceEpisodeId = id;
    mocks.queries.mockImplementation(({ queryKey }: { queryKey: unknown[] }) => {
      const key = String(queryKey[0]);
      if (key === 'agent-capabilities') return { data: { enabled: true, contract_version: 1, max_self_regenerations: 5, max_upload_bytes: 5 * 1024 * 1024 }, refetch: vi.fn() };
      if (key === 'agent-chat') return { data: { chat }, refetch: vi.fn() };
      if (key === 'agent-messages') return { data: { chat, messages: [], runs: [run], artifacts: [], next_cursor: null, choice_cards: [] }, refetch: vi.fn() };
      if (key === 'orihime-balance') return { data: { balance_percent: 50, carry_percent: 0, auto_charge_enabled: true, available_lyra_credits: 12, credits_per_full_charge: 10, percent_per_credit: 10, can_manage_settings: true, can_charge: true }, refetch: mocks.balanceRefetch };
      return { data: { entities: [] }, refetch: vi.fn() };
    });
    mocks.request.mockResolvedValue({ run, artifact, message: { id, chat_id: id, sequence: 1, role: 'user', text: '', run_id: id, attachment_ids: [], created_at: at } });
  });

  it('保存済みstepが増えた時に同じ利用者と請求scopeの編集cacheを更新し重複pollでは繰り返さない', async () => {
    let current = { ...run, steps: [] as { id: string; status: string }[] };
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [current] }, refetch: vi.fn() } : prior(input));
    const renderer = await render();
    expect(cacheMocks.invalidate).not.toHaveBeenCalled();
    current = { ...current, steps: [{ id, status: 'completed' }] };
    await act(async () => { renderer.update(<AgentChatScreen />); });
    expect(cacheMocks.invalidate).toHaveBeenCalledOnce();
    const input = cacheMocks.invalidate.mock.calls[0]?.[0] as { predicate: (query: { queryKey: unknown[] }) => boolean };
    expect(input.predicate({ queryKey: ['pages', 'session', id, 'personal'] })).toBe(true);
    expect(input.predicate({ queryKey: ['entity-reference-set', 'session', id, 'personal'] })).toBe(true);
    expect(input.predicate({ queryKey: ['pages', 'other-session', id, 'personal'] })).toBe(false);
    expect(input.predicate({ queryKey: ['pages', 'session', id, 'other-org'] })).toBe(false);
    expect(input.predicate({ queryKey: ['organization-members', 'session', 'personal'] })).toBe(false);
    await act(async () => { renderer.update(<AgentChatScreen />); });
    expect(cacheMocks.invalidate).toHaveBeenCalledOnce();
  });

  it('初期表示は現在地・会話・添付付き入力だけを中心にし、対象や再生成を事前選択させない', async () => {
    const renderer = await render();
    const texts = renderer.root.findAllByType('text').map((node) => node.children.join(''));
    expect(texts).toContain('現在の作業場所');
    expect(texts).not.toContain('会話の対象（任意）: 「このキャラ」「このコマ」を正しく指定できます。');
    expect(texts).not.toContain('画像の自己再生成: 2 回（初回を含め最大 3 回）');
    expect(texts).not.toContain('添付画像の用途');
    expect(button(renderer, '画像を添付')).toBeDefined();
    expect(button(renderer, 'OrihimeAIの設定を開く')).toBeDefined();
    expect(texts).not.toContain('50%');
  });

  // Design: a reviewed image and its one matching regeneration approval are one
  // decision. When regeneration leaves older candidates, only the unique newest
  // candidate for the target can carry that approval; other targets stay separate.
  it('最新の再生成候補の直後に承認と採用を並べ、停止せず通常送信できる', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const regenerationProposal = {
      ...proposal,
      changes: [{
        ...proposal.changes[0],
        operation: 'generate_page',
        target_type: 'page',
        target_id: id,
      }],
    };
    const regenerationRun = {
      ...run,
      proposal: regenerationProposal,
      wait_reason: 'approval' as const,
    };
    const priorCandidate = { ...artifact, id: choiceId, regeneration_count: 0 };
    const unrelatedCandidate = { ...artifact, id: secondChoiceId, target_id: candidateId };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [priorCandidate, artifact, unrelatedCandidate], next_cursor: null, runs: [regenerationRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(button(renderer, 'このまま採用')).toBeDefined();
    expect(renderer.root.findAll((node) => node.type === 'button' && node.children.join('') === 'この候補を採用')).toHaveLength(2);
    expect(button(renderer, '再生成を承認')).toBeDefined();
    expect(button(renderer, '却下')).toBeDefined();
    expect(renderer.root.findAllByType('button').some((node) => node.children.join('') === '承認')).toBe(false);
    expect(renderer.root.findByType('input').props.editable).toBe(true);
    await act(async () => { renderer.root.findByType('input').props.onChangeText('別のことを相談したい'); });
    await act(async () => { button(renderer, '送信').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/chats/${id}/messages`))).toBe(true);
  });

  it('初回生成の承認待ちは候補がないため送信を止め、停止操作を残す', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const initialGenerationProposal = {
      ...proposal,
      changes: [{ ...proposal.changes[0], operation: 'generate_page', target_type: 'page', target_id: id }],
    };
    const initialGenerationRun = {
      ...run,
      candidates: [],
      proposal: initialGenerationProposal,
      wait_reason: 'approval' as const,
    };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [initialGenerationRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findByType('input').props.editable).toBe(false);
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '停止')).toHaveLength(1);
  });

  it('未レビューの再生成候補は送信を止め、停止操作を残す', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const unreviewedCandidate = { ...artifact, review: null };
    const regenerationProposal = {
      ...proposal,
      changes: [{ ...proposal.changes[0], operation: 'generate_page', target_type: 'page', target_id: id }],
    };
    const regenerationRun = {
      ...run,
      candidates: [unreviewedCandidate],
      proposal: regenerationProposal,
      wait_reason: 'approval' as const,
    };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [unreviewedCandidate], next_cursor: null, runs: [regenerationRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findByType('input').props.editable).toBe(false);
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '停止')).toHaveLength(1);
  });

  it('残高APIが未導入なら仮の50%を表示しない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'orihime-balance'
      ? { data: null, refetch: mocks.balanceRefetch }
      : prior(input));
    const renderer = await render();
    const texts = renderer.root.findAllByType('text').map((node) => node.children.join(''));
    expect(texts).not.toContain('50%');
    expect(texts).not.toContain('残高 --');
  });

  it('削除後404でも所有者の削除受付が確認できた場合に完了案内から作品一覧へ戻れる', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => {
      if (input.queryKey[0] === 'agent-messages') return { ...prior(input), error: new ApiError('Not found', 404, 'NOT_FOUND') };
      if (input.queryKey[0] === 'agent-work-deletions') return { data: { deletions: [{ deletion_id: candidateId, work_id: id, status: 'pending', blocker_code: null }] } };
      return prior(input);
    });
    const renderer = await render();
    expect(renderer.root.findAllByType('text').map((node) => node.children.join(''))).toContain('作品の永久削除を受け付けました。削除の進行状況は作品一覧で確認できます。');
    expect(renderer.root.findAllByType('input')).toHaveLength(0);
    await act(async () => { button(renderer, '作品一覧へ戻る').props.onClick(); });
    expect(mocks.updateSelection).toHaveBeenCalledWith({ workId: null, chapterId: null, episodeId: null, pageId: null, entityId: null }, { skipDirtyCheck: true });
    expect(mocks.navigate).toHaveBeenCalledWith('Story');
  });

  it('404だけでは削除成功と扱わず別作品の削除受付で選択を変更しない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => {
      if (input.queryKey[0] === 'agent-messages') return { ...prior(input), error: new ApiError('Not found', 404, 'NOT_FOUND') };
      if (input.queryKey[0] === 'agent-work-deletions') return { data: { deletions: [{ deletion_id: candidateId, work_id: secondChoiceId, status: 'completed', blocker_code: null }] } };
      return prior(input);
    });
    const renderer = await render();
    expect(renderer.root.findAllByType('text').map((node) => node.children.join(''))).toContain('Not found');
    expect(mocks.updateSelection).not.toHaveBeenCalled();
    expect(renderer.root.findByType('input').props.editable).toBe(false);
  });

  it('設定画面で実残高・利用可能credit・carryを表示し、許可された自動充電設定を更新する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'orihime-balance'
      ? { data: { balance_percent: 35, carry_percent: 5, auto_charge_enabled: true, available_lyra_credits: 10, credits_per_full_charge: 10, percent_per_credit: 10, can_manage_settings: true, can_charge: true }, refetch: mocks.balanceRefetch }
      : prior(input));
    mocks.request.mockResolvedValue({ balance: { balance_percent: 35, carry_percent: 5, auto_charge_enabled: false, available_lyra_credits: 10, credits_per_full_charge: 10, percent_per_credit: 10, can_manage_settings: true, can_charge: true } });
    const renderer = await render();
    await act(async () => { button(renderer, 'OrihimeAIの設定を開く').props.onClick(); });
    const texts = renderer.root.findAllByType('text').map((node) => node.children.join(''));
    expect(texts).toContain('残高 35%');
    expect(texts).toContain('利用可能なLyraクレジット 10');
    expect(texts).toContain('繰越 5%');
    await act(async () => { button(renderer, '自動充電').props.onClick(); });
    expect(mocks.request.mock.calls.find(([path]) => String(path).includes('/orihime/settings'))?.[2]).toMatchObject({ method: 'PUT', body: { auto_charge_enabled: false, idempotency_key: id } });
    expect(mocks.balanceRefetch).toHaveBeenCalled();
  });

  it('手動充電は1credit=10%、満充電はbalanceとcarryから必要creditを切り上げる', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'orihime-balance'
      ? { data: { balance_percent: 35, carry_percent: 5, auto_charge_enabled: true, available_lyra_credits: 10, credits_per_full_charge: 10, percent_per_credit: 10, can_manage_settings: true, can_charge: true }, refetch: mocks.balanceRefetch }
      : prior(input));
    mocks.request.mockResolvedValue({ balance: { balance_percent: 100, carry_percent: 0, auto_charge_enabled: true, available_lyra_credits: 4, credits_per_full_charge: 10, percent_per_credit: 10, can_manage_settings: true, can_charge: true } });
    const renderer = await render();
    await act(async () => { button(renderer, 'OrihimeAIの設定を開く').props.onClick(); });
    await act(async () => { button(renderer, '1クレジットで10%充電').props.onClick(); });
    expect(mocks.request.mock.calls.find(([path]) => String(path).includes('/orihime/charge'))?.[2]).toMatchObject({ body: { credits: 1, idempotency_key: id } });
    mocks.request.mockClear();
    await act(async () => { button(renderer, '6クレジットで満充電').props.onClick(); });
    expect(mocks.request.mock.calls.find(([path]) => String(path).includes('/orihime/charge'))?.[2]).toMatchObject({ body: { credits: 6, idempotency_key: id } });
  });

  it('充電の連打は同じ処理を二重送信しない', async () => {
    let finish: ((value: unknown) => void) | undefined;
    mocks.request.mockImplementation((path: string) => String(path).includes('/orihime/charge') ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve({ run }));
    const renderer = await render();
    await act(async () => { button(renderer, 'OrihimeAIの設定を開く').props.onClick(); });
    const charge = button(renderer, '1クレジットで10%充電');
    await act(async () => { charge.props.onClick(); charge.props.onClick(); await Promise.resolve(); });
    expect(mocks.request.mock.calls.filter(([path]) => String(path).includes('/orihime/charge'))).toHaveLength(1);
    await act(async () => { finish?.({ balance: { balance_percent: 60, carry_percent: 0, auto_charge_enabled: true, available_lyra_credits: 11, credits_per_full_charge: 10, percent_per_credit: 10, can_manage_settings: true, can_charge: true } }); await Promise.resolve(); });
  });

  it('相談の4候補はOrihimeAIの説明の後に一度だけ表示する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const labels = ['手紙から始める', '町の変化から始める', '再会から始める', '小さな約束から始める'];
    const options = labels.map((label, index) => ({ id: [id, candidateId, choiceId, secondChoiceId][index]!, label }));
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [
        { id, chat_id: id, sequence: 1, role: 'user', text: '静かな物語にしたい', run_id: id, attachment_ids: [], created_at: at },
        { id: candidateId, chat_id: id, sequence: 2, role: 'assistant', text: '日常の小さな変化から始めましょう。', run_id: id, attachment_ids: [], created_at: at },
      ], runs: [{ ...run, proposal: null, candidates: [], wait_reason: 'clarification' }], artifacts: [], next_cursor: null,
      choice_cards: [{ id: choiceId, run_id: id, version: 1, digest: 'a'.repeat(64), prompt: '方向性を選んでください', options, expires_at: at }] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    const texts = renderer.root.findAllByType('text').map(node => node.children.join(''));
    expect(texts.indexOf('日常の小さな変化から始めましょう。')).toBeLessThan(texts.indexOf('方向性を選んでください'));
    for (const label of labels) expect(renderer.root.findAll(node => node.type === 'button' && node.props.accessibilityLabel === label)).toHaveLength(1);
  });

  it('Orihimeのアイコンをタップすると元の画像を拡大し、閉じれば会話へ戻る', async () => {
    const renderer = await render();
    await act(async () => { button(renderer, 'Orihimeのアイコンを拡大').props.onClick(); });
    expect(renderer.root.findByType(ImagePreviewModal).props.source).toBe(orihimeAvatar);
    expect(renderer.root.findByType(ImagePreviewModal).props.uri).toBeNull();
    await act(async () => { renderer.root.findByType(ImagePreviewModal).props.onClose(); });
    expect(renderer.root.findByType(ImagePreviewModal).props.uri).toBeNull();
    expect(renderer.root.findByType(ImagePreviewModal).props.source).toBeNull();
  });

  it('トークルームresetは明示確認を取り、取り消しではPOSTしない', async () => {
    const renderer = await render();
    await act(async () => { button(renderer, 'OrihimeAIの設定を開く').props.onClick(); });
    await act(async () => { button(renderer, 'トークルームをリセット').props.onClick(); });
    const texts = renderer.root.findAllByType('text').map((node) => node.children.join(''));
    expect(texts.some((text) => text.includes('以前の会話は参照できなくなります'))).toBe(true);
    await act(async () => { button(renderer, '取り消し').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/reset'))).toBe(false);
  });

  it('トークルームreset成功時は旧会話cacheを消して新chatを解決し、旧refreshを再開しない', async () => {
    const oldMessagesRefetch = vi.fn();
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [{ id: choiceId, chat_id: id, sequence: 1, role: 'assistant', text: '古い会話', run_id: id, attachment_ids: [], created_at: at }], runs: [run], artifacts: [], next_cursor: null, choice_cards: [] }, refetch: oldMessagesRefetch }
      : prior(input));
    const newChat = { ...chat, id: candidateId };
    mocks.request.mockImplementation((path: string) => String(path).includes('/reset') ? Promise.resolve({ chat: newChat }) : Promise.resolve({ run, artifact }));
    const renderer = await render();
    await act(async () => { renderer.root.findByType('input').props.onChangeText('下書き'); button(renderer, 'OrihimeAIの設定を開く').props.onClick(); });
    await act(async () => { button(renderer, 'トークルームをリセット').props.onClick(); });
    await act(async () => { button(renderer, '会話をリセットする').props.onClick(); });
    expect(cacheMocks.remove).toHaveBeenCalledWith({ queryKey: ['agent-messages', null, id] });
    expect(cacheMocks.set).toHaveBeenCalledWith(['agent-chat', null, 'episode', id], { chat: newChat });
    expect(oldMessagesRefetch).not.toHaveBeenCalled();
  });

  it('トークルームreset失敗時は旧会話を残し、同じ冪等keyで再試行する', async () => {
    let rejectReset: ((reason?: unknown) => void) | undefined;
    mocks.request.mockImplementation((path: string) => String(path).includes('/reset')
      ? new Promise((_, reject) => { rejectReset = reject; })
      : Promise.resolve({ run, artifact }));
    const renderer = await render();
    await act(async () => { button(renderer, 'OrihimeAIの設定を開く').props.onClick(); });
    await act(async () => { button(renderer, 'トークルームをリセット').props.onClick(); });
    await act(async () => { button(renderer, '会話をリセットする').props.onClick(); });
    rejectReset?.(new Error('offline'));
    await act(async () => { await Promise.resolve(); });
    expect(cacheMocks.remove).not.toHaveBeenCalled();
    await act(async () => { button(renderer, '会話をリセットする').props.onClick(); });
    const resets = mocks.request.mock.calls.filter(([path]) => String(path).includes('/reset'));
    expect((resets[0]?.[2] as { body: { idempotency_key: string } }).body.idempotency_key).toBe((resets[1]?.[2] as { body: { idempotency_key: string } }).body.idempotency_key);
  });

  it('通知から開いたchatのreset後は編集中episodeを解決せずreplacement chatをpinする', async () => {
    mocks.routeParams = { agentChatId: candidateId, agentRunId: id };
    mocks.workspaceEpisodeId = id;
    const pushedChat = { ...chat, id: candidateId };
    const replacementChat = { ...chat, id: secondChoiceId };
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat: pushedChat, messages: [], runs: [], artifacts: [], next_cursor: null, choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    mocks.request.mockImplementation((path: string) => String(path).includes('/reset')
      ? Promise.resolve({ chat: replacementChat })
      : Promise.resolve({ run, artifact }));
    const renderer = await render();
    await act(async () => { button(renderer, 'OrihimeAIの設定を開く').props.onClick(); });
    await act(async () => { button(renderer, 'トークルームをリセット').props.onClick(); });
    await act(async () => { button(renderer, '会話をリセットする').props.onClick(); });
    expect(mocks.setParams).toHaveBeenCalledWith({ agentChatId: secondChoiceId, agentRunId: undefined });
    expect(cacheMocks.set).not.toHaveBeenCalled();
  });

  it('runに紐づく選択肢をボタンで送り、同じrunを再開して新規messageを作らない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const choiceCard = { id: choiceId, run_id: id, version: 2, digest: 'b'.repeat(64), prompt: 'どちらの雰囲気にしますか？', options: [{ id: candidateId, label: '静かな夜', description: '青い月明かり' }, { id: secondChoiceId, label: '明るい朝' }], expires_at: at };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run, proposal: null, candidates: [], wait_reason: 'clarification' }], choice_cards: [choiceCard] }, refetch: vi.fn() }
      : prior(input));
    mocks.request.mockResolvedValue({ run: { ...run, proposal: null, candidates: [], status: 'running', wait_reason: null } });
    const renderer = await render();
    expect(renderer.root.findAllByType('text').map((node) => node.children.join(''))).toContain('どちらの雰囲気にしますか？');
    await act(async () => { button(renderer, '静かな夜').props.onClick(); });
    const decision = mocks.request.mock.calls.find(([path]) => String(path).includes(`/v2/choices/${choiceId}/decision`));
    expect(decision?.[2]).toMatchObject({ body: { option_id: candidateId, expected_version: 2, choice_digest: 'b'.repeat(64), idempotency_key: id } });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/chats/${id}/messages`))).toBe(false);
    expect(mocks.balanceRefetch).toHaveBeenCalled();
  });

  it('clarificationは空欄なら停止、自由文を入力すると送信で同じrunへreplyする', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const choiceCard = { id: choiceId, run_id: id, version: 2, digest: 'b'.repeat(64), prompt: '雰囲気を教えてください', options: [{ id: candidateId, label: '静かな夜' }], expires_at: at };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run, proposal: null, candidates: [], wait_reason: 'clarification' }], choice_cards: [choiceCard] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '停止')).toHaveLength(1);
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '送信')).toHaveLength(0);
    await act(async () => { renderer.root.findByType('input').props.onChangeText('雨上がりの夜にしたい'); });
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '送信')).toHaveLength(1);
    await act(async () => { button(renderer, '送信').props.onClick(); });
    const reply = mocks.request.mock.calls.find(([path]) => String(path).includes(`/v2/choices/${choiceId}/reply`));
    expect(reply?.[2]).toMatchObject({ body: { text: '雨上がりの夜にしたい', expected_version: 2, choice_digest: 'b'.repeat(64), idempotency_key: id } });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/chats/${id}/messages`))).toBe(false);
  });

  it('自由文返信の送信中は同じcardのoptionを送らず、入力本文を残す', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const choiceCard = { id: choiceId, run_id: id, version: 2, digest: 'b'.repeat(64), prompt: '雰囲気を教えてください', options: [{ id: candidateId, label: '静かな夜' }, { id: secondChoiceId, label: '明るい朝' }], expires_at: at };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run, proposal: null, candidates: [], wait_reason: 'clarification' }], choice_cards: [choiceCard] }, refetch: vi.fn() }
      : prior(input));
    let rejectReply: ((reason?: unknown) => void) | undefined;
    mocks.request.mockImplementation((path: string) => String(path).includes(`/v2/choices/${choiceId}/reply`)
      ? new Promise((_, reject) => { rejectReply = reject; })
      : Promise.resolve({ run }));
    const renderer = await render();
    await act(async () => { renderer.root.findByType('input').props.onChangeText('雨上がりの夜'); });
    await act(async () => { button(renderer, '送信').props.onClick(); button(renderer, '静かな夜').props.onClick(); });
    expect(mocks.request.mock.calls.filter(([path]) => String(path).includes(`/v2/choices/${choiceId}/`))).toHaveLength(1);
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/decision'))).toBe(false);
    expect(renderer.root.findByType('input').props.value).toBe('雨上がりの夜');
    rejectReply?.(new Error('offline'));
  });

  it('option送信中は同じcardへの自由文replyを送らない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const choiceCard = { id: choiceId, run_id: id, version: 2, digest: 'b'.repeat(64), prompt: '雰囲気を教えてください', options: [{ id: candidateId, label: '静かな夜' }, { id: secondChoiceId, label: '明るい朝' }], expires_at: at };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run, proposal: null, candidates: [], wait_reason: 'clarification' }], choice_cards: [choiceCard] }, refetch: vi.fn() }
      : prior(input));
    mocks.request.mockImplementation((path: string) => String(path).includes('/decision')
      ? new Promise(() => undefined)
      : Promise.resolve({ run }));
    const renderer = await render();
    await act(async () => { button(renderer, '静かな夜').props.onClick(); renderer.root.findByType('input').props.onChangeText('雨上がりの夜'); });
    expect(mocks.request.mock.calls.filter(([path]) => String(path).includes(`/v2/choices/${choiceId}/`))).toHaveLength(1);
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/reply'))).toBe(false);
    expect((button(renderer, '送信') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
  });

  it('同一runの複数choiceでは最新の未回答カードへ自由文を返し、回答済みカードは再送しない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const firstCard = { id: choiceId, run_id: id, version: 3, digest: 'a'.repeat(64), prompt: '最初の質問', options: [{ id: candidateId, label: '夜' }, { id: secondChoiceId, label: '朝' }], expires_at: at, answered: true, selected_option_id: candidateId };
    const latestCard = { id: secondChoiceId, run_id: id, version: 4, digest: 'b'.repeat(64), prompt: '次の質問', options: [{ id: candidateId, label: '雨' }, { id: choiceId, label: '晴れ' }], expires_at: at, answered: false };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run, proposal: null, candidates: [], wait_reason: 'clarification' }], choice_cards: [firstCard, latestCard] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    const selected = button(renderer, '夜') as unknown as { props: { disabled: boolean; style: (state: { pressed: boolean }) => unknown[] } };
    expect(selected.props.disabled).toBe(true);
    expect(selected.props.style({ pressed: false })).not.toContainEqual(expect.objectContaining({ opacity: 0.45 }));
    expect(selected.props.style({ pressed: false })).toContainEqual(expect.objectContaining({ backgroundColor: '#D9C7FF' }));
    const selectedLabel = renderer.root.findAllByType('text').find((node) => node.children.join('') === '夜');
    expect(selectedLabel?.props.style).toContainEqual(expect.objectContaining({ color: '#000000' }));
    await act(async () => { renderer.root.findByType('input').props.onChangeText('雨の後の静けさ'); });
    await act(async () => { button(renderer, '送信').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/v2/choices/${choiceId}/reply`))).toBe(false);
    const reply = mocks.request.mock.calls.find(([path]) => String(path).includes(`/v2/choices/${secondChoiceId}/reply`));
    expect(reply?.[2]).toMatchObject({ body: { text: '雨の後の静けさ', expected_version: 4, choice_digest: 'b'.repeat(64) } });
  });

  it('choice詳細のmessage_idごとにカードを該当assistant message直後へ表示し、実行中表示は末尾に置く', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [
        { id: candidateId, chat_id: id, sequence: 1, role: 'assistant', text: '一つ目の案内', run_id: id, attachment_ids: [], created_at: at },
        { id: choiceId, chat_id: id, sequence: 2, role: 'assistant', text: '二つ目の案内', run_id: id, attachment_ids: [], created_at: at },
      ], artifacts: [], next_cursor: null, runs: [{ ...run, proposal: null, candidates: [], status: 'running', wait_reason: null }], choice_cards: [
        { id: secondChoiceId, run_id: id, version: 1, digest: 'a'.repeat(64), prompt: '一つ目のカード', options: [{ id, label: '夜' }, { id: candidateId, label: '朝' }], expires_at: at, message_id: candidateId, answered: false },
        { id: '33333333-3333-4333-8333-333333333333', run_id: id, version: 2, digest: 'b'.repeat(64), prompt: '二つ目のカード', options: [{ id, label: '雨' }, { id: choiceId, label: '晴れ' }], expires_at: at, message_id: choiceId, answered: false },
      ] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    const texts = renderer.root.findAllByType('text').map((node) => node.children.join(''));
    expect(texts).not.toContain('一つ目のカード');
    expect(texts).not.toContain('二つ目のカード');
    expect(texts.indexOf('一つ目の案内')).toBeLessThan(texts.indexOf('夜'));
    expect(texts.indexOf('夜')).toBeLessThan(texts.indexOf('二つ目の案内'));
    expect(texts.indexOf('二つ目の案内')).toBeLessThan(texts.indexOf('雨'));
  });

  it('新しいchoice/cancel receiptを古いpollより優先し、新しい終端pollでは送信へ戻す', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    let polledRun = { ...run, proposal: null, candidates: [], wait_reason: 'clarification' as const, state_version: 1 };
    const choiceCard = { id: choiceId, run_id: id, version: 2, digest: 'b'.repeat(64), prompt: '雰囲気を教えてください', options: [{ id: candidateId, label: '静かな夜' }], expires_at: at };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [polledRun], choice_cards: [choiceCard] }, refetch: vi.fn() }
      : prior(input));
    mocks.request.mockImplementation((path: string) => {
      if (String(path).includes(`/v2/choices/${choiceId}/reply`)) return Promise.resolve({ run: { ...polledRun, status: 'queued', wait_reason: null, state_version: 2 } });
      if (String(path).includes(`/runs/${id}/cancel`)) return Promise.resolve({ run: { ...polledRun, status: 'cancel_requested', wait_reason: null, state_version: 3 } });
      return Promise.resolve({ run });
    });
    const renderer = await render();
    await act(async () => { renderer.root.findByType('input').props.onChangeText('雨上がりの夜にしたい'); });
    await act(async () => { button(renderer, '送信').props.onClick(); });
    expect(renderer.root.findByType('input').props.editable).toBe(false);
    expect((button(renderer, '停止') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(false);
    await act(async () => { button(renderer, '停止').props.onClick(); });
    expect((button(renderer, '停止') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    polledRun = { ...polledRun, status: 'completed', wait_reason: null, state_version: 4 };
    await act(async () => { renderer.update(<AgentChatScreen />); });
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '停止')).toHaveLength(0);
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '送信')).toHaveLength(1);
  });

  it('runの実行完了を受け取った時に残高を更新する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    let currentRun = { ...run, status: 'running' as const, wait_reason: null, proposal: null, candidates: [] };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [currentRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(mocks.balanceRefetch).not.toHaveBeenCalled();
    currentRun = { ...currentRun, status: 'completed' };
    await act(async () => { renderer.update(<AgentChatScreen />); });
    expect(mocks.balanceRefetch).toHaveBeenCalledOnce();
  });

  it('設定権限がない場合は自動充電switchを変更できない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'orihime-balance'
      ? { data: { balance_percent: 50, carry_percent: 0, auto_charge_enabled: true, available_lyra_credits: 10, credits_per_full_charge: 10, percent_per_credit: 10, can_manage_settings: false, can_charge: true }, refetch: mocks.balanceRefetch }
      : prior(input));
    const renderer = await render();
    await act(async () => { button(renderer, 'OrihimeAIの設定を開く').props.onClick(); });
    const autoCharge = button(renderer, '自動充電') as unknown as { props: { disabled: boolean; onClick: () => void } };
    expect(autoCharge.props.disabled).toBe(true);
    await act(async () => { autoCharge.props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/orihime/settings'))).toBe(false);
  });

  it('対象を手動選択せず自然文を送信する', async () => {
    idleConversation();
    const renderer = await render();
    const input = renderer.root.findByType('input');
    await act(async () => { input.props.onChangeText('主人公の髪を赤くして'); });
    await act(async () => { button(renderer, '送信').props.onClick(); });
    const sent = mocks.request.mock.calls.find(([path]) => String(path).includes(`/chats/${id}/messages`));
    expect(sent?.[2]).toMatchObject({ body: { text: '主人公の髪を赤くして', attachment_ids: [] } });
    expect((sent?.[2] as { body: { context?: unknown } }).body.context).toBeUndefined();
  });

  it('送信receiptを待つ間は右端を無効な停止にし、run receipt後に停止を有効化する', async () => {
    idleConversation();
    let resolveReceipt: ((value: unknown) => void) | undefined;
    mocks.request.mockImplementation((path: string) => String(path).includes(`/chats/${id}/messages`)
      ? new Promise((resolve) => { resolveReceipt = resolve; })
      : Promise.resolve({ run }));
    const renderer = await render();
    await act(async () => { renderer.root.findByType('input').props.onChangeText('髪を赤くして'); });
    await act(async () => { button(renderer, '送信').props.onClick(); await Promise.resolve(); });
    expect((button(renderer, '停止') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    await act(async () => {
      resolveReceipt?.({ message: { id, chat_id: id, sequence: 1, role: 'user', text: '髪を赤くして', run_id: id, attachment_ids: [], created_at: at }, run: { ...run, status: 'queued', wait_reason: null, proposal: null, candidates: [] } });
      await Promise.resolve();
    });
    expect((button(renderer, '停止') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(false);
  });

  it('実行中は内部進捗を表示せず、新しい依頼を停止まで入力できない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run, status: 'running', wait_reason: null, steps: [{ id, ordinal: 0, label: '内部処理', operation: 'hidden', status: 'running', job_id: null, error: null }] }] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findByType('input').props.editable).toBe(false);
    const texts = renderer.root.findAllByType('text').map((node) => node.children.join(''));
    expect(texts).toContain('● ● ●');
    expect(texts).not.toContain('内部処理：実行中');
    const stopButtons = renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '停止');
    expect(stopButtons).toHaveLength(1);
    expect((button(renderer, '停止') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(false);
    await act(async () => { renderer.root.findByType('input').props.onChangeText('追加で変更'); });
    await act(async () => { button(renderer, '停止').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/runs/${id}/cancel`))).toBe(true);
  });

  it('停止依頼中は右端の停止を無効化し、完了後は送信へ戻す', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    let currentRun = { ...run, status: 'cancel_requested' as const, wait_reason: null, proposal: null, candidates: [] };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [currentRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect((button(renderer, '停止') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    currentRun = { ...currentRun, status: 'completed' as const };
    await act(async () => { renderer.update(<AgentChatScreen />); });
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '停止')).toHaveLength(0);
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.accessibilityLabel === '送信')).toHaveLength(1);
  });

  it('承認待ちでも停止するまでは追加指示を送信しない', async () => {
    const renderer = await render();
    expect(renderer.root.findByType('input').props.editable).toBe(false);
    await act(async () => { renderer.root.findByType('input').props.onChangeText('別の編集'); });
    await act(async () => { button(renderer, '停止').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/messages'))).toBe(false);
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/runs/${id}/cancel`))).toBe(true);
  });

  it('追加費用の提案は明示承認または却下まで決定APIを送らない', async () => {
    const renderer = await render();
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/decision'))).toBe(false);
    await act(async () => { button(renderer, '承認').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/decision'))).toBe(true);
  });

  it('承認カードは変更内容と影響を示し内部JSONを表示しない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run, proposal: { ...proposal,
        changes: [{ ...proposal.changes[0], before_summary: '{"structured_fields":{"hair":"black"}}',
          after_summary: '{"payload":{"hair":"red"}}' }] } }] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    const visible = renderer.root.findAllByType('text').map((node) => node.children.join('')).join('\n');
    expect(visible).toContain('赤髪に変更します');
    expect(visible).toContain('全ページ');
    expect(visible).toContain('髪色');
    expect(visible).not.toContain('structured_fields');
    expect(visible).not.toContain('"payload"');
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
    idleConversation();
    const dispose = vi.fn();
    mocks.pickImage.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///photo.heic', mimeType: 'image/heic' }] });
    mocks.prepareImage.mockResolvedValue({
      file: { readBytes: async () => Uint8Array.from([0xff, 0xd8, 0xff]) },
      mimeType: 'image/jpeg', sizeBytes: 3, dispose,
    });
    const renderer = await render();
    await act(async () => { button(renderer, '画像を添付').props.onClick(); });
    expect(mocks.prepareImage).toHaveBeenCalledWith('file:///photo.heic');
    const upload = mocks.request.mock.calls.find(([path]) => String(path).includes('/attachments'));
    expect(upload?.[2]).toMatchObject({ body: { data_url: 'data:image/jpeg;base64,/9j/', purpose: 'composition' } });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('画像準備中に画面を離れた場合は古い会話へ添付せず変換cacheを破棄する', async () => {
    idleConversation();
    const dispose = vi.fn();
    let finishPreparation: ((value: unknown) => void) | undefined;
    mocks.pickImage.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///photo.heic', mimeType: 'image/heic' }] });
    mocks.prepareImage.mockImplementation(() => new Promise((resolve) => { finishPreparation = resolve; }));
    const renderer = await render();
    await act(async () => { button(renderer, '画像を添付').props.onClick(); await Promise.resolve(); });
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

  // Design regression: a partial result keeps the actionable failed step, but must
  // not repeat an identical persisted summary as a second alarming error message.
  it('一部完了でrunとstepが同じ失敗理由なら一度だけ表示する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const duplicateFailure = '画像の採用を完了できませんでした。会話を更新して候補を確認してください。';
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [], next_cursor: null, runs: [{ ...run,
        status: 'partially_completed', wait_reason: null, proposal: null, candidates: [],
        error: duplicateFailure,
        steps: [{ id: 'step-adopt', ordinal: 0, label: '画像を採用', operation: 'adopt_image', status: 'failed', job_id: null, error: duplicateFailure }],
      }] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findAllByType('text').filter((node) => node.children.join('') === duplicateFailure)).toHaveLength(1);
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

  it('生成候補を関係する依頼の下だけに一度表示する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [
        { id, chat_id: id, sequence: 1, role: 'user', text: '生成して', run_id: id, attachment_ids: [], created_at: at },
        { id: choiceId, chat_id: id, sequence: 2, role: 'assistant', text: '確認してください', run_id: id, attachment_ids: [], created_at: at },
      ], runs: [{ ...run, candidates: [artifact] }], artifacts: [artifact], next_cursor: null, choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findAllByType('button').filter((node) => node.children.join('') === 'この候補を採用')).toHaveLength(1);
  });

  it('候補採用は会話中の承認操作として送信し、再生成設定を露出しない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null };
    const messagesRefetch = vi.fn();
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] }, refetch: messagesRefetch }
      : prior(input));
    mocks.request.mockImplementation((path: string) => String(path).includes('/messages?')
      ? Promise.resolve({ chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] })
      : Promise.resolve({ artifact }));
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/candidates/${candidateId}/adopt`))).toBe(true);
    expect(messagesRefetch).toHaveBeenCalled();
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/settings'))).toBe(false);
  });

  it('画像生成待ちの候補は採用POSTを送らず、準備中の説明を表示する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const generatingRun = { ...run, status: 'waiting_job' as const, wait_reason: null, proposal: null };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [generatingRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect((button(renderer, 'この候補を採用') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('採用の準備中'))).toBe(true);
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/adopt'))).toBe(false);
  });

  it('終端runの候補は採用可能として残す', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const terminalRun = { ...run, status: 'completed' as const, wait_reason: null, proposal: null };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [terminalRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect((button(renderer, 'この候補を採用') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(false);
  });

  it('採用成功と確定409の後に会話を更新し、stale候補の連打を止める', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null };
    const messagesRefetch = vi.fn();
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] }, refetch: messagesRefetch }
      : prior(input));
    let adoptAttempts = 0;
    mocks.request.mockImplementation((path: string) => {
      if (String(path).includes('/messages?')) return Promise.resolve({ chat, messages: [], artifacts: adoptAttempts === 0 ? [artifact] : [{ ...artifact, revision: 3 }], next_cursor: null, runs: [adoptionRun], choice_cards: [] });
      if (String(path).includes('/adopt')) {
        adoptAttempts += 1;
        return Promise.reject(new ApiError('candidate is stale', 409, 'CONFLICT'));
      }
      return Promise.resolve({ artifact });
    });
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(adoptAttempts).toBe(1);
    expect(messagesRefetch).toHaveBeenCalled();
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('すでに更新されています'))).toBe(true);
    expect((button(renderer, 'この候補を採用') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(adoptAttempts).toBe(1);
  });

  it('採用preflightの通信失敗はPOSTせず連打を抑止し、再試行できる', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    let messageReads = 0;
    mocks.request.mockImplementation((path: string) => {
      if (String(path).includes('/messages?')) {
        messageReads += 1;
        return messageReads === 1
          ? Promise.reject(new Error('offline'))
          : Promise.resolve({ chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] });
      }
      if (String(path).includes('/adopt')) return Promise.resolve({ artifact });
      return Promise.resolve({ artifact });
    });
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); button(renderer, 'この候補を採用').props.onClick(); });
    expect(messageReads).toBe(1);
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/adopt'))).toBe(false);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('採用の確認に失敗しました'))).toBe(true);
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(messageReads).toBe(2);
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/adopt'))).toBe(true);
  });

  it('一時的に採用待ちでないrunでも同じ候補が後に待機へ遷移すれば採用できる', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null };
    let shownRun = adoptionRun;
    let freshRun: typeof adoptionRun | { status: 'running'; wait_reason: null } = { ...adoptionRun, status: 'running', wait_reason: null };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [shownRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    mocks.request.mockImplementation((path: string) => String(path).includes('/messages?')
      ? Promise.resolve({ chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [freshRun], choice_cards: [] })
      : Promise.resolve({ artifact }));
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/adopt'))).toBe(false);
    shownRun = adoptionRun;
    freshRun = adoptionRun;
    await act(async () => { renderer.update(<AgentChatScreen />); });
    expect((button(renderer, 'この候補を採用') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(false);
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes('/adopt'))).toBe(true);
  });

  it('採用済みの生成画像も会話に残り、拡大できるが再採用ボタンは出さない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], runs: [{ ...run, candidates: [{ ...artifact, status: 'adopted' }] }], artifacts: [], next_cursor: null, choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect(renderer.root.findAllByType('image').some((node) => node.props.source?.uri === artifact.image_url)).toBe(true);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('採用済み'))).toBe(true);
    expect(renderer.root.findAllByType('button').some((node) => node.children.join('') === 'この候補を採用')).toBe(false);
    await act(async () => { button(renderer, '生成画像を拡大').props.onClick(); });
    expect(renderer.root.findByType(ImagePreviewModal).props.uri).toBe(artifact.image_url);
  });

  it('提案は人間向けの変更要約だけを表示し、waiting_userでも停止できる', async () => {
    const renderer = await render();
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('キャラクター種別'))).toBe(false);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('髪色: 黒 → 赤'))).toBe(true);
    await act(async () => { button(renderer, '停止').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/runs/${id}/cancel`))).toBe(true);
  });

  // Design regression: review polling is progress, not a failed image-generation or adoption.
  it('画像未確認または画像URL未発行の候補は中立に採用不可と表示する', async () => {
    const mutable = artifact as { review: { passed: boolean; issues: string[] } | null; image_url: string | null };
    const originalReview = mutable.review; const originalUrl = mutable.image_url;
    mutable.review = null; mutable.image_url = null;
    const renderer = await render();
    expect((button(renderer, 'この候補を採用') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('') === '画像を確認中です。確認が終わると採用できます。')).toBe(true);
    mutable.review = originalReview; mutable.image_url = originalUrl;
  });

  // Design regression: a terminal run with no image is a failed generation, not
  // ongoing review. The existing official image remains untouched and no retry is sent.
  it('終端failed runで画像がない候補は生成未完了として中立に採用不可と表示する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const failedArtifact = { ...artifact, image_url: null, review: null };
    const failedRun = { ...run, status: 'failed' as const, wait_reason: null, proposal: null, candidates: [failedArtifact] };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [failedArtifact], next_cursor: null, runs: [failedRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect((button(renderer, 'この候補を採用') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('') === 'この候補の生成は完了していません。画像は採用できません。')).toBe(true);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('画像を確認中です。'))).toBe(false);
  });

  it('終端runで画像確認が未完了の候補は確認失敗として中立に採用不可と表示する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const unreviewedArtifact = { ...artifact, review: null };
    const failedRun = { ...run, status: 'failed' as const, wait_reason: null, proposal: null, candidates: [unreviewedArtifact] };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [unreviewedArtifact], next_cursor: null, runs: [failedRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    const renderer = await render();
    expect((button(renderer, 'この候補を採用') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('') === '画像の確認を完了できませんでした。画像は採用できません。')).toBe(true);
  });

  it('AIが挙げた課題を見たうえでユーザー自身が候補を採用できる', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    mocks.request.mockImplementation((path: string) => String(path).includes('/messages?')
      ? Promise.resolve({ chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] })
      : Promise.resolve({ artifact }));
    const original = artifact.review;
    artifact.review = {passed:false,issues:['髪色に青みが残っています']};
    try {
      const renderer = await render();
      expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('髪色に青み'))).toBe(true);
      expect(renderer.root.findAllByType('text').find((node) => node.children.join('').includes('髪色に青み'))?.props.style).toMatchObject({ color: '#ffd479' });
      expect(button(renderer,'課題を確認して採用').props).toMatchObject({disabled:false});
      await act(async () => { button(renderer,'課題を確認して採用').props.onClick(); });
      expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/candidates/${candidateId}/adopt`))).toBe(true);
    } finally { artifact.review = original; }
  });

  // Design regression: the visible snapshot is advisory only; adoption must use a
  // fresh reviewed image candidate and never force a POST after review regresses.
  it('preflight後に画像確認待ちへ戻った候補は採用POSTせず中立に更新を案内する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    mocks.request.mockImplementation((path: string) => String(path).includes('/messages?')
      ? Promise.resolve({ chat, messages: [], artifacts: [{ ...artifact, review: null }], next_cursor: null, runs: [adoptionRun], choice_cards: [] })
      : Promise.resolve({ artifact }));
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/candidates/${candidateId}/adopt`))).toBe(false);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('画像を確認中です。確認が終わると採用できます。'))).toBe(true);
  });

  it('preflightで候補が消えた場合は採用POSTせず更新を案内する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null, candidates: [] };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    mocks.request.mockImplementation((path: string) => String(path).includes('/messages?')
      ? Promise.resolve({ chat, messages: [], artifacts: [], next_cursor: null, runs: [adoptionRun], choice_cards: [] })
      : Promise.resolve({ artifact }));
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/candidates/${candidateId}/adopt`))).toBe(false);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('候補の状態を確認できません。会話を更新してからもう一度お試しください。'))).toBe(true);
  });

  // Design regression: a newer read that confirms this exact candidate already
  // adopted is a lost acknowledgement, not a conflict and must not POST again.
  it('preflightで同じ候補が採用済みならPOSTせず成功済みとして会話を更新する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null };
    const messagesRefetch = vi.fn();
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] }, refetch: messagesRefetch }
      : prior(input));
    mocks.request.mockImplementation((path: string) => String(path).includes('/messages?')
      ? Promise.resolve({ chat, messages: [], artifacts: [{ ...artifact, status: 'adopted' }], next_cursor: null, runs: [adoptionRun], choice_cards: [] })
      : Promise.resolve({ artifact }));
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(mocks.request.mock.calls.some(([path]) => String(path).includes(`/candidates/${candidateId}/adopt`))).toBe(false);
    expect(messagesRefetch).toHaveBeenCalled();
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('すでに採用されています'))).toBe(true);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('すでに更新されています'))).toBe(false);
  });

  it('preflightの失敗後に中立な確認待ちへ戻ると赤い失敗を残さない', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null };
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] }, refetch: vi.fn() }
      : prior(input));
    let reads = 0;
    mocks.request.mockImplementation((path: string) => {
      if (!String(path).includes('/messages?')) return Promise.resolve({ artifact });
      reads += 1;
      return reads === 1
        ? Promise.reject(new Error('offline'))
        : Promise.resolve({ chat, messages: [], artifacts: [{ ...artifact, review: null }], next_cursor: null, runs: [adoptionRun], choice_cards: [] });
    });
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('採用の確認に失敗しました'))).toBe(true);
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('画像を確認中です。確認が終わると採用できます。'))).toBe(true);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('採用の確認に失敗しました'))).toBe(false);
  });

  // Design regression: a lost adoption acknowledgement must reconcile an already
  // adopted candidate instead of presenting a false conflict or sending it again.
  it('採用POSTの409で最新候補が採用済みなら成功済みとして会話を更新する', async () => {
    const prior = mocks.queries.getMockImplementation()!;
    const adoptionRun = { ...run, wait_reason: 'image_adoption' as const, proposal: null };
    const messagesRefetch = vi.fn();
    mocks.queries.mockImplementation((input: { queryKey: unknown[] }) => input.queryKey[0] === 'agent-messages'
      ? { data: { chat, messages: [], artifacts: [artifact], next_cursor: null, runs: [adoptionRun], choice_cards: [] }, refetch: messagesRefetch }
      : prior(input));
    let messagesRead = 0;
    mocks.request.mockImplementation((path: string) => {
      if (String(path).includes('/messages?')) {
        messagesRead += 1;
        return Promise.resolve({ chat, messages: [], artifacts: messagesRead === 1 ? [artifact] : [{ ...artifact, status: 'adopted' }], next_cursor: null, runs: [adoptionRun], choice_cards: [] });
      }
      if (String(path).includes('/adopt')) return Promise.reject(new ApiError('candidate is stale', 409, 'CONFLICT'));
      return Promise.resolve({ artifact });
    });
    const renderer = await render();
    await act(async () => { button(renderer, 'この候補を採用').props.onClick(); });
    expect(mocks.request.mock.calls.filter(([path]) => String(path).includes(`/candidates/${candidateId}/adopt`))).toHaveLength(1);
    expect(messagesRefetch).toHaveBeenCalled();
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('すでに採用されています'))).toBe(true);
    expect(renderer.root.findAllByType('text').some((node) => node.children.join('').includes('すでに更新されています'))).toBe(false);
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
    await act(async () => { undoChoice.props.onClick(); });
    expect((button(renderer, '選択した変更を戻す') as unknown as { props: { disabled: boolean } }).props.disabled).toBe(true);
    await act(async () => { undoChoice.props.onClick(); });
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
