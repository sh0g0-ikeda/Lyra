import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { AppState, FlatList, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';

import { ImagePreviewModal } from '@/components/ImagePreviewModal';
import { PrimaryButton } from '@/components/PrimaryButton';
import { Screen } from '@/components/Screen';
import { AgentChoiceCards } from '@/components/agent/AgentChoiceCards';
import { AgentChatComposer } from '@/components/agent/AgentChatComposer';
import { AgentDownloadCards } from '@/components/agent/AgentDownloadCards';
import { OrihimeBalanceButton, OrihimeSettingsModal } from '@/components/agent/OrihimeWalletPanel';
import { useWorkspaceContextSelection } from '@/components/WorkspaceContextPicker';
import { colors, radius, spacing } from '@/constants/theme';
import { AgentApi, type AgentArtifact, type AgentChoiceCard, type AgentMessages, type AgentRequestTransport, type AgentRun, type AgentScope, type AgentUndoPreview } from '@/lib/agentApi';
import { ApiError } from '@/lib/api';
import { encodeUint8ArrayToBase64 } from '@/lib/encodeUint8ArrayToBase64';
import { t } from '@/lib/i18n';
import { OrihimeApi, type OrihimeRequestTransport } from '@/lib/orihimeApi';
import { prepareEntityReferenceImage } from '@/lib/prepareEntityReferenceImage';
import { useAppState } from '@/state/appState';
import type { MobileTabParamList } from '@/navigation/tabs';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const EDITOR_QUERY_FAMILIES = new Set(['works', 'work-detail', 'work-creation-metadata', 'chapters', 'episodes',
  'entities', 'entity-detail', 'entity-reference-set', 'entity-states', 'pages', 'page-detail',
  'page-generation-readiness', 'scenes', 'panels', 'frames', 'balance', 'jobs', 'job', 'active-resource-job']);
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
    return null;
  }, [context.selectedEpisodeId]);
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
  const { api: mobileApi, selection, language, updateSelection, sessionKey: clientSessionKey } = useAppState();
  const queryClient = useQueryClient();
  const lastSavedReceipt = useRef('');
  const context = useWorkspaceContextSelection();
  const organizationId = selection.organizationId;
  const agentApi = useMemo(() => {
    const transportOwner = mobileApi as unknown as { agentRequest: AgentRequestTransport };
    return new AgentApi(transportOwner.agentRequest.bind(transportOwner), organizationId);
  }, [mobileApi, organizationId]);
  const orihimeApi = useMemo(() => {
    const transportOwner = mobileApi as unknown as { agentRequest: OrihimeRequestTransport };
    return new OrihimeApi(transportOwner.agentRequest.bind(transportOwner), organizationId);
  }, [mobileApi, organizationId]);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<AgentArtifact[]>([]);
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [historyPages, setHistoryPages] = useState<{ cursor: string; data: AgentMessages }[]>([]);
  const [undoPreview, setUndoPreview] = useState<AgentUndoPreview | null>(null);
  const [selectedUndoChanges, setSelectedUndoChanges] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyActions, setBusyActions] = useState<Set<string>>(new Set());
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const activeChatIdRef = useRef<string | null>(null);
  const previousExecutionInProgress = useRef(false);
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
    return null;
  }, [context.selectedEpisodeId]);
  const route = useRoute<RouteProp<MobileTabParamList, 'Chat'>>();
  const navigation = useNavigation<BottomTabNavigationProp<MobileTabParamList, 'Chat'>>();
  const pushedChatId = route.params?.agentChatId;
  const capability = useQuery({ queryKey: ['agent-capabilities'], queryFn: () => agentApi.getCapabilities(), staleTime: 60_000 });
  const balance = useQuery({ queryKey: ['orihime-balance', organizationId], queryFn: () => orihimeApi.getBalance(), staleTime: 30_000 });
  const runtimeAvailable = capability.data?.enabled === true || capability.data?.drain_enabled === true;
  const chat = useQuery({ enabled: pushedChatId === undefined && runtimeAvailable && scope !== null, queryKey: ['agent-chat', organizationId, scope?.type, scope?.id], queryFn: () => agentApi.resolveChat(scope as AgentScope) });
  const pushedSelectionChanged = pushedChatId !== undefined && (pushedBaseline.organizationId !== selection.organizationId || pushedBaseline.workId !== selection.workId || pushedBaseline.chapterId !== selection.chapterId || pushedBaseline.episodeId !== selection.episodeId);
  // Do not leave even one interactive render that can submit into a stale push chat.
  const selectedChatId = pushedSelectionChanged ? undefined : pushedChatId ?? chat.data?.chat.id;
  const messages = useQuery({ enabled: selectedChatId !== undefined, queryKey: ['agent-messages', organizationId, selectedChatId], queryFn: () => agentApi.getMessages(selectedChatId ?? ''), refetchInterval: (query) => query.state.data?.runs.some((run) => ['queued', 'running', 'waiting_job', 'cancel_requested'].includes(run.status)) ? 3000 : 60_000, refetchIntervalInBackground: false });
  const activeChatId = selectedChatId ?? null;
  const chatUnavailable = [chat.error, messages.error].some((error) => error instanceof ApiError && error.status === 404);
  const chatWorkId = messages.data?.chat.work_id ?? chat.data?.chat.work_id ?? (pushedChatId === undefined ? context.selectedWorkId : null);
  // A deleted work intentionally loses chat access. Confirm the actor's durable
  // deletion receipt through the ordinary endpoint before presenting success.
  const deletedWorks = useQuery({
    queryKey: ['agent-work-deletions', organizationId, chatWorkId],
    enabled: chatUnavailable && chatWorkId !== null && chatWorkId !== undefined,
    queryFn: () => mobileApi.getWorkDeletions(organizationId), retry: false,
  });
  const acceptedDeletion = chatUnavailable ? deletedWorks.data?.deletions.find((deletion) => deletion.work_id === chatWorkId) : undefined;
  const allowNew = capability.data?.enabled === true;
  useEffect(() => {
    activeChatIdRef.current = activeChatId;
    return () => { activeChatIdRef.current = null; };
  }, [activeChatId]);
  useEffect(() => {
    if (pushedChatId === undefined || !pushedSelectionChanged) return;
    // Do not infer episode scope from a push. Only an explicit later selection
    // change clears the opaque chat route and permits a new scope resolution.
    navigation.setParams({ agentChatId: undefined, agentRunId: undefined });
  }, [navigation, pushedChatId, pushedSelectionChanged]);
  const allMessages = uniqueById([...historyPages.flatMap((page) => page.data.messages), ...(messages.data?.messages ?? [])]).sort((a, b) => a.sequence - b.sequence);
  const allRuns = uniqueById([...historyPages.flatMap((page) => page.data.runs), ...(messages.data?.runs ?? [])]);
  const allArtifacts = uniqueById([...historyPages.flatMap((page) => page.data.artifacts), ...(messages.data?.artifacts ?? []), ...allRuns.flatMap((run) => run.candidates)]);
  const allChoiceCards = uniqueById([...historyPages.flatMap((page) => page.data.choice_cards), ...(messages.data?.choice_cards ?? [])]);
  const allDownloads = uniqueById([...historyPages.flatMap((page) => page.data.downloads ?? []), ...(messages.data?.downloads ?? [])]);
  const savedReceipt = [
    ...allRuns.flatMap((run) => run.steps.filter((step) => ['completed', 'waiting_job', 'undo_completed', 'undo_conflict'].includes(step.status))
      .map((step) => `${run.id}:${step.id}:${step.status}`)),
    ...allArtifacts.filter((artifact) => artifact.status === 'adopted').map((artifact) => `${artifact.id}:${artifact.revision}`),
  ].sort().join('|');
  useEffect(() => {
    if (savedReceipt.length === 0 || lastSavedReceipt.current === savedReceipt) return;
    lastSavedReceipt.current = savedReceipt;
    // Editors remain mounted across tabs. Re-read saved results while their
    // existing draft/revision guards retain any concurrent unsaved local edits.
    void queryClient.invalidateQueries({ predicate: (query) => EDITOR_QUERY_FAMILIES.has(String(query.queryKey[0]))
      && query.queryKey[1] === clientSessionKey && query.queryKey.includes(organizationId ?? 'personal') });
  }, [clientSessionKey, organizationId, queryClient, savedReceipt]);
  const executionInProgress = allRuns.some((run) => ['queued', 'running', 'waiting_user', 'waiting_job', 'cancel_requested'].includes(run.status));
  useEffect(() => {
    const runJustFinished = previousExecutionInProgress.current && !executionInProgress;
    previousExecutionInProgress.current = executionInProgress;
    if (runJustFinished) void balance.refetch();
  }, [balance, executionInProgress]);
  const historyCursor = historyPages.length > 0 ? historyPages[historyPages.length - 1]?.data.next_cursor ?? null : messages.data?.next_cursor ?? null;
  const refresh = useCallback(async (expectedChatId = activeChatIdRef.current): Promise<void> => {
    if (expectedChatId === null) return;
    await Promise.all([...(pushedChatId === undefined ? [chat.refetch()] : []), messages.refetch(), balance.refetch()]);
    if (activeChatIdRef.current !== expectedChatId || historyPages.length === 0) return;
    const refreshed = await Promise.all(historyPages.map(async (page) => ({ cursor: page.cursor, data: await agentApi.getMessages(expectedChatId, page.cursor) })));
    if (activeChatIdRef.current !== expectedChatId) return;
    setHistoryPages((current) => current.map((page) => refreshed.find((fresh) => fresh.cursor === page.cursor) ?? page));
  }, [chat, messages, balance, agentApi, historyPages, pushedChatId]);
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
    if (!allowNew || chatUnavailable || executionInProgress || activeChatId === null || (text.trim().length === 0 && attachments.length === 0)) return;
    const chatId = activeChatId;
    const requestText = text;
    const requestAttachments = attachments;
    await mutation(`send:${chatId}:${requestText}:${requestAttachments.map((artifact) => artifact.id).join(',')}`, chatId, (clientRequestId) => agentApi.sendMessage(chatId, { client_request_id: clientRequestId, text: requestText, attachment_ids: requestAttachments.map((artifact) => artifact.id) }), () => { setText(''); setAttachments([]); });
  };
  const upload = async (): Promise<void> => {
    if (!allowNew || chatUnavailable || executionInProgress || activeChatId === null || attachments.length >= 4) return;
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
          uploadRequest = { chatId, clientRequestId: Crypto.randomUUID(), dataUrl: `data:${prepared.mimeType};base64,${encodeUint8ArrayToBase64(bytes)}`, purpose: 'composition' };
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
  const choiceBusy = useCallback((cardId: string): boolean => [...busyActions].some((operation) => operation.startsWith(`choice:${cardId}:`)), [busyActions]);
  const choose = async (card: AgentChoiceCard, optionId: string): Promise<void> => {
    const runForChoice = allRuns.find((run) => run.id === card.run_id);
    if (runForChoice === undefined || runForChoice.status !== 'waiting_user' || [...busyActionIds.current].some((operation) => operation.startsWith(`choice:${card.id}:`))) return;
    await mutation(`choice:${card.id}:${optionId}`, runForChoice.chat_id, (idempotencyKey) => agentApi.choice(card.id, { option_id: optionId, expected_version: card.version, choice_digest: card.digest, idempotency_key: idempotencyKey }));
  };
  const walletBusy = [...busyActions].some((operation) => operation.startsWith('wallet:'));
  const updateAutoCharge = async (enabled: boolean): Promise<void> => {
    if (activeChatId === null || balance.data === null || balance.data === undefined || !balance.data.can_manage_settings || [...busyActionIds.current].some((operation) => operation.startsWith('wallet:'))) return;
    await mutation(`wallet:settings:${enabled}`, activeChatId, (idempotencyKey) => orihimeApi.updateSettings({ auto_charge_enabled: enabled, idempotency_key: idempotencyKey }));
  };
  const charge = async (credits: number): Promise<void> => {
    if (activeChatId === null || balance.data === null || balance.data === undefined || !balance.data.can_charge || !Number.isInteger(credits) || credits < 1 || credits > 10 || [...busyActionIds.current].some((operation) => operation.startsWith('wallet:'))) return;
    await mutation(`wallet:charge:${credits}`, activeChatId, (idempotencyKey) => orihimeApi.charge({ credits, idempotency_key: idempotencyKey }));
  };
  const confirmUndo = async (): Promise<void> => { if (undoPreview === null || selectedUndoChanges.length === 0) return; const chatId = undoPreview.run_id === undefined ? null : activeChatIdRef.current; if (chatId === null) return; const selected = [...selectedUndoChanges].sort(); await mutation(`undo-confirm:${undoPreview.undo_id}:${undoPreview.digest}:${selected.join(',')}`, chatId, (idempotencyKey) => agentApi.undoConfirm(undoPreview.undo_id, { digest: undoPreview.digest, selected_change_ids: selected, idempotency_key: idempotencyKey }), () => { setUndoPreview(null); setSelectedUndoChanges([]); }); };
  const toggleUndoChange = (changeId: string): void => setSelectedUndoChanges((current) => current.includes(changeId) ? current.filter((id) => id !== changeId) : [...current, changeId]);
  const loadOlder = async (): Promise<void> => { if (activeChatId === null || historyCursor === null) return; const chatId = activeChatId; const cursor = historyCursor; await mutation(`history:${chatId}:${cursor}`, chatId, () => agentApi.getMessages(chatId, cursor), (older) => setHistoryPages((current) => current.some((page) => page.cursor === cursor) ? current : [...current, { cursor, data: older }])); };
  const disabled = capability.data === null || !runtimeAvailable;
  const error = capability.error ?? chat.error ?? messages.error;
  const linkedRunIds = new Set(allMessages.flatMap((message) => allRuns.filter((run) => run.request_message_id === message.id).map((run) => run.id)));
  const conversation = [...allMessages.map((message) => ({ kind: 'message' as const, sequence: message.sequence, message })), ...allRuns.filter((run) => !linkedRunIds.has(run.id)).map((run, index) => ({ kind: 'activity' as const, sequence: Number.MAX_SAFE_INTEGER - allRuns.length + index, run }))].sort((left, right) => left.sequence - right.sequence);
  const conversationList = useRef<FlatList<(typeof conversation)[number]>>(null);
  const followLatest = useRef(true);
  if (acceptedDeletion !== undefined) {
    const returnToWorks = async (): Promise<void> => {
      if (selection.workId === acceptedDeletion.work_id) {
        const allowed = await updateSelection({ workId: null, chapterId: null, episodeId: null, pageId: null, entityId: null }, { skipDirtyCheck: true });
        if (!allowed) return;
      }
      navigation.setParams({ agentChatId: undefined, agentRunId: undefined });
      navigation.navigate('Story');
    };
    return <Screen chrome="none" showHeader={false} title={t(language, 'navigation.chat')}><Text style={styles.notice}>作品の永久削除を受け付けました。削除の進行状況は作品一覧で確認できます。</Text><PrimaryButton label="作品一覧へ戻る" onPress={() => void returnToWorks()} /></Screen>;
  }
  const currentEpisode = context.episodes?.find((episode) => episode.id === scope?.id);
  const locationLabel = scope === null ? '話を選択してください' : currentEpisode?.title ?? '編集中の話';
  const composer = <AgentChatComposer text={text} onTextChange={setText} attachments={attachments} balance={balance.data}
    editable={!disabled && !chatUnavailable && !executionInProgress && allowNew && activeChatId !== null}
    attachDisabled={disabled || chatUnavailable || executionInProgress || !allowNew || activeChatId === null || attachments.length >= 4 || isBusy(`upload:${activeChatId ?? ''}:${pendingUpload?.clientRequestId ?? ''}`)}
    sendDisabled={disabled || chatUnavailable || executionInProgress || !allowNew || activeChatId === null || (text.trim().length === 0 && attachments.length === 0) || isBusy(`send:${activeChatId ?? ''}:${text}:${attachments.map((artifact) => artifact.id).join(',')}`)}
    onAttach={() => void upload()} onSend={() => void send()} onSettings={() => setSettingsOpen(true)}
    onRemoveAttachment={(id) => setAttachments((current) => current.filter((artifact) => artifact.id !== id))} />;
  return <Screen chrome="none" footer={composer} scroll={false} showHeader={false} title={t(language, 'navigation.chat')}><View style={styles.root}><View style={styles.locationHeader}><View><Text style={styles.hint}>現在の作業場所</Text><Text style={styles.locationLabel}>{locationLabel}</Text></View><OrihimeBalanceButton balance={balance.data} onPress={() => setSettingsOpen(true)} /></View>{scope === null ? <Text style={styles.notice}>エディタで話を選ぶと、その話専用の会話を開始できます。</Text> : null}{disabled ? <Text style={styles.notice}>このサーバーではチャット機能をまだ利用できません。編集・生成など既存の機能はそのまま使えます。</Text> : null}{error !== null && error !== undefined ? <Text style={styles.error}>{error instanceof ApiError ? error.message : 'チャットを読み込めませんでした。'}</Text> : null}{actionError === null ? null : <Text style={styles.error}>{actionError}</Text>}{!allowNew && !disabled ? <Text style={styles.notice}>新しい依頼は一時停止中です。進行中の会話の確認・承認・採用・停止は続けられます。</Text> : null}<FlatList ref={conversationList} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" scrollEventThrottle={100} maintainVisibleContentPosition={{ minIndexForVisible: 0 }} onScroll={({ nativeEvent }) => { followLatest.current = nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height - nativeEvent.contentOffset.y < 96; }} onContentSizeChange={() => { if (followLatest.current) conversationList.current?.scrollToEnd({ animated: false }); }} ListFooterComponent={<AgentDownloadCards downloads={allDownloads} />} data={conversation} keyExtractor={(item) => item.kind === 'message' ? item.message.id : `activity-${item.run.id}`} style={styles.messages} contentContainerStyle={styles.messageContent} renderItem={({ item }) => item.kind === 'activity' ? <View style={styles.assistant}><RunList runs={[item.run]} artifacts={allArtifacts} choices={allChoiceCards} onAction={action} onAdopt={adopt} onChoose={choose} isBusy={isBusy} isChoiceBusy={choiceBusy} onPreview={setPreviewUri} /></View> : <View style={[styles.bubble, item.message.role === 'user' ? styles.user : styles.assistant]}><Text style={styles.role}>{item.message.role === 'user' ? 'あなた' : item.message.role === 'assistant' ? 'Orihime' : 'システム'}</Text><Text style={styles.message}>{item.message.text}</Text>{item.message.attachment_ids.map((artifactId) => { const artifact = allArtifacts.find((candidate) => candidate.id === artifactId); return artifact?.image_url ? <Pressable key={artifactId} accessibilityLabel="添付画像を拡大" onPress={() => setPreviewUri(artifact.image_url)}><Image source={{ uri: artifact.thumbnail_url ?? artifact.image_url }} style={styles.candidate} /></Pressable> : <Text key={artifactId} style={styles.hint}>画像を再表示するには会話を更新してください。</Text>; })}<RunList runs={allRuns.filter((run) => run.request_message_id === item.message.id)} artifacts={allArtifacts} choices={allChoiceCards} onAction={action} onAdopt={adopt} onChoose={choose} isBusy={isBusy} isChoiceBusy={choiceBusy} onPreview={setPreviewUri} /></View>} ListEmptyComponent={<Text style={styles.empty}>ここから、物語やキャラクターについて話しかけてください。</Text>} ListHeaderComponent={historyCursor === null ? null : <PrimaryButton label="以前の会話を読み込む" onPress={() => void loadOlder()} disabled={activeChatId === null || isBusy(`history:${activeChatId ?? ''}:${historyCursor}`)} />} /></View>{undoPreview === null ? null : <View style={styles.undoPanel}><Text style={styles.policyText}>元に戻す内容を確認</Text>{undoPreview.changes.map((change) => change.status === 'safe' ? <Pressable key={change.change_id} accessibilityRole="checkbox" accessibilityState={{ checked: selectedUndoChanges.includes(change.change_id) }} onPress={() => toggleUndoChange(change.change_id)} style={[styles.choice, selectedUndoChanges.includes(change.change_id) && styles.choiceSelected]}><Text style={styles.choiceText}>{selectedUndoChanges.includes(change.change_id) ? '✓ ' : ''}{change.label}</Text></Pressable> : <Text key={change.change_id} style={styles.error}>競合のため戻せません: {change.label}{change.reason === null ? '' : `（${change.reason}）`}</Text>)}<View style={styles.row}><PrimaryButton label="選択した変更を戻す" onPress={() => void confirmUndo()} disabled={selectedUndoChanges.length === 0 || isBusy(`undo-confirm:${undoPreview.undo_id}:${undoPreview.digest}:${[...selectedUndoChanges].sort().join(',')}`)} /><PrimaryButton label="取り消し" onPress={() => { setUndoPreview(null); setSelectedUndoChanges([]); }} /></View></View>}<OrihimeSettingsModal balance={balance.data} busy={walletBusy} onCharge={(credits) => void charge(credits)} onClose={() => setSettingsOpen(false)} onUpdateAutoCharge={(enabled) => void updateAutoCharge(enabled)} visible={settingsOpen} /><ImagePreviewModal language={language} uri={previewUri} onClose={() => setPreviewUri(null)} /></Screen>;
}

