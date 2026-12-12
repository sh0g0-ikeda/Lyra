import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Crypto from "expo-crypto";
import * as ImagePicker from "expo-image-picker";
import {
  AppState,
  FlatList,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useNavigation,
  useRoute,
  type RouteProp,
} from "@react-navigation/native";
import type { BottomTabNavigationProp } from "@react-navigation/bottom-tabs";

import { ImagePreviewModal } from "@/components/ImagePreviewModal";
import { PrimaryButton } from "@/components/PrimaryButton";
import { Screen } from "@/components/Screen";
import { AgentChoiceCards } from "@/components/agent/AgentChoiceCards";
import { AgentChatComposer } from "@/components/agent/AgentChatComposer";
import { AgentDownloadCards } from "@/components/agent/AgentDownloadCards";
import { AgentTypingIndicator } from "@/components/agent/AgentTypingIndicator";
import { canAdoptCandidateForRun } from "@/components/agent/adoptionEligibility";
import { restorePrependOffset } from "@/components/agent/chatScrollAnchor";
import { orihimeAvatar } from "@/components/agent/OrihimeAvatar";
import {
  OrihimeBalanceButton,
  OrihimeSettingsModal,
} from "@/components/agent/OrihimeWalletPanel";
import { presentAssistantText } from "@/components/agent/presentAssistantText";
import { useWorkspaceContextSelection } from "@/components/WorkspaceContextPicker";
import { colors, radius, spacing } from "@/constants/theme";
import {
  AgentApi,
  type AgentArtifact,
  type AgentChoiceCard,
  type AgentMessages,
  type AgentRequestTransport,
  type AgentRun,
  type AgentScope,
  type AgentUndoPreview,
} from "@/lib/agentApi";
import { ApiError } from "@/lib/api";
import { encodeUint8ArrayToBase64 } from "@/lib/encodeUint8ArrayToBase64";
import { t } from "@/lib/i18n";
import { OrihimeApi, type OrihimeRequestTransport } from "@/lib/orihimeApi";
import { prepareEntityReferenceImage } from "@/lib/prepareEntityReferenceImage";
import { useAppState } from "@/state/appState";
import type { MobileTabParamList } from "@/navigation/tabs";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const EDITOR_QUERY_FAMILIES = new Set([
  "works",
  "work-detail",
  "work-creation-metadata",
  "chapters",
  "episodes",
  "entities",
  "entity-detail",
  "entity-reference-set",
  "entity-states",
  "pages",
  "page-detail",
  "page-generation-readiness",
  "scenes",
  "panels",
  "frames",
  "balance",
  "jobs",
  "job",
  "active-resource-job",
]);
const statusLabel: Record<AgentRun["status"], string> = {
  queued: "順番待ち",
  running: "作業中",
  waiting_user: "確認待ち",
  waiting_job: "生成待ち",
  cancel_requested: "停止を依頼しました",
  completed: "完了",
  partially_completed: "一部完了",
  failed: "失敗",
  cancelled: "停止済み",
};
type PendingUpload = {
  chatId: string;
  clientRequestId: string;
  dataUrl: string;
  purpose: "character" | "appearance" | "composition" | "style";
};

// Design: each user mutation keeps one client id until the server acknowledges
// it. Completion is applied only while that chat remains selected, so a slow
// mutation, cursor refresh, or expiring signed URL never contaminates another chat.

/** Additive chat tab; all edit approval and charge binding remains server authoritative. */
export function AgentChatScreen(): React.JSX.Element {
  const { api: mobileApi, selection } = useAppState();
  const context = useWorkspaceContextSelection();
  const organizationId = selection.organizationId;
  const agentApi = useMemo(() => {
    const transportOwner = mobileApi as unknown as {
      agentRequest: AgentRequestTransport;
    };
    return new AgentApi(
      transportOwner.agentRequest.bind(transportOwner),
      organizationId,
    );
  }, [mobileApi, organizationId]);
  const scope = useMemo<AgentScope | null>(() => {
    if (context.selectedEpisodeId !== null)
      return { type: "episode", id: context.selectedEpisodeId };
    return null;
  }, [context.selectedEpisodeId]);
  const route = useRoute<RouteProp<MobileTabParamList, "Chat">>();
  const pushedChatId = route.params?.agentChatId;
  const capability = useQuery({
    queryKey: ["agent-capabilities"],
    queryFn: () => agentApi.getCapabilities(),
    staleTime: 60_000,
  });
  // A push identifies an existing chat. Never resolve the picker scope until that
  // route is cleared: resolving here would create an unrelated work chat.
  const runtimeAvailable =
    capability.data?.enabled === true ||
    capability.data?.drain_enabled === true;
  const chat = useQuery({
    enabled: pushedChatId === undefined && runtimeAvailable && scope !== null,
    queryKey: ["agent-chat", organizationId, scope?.type, scope?.id],
    queryFn: () => agentApi.resolveChat(scope as AgentScope),
  });
  const sessionKey = pushedChatId ?? chat.data?.chat.id ?? "unselected";
  return <AgentChatSession key={sessionKey} />;
}

/** The key from AgentChatScreen remounts this stateful body per chat. This avoids
 * synchronously resetting draft/history on a scope change while retaining an
 * async completion fence inside each independently mounted chat session. */
