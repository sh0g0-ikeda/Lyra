import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { AppState, FlatList, Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';

import { ImagePreviewModal } from '@/components/ImagePreviewModal';
import { PrimaryButton } from '@/components/PrimaryButton';
import { RecordPicker } from '@/components/RecordPicker';
import { Screen } from '@/components/Screen';
import { WorkspaceContextPicker, useWorkspaceContextSelection } from '@/components/WorkspaceContextPicker';
import { colors, radius, spacing } from '@/constants/theme';
import { AgentApi, type AgentArtifact, type AgentContext, type AgentMessages, type AgentRequestTransport, type AgentRun, type AgentScope, type AgentUndoPreview } from '@/lib/agentApi';
import { ApiError } from '@/lib/api';
import { encodeUint8ArrayToBase64 } from '@/lib/encodeUint8ArrayToBase64';
import { t } from '@/lib/i18n';
import { prepareEntityReferenceImage } from '@/lib/prepareEntityReferenceImage';
import { useAppState } from '@/state/appState';
import type { MobileTabParamList } from '@/navigation/tabs';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const statusLabel: Record<AgentRun['status'], string> = { queued: '順番待ち', running: '作業中', waiting_user: '確認待ち', waiting_job: '生成待ち', cancel_requested: '停止を依頼しました', completed: '完了', partially_completed: '一部完了', failed: '失敗', cancelled: '停止済み' };
type PendingUpload = { chatId: string; clientRequestId: string; dataUrl: string; purpose: 'character' | 'appearance' | 'composition' | 'style' };

// Design: each user mutation keeps one client id until the server acknowledges
// it. Completion is applied only while that chat remains selected, so a slow
// mutation, cursor refresh, or expiring signed URL never contaminates another chat.

/** Additive chat tab; all edit approval and charge binding remains server authoritative. */
export function AgentChatScreen(): React.JSX.Element {
  const { api: mobileApi, selection } = useAppState();
  const context = useWorkspaceContextSelection();
  const organizationId = selection.organizationId;
  const agentApi = useMemo(() => {
    const transportOwner = mobileApi as unknown as { agentRequest: AgentRequestTransport };
    return new AgentApi(transportOwner.agentRequest.bind(transportOwner), organizationId);
  }, [mobileApi, organizationId]);
  const scope = useMemo<AgentScope | null>(() => {
    if (context.selectedEpisodeId !== null) return { type: 'episode', id: context.selectedEpisodeId };
    if (context.selectedChapterId !== null) return { type: 'chapter', id: context.selectedChapterId };
    if (context.selectedWorkId !== null) return { type: 'work', id: context.selectedWorkId };
    return null;
  }, [context.selectedChapterId, context.selectedEpisodeId, context.selectedWorkId]);
  const route = useRoute<RouteProp<MobileTabParamList, 'Chat'>>();
  const pushedChatId = route.params?.agentChatId;
  const capability = useQuery({ queryKey: ['agent-capabilities'], queryFn: () => agentApi.getCapabilities(), staleTime: 60_000 });
  // A push identifies an existing chat. Never resolve the picker scope until that
  // route is cleared: resolving here would create an unrelated work chat.
  const runtimeAvailable = capability.data?.enabled === true || capability.data?.drain_enabled === true;
  const chat = useQuery({ enabled: pushedChatId === undefined && runtimeAvailable && scope !== null, queryKey: ['agent-chat', organizationId, scope?.type, scope?.id], queryFn: () => agentApi.resolveChat(scope as AgentScope) });
  const sessionKey = pushedChatId ?? chat.data?.chat.id ?? 'unselected';
  return <AgentChatSession key={sessionKey} />;
}

/** The key from AgentChatScreen remounts this stateful body per chat. This avoids
 * synchronously resetting draft/history on a scope change while retaining an
 * async completion fence inside each independently mounted chat session. */
function AgentChatSession(): React.JSX.Element {
  const { api: mobileApi, selection, language } = useAppState();
  const context = useWorkspaceContextSelection();
  const organizationId = selection.organizationId;
  const agentApi = useMemo(() => {
    const transportOwner = mobileApi as unknown as { agentRequest: AgentRequestTransport };
    return new AgentApi(transportOwner.agentRequest.bind(transportOwner), organizationId);
  }, [mobileApi, organizationId]);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<AgentArtifact[]>([]);
  const [imagePurpose, setImagePurpose] = useState<'character' | 'appearance' | 'composition' | 'style'>('composition');
  const [retryCount, setRetryCount] = useState(2);
  const [target, setTarget] = useState<AgentContext>({});
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [historyPages, setHistoryPages] = useState<{ cursor: string; data: AgentMessages }[]>([]);
  const [undoPreview, setUndoPreview] = useState<AgentUndoPreview | null>(null);
  const [selectedUndoChanges, setSelectedUndoChanges] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyActions, setBusyActions] = useState<Set<string>>(new Set());
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(null);
  const activeChatIdRef = useRef<string | null>(null);
  // A notification deliberately carries only work/chat IDs. Capture the already
  // selected hierarchy on entry; only a later explicit selection change drops it.
  const [pushedBaseline] = useState(() => ({
    organizationId: selection.organizationId,
    workId: selection.workId,
    chapterId: selection.chapterId,
    episodeId: selection.episodeId,
  }));
  const busyActionIds = useRef(new Set<string>());
  const idempotencyKeys = useRef(new Map<string, string>());
  const scope = useMemo<AgentScope | null>(() => {
    if (context.selectedEpisodeId !== null) return { type: 'episode', id: context.selectedEpisodeId };
    if (context.selectedChapterId !== null) return { type: 'chapter', id: context.selectedChapterId };
    if (context.selectedWorkId !== null) return { type: 'work', id: context.selectedWorkId };
    return null;
  }, [context.selectedChapterId, context.selectedEpisodeId, context.selectedWorkId]);
  const route = useRoute<RouteProp<MobileTabParamList, 'Chat'>>();
  const navigation = useNavigation<BottomTabNavigationProp<MobileTabParamList, 'Chat'>>();
  const pushedChatId = route.params?.agentChatId;
  const capability = useQuery({ queryKey: ['agent-capabilities'], queryFn: () => agentApi.getCapabilities(), staleTime: 60_000 });
  const runtimeAvailable = capability.data?.enabled === true || capability.data?.drain_enabled === true;
  const chat = useQuery({ enabled: pushedChatId === undefined && runtimeAvailable && scope !== null, queryKey: ['agent-chat', organizationId, scope?.type, scope?.id], queryFn: () => agentApi.resolveChat(scope as AgentScope) });
  const pushedSelectionChanged = pushedChatId !== undefined && (pushedBaseline.organizationId !== selection.organizationId || pushedBaseline.workId !== selection.workId || pushedBaseline.chapterId !== selection.chapterId || pushedBaseline.episodeId !== selection.episodeId);
  // Do not leave even one interactive render that can submit into a stale push chat.
  const selectedChatId = pushedSelectionChanged ? undefined : pushedChatId ?? chat.data?.chat.id;
  const messages = useQuery({ enabled: selectedChatId !== undefined, queryKey: ['agent-messages', organizationId, selectedChatId], queryFn: () => agentApi.getMessages(selectedChatId ?? ''), refetchInterval: (query) => query.state.data?.runs.some((run) => ['queued', 'running', 'waiting_job', 'cancel_requested'].includes(run.status)) ? 3000 : 60_000, refetchIntervalInBackground: false });
  const activeChatId = selectedChatId ?? null;
  const displayedChat = messages.data?.chat ?? chat.data?.chat;
  const retryChatIdRef = useRef<string | null>(null);
  const allowNew = capability.data?.enabled === true;
  useEffect(() => {
    activeChatIdRef.current = activeChatId;
    return () => { activeChatIdRef.current = null; };
  }, [activeChatId]);
  useEffect(() => {
    if (activeChatId === null || displayedChat?.id !== activeChatId || retryChatIdRef.current === activeChatId) return;
    retryChatIdRef.current = activeChatId;
    setRetryCount(displayedChat.max_self_regenerations);
  }, [activeChatId, displayedChat]);
  useEffect(() => {
    if (pushedChatId === undefined || !pushedSelectionChanged) return;
    // Do not infer episode scope from a push. Only an explicit later selection
    // change clears the opaque chat route and permits a new scope resolution.
    navigation.setParams({ agentChatId: undefined, agentRunId: undefined });
  }, [navigation, pushedChatId, pushedSelectionChanged]);
  const allMessages = uniqueById([...historyPages.flatMap((page) => page.data.messages), ...(messages.data?.messages ?? [])]).sort((a, b) => a.sequence - b.sequence);
  const allRuns = uniqueById([...historyPages.flatMap((page) => page.data.runs), ...(messages.data?.runs ?? [])]);
  const allArtifacts = uniqueById([...historyPages.flatMap((page) => page.data.artifacts), ...(messages.data?.artifacts ?? []), ...allRuns.flatMap((run) => run.candidates)]);
  const historyCursor = historyPages.length > 0 ? historyPages[historyPages.length - 1]?.data.next_cursor ?? null : messages.data?.next_cursor ?? null;
  const refresh = useCallback(async (expectedChatId = activeChatIdRef.current): Promise<void> => {
    if (expectedChatId === null) return;
    await Promise.all([...(pushedChatId === undefined ? [chat.refetch()] : []), messages.refetch()]);
    if (activeChatIdRef.current !== expectedChatId || historyPages.length === 0) return;
    const refreshed = await Promise.all(historyPages.map(async (page) => ({ cursor: page.cursor, data: await agentApi.getMessages(expectedChatId, page.cursor) })));
    if (activeChatIdRef.current !== expectedChatId) return;
    setHistoryPages((current) => current.map((page) => refreshed.find((fresh) => fresh.cursor === page.cursor) ?? page));
  }, [chat, messages, agentApi, historyPages, pushedChatId]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void refresh().catch(() => { if (activeChatIdRef.current !== null) setActionError('会話の更新に失敗しました。もう一度お試しください。'); }); });
    return () => subscription.remove();
  }, [refresh]);
  const mutation = useCallback(async <T,>(operation: string, chatId: string, work: (idempotencyKey: string) => Promise<T>, onSuccess?: (result: T) => void): Promise<void> => {
    if (busyActionIds.current.has(operation)) return;
    busyActionIds.current.add(operation);
    setBusyActions((current) => new Set(current).add(operation));
    const idempotencyKey = idempotencyKeys.current.get(operation) ?? Crypto.randomUUID();
    idempotencyKeys.current.set(operation, idempotencyKey);
    try {
      const result = await work(idempotencyKey);
      idempotencyKeys.current.delete(operation);
      if (activeChatIdRef.current !== chatId) return;
      setActionError(null);
      onSuccess?.(result);
      await refresh(chatId);
    } catch (error) {
      if (activeChatIdRef.current === chatId) setActionError(error instanceof ApiError ? error.message : '通信に失敗しました。もう一度お試しください。');
    } finally {
      busyActionIds.current.delete(operation);
      if (activeChatIdRef.current === chatId) setBusyActions((current) => { const next = new Set(current); next.delete(operation); return next; });
    }
  }, [refresh]);
  const isBusy = useCallback((operation: string): boolean => busyActions.has(operation), [busyActions]);
  const send = async (): Promise<void> => {
    if (!allowNew || activeChatId === null || (text.trim().length === 0 && attachments.length === 0)) return;
    const chatId = activeChatId;
    const requestText = text;
    const requestAttachments = attachments;
    const requestTarget = target;
    await mutation(`send:${chatId}:${requestText}:${requestAttachments.map((artifact) => artifact.id).join(',')}`, chatId, (clientRequestId) => agentApi.sendMessage(chatId, { client_request_id: clientRequestId, text: requestText, attachment_ids: requestAttachments.map((artifact) => artifact.id), ...(Object.keys(requestTarget).length === 0 ? {} : { context: requestTarget }) }), () => { setText(''); setAttachments([]); });
  };
  const upload = async (): Promise<void> => {
    if (!allowNew || activeChatId === null || attachments.length >= 4) return;
    const chatId = activeChatId;
    let uploadRequest = pendingUpload?.chatId === chatId ? pendingUpload : null;
    try {
      if (uploadRequest === null) {
        const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85, allowsEditing: false });
        if (picked.canceled) return;
        const asset = picked.assets[0];
        if (asset === undefined) return;
        if (activeChatIdRef.current !== chatId) return;
        const prepared = await prepareEntityReferenceImage(asset.uri);
        try {
          const bytes = await prepared.file.readBytes();
          if (activeChatIdRef.current !== chatId) return;
          if (bytes.length !== prepared.sizeBytes || bytes.length > MAX_UPLOAD_BYTES) { setActionError('画像は5MB以下を選択してください。'); return; }
          uploadRequest = { chatId, clientRequestId: Crypto.randomUUID(), dataUrl: `data:${prepared.mimeType};base64,${encodeUint8ArrayToBase64(bytes)}`, purpose: imagePurpose };
        } finally {
          prepared.dispose();
        }
        if (activeChatIdRef.current !== chatId) return;
        setPendingUpload(uploadRequest);
      }
      const request = uploadRequest;
      await mutation(`upload:${chatId}:${request.clientRequestId}`, chatId, () => agentApi.uploadImage(chatId, { client_request_id: request.clientRequestId, data_url: request.dataUrl, purpose: request.purpose }), (result) => { setAttachments((current) => [...current, result.artifact]); setPendingUpload(null); });
    } catch {
      if (activeChatIdRef.current === chatId) setActionError('画像を選択できませんでした。もう一度お試しください。');
    }
  };
  const action = async (run: AgentRun, kind: 'approve' | 'reject' | 'cancel' | 'undo'): Promise<void> => {
    const chatId = run.chat_id;
    if (kind === 'cancel') await mutation(`cancel:${run.id}`, chatId, (idempotencyKey) => agentApi.cancel(run.id, idempotencyKey));
    else if (kind === 'undo') await mutation(`undo-preview:${run.id}`, chatId, (idempotencyKey) => agentApi.undoPreview(run.id, idempotencyKey), (preview) => { setUndoPreview(preview); setSelectedUndoChanges(preview.changes.filter((change) => change.status === 'safe').map((change) => change.change_id)); });
    else {
      const proposal = run.proposal;
      if (proposal !== null) await mutation(`decision:${proposal.id}:${kind}`, chatId, (idempotencyKey) => agentApi.decision(proposal.id, { decision: kind, expected_version: proposal.version, proposal_digest: proposal.digest, idempotency_key: idempotencyKey }));
    }
  };
  const adopt = async (artifact: AgentArtifact): Promise<void> => {
    const chatId = artifact.chat_id;
    await mutation(`adopt:${artifact.id}:${artifact.revision}:${artifact.target_revision ?? ''}`, chatId, (idempotencyKey) => agentApi.adopt(artifact.id, { expected_candidate_revision: artifact.revision, expected_target_revision: artifact.target_revision ?? '', idempotency_key: idempotencyKey }));
  };
  const saveRetryPolicy = async (): Promise<void> => { if (!allowNew || activeChatId === null) return; const chatId = activeChatId; await mutation(`settings:${chatId}:${retryCount}`, chatId, (clientRequestId) => agentApi.settings(chatId, { client_request_id: clientRequestId, max_self_regenerations: retryCount })); };
  const confirmUndo = async (): Promise<void> => { if (undoPreview === null || selectedUndoChanges.length === 0) return; const chatId = undoPreview.run_id === undefined ? null : activeChatIdRef.current; if (chatId === null) return; const selected = [...selectedUndoChanges].sort(); await mutation(`undo-confirm:${undoPreview.undo_id}:${undoPreview.digest}:${selected.join(',')}`, chatId, (idempotencyKey) => agentApi.undoConfirm(undoPreview.undo_id, { digest: undoPreview.digest, selected_change_ids: selected, idempotency_key: idempotencyKey }), () => { setUndoPreview(null); setSelectedUndoChanges([]); }); };
  const toggleUndoChange = (changeId: string): void => setSelectedUndoChanges((current) => current.includes(changeId) ? current.filter((id) => id !== changeId) : [...current, changeId]);
  const loadOlder = async (): Promise<void> => { if (activeChatId === null || historyCursor === null) return; const chatId = activeChatId; const cursor = historyCursor; await mutation(`history:${chatId}:${cursor}`, chatId, () => agentApi.getMessages(chatId, cursor), (older) => setHistoryPages((current) => current.some((page) => page.cursor === cursor) ? current : [...current, { cursor, data: older }])); };
  const disabled = capability.data === null || !runtimeAvailable;
  const error = capability.error ?? chat.error ?? messages.error;
  return <Screen title={t(language, 'navigation.chat')}>
    <View style={styles.root}>
      <WorkspaceContextPicker context={context} />
      <AgentTargetPicker organizationId={organizationId} workId={context.selectedWorkId} episodeId={context.selectedEpisodeId} language={language} value={target} onChange={setTarget} api={mobileApi} />
      {scope === null ? <Text style={styles.notice}>作品・章・話を選ぶと、その対象専用の会話を開始できます。</Text> : null}
      {disabled ? <Text style={styles.notice}>このサーバーではチャット機能をまだ利用できません。編集・生成など既存の機能はそのまま使えます。</Text> : null}
      {error !== null && error !== undefined ? <Text style={styles.error}>{error instanceof ApiError ? error.message : 'チャットを読み込めませんでした。'}</Text> : null}
      {actionError === null ? null : <Text style={styles.error}>{actionError}</Text>}
      {undoPreview === null ? null : <View style={styles.undoPanel}><Text style={styles.policyText}>元に戻す内容を確認</Text>{undoPreview.changes.map((change) => change.status === 'safe' ? <Pressable key={change.change_id} accessibilityRole="checkbox" accessibilityState={{ checked: selectedUndoChanges.includes(change.change_id) }} onPress={() => toggleUndoChange(change.change_id)} style={[styles.choice, selectedUndoChanges.includes(change.change_id) && styles.choiceSelected]}><Text style={styles.choiceText}>{selectedUndoChanges.includes(change.change_id) ? '✓ ' : ''}{change.label}</Text></Pressable> : <Text key={change.change_id} style={styles.error}>競合のため戻せません: {change.label}{change.reason === null ? '' : `（${change.reason}）`}</Text>)}<View style={styles.row}><PrimaryButton label="選択した変更を戻す" onPress={() => void confirmUndo()} disabled={selectedUndoChanges.length === 0 || isBusy(`undo-confirm:${undoPreview.undo_id}:${undoPreview.digest}:${[...selectedUndoChanges].sort().join(',')}`)} /><PrimaryButton label="取り消し" onPress={() => { setUndoPreview(null); setSelectedUndoChanges([]); }} /></View></View>}
       {!allowNew && !disabled ? <Text style={styles.notice}>新しい依頼は一時停止中です。進行中の会話の確認・承認・採用・停止は続けられます。</Text> : null}
       <View style={styles.policy}><Text style={styles.policyText}>画像の自己再生成: {retryCount} 回（初回を含め最大 {retryCount + 1} 回）</Text><View style={styles.row}>{[0, 1, 2, 3, 4, 5].map((value) => <Pressable key={value} disabled={!allowNew} onPress={() => setRetryCount(value)} style={[styles.choice, retryCount === value && styles.choiceSelected]}><Text style={styles.choiceText}>{value}</Text></Pressable>)}<PrimaryButton label="設定を提案" onPress={() => void saveRetryPolicy()} disabled={disabled || !allowNew || activeChatId === null || isBusy(`settings:${activeChatId ?? ''}:${retryCount}`)} /></View><Text style={styles.hint}>設定の変更は確認を経て反映されます。追加の画像生成は費用と理由を示して確認します。</Text></View>
      <FlatList data={allMessages} keyExtractor={(message) => message.id} style={styles.messages} contentContainerStyle={styles.messageContent}
        renderItem={({ item }) => <View style={[styles.bubble, item.role === 'user' ? styles.user : styles.assistant]}>
          <Text style={styles.role}>{item.role === 'user' ? 'あなた' : item.role === 'assistant' ? 'Lyra AI' : 'システム'}</Text><Text style={styles.message}>{item.text}</Text>
          {item.attachment_ids.map((id) => { const artifact = allArtifacts.find((candidate) => candidate.id === id); return artifact?.image_url ?
            <Pressable key={id} accessibilityLabel="添付画像を拡大" onPress={() => setPreviewUri(artifact.image_url)}><Image source={{ uri: artifact.thumbnail_url ?? artifact.image_url }} style={styles.candidate} /></Pressable>
            : <Text key={id} style={styles.hint}>画像を再表示するには会話を更新してください。</Text>; })}
        </View>}
        ListHeaderComponent={historyCursor === null ? null : <PrimaryButton label="以前の会話を読み込む" onPress={() => void loadOlder()} disabled={activeChatId === null || isBusy(`history:${activeChatId ?? ''}:${historyCursor}`)} />}
        ListFooterComponent={<RunList runs={allRuns} artifacts={allArtifacts} onAction={action} onAdopt={adopt} isBusy={isBusy} onPreview={setPreviewUri} />} />
      <View style={styles.composer}>{attachments.map((artifact) => <View key={artifact.id} style={styles.row}>{artifact.thumbnail_url ?? artifact.image_url ? <Image source={{ uri: artifact.thumbnail_url ?? artifact.image_url ?? '' }} style={styles.thumbnail} /> : <Text style={styles.hint}>画像を添付済み</Text>}<Pressable accessibilityRole="button" accessibilityLabel="添付画像を取り消す" onPress={() => setAttachments((current) => current.filter((currentArtifact) => currentArtifact.id !== artifact.id))} style={styles.choice}><Text style={styles.choiceText}>取り消す</Text></Pressable></View>)}<Text style={styles.hint}>添付画像の用途</Text><View style={styles.row}>{([['character', 'キャラ'], ['appearance', '服・髪・小物'], ['composition', '構図・ポーズ'], ['style', '画風・色味']] as const).map(([value, label]) => <Pressable key={value} disabled={!allowNew} onPress={() => setImagePurpose(value)} style={[styles.choice, imagePurpose === value && styles.choiceSelected]}><Text style={styles.choiceText}>{label}</Text></Pressable>)}</View><TextInput value={text} onChangeText={setText} placeholder="相談や編集したい内容を入力" placeholderTextColor={colors.muted} multiline style={styles.input} editable={!disabled && allowNew && activeChatId !== null} /><View style={styles.row}><PrimaryButton label="画像" onPress={() => void upload()} disabled={disabled || !allowNew || activeChatId === null || attachments.length >= 4 || isBusy(`upload:${activeChatId ?? ''}:${pendingUpload?.clientRequestId ?? ''}`)} /><PrimaryButton label="送信" onPress={() => void send()} disabled={disabled || !allowNew || activeChatId === null || (text.trim().length === 0 && attachments.length === 0) || isBusy(`send:${activeChatId ?? ''}:${text}:${attachments.map((artifact) => artifact.id).join(',')}`)} /></View></View>
    </View>
    <ImagePreviewModal language={language} uri={previewUri} onClose={() => setPreviewUri(null)} />
  </Screen>;
}