function uniqueById<T extends { id: string }>(records: T[]): T[] { return [...new Map(records.map((record) => [record.id, record])).values()]; }

function approvalChangeSummary(change: { label: string; before_summary: string; after_summary: string }): string {
  const summaries = [change.before_summary, change.after_summary];
  if (summaries.some((value) => /^[\s]*[\[{]/u.test(value))) return change.label;
  return `${change.label}: ${change.before_summary} → ${change.after_summary}`;
}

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

function RunList({ runs, artifacts, choices, onAction, onAdopt, onChoose, isBusy, isChoiceBusy, onPreview }: { runs: AgentRun[]; artifacts: AgentArtifact[]; choices: AgentChoiceCard[]; onAction: (run: AgentRun, kind: 'approve' | 'reject' | 'cancel' | 'undo') => Promise<void>; onAdopt: (artifact: AgentArtifact) => Promise<void>; onChoose: (card: AgentChoiceCard, optionId: string) => Promise<void>; isBusy: (operation: string) => boolean; isChoiceBusy: (cardId: string) => boolean; onPreview: (uri: string) => void }): React.JSX.Element | null {
  if (runs.length === 0) return null;
  const runIds = new Set(runs.map((run) => run.id));
  const candidates = [...artifacts.filter((artifact) => artifact.run_id !== null && runIds.has(artifact.run_id)), ...runs.flatMap((run) => run.candidates)]
    .filter((artifact, index, all) => artifact.kind === 'candidate' && all.findIndex((item) => item.id === artifact.id) === index);
  return <View style={styles.runs}>{runs.map((run) => { const running = ['queued', 'running', 'waiting_job', 'cancel_requested'].includes(run.status); return <View key={run.id} style={styles.run}>{running ? <Text style={styles.role}>…</Text> : <><Text style={styles.role}>{statusLabel[run.status]}</Text>{['failed', 'partially_completed', 'cancelled'].includes(run.status) ? <RunProgress run={run} /> : null}</>}<AgentChoiceCards cards={choices.filter((card) => card.run_id === run.id)} busy={isChoiceBusy} onChoose={(card, optionId) => void onChoose(card, optionId)} runStatus={run.status} />{!running && run.proposal?.status === 'pending' ? <><Text style={styles.message}>{run.proposal.summary}</Text><Text style={styles.hint}>影響: {run.proposal.impact} / 費用: {run.proposal.amount_credits} クレジット</Text>{run.proposal.changes.map((change) => <Text key={change.id} style={styles.hint}>• {approvalChangeSummary(change)}</Text>)}{run.proposal.outside_scope ? <Text style={styles.scopeWarning}>選択中の範囲外にも変更が含まれます。影響先を確認して承認してください。</Text> : null}<View style={styles.row}><PrimaryButton label="承認" onPress={() => void onAction(run, 'approve')} disabled={run.proposal.status !== 'pending' || isBusy(`decision:${run.proposal.id}:approve`)} /><PrimaryButton label="却下" onPress={() => void onAction(run, 'reject')} disabled={run.proposal.status !== 'pending' || isBusy(`decision:${run.proposal.id}:reject`)} /></View></> : null}<View style={styles.row}>{['queued', 'running', 'waiting_user', 'waiting_job', 'cancel_requested'].includes(run.status) ? <PrimaryButton label="停止" onPress={() => void onAction(run, 'cancel')} disabled={run.status === 'cancel_requested' || isBusy(`cancel:${run.id}`)} /> : null}{run.can_undo ? <PrimaryButton label="元に戻す" onPress={() => void onAction(run, 'undo')} disabled={isBusy(`undo-preview:${run.id}`)} /> : null}</View></View>; })}{candidates.map((artifact) => <View key={artifact.id} style={styles.run}>{artifact.image_url ? <Pressable accessibilityLabel={artifact.status === 'candidate' ? '生成候補を拡大' : '生成画像を拡大'} onPress={() => onPreview(artifact.image_url ?? '')}><Image source={{ uri: artifact.image_url }} style={styles.candidate} /></Pressable> : null}<Text style={styles.hint}>{artifact.status === 'adopted' ? '採用済みの生成画像' : artifact.status === 'discarded' ? '生成画像（利用終了）' : '生成候補（正式画像にはまだ反映されていません）'}・再生成 {artifact.regeneration_count} 回</Text>{artifact.review === null ? <Text style={styles.error}>画像確認中のため採用できません</Text> : artifact.review.issues.map((issue) => <Text key={issue} style={styles.error}>確認事項: {issue}</Text>)}{artifact.status === 'candidate' ? <PrimaryButton label={artifact.review?.passed === false ? "課題を確認して採用" : "この候補を採用"} onPress={() => void onAdopt(artifact)} disabled={artifact.target_revision === null || artifact.image_url === null || artifact.review === null || isBusy(`adopt:${artifact.id}:${artifact.revision}:${artifact.target_revision ?? ''}`)} /> : null}</View>)}</View>;
}

const styles = StyleSheet.create({ root: { flex: 1, gap: spacing.sm }, notice: { color: colors.muted, padding: spacing.md }, error: { color: '#ff9a9a', padding: spacing.md }, scopeWarning: { color: '#ffd479', fontWeight: '700', lineHeight: 20 }, undoPanel: { borderColor: colors.primary, borderWidth: 1, borderRadius: radius.sm, gap: spacing.xs, padding: spacing.sm }, policyText: { color: colors.ink, fontWeight: '700' }, hint: { color: colors.muted, fontSize: 12, lineHeight: 17 }, row: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }, choice: { borderColor: colors.border, borderWidth: 1, borderRadius: 14, minWidth: 28, padding: 6 }, choiceSelected: { borderColor: colors.primary, backgroundColor: 'rgba(229, 199, 107, 0.15)' }, choiceText: { color: colors.ink, textAlign: 'center' }, messages: { flex: 1, minHeight: 0 }, messageContent: { gap: spacing.sm, paddingVertical: spacing.sm }, bubble: { borderRadius: radius.sm, padding: spacing.sm }, user: { backgroundColor: 'rgba(229, 199, 107, 0.13)' }, assistant: { backgroundColor: colors.surface, borderRadius: radius.sm, padding: spacing.sm }, role: { color: colors.primary, fontSize: 12, fontWeight: '700' }, message: { color: colors.ink, lineHeight: 20 }, composer: { gap: spacing.xs }, composerRow: { alignItems: 'flex-end', flexDirection: 'row', gap: spacing.xs }, input: { borderColor: colors.border, borderWidth: 1, borderRadius: radius.sm, color: colors.ink, flex: 1, minHeight: 48, padding: spacing.sm }, thumbnail: { height: 48, width: 48, borderRadius: radius.sm }, runs: { gap: spacing.sm }, run: { backgroundColor: colors.surface, borderRadius: radius.sm, gap: spacing.xs, padding: spacing.sm }, candidate: { height: 180, width: '100%', borderRadius: radius.sm }, attachButton: { alignItems: 'center', borderColor: colors.border, borderRadius: radius.sm, borderWidth: 1, height: 48, justifyContent: 'center', width: 48 }, attachLabel: { color: colors.primary, fontSize: 28, lineHeight: 28 }, empty: { color: colors.muted, padding: spacing.md, textAlign: 'center' }, locationHeader: { alignItems: 'center', borderBottomColor: colors.border, borderBottomWidth: 1, flexDirection: 'row', justifyContent: 'space-between', paddingBottom: spacing.sm }, locationLabel: { color: colors.ink, fontWeight: '700' } });