function AgentChatSession(): React.JSX.Element {
  const {
    api: mobileApi,
    selection,
    language,
    updateSelection,
    sessionKey: clientSessionKey,
  } = useAppState();
  const queryClient = useQueryClient();
  const lastSavedReceipt = useRef("");
  const context = useWorkspaceContextSelection();
  const organizationId = selection.organizationId;
  const agentApi = useMemo(() => {
    const transportOwner = mobileApi as unknown as {
      agentRequest: AgentRequestTransport;
    };
    return new AgentApi(
      transportOwner.agentRequest.bind(transportOwner),
      organizationId,
    );
  }, [mobileApi, organizationId]);
  const orihimeApi = useMemo(() => {
    const transportOwner = mobileApi as unknown as {
      agentRequest: OrihimeRequestTransport;
    };
    return new OrihimeApi(
      transportOwner.agentRequest.bind(transportOwner),
      organizationId,
    );
  }, [mobileApi, organizationId]);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<AgentArtifact[]>([]);
  const [submittedRun, setSubmittedRun] = useState<AgentRun | null>(null);
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [previewOrihime, setPreviewOrihime] = useState(false);
  const [historyPages, setHistoryPages] = useState<
    { cursor: string; data: AgentMessages }[]
  >([]);
  const [undoPreview, setUndoPreview] = useState<AgentUndoPreview | null>(null);
  const [selectedUndoChanges, setSelectedUndoChanges] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyActions, setBusyActions] = useState<Set<string>>(new Set());
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(
    null,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [staleAdoptionKeys, setStaleAdoptionKeys] = useState<Set<string>>(
    new Set(),
  );
  const [preflightingAdoptionKeys, setPreflightingAdoptionKeys] = useState<
    Set<string>
  >(new Set());
  const preflightAdoptionKeyRefs = useRef(new Set<string>());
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
    if (context.selectedEpisodeId !== null)
      return { type: "episode", id: context.selectedEpisodeId };
    return null;
  }, [context.selectedEpisodeId]);
  const route = useRoute<RouteProp<MobileTabParamList, "Chat">>();
  const navigation =
    useNavigation<BottomTabNavigationProp<MobileTabParamList, "Chat">>();
  const pushedChatId = route.params?.agentChatId;
  const capability = useQuery({
    queryKey: ["agent-capabilities"],
    queryFn: () => agentApi.getCapabilities(),
    staleTime: 60_000,
  });
  const balance = useQuery({
    queryKey: ["orihime-balance", organizationId],
    queryFn: () => orihimeApi.getBalance(),
    staleTime: 30_000,
  });
  const runtimeAvailable =
    capability.data?.enabled === true ||
    capability.data?.drain_enabled === true;
  const chat = useQuery({
    enabled: pushedChatId === undefined && runtimeAvailable && scope !== null,
    queryKey: ["agent-chat", organizationId, scope?.type, scope?.id],
    queryFn: () => agentApi.resolveChat(scope as AgentScope),
  });
  const pushedSelectionChanged =
    pushedChatId !== undefined &&
    (pushedBaseline.organizationId !== selection.organizationId ||
      pushedBaseline.workId !== selection.workId ||
      pushedBaseline.chapterId !== selection.chapterId ||
      pushedBaseline.episodeId !== selection.episodeId);
  // Do not leave even one interactive render that can submit into a stale push chat.
  const selectedChatId = pushedSelectionChanged
    ? undefined
    : (pushedChatId ?? chat.data?.chat.id);
  const messages = useQuery({
    enabled: selectedChatId !== undefined,
    queryKey: ["agent-messages", organizationId, selectedChatId],
    queryFn: () => agentApi.getMessages(selectedChatId ?? ""),
    refetchInterval: (query) =>
      query.state.data?.runs.some((run) =>
        ["queued", "running", "waiting_job", "cancel_requested"].includes(
          run.status,
        ),
      )
        ? 3000
        : 60_000,
    refetchIntervalInBackground: false,
  });
  const activeChatId = selectedChatId ?? null;
  const chatUnavailable = [chat.error, messages.error].some(
    (error) => error instanceof ApiError && error.status === 404,
  );
  const chatWorkId =
    messages.data?.chat.work_id ??
    chat.data?.chat.work_id ??
    (pushedChatId === undefined ? context.selectedWorkId : null);
  // A deleted work intentionally loses chat access. Confirm the actor's durable
  // deletion receipt through the ordinary endpoint before presenting success.
  const deletedWorks = useQuery({
    queryKey: ["agent-work-deletions", organizationId, chatWorkId],
    enabled: chatUnavailable && chatWorkId !== null && chatWorkId !== undefined,
    queryFn: () => mobileApi.getWorkDeletions(organizationId),
    retry: false,
  });
  const acceptedDeletion = chatUnavailable
    ? deletedWorks.data?.deletions.find(
        (deletion) => deletion.work_id === chatWorkId,
      )
    : undefined;
  const allowNew = capability.data?.enabled === true;
  useEffect(() => {
    activeChatIdRef.current = activeChatId;
    return () => {
      activeChatIdRef.current = null;
    };
  }, [activeChatId]);
  useEffect(() => {
    if (pushedChatId === undefined || !pushedSelectionChanged) return;
    // Do not infer episode scope from a push. Only an explicit later selection
    // change clears the opaque chat route and permits a new scope resolution.
    navigation.setParams({ agentChatId: undefined, agentRunId: undefined });
  }, [navigation, pushedChatId, pushedSelectionChanged]);
  const allMessages = uniqueById([
    ...historyPages.flatMap((page) => page.data.messages),
    ...(messages.data?.messages ?? []),
  ]).sort((a, b) => a.sequence - b.sequence);
  const allRuns = uniqueById([
    ...historyPages.flatMap((page) => page.data.runs),
    ...(messages.data?.runs ?? []),
  ]);
  const effectiveRuns = allRuns.map((run) => {
    if (submittedRun === null || run.id !== submittedRun.id) return run;
    if (submittedRun.state_version > run.state_version) return submittedRun;
    if (submittedRun.state_version < run.state_version) return run;
    return submittedRun.updated_at > run.updated_at ? submittedRun : run;
  });
  const runsForComposer =
    submittedRun === null || allRuns.some((run) => run.id === submittedRun.id)
      ? effectiveRuns
      : [...effectiveRuns, submittedRun];
  const latestActiveRun = runsForComposer
    .filter(
      (run) =>
        run.chat_id === activeChatId &&
        [
          "queued",
          "running",
          "waiting_user",
          "waiting_job",
          "cancel_requested",
        ].includes(run.status),
    )
    .sort((left, right) => right.updated_at.localeCompare(left.updated_at))[0];
  const allArtifacts = uniqueById([
    ...historyPages.flatMap((page) => page.data.artifacts),
    ...(messages.data?.artifacts ?? []),
    ...allRuns.flatMap((run) => run.candidates),
  ]);
  const allChoiceCards = uniqueById([
    ...historyPages.flatMap((page) => page.data.choice_cards),
    ...(messages.data?.choice_cards ?? []),
  ]);
  const allDownloads = uniqueById([
    ...historyPages.flatMap((page) => page.data.downloads ?? []),
    ...(messages.data?.downloads ?? []),
  ]);
  const savedReceipt = [
    ...allRuns.flatMap((run) =>
      run.steps
        .filter((step) =>
          [
            "completed",
            "waiting_job",
            "undo_completed",
            "undo_conflict",
          ].includes(step.status),
        )
        .map((step) => `${run.id}:${step.id}:${step.status}`),
    ),
    ...allArtifacts
      .filter((artifact) => artifact.status === "adopted")
      .map((artifact) => `${artifact.id}:${artifact.revision}`),
  ]
    .sort()
    .join("|");
  useEffect(() => {
    if (savedReceipt.length === 0 || lastSavedReceipt.current === savedReceipt)
      return;
    lastSavedReceipt.current = savedReceipt;
    // Editors remain mounted across tabs. Re-read saved results while their
    // existing draft/revision guards retain any concurrent unsaved local edits.
    void queryClient.invalidateQueries({
      predicate: (query) =>
        EDITOR_QUERY_FAMILIES.has(String(query.queryKey[0])) &&
        query.queryKey[1] === clientSessionKey &&
        query.queryKey.includes(organizationId ?? "personal"),
    });
  }, [clientSessionKey, organizationId, queryClient, savedReceipt]);
  const clarificationChoice = [...allChoiceCards]
    .filter(
      (card) =>
        card.answered !== true &&
        effectiveRuns.some(
          (run) =>
            run.id === card.run_id &&
            run.status === "waiting_user" &&
            run.wait_reason === "clarification",
        ),
    )
    .sort((left, right) => {
      const leftSequence = left.message_id === undefined ? -1 : allMessages.find((message) => message.id === left.message_id)?.sequence ?? -1;
      const rightSequence = right.message_id === undefined ? -1 : allMessages.find((message) => message.id === right.message_id)?.sequence ?? -1;
      return rightSequence - leftSequence || right.version - left.version || right.id.localeCompare(left.id);
    })[0];
  const executionInProgress = runsForComposer.some(
    (run) =>
      ["queued", "running", "waiting_job", "cancel_requested"].includes(
        run.status,
      ) ||
      (run.status === "waiting_user" &&
        run.wait_reason !== "clarification" &&
        run.wait_reason !== "image_adoption" &&
        !hasReadyRegenerationApprovalCandidate(run, allArtifacts)),
  );
  const composerSubmitting = [...busyActions].some(
    (operation) =>
      operation.startsWith("send:") || operation.startsWith("choice-reply:"),
  );
  const clarificationHasText =
    clarificationChoice !== undefined && text.trim().length > 0;
  const composerShowsStop =
    composerSubmitting ||
    (latestActiveRun !== undefined &&
      isRunStopEligible(latestActiveRun, allArtifacts) &&
      !clarificationHasText);
  useEffect(() => {
    const runJustFinished =
      previousExecutionInProgress.current && !executionInProgress;
    previousExecutionInProgress.current = executionInProgress;
    if (runJustFinished) void balance.refetch();
  }, [balance, executionInProgress]);
  const historyCursor =
    historyPages.length > 0
      ? (historyPages[historyPages.length - 1]?.data.next_cursor ?? null)
      : (messages.data?.next_cursor ?? null);
  const refresh = useCallback(
    async (expectedChatId = activeChatIdRef.current): Promise<void> => {
      if (expectedChatId === null) return;
      await Promise.all([
        ...(pushedChatId === undefined ? [chat.refetch()] : []),
        messages.refetch(),
        balance.refetch(),
      ]);
      if (
        activeChatIdRef.current !== expectedChatId ||
        historyPages.length === 0
      )
        return;
      const refreshed = await Promise.all(
        historyPages.map(async (page) => ({
          cursor: page.cursor,
          data: await agentApi.getMessages(expectedChatId, page.cursor),
        })),
      );
      if (activeChatIdRef.current !== expectedChatId) return;
      setHistoryPages((current) =>
        current.map(
          (page) =>
            refreshed.find((fresh) => fresh.cursor === page.cursor) ?? page,
        ),
      );
    },
    [chat, messages, balance, agentApi, historyPages, pushedChatId],
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active")
        void refresh().catch(() => {
          if (activeChatIdRef.current !== null)
            setActionError(
              "会話の更新に失敗しました。もう一度お試しください。",
            );
        });
    });
    return () => subscription.remove();
  }, [refresh]);
  const mutation = useCallback(
    async <T,>(
      operation: string,
      chatId: string,
      work: (idempotencyKey: string) => Promise<T>,
      onSuccess?: (result: T) => boolean | void,
      onError?: (
        error: unknown,
      ) => Promise<boolean | "reconciled"> | boolean | "reconciled",
    ): Promise<void> => {
      if (busyActionIds.current.has(operation)) return;
      busyActionIds.current.add(operation);
      setBusyActions((current) => new Set(current).add(operation));
      const idempotencyKey =
        idempotencyKeys.current.get(operation) ?? Crypto.randomUUID();
      idempotencyKeys.current.set(operation, idempotencyKey);
      try {
        const result = await work(idempotencyKey);
        idempotencyKeys.current.delete(operation);
        if (activeChatIdRef.current !== chatId) return;
        setActionError(null);
        setActionNotice(null);
        const skipRefresh = onSuccess?.(result) === true;
        if (!skipRefresh) await refresh(chatId);
      } catch (error) {
        const handled = await onError?.(error);
        if (activeChatIdRef.current === chatId) {
          if (handled === "reconciled") {
            setActionError(null);
            return;
          }
          setActionNotice(null);
          setActionError(
            handled
              ? "この候補はすでに更新されています。会話を更新して別の候補を確認してください。"
              : error instanceof ApiError
              ? error.message
              : "通信に失敗しました。もう一度お試しください。",
          );
        }
      } finally {
        busyActionIds.current.delete(operation);
        if (activeChatIdRef.current === chatId)
          setBusyActions((current) => {
            const next = new Set(current);
            next.delete(operation);
            return next;
          });
      }
    },
    [refresh],
  );
  const isBusy = useCallback(
    (operation: string): boolean => busyActions.has(operation),
    [busyActions],
  );
  const send = async (): Promise<void> => {
    if (
      chatUnavailable ||
      executionInProgress ||
      activeChatId === null ||
      (text.trim().length === 0 && attachments.length === 0)
    )
      return;
    const chatId = activeChatId;
    const requestText = text.trim();
    const requestAttachments = attachments;
    if (clarificationChoice !== undefined) {
      if (requestAttachments.length > 0 || requestText.trim().length === 0)
        return;
      if (isChoiceActionBusy(clarificationChoice.id)) return;
      await mutation(
        `choice-reply:${clarificationChoice.id}:${requestText}`,
        chatId,
        (idempotencyKey) =>
          agentApi.replyToChoice(clarificationChoice.id, {
            text: requestText,
            expected_version: clarificationChoice.version,
            choice_digest: clarificationChoice.digest,
            idempotency_key: idempotencyKey,
          }),
        (result) => {
          setSubmittedRun(result.run);
          setText("");
        },
      );
      return;
    }
    if (!allowNew) return;
    await mutation(
      `send:${chatId}:${requestText}:${requestAttachments.map((artifact) => artifact.id).join(",")}`,
      chatId,
      (clientRequestId) =>
        agentApi.sendMessage(chatId, {
          client_request_id: clientRequestId,
          text: requestText,
          attachment_ids: requestAttachments.map((artifact) => artifact.id),
        }),
      (result) => {
        setSubmittedRun(result.run);
        setText("");
        setAttachments([]);
      },
    );
  };
  const upload = async (): Promise<void> => {
    if (
      !allowNew ||
      clarificationChoice !== undefined ||
      chatUnavailable ||
      executionInProgress ||
      activeChatId === null ||
      attachments.length >= 4
    )
      return;
    const chatId = activeChatId;
    let uploadRequest = pendingUpload?.chatId === chatId ? pendingUpload : null;
    try {
      if (uploadRequest === null) {
        const picked = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ["images"],
          quality: 0.85,
          allowsEditing: false,
        });
        if (picked.canceled) return;
        const asset = picked.assets[0];
        if (asset === undefined) return;
        if (activeChatIdRef.current !== chatId) return;
        const prepared = await prepareEntityReferenceImage(asset.uri);
        try {
          const bytes = await prepared.file.readBytes();
          if (activeChatIdRef.current !== chatId) return;
          if (
            bytes.length !== prepared.sizeBytes ||
            bytes.length > MAX_UPLOAD_BYTES
          ) {
            setActionError("画像は5MB以下を選択してください。");
            return;
          }
          uploadRequest = {
            chatId,
            clientRequestId: Crypto.randomUUID(),
            dataUrl: `data:${prepared.mimeType};base64,${encodeUint8ArrayToBase64(bytes)}`,
            purpose: "composition",
          };
        } finally {
          prepared.dispose();
        }
        if (activeChatIdRef.current !== chatId) return;
        setPendingUpload(uploadRequest);
      }
      const request = uploadRequest;
      await mutation(
        `upload:${chatId}:${request.clientRequestId}`,
        chatId,
        () =>
          agentApi.uploadImage(chatId, {
            client_request_id: request.clientRequestId,
            data_url: request.dataUrl,
            purpose: request.purpose,
          }),
        (result) => {
          setAttachments((current) => [...current, result.artifact]);
          setPendingUpload(null);
        },
      );
    } catch {
      if (activeChatIdRef.current === chatId)
        setActionError("画像を選択できませんでした。もう一度お試しください。");
    }
  };
  const action = async (
    run: AgentRun,
    kind: "approve" | "reject" | "cancel" | "undo",
  ): Promise<void> => {
    const chatId = run.chat_id;
    if (kind === "cancel")
      await mutation(
        `cancel:${run.id}`,
        chatId,
        (idempotencyKey) => agentApi.cancel(run.id, idempotencyKey),
        (result) => setSubmittedRun(result.run),
      );
    else if (kind === "undo")
      await mutation(
        `undo-preview:${run.id}`,
        chatId,
        (idempotencyKey) => agentApi.undoPreview(run.id, idempotencyKey),
        (preview) => {
          setUndoPreview(preview);
          setSelectedUndoChanges(
            preview.changes
              .filter((change) => change.status === "safe")
              .map((change) => change.change_id),
          );
        },
      );
    else {
      const proposal = run.proposal;
      if (proposal !== null)
        await mutation(
          `decision:${proposal.id}:${kind}`,
          chatId,
          (idempotencyKey) =>
            agentApi.decision(proposal.id, {
              decision: kind,
              expected_version: proposal.version,
              proposal_digest: proposal.digest,
              idempotency_key: idempotencyKey,
            }),
        );
    }
  };
  const stopFromComposer = async (): Promise<void> => {
    const run = latestActiveRun;
    if (
      run === undefined ||
      run.status === "cancel_requested" ||
      !isRunStopEligible(run, allArtifacts) ||
      activeChatIdRef.current !== run.chat_id
    )
      return;
    await action(run, "cancel");
  };
  const adopt = async (
    artifact: AgentArtifact,
    displayedRun: AgentRun | undefined,
  ): Promise<void> => {
    const chatId = artifact.chat_id;
    const adoptionKey = `${artifact.id}:${artifact.revision}:${artifact.target_revision ?? ""}`;
    if (
      staleAdoptionKeys.has(adoptionKey) ||
      preflightAdoptionKeyRefs.current.has(adoptionKey)
    )
      return;
    setActionError(null);
    setActionNotice(null);
    if (!canAdoptCandidateForRun(displayedRun) && !isRegenerationApprovalForArtifact(displayedRun, artifact)) {
      setActionNotice("採用の準備中です。画像生成が完了するまでお待ちください。");
      await refresh(chatId);
      return;
    }
    preflightAdoptionKeyRefs.current.add(adoptionKey);
    setPreflightingAdoptionKeys((current) => new Set(current).add(adoptionKey));
    let freshMessages: AgentMessages;
    try {
      freshMessages = await agentApi.getMessages(chatId);
    } catch {
      if (activeChatIdRef.current === chatId) {
        setActionNotice(null);
        setActionError("採用の確認に失敗しました。もう一度お試しください。");
      }
      return;
    } finally {
      preflightAdoptionKeyRefs.current.delete(adoptionKey);
      if (activeChatIdRef.current === chatId)
        setPreflightingAdoptionKeys((current) => {
          const next = new Set(current);
          next.delete(adoptionKey);
          return next;
        });
    }
    const freshRun = freshMessages.runs.find((run) => run.id === artifact.run_id);
    const freshArtifact = [
      ...freshMessages.artifacts,
      ...freshMessages.runs.flatMap((run) => run.candidates),
    ].find((candidate) => candidate.id === artifact.id);
    if (freshArtifact === undefined) {
      setActionNotice(
        "候補の状態を確認できません。会話を更新してからもう一度お試しください。",
      );
      await refresh(chatId);
      return;
    }
    if (freshArtifact.status === "adopted") {
      setActionError(null);
      setActionNotice("この候補はすでに採用されています。会話を更新しました。");
      await refresh(chatId);
      return;
    }
    const freshCandidateNotice = candidateAdoptionNotice(
      freshArtifact,
      freshRun,
    );
    if (freshCandidateNotice !== null) {
      setActionNotice(freshCandidateNotice);
      await refresh(chatId);
      return;
    }
    if (
      freshArtifact.status !== "candidate" ||
        freshArtifact.revision !== artifact.revision ||
        freshArtifact.target_revision !== artifact.target_revision
    ) {
      setStaleAdoptionKeys((current) => new Set(current).add(adoptionKey));
      setActionError("この候補はすでに更新されています。会話を更新して別の候補を確認してください。");
      await refresh(chatId);
      return;
    }
    if (!canAdoptCandidateForRun(freshRun) && !isRegenerationApprovalForArtifact(freshRun, freshArtifact)) {
      setActionNotice("採用の準備中です。会話を更新して候補の状態を確認してください。");
      await refresh(chatId);
      return;
    }
    await mutation(
      `adopt:${adoptionKey}`,
      chatId,
      (idempotencyKey) =>
        agentApi.adopt(artifact.id, {
          expected_candidate_revision: artifact.revision,
          expected_target_revision: artifact.target_revision ?? "",
          idempotency_key: idempotencyKey,
        }),
      undefined,
      async (error) => {
        if (!(error instanceof ApiError) || error.status !== 409) return false;
        try {
          const latestMessages = await agentApi.getMessages(chatId);
          const latestArtifact = [
            ...latestMessages.artifacts,
            ...latestMessages.runs.flatMap((run) => run.candidates),
          ].find((candidate) => candidate.id === artifact.id);
          if (latestArtifact?.status === "adopted") {
            if (activeChatIdRef.current === chatId)
              setActionNotice("この候補はすでに採用されています。会話を更新しました。");
            await refresh(chatId);
            return "reconciled";
          }
          const confirmedStale =
            latestArtifact !== undefined &&
            (latestArtifact.status !== "candidate" ||
              latestArtifact.revision !== artifact.revision ||
              latestArtifact.target_revision !== artifact.target_revision);
          if (confirmedStale)
            setStaleAdoptionKeys((current) => new Set(current).add(adoptionKey));
          await refresh(chatId);
          return confirmedStale;
        } catch {
          await refresh(chatId).catch(() => undefined);
          return false;
        }
      },
    );
  };
  const choiceBusy = useCallback(
    (cardId: string): boolean =>
      [...busyActions].some((operation) =>
        operation.startsWith(`choice:${cardId}:`) ||
        operation.startsWith(`choice-reply:${cardId}:`),
      ),
    [busyActions],
  );
  const isChoiceActionBusy = (cardId: string): boolean =>
    [...busyActionIds.current].some(
      (operation) =>
        operation.startsWith(`choice:${cardId}:`) ||
        operation.startsWith(`choice-reply:${cardId}:`),
    );
  const choose = async (
    card: AgentChoiceCard,
    optionId: string,
  ): Promise<void> => {
    const runForChoice = allRuns.find((run) => run.id === card.run_id);
    if (
      runForChoice === undefined ||
      card.answered === true ||
      runForChoice.status !== "waiting_user" ||
      isChoiceActionBusy(card.id)
    )
      return;
    await mutation(
      `choice:${card.id}:${optionId}`,
      runForChoice.chat_id,
      (idempotencyKey) =>
        agentApi.choice(card.id, {
          option_id: optionId,
          expected_version: card.version,
          choice_digest: card.digest,
          idempotency_key: idempotencyKey,
        }),
    );
  };
  const walletBusy = [...busyActions].some((operation) =>
    operation.startsWith("wallet:"),
  );
  const updateAutoCharge = async (enabled: boolean): Promise<void> => {
    if (
      activeChatId === null ||
      balance.data === null ||
      balance.data === undefined ||
      !balance.data.can_manage_settings ||
      [...busyActionIds.current].some((operation) =>
        operation.startsWith("wallet:"),
      )
    )
      return;
    await mutation(
      `wallet:settings:${enabled}`,
      activeChatId,
      (idempotencyKey) =>
        orihimeApi.updateSettings({
          auto_charge_enabled: enabled,
          idempotency_key: idempotencyKey,
        }),
    );
  };
  const charge = async (credits: number): Promise<void> => {
    if (
      activeChatId === null ||
      balance.data === null ||
      balance.data === undefined ||
      !balance.data.can_charge ||
      !Number.isInteger(credits) ||
      credits < 1 ||
      credits > 100 ||
      [...busyActionIds.current].some((operation) =>
        operation.startsWith("wallet:"),
      )
    )
      return;
    await mutation(`wallet:charge:${credits}`, activeChatId, (idempotencyKey) =>
      orihimeApi.charge({ credits, idempotency_key: idempotencyKey }),
    );
  };
  const resetChat = async (): Promise<void> => {
    if (activeChatId === null) return;
    const retiringChatId = activeChatId;
    await mutation(
      `reset-chat:${retiringChatId}`,
      retiringChatId,
      (idempotencyKey) => agentApi.resetChat(retiringChatId, idempotencyKey),
      (result) => {
        activeChatIdRef.current = null;
        setHistoryPages([]);
        setSubmittedRun(null);
        setAttachments([]);
        setText("");
        setPreviewUri(null);
        setUndoPreview(null);
        setSelectedUndoChanges([]);
        setStaleAdoptionKeys(new Set());
        setPreflightingAdoptionKeys(new Set());
        queryClient.removeQueries({ queryKey: ["agent-messages", organizationId, retiringChatId] });
        if (pushedChatId !== undefined)
          navigation.setParams({ agentChatId: result.chat.id, agentRunId: undefined });
        else if (scope !== null)
          queryClient.setQueryData(
            ["agent-chat", organizationId, scope.type, scope.id],
            { chat: result.chat },
          );
        setSettingsOpen(false);
        return true;
      },
    );
  };
  const confirmUndo = async (): Promise<void> => {
    if (undoPreview === null || selectedUndoChanges.length === 0) return;
    const chatId =
      undoPreview.run_id === undefined ? null : activeChatIdRef.current;
    if (chatId === null) return;
    const selected = [...selectedUndoChanges].sort();
    await mutation(
      `undo-confirm:${undoPreview.undo_id}:${undoPreview.digest}:${selected.join(",")}`,
      chatId,
      (idempotencyKey) =>
        agentApi.undoConfirm(undoPreview.undo_id, {
          digest: undoPreview.digest,
          selected_change_ids: selected,
          idempotency_key: idempotencyKey,
        }),
      () => {
        setUndoPreview(null);
        setSelectedUndoChanges([]);
      },
    );
  };
  const toggleUndoChange = (changeId: string): void =>
    setSelectedUndoChanges((current) =>
      current.includes(changeId)
        ? current.filter((id) => id !== changeId)
        : [...current, changeId],
    );
  const loadOlder = async (): Promise<void> => {
    if (activeChatId === null || historyCursor === null) return;
    const chatId = activeChatId;
    const cursor = historyCursor;
    await mutation(
      `history:${chatId}:${cursor}`,
      chatId,
      () => agentApi.getMessages(chatId, cursor),
      (older) => {
        prependAnchor.current = {
          contentHeight: scrollMetrics.current.contentHeight,
          offset: scrollMetrics.current.offset,
        };
        setHistoryPages((current) =>
          current.some((page) => page.cursor === cursor)
            ? current
            : [...current, { cursor, data: older }],
        );
      },
    );
  };
  const disabled = capability.data === null || !runtimeAvailable;
  const error = capability.error ?? chat.error ?? messages.error;
  const runMessageAnchors = new Map<string, string>();
  for (const run of allRuns) {
    for (const message of allMessages) {
      if (message.run_id === run.id || message.id === run.request_message_id) {
        runMessageAnchors.set(run.id, message.id);
      }
    }
  }
  const isTypingRun = (run: AgentRun): boolean =>
    ["queued", "running", "waiting_job", "cancel_requested"].includes(
      run.status,
    );
  const conversation = [
    ...allMessages.map((message) => ({
      kind: "message" as const,
      sequence: message.sequence,
      message,
    })),
    ...allRuns
      .filter((run) => !runMessageAnchors.has(run.id) || isTypingRun(run))
      .map((run, index) => ({
        kind: "activity" as const,
        sequence: Number.MAX_SAFE_INTEGER - allRuns.length + index,
        run,
      })),
  ].sort((left, right) => left.sequence - right.sequence);
  const conversationList =
    useRef<FlatList<(typeof conversation)[number]>>(null);
  const followLatest = useRef(true);
  const scrollMetrics = useRef({ contentHeight: 0, offset: 0 });
  const prependAnchor = useRef<{ contentHeight: number; offset: number } | null>(null);
  if (acceptedDeletion !== undefined) {
    const returnToWorks = async (): Promise<void> => {
      if (selection.workId === acceptedDeletion.work_id) {
        const allowed = await updateSelection(
          {
            workId: null,
            chapterId: null,
            episodeId: null,
            pageId: null,
            entityId: null,
          },
          { skipDirtyCheck: true },
        );
        if (!allowed) return;
      }
      navigation.setParams({ agentChatId: undefined, agentRunId: undefined });
      navigation.navigate("Story");
    };
    return (
      <Screen
        bottomSafeArea={false}
        chrome="none"
        showHeader={false}
        title={t(language, "navigation.chat")}
      >
        <Text style={styles.notice}>
          作品の永久削除を受け付けました。削除の進行状況は作品一覧で確認できます。
        </Text>
        <PrimaryButton
          label="作品一覧へ戻る"
          onPress={() => void returnToWorks()}
        />
      </Screen>
    );
  }
  const currentEpisode = context.episodes?.find(
    (episode) => episode.id === scope?.id,
  );
  const locationLabel =
    scope === null
      ? "話を選択してください"
      : (currentEpisode?.title ?? "編集中の話");
  const composer = (
    <AgentChatComposer
      text={text}
      onTextChange={setText}
      attachments={attachments}
      editable={
        !disabled &&
        !chatUnavailable &&
        !executionInProgress &&
        (allowNew || clarificationChoice !== undefined) &&
        activeChatId !== null
      }
      attachDisabled={
        disabled ||
        clarificationChoice !== undefined ||
        chatUnavailable ||
        executionInProgress ||
        !allowNew ||
        activeChatId === null ||
        attachments.length >= 4 ||
        isBusy(
          `upload:${activeChatId ?? ""}:${pendingUpload?.clientRequestId ?? ""}`,
        )
      }
      sendDisabled={
        disabled ||
        chatUnavailable ||
        executionInProgress ||
        (clarificationChoice !== undefined && choiceBusy(clarificationChoice.id)) ||
        (!allowNew && clarificationChoice === undefined) ||
        activeChatId === null ||
        (text.trim().length === 0 && attachments.length === 0) ||
        isBusy(
          `send:${activeChatId ?? ""}:${text}:${attachments.map((artifact) => artifact.id).join(",")}`,
        )
      }
      stopVisible={composerShowsStop}
      stopDisabled={
        composerSubmitting ||
        latestActiveRun?.status === "cancel_requested" ||
        (latestActiveRun !== undefined &&
          !isRunStopEligible(latestActiveRun, allArtifacts)) ||
        (latestActiveRun !== undefined && isBusy(`cancel:${latestActiveRun.id}`))
      }
      onAttach={() => void upload()}
      onSend={() => void send()}
      onStop={() => void stopFromComposer()}
      onRemoveAttachment={(id) =>
        setAttachments((current) =>
          current.filter((artifact) => artifact.id !== id),
        )
      }
    />
  );
  return (
    <Screen
      bottomSafeArea={false}
      chrome="none"
      footer={composer}
      scroll={false}
      showHeader={false}
      title={t(language, "navigation.chat")}
    >
      <View style={styles.root}>
        <View style={styles.locationHeader}>
          <View>
            <Text style={styles.hint}>現在の作業場所</Text>
            <Text style={styles.locationLabel}>
              OrihimeAI · {locationLabel}
            </Text>
          </View>
          <OrihimeBalanceButton
            balance={balance.data}
            onPress={() => setSettingsOpen(true)}
          />
        </View>
        {scope === null ? (
          <Text style={styles.notice}>
            エディタで話を選ぶと、その話専用の会話を開始できます。
          </Text>
        ) : null}
        {disabled ? (
          <Text style={styles.notice}>
            このサーバーではOrihimeAIをまだ利用できません。編集・生成など既存の機能はそのまま使えます。
          </Text>
        ) : null}
        {error !== null && error !== undefined ? (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error instanceof ApiError
              ? error.message
              : "OrihimeAIの会話を読み込めませんでした。"}
          </Text>
        ) : null}
        {actionError === null ? null : (
          <Text style={styles.error} accessibilityLiveRegion="polite">{actionError}</Text>
        )}
        {actionNotice === null ? null : (
          <Text style={styles.notice}>{actionNotice}</Text>
        )}
        {!allowNew && !disabled ? (
          <Text style={styles.notice}>
            新しい依頼は一時停止中です。進行中の会話の確認・承認・採用・停止は続けられます。
          </Text>
        ) : null}
        <FlatList
          ref={conversationList}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          scrollEventThrottle={100}
          onScroll={({ nativeEvent }) => {
            scrollMetrics.current = {
              contentHeight: nativeEvent.contentSize.height,
              offset: nativeEvent.contentOffset.y,
            };
            followLatest.current =
              nativeEvent.contentSize.height - nativeEvent.contentOffset.y -
                nativeEvent.layoutMeasurement.height < 96;
          }}
          onContentSizeChange={(_, contentHeight) => {
            scrollMetrics.current.contentHeight = contentHeight;
            const anchor = prependAnchor.current;
            if (anchor !== null) {
              prependAnchor.current = null;
              conversationList.current?.scrollToOffset({
                animated: false,
                offset: restorePrependOffset(
                  anchor.offset,
                  anchor.contentHeight,
                  scrollMetrics.current.contentHeight,
                ),
              });
              return;
            }
            if (followLatest.current)
              conversationList.current?.scrollToEnd({ animated: false });
          }}
          ListFooterComponent={<AgentDownloadCards downloads={allDownloads} />}
          data={conversation}
          keyExtractor={(item) =>
            item.kind === "message"
              ? item.message.id
              : `activity-${item.run.id}`
          }
          style={styles.messages}
          contentContainerStyle={styles.messageContent}
          renderItem={({ item }) =>
            item.kind === "activity" ? (
              <AssistantRow onPreview={() => { setPreviewUri(null); setPreviewOrihime(true); }}>
                <RunList
                  runs={[item.run]}
                  artifacts={allArtifacts}
                  choices={allChoiceCards.filter(
                    (card) => card.message_id === undefined,
                  )}
                  onAction={action}
                  onAdopt={adopt}
                  onChoose={choose}
                  isBusy={isBusy}
                  isChoiceBusy={choiceBusy}
                  staleAdoptionKeys={staleAdoptionKeys}
                  preflightingAdoptionKeys={preflightingAdoptionKeys}
                  onPreview={(uri) => { setPreviewOrihime(false); setPreviewUri(uri); }}
                />
              </AssistantRow>
            ) : item.message.role === "assistant" ? (
              <AssistantRow onPreview={() => { setPreviewUri(null); setPreviewOrihime(true); }}>
                <Text style={styles.role}>OrihimeAI</Text>
                <Text style={styles.message}>
                  {presentAssistantText(item.message.text)}
                </Text>
                <MessageAttachments
                  attachmentIds={item.message.attachment_ids}
                  artifacts={allArtifacts}
                  onPreview={setPreviewUri}
                />
                <AgentChoiceCards
                  cards={allChoiceCards.filter(
                    (card) => card.message_id === item.message.id,
                  )}
                  busy={choiceBusy}
                  onChoose={(card, optionId) => void choose(card, optionId)}
                  isActive={(card) => {
                    const cardRun = effectiveRuns.find(
                      (run) => run.id === card.run_id,
                    );
                    return card.answered !== true && cardRun?.status === "waiting_user";
                  }}
                  showPrompt={false}
                />
                <RunList
                  runs={allRuns.filter(
                    (run) =>
                      runMessageAnchors.get(run.id) === item.message.id &&
                      !isTypingRun(run),
                  )}
                  artifacts={allArtifacts}
                  choices={allChoiceCards.filter(
                    (card) => card.message_id === undefined,
                  )}
                  onAction={action}
                  onAdopt={adopt}
                  onChoose={choose}
                  isBusy={isBusy}
                  isChoiceBusy={choiceBusy}
                  staleAdoptionKeys={staleAdoptionKeys}
                  preflightingAdoptionKeys={preflightingAdoptionKeys}
                  onPreview={(uri) => { setPreviewOrihime(false); setPreviewUri(uri); }}
                />
              </AssistantRow>
            ) : (
              <>
                <View
                  style={[
                    styles.bubble,
                    item.message.role === "user" ? styles.user : styles.system,
                  ]}
                >
                  <Text style={[styles.role, item.message.role === "user" && styles.userText]}>
                    {item.message.role === "user" ? "あなた" : "システム"}
                  </Text>
                  <Text style={[styles.message, item.message.role === "user" && styles.userText]}>{item.message.text}</Text>
                  <MessageAttachments
                    user={item.message.role === "user"}
                    attachmentIds={item.message.attachment_ids}
                    artifacts={allArtifacts}
                    onPreview={setPreviewUri}
                  />
                </View>
                {allRuns.some(
                  (run) =>
                    runMessageAnchors.get(run.id) === item.message.id &&
                    !isTypingRun(run),
                ) ? (
                  <AssistantRow onPreview={() => { setPreviewUri(null); setPreviewOrihime(true); }}>
                    <RunList
                      runs={allRuns.filter(
                        (run) =>
                          runMessageAnchors.get(run.id) === item.message.id &&
                          !isTypingRun(run),
                      )}
                      artifacts={allArtifacts}
                      choices={allChoiceCards.filter(
                        (card) => card.message_id === undefined,
                      )}
                      onAction={action}
                      onAdopt={adopt}
                      onChoose={choose}
                      isBusy={isBusy}
                      isChoiceBusy={choiceBusy}
                      staleAdoptionKeys={staleAdoptionKeys}
                      preflightingAdoptionKeys={preflightingAdoptionKeys}
                      onPreview={(uri) => { setPreviewOrihime(false); setPreviewUri(uri); }}
                    />
                  </AssistantRow>
                ) : null}
              </>
            )
          }
          ListEmptyComponent={
            <Text style={styles.empty}>
              ここから、物語やキャラクターについて話しかけてください。
            </Text>
          }
          ListHeaderComponent={
            historyCursor === null ? null : (
              <PrimaryButton
                label="以前の会話を読み込む"
                onPress={() => void loadOlder()}
                disabled={
                  activeChatId === null ||
                  isBusy(`history:${activeChatId ?? ""}:${historyCursor}`)
                }
              />
            )
          }
        />
      </View>
      {undoPreview === null ? null : (
        <View style={styles.undoPanel}>
          <Text style={styles.policyText}>元に戻す内容を確認</Text>
          {undoPreview.changes.map((change) =>
            change.status === "safe" ? (
              <Pressable
                key={change.change_id}
                accessibilityRole="checkbox"
                accessibilityState={{
                  checked: selectedUndoChanges.includes(change.change_id),
                }}
                onPress={() => toggleUndoChange(change.change_id)}
                style={[
                  styles.choice,
                  selectedUndoChanges.includes(change.change_id) &&
                    styles.choiceSelected,
                ]}
              >
                <Text style={styles.choiceText}>
                  {selectedUndoChanges.includes(change.change_id) ? "✓ " : ""}
                  {change.label}
                </Text>
              </Pressable>
            ) : (
              <Text key={change.change_id} style={styles.error}>
                競合のため戻せません: {change.label}
                {change.reason === null ? "" : `（${change.reason}）`}
              </Text>
            ),
          )}
          <View style={styles.row}>
            <PrimaryButton
              label="選択した変更を戻す"
              onPress={() => void confirmUndo()}
              disabled={
                selectedUndoChanges.length === 0 ||
                isBusy(
                  `undo-confirm:${undoPreview.undo_id}:${undoPreview.digest}:${[...selectedUndoChanges].sort().join(",")}`,
                )
              }
            />
            <PrimaryButton
              label="取り消し"
              onPress={() => {
                setUndoPreview(null);
                setSelectedUndoChanges([]);
              }}
            />
          </View>
        </View>
      )}
      <OrihimeSettingsModal
        balance={balance.data}
        busy={walletBusy}
        onCharge={(credits) => void charge(credits)}
        onClose={() => setSettingsOpen(false)}
        onResetChat={() => void resetChat()}
        onUpdateAutoCharge={(enabled) => void updateAutoCharge(enabled)}
        organizationScoped={organizationId !== null}
        resetBusy={isBusy(`reset-chat:${activeChatId ?? ""}`)}
        visible={settingsOpen}
      />
      <ImagePreviewModal
        language={language}
        source={previewOrihime ? orihimeAvatar : null}
        uri={previewUri}
        onClose={() => { setPreviewOrihime(false); setPreviewUri(null); }}
      />
    </Screen>
  );
}