function AgentTargetPicker({ api, organizationId, workId, episodeId, language, value, onChange }: { api: { getEntities: (workId: string, organizationId?: string | null) => Promise<{ entities: { id: string; name: string }[] }>; getPages: (episodeId: string, organizationId?: string | null) => Promise<{ pages: { id: string; page_number: number }[] }>; getPanels: (pageId: string, organizationId?: string | null) => Promise<{ panels: { id: string; order: number }[] }> }; organizationId: string | null; workId: string | null; episodeId: string | null; language: 'ja' | 'en'; value: AgentContext; onChange: (next: AgentContext) => void }): React.JSX.Element | null {
  const entities = useQuery({ enabled: workId !== null, queryKey: ['agent-target-entities', organizationId, workId], queryFn: () => api.getEntities(workId ?? '', organizationId) });
  const pages = useQuery({ enabled: episodeId !== null, queryKey: ['agent-target-pages', organizationId, episodeId], queryFn: () => api.getPages(episodeId ?? '', organizationId) });
  const panels = useQuery({ enabled: value.page_id !== undefined, queryKey: ['agent-target-panels', organizationId, value.page_id], queryFn: () => api.getPanels(value.page_id ?? '', organizationId) });
  if (workId === null) return null;
  return <View style={styles.targets}><Text style={styles.hint}>会話の対象（任意）: 「このキャラ」「このコマ」を正しく指定できます。</Text><RecordPicker items={entities.data?.entities ?? []} selectedId={value.entity_id ?? null} emptyLabel="キャラを指定しない" helperText="キャラ" language={language} labelForItem={(item) => item.name} onSelect={(entityId) => onChange({ ...value, entity_id: entityId })} />{episodeId === null ? null : <RecordPicker items={pages.data?.pages ?? []} selectedId={value.page_id ?? null} emptyLabel="ページを指定しない" helperText="ページ" language={language} labelForItem={(item) => `${item.page_number}ページ`} onSelect={(pageId) => onChange({ ...value, page_id: pageId, panel_id: undefined })} />}{value.page_id === undefined ? null : <RecordPicker items={panels.data?.panels ?? []} selectedId={value.panel_id ?? null} emptyLabel="コマを指定しない" helperText="コマ" language={language} labelForItem={(item) => `${item.order}コマ目`} onSelect={(panelId) => onChange({ ...value, panel_id: panelId })} />}</View>;
}