function uniqueById<T extends { id: string }>(records: T[]): T[] {
  return [...new Map(records.map((record) => [record.id, record])).values()];
}

function AssistantRow({
  children,
  onPreview,
}: {
  children: React.ReactNode;
  onPreview: () => void;
}): React.JSX.Element {
  return (
    <View style={styles.assistantRow}>
      <Pressable
        accessibilityLabel="Orihimeのアイコンを拡大"
        accessibilityRole="button"
        onPress={onPreview}
      >
        <Image
          accessibilityLabel="OrihimeAI"
          source={orihimeAvatar}
          style={styles.avatar}
        />
      </Pressable>
      <View style={styles.assistantContent}>{children}</View>
    </View>
  );
}

function MessageAttachments({
  user = false,
  attachmentIds,
  artifacts,
  onPreview,
}: {
  user?: boolean;
  attachmentIds: string[];
  artifacts: AgentArtifact[];
  onPreview: (uri: string) => void;
}): React.JSX.Element | null {
  if (attachmentIds.length === 0) return null;
  return (
    <>
      {attachmentIds.map((artifactId) => {
        const artifact = artifacts.find(
          (candidate) => candidate.id === artifactId,
        );
        return artifact?.image_url ? (
          <Pressable
            key={artifactId}
            accessibilityLabel="添付画像を拡大"
            onPress={() => onPreview(artifact.image_url ?? "")}
          >
            <Image
              source={{ uri: artifact.thumbnail_url ?? artifact.image_url }}
              style={styles.candidate}
            />
          </Pressable>
        ) : (
          <Text key={artifactId} style={[styles.hint, user && styles.userText]}>
            画像を再表示するには会話を更新してください。
          </Text>
        );
      })}
    </>
  );
}