function uniqueById<T extends { id: string }>(records: T[]): T[] { return [...new Map(records.map((record) => [record.id, record])).values()]; }

const stepStatusLabel: Record<string, string> = {
  pending: '未実行', running: '実行中', waiting_job: '画像生成待ち', completed: '完了',
  failed: '失敗', skipped: '未実行（スキップ）', cancelled: '中止',
  undo_completed: '元に戻しました', undo_conflict: '元に戻せません（競合）',
};

// Render persisted step receipts, including unexecuted steps after a partial
// failure. A run-level terminal label alone cannot describe which edits remain.
function RunProgress({ run }: { run: AgentRun }): React.JSX.Element {
  return <>
    {run.error === null ? null : <Text style={styles.error}>{run.error}</Text>}
    {[...run.steps].sort((left, right) => left.ordinal - right.ordinal).map((step) =>
      <View key={step.id}>
        <Text style={styles.hint}>{step.label}：{stepStatusLabel[step.status] ?? '状態を確認できません'}</Text>
        {step.error === null ? null : <Text style={styles.error}>{step.error}</Text>}
      </View>)}
  </>;
}

function RunList({ runs, artifacts, onAction, onAdopt, isBusy, onPreview }: { runs: AgentRun[]; artifacts: AgentArtifact[]; onAction: (run: AgentRun, kind: 'approve' | 'reject' | 'cancel' | 'undo') => Promise<void>; onAdopt: (artifact: AgentArtifact) => Promise<void>; isBusy: (operation: string) => boolean; onPreview: (uri: string) => void }): React.JSX.Element | null {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  if (runs.length === 0 && artifacts.length === 0) return null;
  const candidates = [...artifacts, ...runs.flatMap((run) => run.candidates)].filter((artifact, index, all) => artifact.kind === 'candidate' && artifact.status === 'candidate' && all.findIndex((item) => item.id === artifact.id) === index);
  return <View style={styles.runs}>{runs.map((run) => <View key={run.id} style={styles.run}><Text style={styles.role}>{statusLabel[run.status]}{run.wait_reason === 'additional_credit' ? '・追加費用の確認待ち' : ''}</Text><RunProgress run={run} />{run.proposal !== null ? <><Text style={styles.message}>{run.proposal.summary}</Text><Text style={styles.hint}>影響: {run.proposal.impact} / 費用: {run.proposal.amount_credits} クレジット</Text>{run.proposal.changes.map((change) => <View key={change.id}><Text style={styles.hint}>• {change.label}: {change.before_summary} → {change.after_summary}</Text>{change.change_details === undefined ? null : <><Pressable accessibilityRole="button" onPress={() => setExpanded((current) => { const next = new Set(current); if (next.has(change.id)) next.delete(change.id); else next.add(change.id); return next; })}><Text style={styles.detailToggle}>{expanded.has(change.id) ? '変更の詳細を閉じる' : '変更の詳細を表示'}</Text></Pressable>{expanded.has(change.id) ? <Text style={styles.details}>{formatChangeDetails(change.change_details)}</Text> : null}</>}</View>)}{run.proposal.outside_scope ? <Text style={styles.scopeWarning}>選択中の範囲外にも変更が含まれます。影響先を確認して承認してください。</Text> : null}<View style={styles.row}><PrimaryButton label="承認" onPress={() => void onAction(run, 'approve')} disabled={run.proposal.status !== 'pending' || isBusy(`decision:${run.proposal.id}:approve`)} /><PrimaryButton label="却下" onPress={() => void onAction(run, 'reject')} disabled={run.proposal.status !== 'pending' || isBusy(`decision:${run.proposal.id}:reject`)} /></View></> : null}<View style={styles.row}><PrimaryButton label="停止" onPress={() => void onAction(run, 'cancel')} disabled={!['queued', 'running', 'waiting_user', 'waiting_job'].includes(run.status) || isBusy(`cancel:${run.id}`)} />{run.can_undo ? <PrimaryButton label="元に戻す" onPress={() => void onAction(run, 'undo')} disabled={isBusy(`undo-preview:${run.id}`)} /> : null}</View></View>)}{candidates.map((artifact) => <View key={artifact.id} style={styles.run}>{artifact.image_url ? <Pressable onPress={() => onPreview(artifact.image_url ?? '')}><Image source={{ uri: artifact.image_url }} style={styles.candidate} /></Pressable> : null}<Text style={styles.hint}>生成候補（正式画像にはまだ反映されていません）・再生成 {artifact.regeneration_count} 回</Text>{artifact.review === null ? <Text style={styles.error}>画像確認中のため採用できません</Text> : artifact.review.issues.map((issue) => <Text key={issue} style={styles.error}>確認事項: {issue}</Text>)}<PrimaryButton label={artifact.review?.passed === false ? "課題を確認して採用" : "この候補を採用"} onPress={() => void onAdopt(artifact)} disabled={artifact.target_revision === null || artifact.image_url === null || artifact.review === null || isBusy(`adopt:${artifact.id}:${artifact.revision}:${artifact.target_revision ?? ''}`)} /></View>)}</View>;
}

function formatChangeDetails(raw: string): string {
  try { const parsed = JSON.parse(raw) as { '変更前'?: unknown; '変更内容'?: unknown }; return `変更前:\n${formatDetailsValue(parsed['変更前'])}\n\n変更内容:\n${formatDetailsValue(parsed['変更内容'])}`; } catch { return raw; }
}
function formatDetailsValue(value: unknown): string { return JSON.stringify(value, null, 2).replaceAll('entity_type', 'キャラクター種別').replaceAll('free_description', '説明').replaceAll('prompt_supplement', '補足プロンプト').replaceAll('structured_fields', '詳細設定').replaceAll('speech_profile', '話し方'); }

const styles = StyleSheet.create({ root: { flex: 1, gap: spacing.sm }, notice: { color: colors.muted, padding: spacing.md }, error: { color: '#ff9a9a', padding: spacing.md }, scopeWarning: { color: '#ffd479', fontWeight: '700', lineHeight: 20 }, policy: { borderColor: colors.border, borderWidth: 1, borderRadius: radius.sm, gap: spacing.xs, padding: spacing.sm }, undoPanel: { borderColor: colors.primary, borderWidth: 1, borderRadius: radius.sm, gap: spacing.xs, padding: spacing.sm }, policyText: { color: colors.ink, fontWeight: '700' }, hint: { color: colors.muted, fontSize: 12, lineHeight: 17 }, detailToggle: { color: colors.primary, fontSize: 12, fontWeight: '700', paddingVertical: 4 }, details: { color: colors.ink, fontFamily: 'monospace', fontSize: 12, lineHeight: 17 }, row: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }, choice: { borderColor: colors.border, borderWidth: 1, borderRadius: 14, minWidth: 28, padding: 6 }, choiceSelected: { borderColor: colors.primary, backgroundColor: 'rgba(229, 199, 107, 0.15)' }, choiceText: { color: colors.ink, textAlign: 'center' }, targets: { gap: spacing.xs }, messages: { flex: 1 }, messageContent: { gap: spacing.sm, paddingVertical: spacing.sm }, bubble: { borderRadius: radius.sm, padding: spacing.sm }, user: { backgroundColor: 'rgba(229, 199, 107, 0.13)' }, assistant: { backgroundColor: colors.surface }, role: { color: colors.primary, fontSize: 12, fontWeight: '700' }, message: { color: colors.ink, lineHeight: 20 }, composer: { borderTopColor: colors.border, borderTopWidth: 1, gap: spacing.xs, paddingTop: spacing.sm }, input: { borderColor: colors.border, borderWidth: 1, borderRadius: radius.sm, color: colors.ink, minHeight: 54, padding: spacing.sm }, thumbnail: { height: 48, width: 48, borderRadius: radius.sm }, runs: { gap: spacing.sm }, run: { backgroundColor: colors.surface, borderRadius: radius.sm, gap: spacing.xs, padding: spacing.sm }, candidate: { height: 180, width: '100%', borderRadius: radius.sm } });