function approvalChangeSummary(change: {
  label: string;
  before_summary: string;
  after_summary: string;
}): string {
  const summaries = [change.before_summary, change.after_summary];
  if (summaries.some((value) => /^[\s]*[\[{]/u.test(value)))
    return change.label;
  return `${change.label}: ${change.before_summary} → ${change.after_summary}`;
}

const stepStatusLabel: Record<string, string> = {
  pending: "未実行",
  running: "実行中",
  waiting_job: "画像生成待ち",
  completed: "完了",
  failed: "失敗",
  skipped: "未実行（スキップ）",
  cancelled: "中止",
  undo_completed: "元に戻しました",
  undo_conflict: "元に戻せません（競合）",
};

// Render persisted step receipts, including unexecuted steps after a partial
// failure. A run-level terminal label alone cannot describe which edits remain.
function RunProgress({ run }: { run: AgentRun }): React.JSX.Element {
  const stepErrorTexts = new Set(
    run.steps
      .map((step) => step.error?.trim())
      .filter((error): error is string => error !== undefined && error.length > 0),
  );
  const runError = run.error?.trim() ?? "";
  return (
    <>
      {runError.length === 0 || stepErrorTexts.has(runError) ? null : (
        <Text style={styles.notice} accessibilityLiveRegion="polite">
          {run.error}
        </Text>
      )}
      {[...run.steps]
        .sort((left, right) => left.ordinal - right.ordinal)
        .map((step) => (
          <View key={step.id}>
            <Text style={styles.hint}>
              {step.label}：
              {stepStatusLabel[step.status] ?? "状態を確認できません"}
            </Text>
            {step.error === null ? null : (
              <Text style={styles.notice} accessibilityLiveRegion="polite">
                {step.error}
              </Text>
            )}
          </View>
        ))}
    </>
  );
}

const terminalCandidateRunStatuses = new Set<AgentRun["status"]>([
  "completed",
  "partially_completed",
  "failed",
  "cancelled",
]);

function candidateAdoptionNotice(
  artifact: AgentArtifact,
  run: AgentRun | undefined,
): string | null {
  const terminal = run !== undefined && terminalCandidateRunStatuses.has(run.status);
  if (artifact.image_url === null) {
    return terminal
      ? "この候補の生成は完了していません。画像は採用できません。"
      : artifact.review === null
        ? "画像を確認中です。確認が終わると採用できます。"
        : "画像を準備中です。画像が表示されると採用できます。";
  }
  if (artifact.review === null) {
    return terminal
      ? "画像の確認を完了できませんでした。画像は採用できません。"
      : "画像を確認中です。確認が終わると採用できます。";
  }
  if (artifact.target_revision === null)
    return "採用先を確認中です。会話を更新して候補の状態を確認してください。";
  return null;
}

function isPendingGenerationApproval(run: AgentRun): boolean {
  const changes = run.proposal?.changes;
  return (
    run.status === "waiting_user" &&
    run.wait_reason === "approval" &&
    run.proposal?.status === "pending" &&
    changes?.length === 1 &&
    (changes[0]?.operation === "generate_page" ||
      changes[0]?.operation === "generate_reference")
  );
}

function isRegenerationApprovalForArtifact(
  run: AgentRun | undefined,
  artifact: AgentArtifact,
): boolean {
  if (
    run === undefined ||
    artifact.target_type === null ||
    artifact.target_id === null ||
    !isPendingGenerationApproval(run)
  )
    return false;
  const change = run.proposal?.changes[0];
  return (
    change?.target_type === artifact.target_type &&
    change.target_id === artifact.target_id
  );
}

function hasReadyRegenerationApprovalCandidate(
  run: AgentRun,
  candidates: readonly AgentArtifact[],
): boolean {
  return candidates.some(
    (candidate) =>
      regenerationProposalForCandidate(run, candidate, candidates) !== null &&
      candidate.image_url !== null &&
      candidate.review !== null &&
      candidate.target_revision !== null,
  );
}

function isRunStopEligible(
  run: AgentRun,
  candidates: readonly AgentArtifact[],
): boolean {
  return !(
    (run.status === "waiting_user" && run.wait_reason === "image_adoption") ||
    hasReadyRegenerationApprovalCandidate(run, candidates)
  );
}

function regenerationProposalForCandidate(
  run: AgentRun | undefined,
  artifact: AgentArtifact,
  candidates: readonly AgentArtifact[],
): NonNullable<AgentRun["proposal"]> | null {
  if (!run || !isRegenerationApprovalForArtifact(run, artifact) || run.proposal === null)
    return null;
  const candidatesForTarget = candidates.filter(
    (candidate) =>
      candidate.status === "candidate" &&
      candidate.run_id === artifact.run_id &&
      candidate.target_type === artifact.target_type &&
      candidate.target_id === artifact.target_id,
  );
  const latestRegenerationCount = Math.max(
    ...candidatesForTarget.map((candidate) => candidate.regeneration_count),
  );
  const latestCandidates = candidatesForTarget.filter(
    (candidate) => candidate.regeneration_count === latestRegenerationCount,
  );
  return latestCandidates.length === 1 && latestCandidates[0]?.id === artifact.id
    ? run.proposal
    : null;
}

function RunList({
  runs,
  artifacts,
  choices,
  onAction,
  onAdopt,
  onChoose,
  isBusy,
  isChoiceBusy,
  staleAdoptionKeys,
  preflightingAdoptionKeys,
  onPreview,
}: {
  runs: AgentRun[];
  artifacts: AgentArtifact[];
  choices: AgentChoiceCard[];
  onAction: (
    run: AgentRun,
    kind: "approve" | "reject" | "cancel" | "undo",
  ) => Promise<void>;
  onAdopt: (artifact: AgentArtifact, run: AgentRun | undefined) => Promise<void>;
  onChoose: (card: AgentChoiceCard, optionId: string) => Promise<void>;
  isBusy: (operation: string) => boolean;
  isChoiceBusy: (cardId: string) => boolean;
  staleAdoptionKeys: ReadonlySet<string>;
  preflightingAdoptionKeys: ReadonlySet<string>;
  onPreview: (uri: string) => void;
}): React.JSX.Element | null {
  if (runs.length === 0) return null;
  const runIds = new Set(runs.map((run) => run.id));
  const candidates = [
    ...artifacts.filter(
      (artifact) => artifact.run_id !== null && runIds.has(artifact.run_id),
    ),
    ...runs.flatMap((run) => run.candidates),
  ].filter(
    (artifact, index, all) =>
      artifact.kind === "candidate" &&
      all.findIndex((item) => item.id === artifact.id) === index,
  );
  return (
    <View style={styles.runs}>
      {runs.map((run) => {
        const running = [
          "queued",
          "running",
          "waiting_job",
          "cancel_requested",
        ].includes(run.status);
        return (
          <View key={run.id} style={styles.run}>
            {running ? (
              <AgentTypingIndicator />
            ) : (
              <>
                <Text style={styles.role}>{statusLabel[run.status]}</Text>
                {["failed", "partially_completed", "cancelled"].includes(
                  run.status,
                ) ? (
                  <RunProgress run={run} />
                ) : null}
              </>
            )}
            <AgentChoiceCards
              cards={choices.filter((card) => card.run_id === run.id)}
              busy={isChoiceBusy}
              onChoose={(card, optionId) => void onChoose(card, optionId)}
              isActive={(card) =>
                card.answered !== true && run.status === "waiting_user"
              }
            />
            {!running &&
            run.proposal?.status === "pending" &&
            !candidates.some((artifact) =>
              regenerationProposalForCandidate(run, artifact, candidates) !== null,
            ) ? (
              <>
                <Text style={styles.message}>
                  {presentAssistantText(run.proposal.summary)}
                </Text>
                <Text style={styles.hint}>
                  影響: {run.proposal.impact} / 費用:{" "}
                  {run.proposal.amount_credits} クレジット
                </Text>
                {run.proposal.changes.map((change) => (
                  <Text key={change.id} style={styles.hint}>
                    {approvalChangeSummary(change)}
                  </Text>
                ))}
                {run.proposal.outside_scope ? (
                  <Text style={styles.scopeWarning}>
                    選択中の範囲外にも変更が含まれます。影響先を確認して承認してください。
                  </Text>
                ) : null}
                <View style={styles.row}>
                  <PrimaryButton
                    label="承認"
                    onPress={() => void onAction(run, "approve")}
                    disabled={
                      run.proposal.status !== "pending" ||
                      isBusy(`decision:${run.proposal.id}:approve`)
                    }
                  />
                  <PrimaryButton
                    label="却下"
                    onPress={() => void onAction(run, "reject")}
                    disabled={
                      run.proposal.status !== "pending" ||
                      isBusy(`decision:${run.proposal.id}:reject`)
                    }
                  />
                </View>
              </>
            ) : null}
            {run.can_undo ? <View style={styles.row}>
              <PrimaryButton
                label="元に戻す"
                onPress={() => void onAction(run, "undo")}
                disabled={isBusy(`undo-preview:${run.id}`)}
              />
            </View> : null}
          </View>
        );
      })}
      {candidates.map((artifact) => {
        const candidateRun = runs.find((run) => run.id === artifact.run_id);
        const regenerationProposal = regenerationProposalForCandidate(
          candidateRun,
          artifact,
          candidates,
        );
        const adoptionKey = `${artifact.id}:${artifact.revision}:${artifact.target_revision ?? ""}`;
        const readyForAdoption =
          canAdoptCandidateForRun(candidateRun) || regenerationProposal !== null;
        const stale = staleAdoptionKeys.has(adoptionKey);
        const preflighting = preflightingAdoptionKeys.has(adoptionKey);
        const adoptionNotice = candidateAdoptionNotice(artifact, candidateRun);
        return <View key={artifact.id} style={styles.run}>
          {artifact.image_url ? (
            <Pressable
              accessibilityLabel={
                artifact.status === "candidate"
                  ? "生成候補を拡大"
                  : "生成画像を拡大"
              }
              onPress={() => onPreview(artifact.image_url ?? "")}
            >
              <Image
                source={{ uri: artifact.image_url }}
                style={styles.candidate}
              />
            </Pressable>
          ) : null}
          <Text style={styles.hint}>
            {artifact.status === "adopted"
              ? "採用済みの生成画像"
              : artifact.status === "discarded"
                ? "生成画像（利用終了）"
                : "生成候補（正式画像にはまだ反映されていません）"}
            ・再生成 {artifact.regeneration_count} 回
          </Text>
          {adoptionNotice !== null ? (
            <Text style={styles.notice}>{adoptionNotice}</Text>
          ) : (
            artifact.review?.issues.map((issue) => (
              <Text key={issue} style={styles.scopeWarning}>
                確認事項: {issue}
              </Text>
            ))
          )}
          {artifact.status === "candidate" ? (
            <>
            {!readyForAdoption && !stale ? (
              <Text style={styles.hint}>採用の準備中です。画像生成が完了するまでお待ちください。</Text>
            ) : null}
            {stale ? (
              <Text style={styles.error}>この候補はすでに更新されています。会話を更新して別の候補を確認してください。</Text>
            ) : null}
            {regenerationProposal === null ? null : (
              <>
                <Text style={styles.message}>
                  {presentAssistantText(regenerationProposal.summary)}
                </Text>
                <Text style={styles.hint}>
                  影響: {regenerationProposal.impact} / 費用:{" "}
                  {regenerationProposal.amount_credits} クレジット
                </Text>
                {regenerationProposal.changes.map((change) => (
                  <Text key={change.id} style={styles.hint}>
                    {approvalChangeSummary(change)}
                  </Text>
                ))}
                {regenerationProposal.outside_scope ? (
                  <Text style={styles.scopeWarning}>
                    選択中の範囲外にも変更が含まれます。影響先を確認して承認してください。
                  </Text>
                ) : null}
              </>
            )}
            <View style={styles.row}>
              <PrimaryButton
                label={
                  regenerationProposal === null
                    ? artifact.review?.passed === false
                      ? "課題を確認して採用"
                      : "この候補を採用"
                    : "このまま採用"
                }
                onPress={() => void onAdopt(artifact, candidateRun)}
                disabled={
                  artifact.target_revision === null ||
                  artifact.image_url === null ||
                  artifact.review === null ||
                  !readyForAdoption ||
                  stale ||
                  preflighting ||
                  isBusy(
                    `adopt:${artifact.id}:${artifact.revision}:${artifact.target_revision ?? ""}`,
                  )
                }
              />
              {regenerationProposal === null ? null : (
                <>
                  <PrimaryButton
                    label="再生成を承認"
                    onPress={() => void onAction(candidateRun!, "approve")}
                    disabled={isBusy(`decision:${regenerationProposal.id}:approve`)}
                  />
                  <PrimaryButton
                    label="却下"
                    onPress={() => void onAction(candidateRun!, "reject")}
                    disabled={isBusy(`decision:${regenerationProposal.id}:reject`)}
                  />
                </>
              )}
            </View>
            </>
          ) : null}
        </View>
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: spacing.sm },
  notice: { color: colors.muted, padding: spacing.md },
  error: { color: colors.ink, padding: spacing.md },
  scopeWarning: { color: "#ffd479", fontWeight: "700", lineHeight: 20 },
  undoPanel: {
    borderColor: colors.primary,
    borderWidth: 1,
    borderRadius: radius.sm,
    gap: spacing.xs,
    padding: spacing.sm,
  },
  policyText: { color: colors.ink, fontWeight: "700" },
  hint: { color: colors.muted, fontSize: 12, lineHeight: 17 },
  row: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
  },
  choice: {
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 14,
    minWidth: 28,
    padding: 6,
  },
  choiceSelected: {
    borderColor: colors.primary,
    backgroundColor: "rgba(229, 199, 107, 0.15)",
  },
  choiceText: { color: colors.ink, textAlign: "center" },
  messages: { flex: 1, minHeight: 0 },
  messageContent: { gap: spacing.sm, paddingVertical: spacing.sm },
  bubble: { borderRadius: radius.sm, padding: spacing.sm },
  user: {
    alignSelf: "flex-end",
    backgroundColor: colors.primary,
    marginLeft: 40,
  },
  system: {
    alignSelf: "flex-start",
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    marginRight: 40,
    padding: spacing.sm,
  },
  assistantRow: {
    alignItems: "flex-start",
    alignSelf: "flex-start",
    flexDirection: "row",
    gap: spacing.xs,
    marginRight: spacing.xxl,
    maxWidth: "100%",
  },
  assistantContent: {
    backgroundColor: colors.controlSurface,
    borderRadius: radius.sm,
    flexGrow: 0,
    flexShrink: 1,
    gap: spacing.xs,
    maxWidth: "100%",
    padding: spacing.sm,
  },
  avatar: { borderRadius: 20, height: 40, width: 40 },
  userText: { color: colors.primaryText },
  role: { color: colors.primary, fontSize: 12, fontWeight: "700" },
  message: { color: colors.ink, lineHeight: 20 },
  runs: { gap: spacing.sm },
  run: {
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    gap: spacing.xs,
    padding: spacing.sm,
  },
  candidate: { height: 180, width: "100%", borderRadius: radius.sm },
  empty: { color: colors.muted, padding: spacing.md, textAlign: "center" },
  locationHeader: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingBottom: spacing.sm,
  },
  locationLabel: { color: colors.ink, fontWeight: "700" },
});
