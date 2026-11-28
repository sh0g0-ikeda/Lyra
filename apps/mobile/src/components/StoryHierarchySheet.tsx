import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  X
} from 'lucide-react-native';

import { Notice } from '@/components/Notice';
import { PrimaryButton } from '@/components/PrimaryButton';
import { colors, radius, spacing, textStyles } from '@/constants/theme';
import {
  buildNewChapterPayload,
  buildNewEpisodePayload,
  canMoveEpisodeInHierarchy
} from '@/domain/storyHierarchyPolicy';
import type {
  ChapterRecord,
  EpisodeRecord,
  UiLanguage,
  WorkRecord
} from '@/domain/types';
import { resolveOneShotEntry, type WorkCreationMetadata, type WorkCreationMode } from '@/domain/workCreation';
import { workDeletionMessage, type WorkDeletionRecord } from '@/domain/workDeletion';
import { ApiError, type LyraMobileApiClient } from '@/lib/api';
import { confirmDestructiveAction } from '@/lib/confirm';
import { t } from '@/lib/i18n';
import {
  chaptersQueryKey,
  episodesQueryKey,
  workCreationMetadataQueryKey,
  workDetailQueryKey,
  worksQueryKey
} from '@/lib/queryKeys';
import {
  loadStoryHierarchyExpansion,
  saveStoryHierarchyExpansion
} from '@/lib/storage';
import { errorRefreshLabel, operationErrorMessage, type ErrorOperation, type OperationErrorContext, type OperationFailure } from '@/lib/operationErrorContext';
import { currentQueryError } from '@/lib/queryErrorPolicy';

type StoryHierarchyApi = Pick<
  LyraMobileApiClient,
  | 'createChapter'
  | 'createEpisode'
  | 'createWork'
  | 'bootstrapWork'
  | 'deleteChapter'
  | 'deleteEpisode'
  | 'deleteWork'
   | 'getChapters'
   | 'getEpisodes'
   | 'getWork'
  | 'getWorkCreationMetadata'
  | 'moveChapter'
  | 'moveEpisode'
  | 'updateChapter'
  | 'updateEpisode'
  | 'updateWork'
>;

interface StoryHierarchySheetProps {
  api: StoryHierarchyApi;
  visible: boolean;
  works: WorkRecord[];
  hasNextWorks?: boolean;
  isFetchingNextWorks?: boolean;
  isLoadingWorks?: boolean;
  hierarchyError?: unknown;
  initialAction?: 'create-series' | 'create-one-shot';
  onRetryHierarchy?: () => void;
  onEndReachedWorks?: () => void;
  selectedWorkId: string | null;
  selectedChapterId: string | null;
  selectedEpisodeId: string | null;
  sessionKey: string;
  userId: string;
  organizationId: string | null;
  language: UiLanguage;
  canCreateWork: boolean;
  canEdit: boolean;
  onClose: () => void;
  onSelectWork: (workId: string) => void;
  onSelectChapter: (workId: string, chapterId: string) => void;
  onSelectEpisode: (workId: string, chapterId: string, episodeId: string) => void;
  onChapterDeleted: (chapterId: string) => void;
  onEpisodeDeleted: (episodeId: string) => void;
  onBeforeWorkDelete: (workId: string) => Promise<boolean>;
  onBeforeWorkCreate: () => Promise<boolean>;
  onWorkRenamed: (workId: string, title: string) => void;
  onWorkDeletionAccepted: (deletion: WorkDeletionRecord) => Promise<void>;
  onWorkBootstrapped: (workId: string, chapterId: string, episodeId: string) => Promise<boolean>;
  onChapterRenamed: (chapterId: string, title: string) => void;
  onEpisodeRenamed: (episodeId: string, title: string) => void;
}

type MenuTarget =
  | {
      kind: 'work';
      work: WorkRecord;
      oneShot: boolean;
    }
  | {
      kind: 'chapter';
      work: WorkRecord;
      chapter: ChapterRecord;
      chapterIndex: number;
      chapterCount: number;
    }
  | {
      kind: 'episode';
      work: WorkRecord;
      chapter: ChapterRecord;
      episode: EpisodeRecord;
      chapterIndex: number;
      chapterCount: number;
      episodeIndex: number;
      episodeCount: number;
    };

type TitleIntent =
  | { kind: 'create-work'; mode: WorkCreationMode }
  | { kind: 'rename-work'; work: WorkRecord }
  | { kind: 'create-chapter'; work: WorkRecord }
  | { kind: 'rename-chapter'; work: WorkRecord; chapter: ChapterRecord }
  | { kind: 'create-episode'; work: WorkRecord; chapter: ChapterRecord }
  | { kind: 'rename-episode'; work: WorkRecord; chapter: ChapterRecord; episode: EpisodeRecord };

interface ScopedExpansionState {
  baseIds: Set<string>;
  loaded: boolean;
  overrides: Map<string, boolean>;
  scope: string;
}

interface WorkNodeProps {
  api: StoryHierarchyApi;
  work: WorkRecord;
  workIndex: number;
  visible: boolean;
  expanded: boolean;
  selectedWorkId: string | null;
  selectedChapterId: string | null;
  selectedEpisodeId: string | null;
  sessionKey: string;
  organizationId: string | null;
  language: UiLanguage;
  canEdit: boolean;
  creationMetadata?: WorkCreationMetadata;
  expandedChapterIds: Set<string>;
  onToggleWork: (workId: string) => void;
  onToggleChapter: (chapterId: string) => void;
  onSelectWork: (workId: string) => void;
  onSelectChapter: (workId: string, chapterId: string) => void;
  onSelectEpisode: (workId: string, chapterId: string, episodeId: string) => void;
  onCreateChapter: (work: WorkRecord) => void;
  onCreateEpisode: (work: WorkRecord, chapter: ChapterRecord) => void;
  onOpenMenu: (target: MenuTarget) => void;
}

interface ChapterNodeProps {
  api: StoryHierarchyApi;
  work: WorkRecord;
  chapter: ChapterRecord;
  chapterIndex: number;
  chapterCount: number;
  visible: boolean;
  expanded: boolean;
  selectedChapterId: string | null;
  selectedEpisodeId: string | null;
  sessionKey: string;
  organizationId: string | null;
  language: UiLanguage;
  canEdit: boolean;
  onToggle: () => void;
  onSelectChapter: (workId: string, chapterId: string) => void;
  onSelectEpisode: (workId: string, chapterId: string, episodeId: string) => void;
  onCreateEpisode: (work: WorkRecord, chapter: ChapterRecord) => void;
  onOpenMenu: (target: MenuTarget) => void;
}

interface TreeRowProps {
  depth: 0 | 1 | 2;
  title: string;
  selected: boolean;
  canEdit: boolean;
  expanded?: boolean;
  kind: 'work' | 'chapter' | 'episode';
  language: UiLanguage;
  onToggle?: () => void;
  onSelect: () => void;
  onMenu: () => void;
}

const sortedByOrder = <T extends { order: number }>(records: readonly T[]): T[] =>
  [...records].sort((left, right) => left.order - right.order);

const resolvedExpansionIds = (state: ScopedExpansionState, scope: string): Set<string> => {
  if (state.scope !== scope) return new Set();
  const ids = new Set(state.baseIds);
  for (const [id, expanded] of state.overrides) {
    if (expanded) ids.add(id);
    else ids.delete(id);
  }
  return ids;
};

const titleForChapter = (chapter: ChapterRecord, language: UiLanguage): string =>
  chapter.title?.trim() || t(language, 'component.storyHierarchySheet.chapterFallbackTitle', { order: chapter.order });

const titleForEpisode = (episode: EpisodeRecord, language: UiLanguage): string =>
  episode.title?.trim() || t(language, 'component.storyHierarchySheet.episodeFallbackTitle', { order: episode.order });

function TreeRow({
  depth,
  title,
  selected,
  canEdit,
  expanded,
  kind,
  language,
  onToggle,
  onSelect,
  onMenu
}: TreeRowProps): React.JSX.Element {
  const toggleLabel = expanded
    ? t(language, 'component.storyHierarchySheet.collapse', { title })
    : t(language, 'component.storyHierarchySheet.expand', { title });
  const Icon = kind === 'work' ? BookOpen : kind === 'chapter' ? (expanded ? FolderOpen : Folder) : FileText;

  return (
    <View
      style={[
        styles.treeRow,
        depth === 1 ? styles.depthOne : null,
        depth === 2 ? styles.depthTwo : null,
        selected ? styles.treeRowSelected : null
      ]}
    >
      {onToggle === undefined ? (
        <View style={styles.chevronSpacer} />
      ) : (
        <Pressable
          accessibilityLabel={toggleLabel}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          hitSlop={4}
          onPress={onToggle}
          style={styles.iconButton}
        >
          {expanded
            ? <ChevronDown color={colors.primary} size={19} strokeWidth={2} />
            : <ChevronRight color={colors.muted} size={19} strokeWidth={2} />}
        </Pressable>
      )}
      <Pressable
        accessibilityLabel={t(language, 'component.storyHierarchySheet.select', { title })}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        onPress={onSelect}
        style={styles.treeTitleButton}
      >
        <Icon color={selected ? colors.primary : colors.muted} size={19} strokeWidth={2} />
        <Text numberOfLines={1} style={[styles.treeTitle, selected ? styles.treeTitleSelected : null]}>
          {title}
        </Text>
      </Pressable>
      {canEdit ? (
        <Pressable
          accessibilityLabel={t(language, 'component.storyHierarchySheet.actions', { title })}
          accessibilityRole="button"
          hitSlop={4}
          onPress={onMenu}
          style={styles.iconButton}
        >
          <MoreHorizontal color={colors.ink} size={21} strokeWidth={2} />
        </Pressable>
      ) : null}
    </View>
  );
}

function ChapterNode({
  api,
  work,
  chapter,
  chapterIndex,
  chapterCount,
  visible,
  expanded,
  selectedChapterId,
  selectedEpisodeId,
  sessionKey,
  organizationId,
  language,
  canEdit,
  onToggle,
  onSelectChapter,
  onSelectEpisode,
  onCreateEpisode,
  onOpenMenu
}: ChapterNodeProps): React.JSX.Element {
  const queryEnabled = visible && expanded;
  const episodesQuery = useQuery({
    enabled: queryEnabled,
    queryKey: episodesQueryKey(sessionKey, chapter.id, organizationId),
    queryFn: () => api.getEpisodes(chapter.id, organizationId)
  });
  const episodes = sortedByOrder(episodesQuery.data?.episodes ?? []);
  const episodesError = currentQueryError({
    data: episodesQuery.data,
    enabled: queryEnabled,
    error: episodesQuery.error
  });
  const title = titleForChapter(chapter, language);

  return (
    <View style={styles.branch}>
      <TreeRow
        canEdit={canEdit}
        depth={1}
        expanded={expanded}
        kind="chapter"
        language={language}
        onMenu={() => onOpenMenu({ kind: 'chapter', work, chapter, chapterIndex, chapterCount })}
        onSelect={() => onSelectChapter(work.id, chapter.id)}
        onToggle={onToggle}
        selected={selectedChapterId === chapter.id}
        title={`${chapter.order}. ${title}`}
      />
      {!expanded ? null : (
        <View style={styles.childBranch}>
          {episodesQuery.isLoading ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={colors.primary} size="small" />
              <Text style={styles.loadingLabel}>{t(language, "generated.components.StoryHierarchySheet.loading.episodes.e4ed2ecc")}</Text>
            </View>
          ) : null}
          {episodesError === null || episodesQuery.data !== undefined ? null : (
            <Notice
              actionLabel={errorRefreshLabel(language)}
              message={operationErrorMessage(episodesError, { operation: 'loadHierarchy' }, language)}
              onAction={() => { void episodesQuery.refetch(); }}
              tone="warning"
            />
          )}
          {canEdit ? (
            <Pressable
              accessibilityLabel={t(language, 'component.storyHierarchySheet.addEpisodeHere')}
              accessibilityRole="button"
              onPress={() => onCreateEpisode(work, chapter)}
              style={styles.branchAddButton}
            >
              <Plus color={colors.primary} size={18} strokeWidth={2.2} />
              <Text style={styles.branchAddLabel}>{t(language, "generated.components.StoryHierarchySheet.add.episode.ad67475b")}</Text>
            </Pressable>
          ) : null}
          {episodes.map((episode, episodeIndex) => {
            const episodeTitle = titleForEpisode(episode, language);
            return (
              <TreeRow
                canEdit={canEdit}
                depth={2}
                key={episode.id}
                kind="episode"
                language={language}
                onMenu={() => onOpenMenu({
                  kind: 'episode',
                  work,
                  chapter,
                  episode,
                  chapterIndex,
                  chapterCount,
                  episodeIndex,
                  episodeCount: episodes.length
                })}
                onSelect={() => onSelectEpisode(work.id, chapter.id, episode.id)}
                selected={selectedEpisodeId === episode.id}
                title={`${episode.order}. ${episodeTitle}`}
              />
            );
          })}
          {episodesQuery.isSuccess && episodes.length === 0 ? (
            <Text style={styles.emptyBranch}>{t(language, "generated.components.StoryHierarchySheet.no.episodes.yet.7abbd110")}</Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

function WorkNode({
  api,
  work,
  visible,
  expanded,
  selectedWorkId,
  selectedChapterId,
  selectedEpisodeId,
  sessionKey,
  organizationId,
  language,
  canEdit,
  creationMetadata,
  expandedChapterIds,
  onToggleWork,
  onToggleChapter,
  onSelectWork,
  onSelectChapter,
  onSelectEpisode,
  onCreateChapter,
  onCreateEpisode,
  onOpenMenu
}: WorkNodeProps): React.JSX.Element {
  const oneShotCandidate = creationMetadata?.mode === 'one_shot'
    && creationMetadata.entry_chapter_id !== null
    && creationMetadata.entry_episode_id !== null;
  const queryEnabled = visible && (expanded || selectedWorkId === work.id || oneShotCandidate);
  const chaptersQuery = useQuery({
    enabled: queryEnabled,
    queryKey: chaptersQueryKey(sessionKey, work.id, organizationId),
    queryFn: () => api.getChapters(work.id, organizationId)
  });
  const chapters = sortedByOrder(chaptersQuery.data?.chapters ?? []);
  const chaptersError = currentQueryError({
    data: chaptersQuery.data,
    enabled: queryEnabled,
    error: chaptersQuery.error
  });
  const oneShotChapter = chaptersQuery.isSuccess && !chaptersQuery.isFetching && chaptersQuery.error === null && chapters.length === 1
    && chapters[0]?.id === creationMetadata?.entry_chapter_id
    && chapters[0]?.work_id === work.id
    ? chapters[0]
    : null;
  const oneShotEpisodesQuery = useQuery({
    enabled: visible && oneShotCandidate && oneShotChapter !== null,
    queryKey: episodesQueryKey(sessionKey, oneShotChapter?.id ?? null, organizationId),
    queryFn: () => api.getEpisodes(oneShotChapter?.id ?? '', organizationId),
  });
  const oneShotEntry = oneShotEpisodesQuery.isSuccess && !oneShotEpisodesQuery.isFetching && oneShotEpisodesQuery.error === null
    ? resolveOneShotEntry(creationMetadata, chapters, oneShotEpisodesQuery.data.episodes)
    : null;

  return (
    <View style={styles.branch}>
      <TreeRow
        canEdit={canEdit}
        depth={0}
        expanded={oneShotEntry === null ? expanded : undefined}
        kind="work"
        language={language}
        onMenu={() => onOpenMenu({ kind: 'work', work, oneShot: oneShotEntry !== null })}
        onSelect={() => oneShotEntry === null
          ? onSelectWork(work.id)
          : onSelectEpisode(work.id, oneShotEntry.chapterId, oneShotEntry.episodeId)}
        onToggle={oneShotEntry === null ? () => onToggleWork(work.id) : undefined}
        selected={selectedWorkId === work.id}
        title={work.title}
      />
      {!expanded || oneShotEntry !== null ? null : (
        <View style={styles.childBranch}>
          {chaptersQuery.isLoading ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={colors.primary} size="small" />
              <Text style={styles.loadingLabel}>{t(language, "generated.components.StoryHierarchySheet.loading.chapters.62730c70")}</Text>
            </View>
          ) : null}
          {chaptersError === null || chaptersQuery.data !== undefined ? null : (
            <Notice
              actionLabel={errorRefreshLabel(language)}
              message={operationErrorMessage(chaptersError, { operation: 'loadHierarchy' }, language)}
              onAction={() => { void chaptersQuery.refetch(); }}
              tone="warning"
            />
          )}
          {canEdit ? (
            <Pressable
              accessibilityLabel={t(language, 'component.storyHierarchySheet.addChapterHere')}
              accessibilityRole="button"
              onPress={() => onCreateChapter(work)}
              style={styles.branchAddButton}
            >
              <Plus color={colors.primary} size={18} strokeWidth={2.2} />
              <Text style={styles.branchAddLabel}>{t(language, "generated.components.StoryHierarchySheet.add.chapter.774ad8c0")}</Text>
            </Pressable>
          ) : null}
          {chapters.map((chapter, chapterIndex) => (
            <ChapterNode
              api={api}
              canEdit={canEdit}
              chapter={chapter}
              chapterCount={chapters.length}
              chapterIndex={chapterIndex}
              expanded={expandedChapterIds.has(chapter.id)}
              key={chapter.id}
              language={language}
              onOpenMenu={onOpenMenu}
              onCreateEpisode={onCreateEpisode}
              onSelectChapter={onSelectChapter}
              onSelectEpisode={onSelectEpisode}
              onToggle={() => onToggleChapter(chapter.id)}
              organizationId={organizationId}
              selectedChapterId={selectedChapterId}
              selectedEpisodeId={selectedEpisodeId}
              sessionKey={sessionKey}
              visible={visible}
              work={work}
            />
          ))}
          {chaptersQuery.isSuccess && chapters.length === 0 ? (
            <Text style={styles.emptyBranch}>{t(language, "generated.components.StoryHierarchySheet.no.chapters.yet.4d8608eb")}</Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

export function StoryHierarchySheet({
  api,
  visible,
  works,
  hasNextWorks = false,
  isFetchingNextWorks = false,
  isLoadingWorks = false,
  hierarchyError = null,
  initialAction,
  onEndReachedWorks,
  onRetryHierarchy,
  selectedWorkId,
  selectedChapterId,
  selectedEpisodeId,
  sessionKey,
  userId,
  organizationId,
  language,
  canCreateWork,
  canEdit,
  onClose,
  onSelectWork,
  onSelectChapter,
  onSelectEpisode,
  onChapterDeleted,
  onEpisodeDeleted,
  onBeforeWorkCreate,
  onBeforeWorkDelete,
  onWorkRenamed,
  onWorkDeletionAccepted,
  onWorkBootstrapped,
  onChapterRenamed,
  onEpisodeRenamed
}: StoryHierarchySheetProps): React.JSX.Element {
  const queryClient = useQueryClient();
  const expansionScope = `${userId}:${organizationId ?? 'personal'}`;
  const [workExpansion, setWorkExpansion] = useState<ScopedExpansionState>(() => ({ baseIds: new Set(), loaded: false, overrides: new Map(), scope: expansionScope }));
  const [chapterExpansion, setChapterExpansion] = useState<ScopedExpansionState>(() => ({ baseIds: new Set(), loaded: false, overrides: new Map(), scope: expansionScope }));
  const [menuTarget, setMenuTarget] = useState<MenuTarget | null>(null);
  const [titleIntent, setTitleIntent] = useState<TitleIntent | null>(null);
  const [titleValue, setTitleValue] = useState('');
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<(OperationFailure & { scope: string; titleIntent: TitleIntent | null }) | null>(null);
  const workBootstrapRequestRef = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const wasVisibleRef = useRef(false);
  const errorScope = JSON.stringify([sessionKey, userId, organizationId]);
  const titleScopeRef = useRef(errorScope);
  const liveTitleContextRef = useRef<{
    canCreateWork: boolean;
    canEdit: boolean;
    intent: TitleIntent | null;
    scope: string;
    visible: boolean;
  }>({ canCreateWork, canEdit, intent: titleIntent, scope: errorScope, visible });
  const liveWorkDeletionContextRef = useRef({ canEdit, scope: errorScope, visible });
  const error = failure?.scope === errorScope ? failure.error : null;
  const recordFailure = (cause: unknown, context: OperationErrorContext, intent: TitleIntent | null = null): void => {
    setFailure({ error: cause, context, scope: errorScope, titleIntent: intent });
  };

  useEffect(() => {
    let active = true;
    void loadStoryHierarchyExpansion(userId, organizationId).then((stored) => {
      if (!active) {
        return;
      }
      setWorkExpansion((current) => ({
        baseIds: new Set(stored.workIds),
        loaded: true,
        overrides: current.scope === expansionScope ? current.overrides : new Map(),
        scope: expansionScope
      }));
      setChapterExpansion((current) => ({
        baseIds: new Set(stored.chapterIds),
        loaded: true,
        overrides: current.scope === expansionScope ? current.overrides : new Map(),
        scope: expansionScope
      }));
    });
    return () => {
      active = false;
    };
  }, [expansionScope, organizationId, userId]);

  const effectiveExpandedWorkIds = useMemo(() => {
    const liveWorkIds = new Set(works.map((work) => work.id));
    const result = new Set([...resolvedExpansionIds(workExpansion, expansionScope)].filter((id) => liveWorkIds.has(id)));
    if (selectedWorkId !== null && liveWorkIds.has(selectedWorkId)) {
      result.add(selectedWorkId);
    }
    return result;
  }, [expansionScope, selectedWorkId, workExpansion, works]);

  const effectiveExpandedChapterIds = useMemo(() => {
    const result = resolvedExpansionIds(chapterExpansion, expansionScope);
    if (selectedChapterId !== null) {
      result.add(selectedChapterId);
    }
    return result;
  }, [chapterExpansion, expansionScope, selectedChapterId]);

  useEffect(() => {
    if (!workExpansion.loaded || !chapterExpansion.loaded || workExpansion.scope !== expansionScope || chapterExpansion.scope !== expansionScope) {
      return;
    }
    void saveStoryHierarchyExpansion(userId, organizationId, {
      workIds: [...effectiveExpandedWorkIds],
      chapterIds: [...effectiveExpandedChapterIds]
    });
  }, [
    effectiveExpandedChapterIds,
    effectiveExpandedWorkIds,
    expansionScope,
    workExpansion,
    chapterExpansion,
    organizationId,
    userId
  ]);

  const sortedWorks = useMemo(() => [...works], [works]);
  const workIds = useMemo(() => sortedWorks.map((work) => work.id), [sortedWorks]);
  const creationMetadataQuery = useQuery({
    enabled: visible && workIds.length > 0,
    queryKey: workCreationMetadataQueryKey(sessionKey, organizationId, workIds),
    queryFn: () => api.getWorkCreationMetadata(workIds, organizationId),
    retry: false,
  });
  const creationMetadataByWork = useMemo(() => new Map(
    (creationMetadataQuery.isSuccess && !creationMetadataQuery.isFetching && creationMetadataQuery.error === null
      ? creationMetadataQuery.data.metadata
      : []).map((metadata) => [metadata.work_id, metadata]),
  ), [creationMetadataQuery.data, creationMetadataQuery.error, creationMetadataQuery.isFetching, creationMetadataQuery.isSuccess]);
  const titleValid = titleValue.trim().length >= 1 && titleValue.trim().length <= 200;

  const updateExpansionId = (
    setter: React.Dispatch<React.SetStateAction<ScopedExpansionState>>,
    id: string,
    value: boolean | null
  ): void => {
    setter((current) => {
      const scoped = current.scope === expansionScope
        ? current
        : { baseIds: new Set<string>(), loaded: false, overrides: new Map<string, boolean>(), scope: expansionScope };
      const expanded = scoped.overrides.get(id) ?? scoped.baseIds.has(id);
      const overrides = new Map(scoped.overrides);
      overrides.set(id, value ?? !expanded);
      return { ...scoped, overrides };
    });
  };

  const selectWorkFromTree = (workId: string): void => {
    updateExpansionId(setWorkExpansion, workId, true);
    onSelectWork(workId);
  };

  const selectChapterFromTree = (workId: string, chapterId: string): void => {
    updateExpansionId(setWorkExpansion, workId, true);
    updateExpansionId(setChapterExpansion, chapterId, true);
    onSelectChapter(workId, chapterId);
  };

  const selectEpisodeFromTree = (workId: string, chapterId: string, episodeId: string): void => {
    updateExpansionId(setWorkExpansion, workId, true);
    updateExpansionId(setChapterExpansion, chapterId, true);
    onSelectEpisode(workId, chapterId, episodeId);
  };

  const invalidateWorks = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: worksQueryKey(sessionKey, organizationId) });
  };

  const invalidateChapters = async (workId: string): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: chaptersQueryKey(sessionKey, workId, organizationId) });
  };

  const invalidateAllEpisodes = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['episodes', sessionKey] });
  };

  const chaptersFor = async (workId: string, force = false): Promise<ChapterRecord[]> => {
    if (force) {
      await queryClient.invalidateQueries({ queryKey: chaptersQueryKey(sessionKey, workId, organizationId) });
    }
    const response = await queryClient.fetchQuery({
      queryKey: chaptersQueryKey(sessionKey, workId, organizationId),
      queryFn: () => api.getChapters(workId, organizationId)
    });
    return sortedByOrder(response.chapters);
  };

  const episodesFor = async (chapterId: string, force = false): Promise<EpisodeRecord[]> => {
    if (force) {
      await queryClient.invalidateQueries({ queryKey: episodesQueryKey(sessionKey, chapterId, organizationId) });
    }
    const response = await queryClient.fetchQuery({
      queryKey: episodesQueryKey(sessionKey, chapterId, organizationId),
      queryFn: () => api.getEpisodes(chapterId, organizationId)
    });
    return sortedByOrder(response.episodes);
  };

  const openTitleIntent = (intent: TitleIntent, initialValue = ''): void => {
    setMenuTarget(null);
    setFailure(null);
    setTitleValue(initialValue);
    setTitleIntent(intent);
  };

  useLayoutEffect(() => {
    const scopeChanged = titleScopeRef.current !== errorScope;
    titleScopeRef.current = errorScope;
    liveTitleContextRef.current = { canCreateWork, canEdit, intent: titleIntent, scope: errorScope, visible };
    liveWorkDeletionContextRef.current = { canEdit, scope: errorScope, visible };
    const permissionLost = titleIntent?.kind === 'create-work'
      ? !canCreateWork
      : titleIntent !== null && !canEdit;
    if (!scopeChanged && visible && !permissionLost) {
      return;
    }
    setMenuTarget(null);
    setTitleIntent(null);
    setTitleValue('');
    setFailure(null);
    setPending(false);
  }, [canCreateWork, canEdit, errorScope, titleIntent, visible]);

  useEffect(() => () => {
    liveTitleContextRef.current = {
      ...liveTitleContextRef.current,
      intent: null,
      visible: false
    };
    liveWorkDeletionContextRef.current = {
      ...liveWorkDeletionContextRef.current,
      visible: false
    };
  }, []);

  useEffect(() => {
    const becameVisible = visible && !wasVisibleRef.current;
    wasVisibleRef.current = visible;
    if (!becameVisible || initialAction === undefined || !canCreateWork) {
      return;
    }
    // The entry action belongs to this visibility edge only. A tenant/capability
    // rerender while open must not replay a creation dialog.
    setMenuTarget(null);
    setFailure(null);
    setTitleValue('');
    setTitleIntent({ kind: 'create-work', mode: initialAction === 'create-one-shot' ? 'one_shot' : 'series' });
  }, [canCreateWork, initialAction, visible]);

  const titleHasStaleConflict = error instanceof ApiError && error.code === 'RESOURCE_STALE';
  const titleAlreadyConfirmed = error !== null && failure?.context.confirmed === true && failure.titleIntent === titleIntent;

  const reloadTitleFromIntent = async (): Promise<void> => {
    if (titleIntent === null || pending) {
      return;
    }
    setPending(true);
    try {
      if (titleIntent.kind === 'rename-work') {
        const response = await queryClient.fetchQuery({
          queryKey: workDetailQueryKey(sessionKey, titleIntent.work.id, organizationId),
          queryFn: () => api.getWork(titleIntent.work.id, organizationId),
        });
        setTitleValue(response.title);
      } else if (titleIntent.kind === 'rename-chapter') {
        const chapters = await chaptersFor(titleIntent.work.id, true);
        setTitleValue(chapters.find((chapter) => chapter.id === titleIntent.chapter.id)?.title ?? '');
      } else if (titleIntent.kind === 'rename-episode') {
        const episodes = await episodesFor(titleIntent.chapter.id, true);
        setTitleValue(episodes.find((episode) => episode.id === titleIntent.episode.id)?.title ?? '');
      }
      setFailure(null);
    } catch (reloadError) {
      recordFailure(reloadError, { operation: 'reloadTitle', retainedDraft: 'title' }, titleIntent);
    } finally {
      setPending(false);
    }
  };

  const submitTitle = async (): Promise<void> => {
    if (
      titleIntent === null ||
      !titleValid ||
      pending ||
      titleAlreadyConfirmed ||
      (titleIntent.kind === 'create-work' ? !canCreateWork : !canEdit)
    ) {
      return;
    }
    const operationScope = errorScope;
    const operationIntent = titleIntent;
    const isCurrentTitleOperation = (): boolean => {
      const liveContext = liveTitleContextRef.current;
      return liveContext.scope === operationScope &&
        liveContext.intent === operationIntent &&
        liveContext.visible &&
        (operationIntent.kind === 'create-work'
          ? liveContext.canCreateWork
          : liveContext.canEdit);
    };
    if (!isCurrentTitleOperation()) {
      return;
    }
    const title = titleValue.trim();
    const titleOperations: Record<TitleIntent['kind'], ErrorOperation> = {
      'create-work': 'createWork', 'rename-work': 'renameWork',
      'create-chapter': 'createChapter', 'rename-chapter': 'renameChapter',
      'create-episode': 'createEpisode', 'rename-episode': 'renameEpisode'
    };
    const targetLabel = titleIntent.kind === 'rename-work' ? titleIntent.work.title
      : titleIntent.kind === 'rename-chapter' ? titleForChapter(titleIntent.chapter, language)
      : titleIntent.kind === 'rename-episode' ? titleForEpisode(titleIntent.episode, language) : title;
    let confirmed = false;
    setPending(true);
    setFailure(null);
    try {
      if (titleIntent.kind === 'create-work') {
        if (!await onBeforeWorkCreate() || !isCurrentTitleOperation()) return;
        const fingerprint = JSON.stringify([operationScope, titleIntent.mode, title]);
        if (workBootstrapRequestRef.current?.fingerprint !== fingerprint) {
          workBootstrapRequestRef.current = { fingerprint, requestId: Crypto.randomUUID() };
        }
        const bootstrapRequest = workBootstrapRequestRef.current;
        const created = await api.bootstrapWork({
          title,
          mode: titleIntent.mode,
          request_id: bootstrapRequest.requestId,
        }, organizationId);
        confirmed = true;
        if (!isCurrentTitleOperation()) {
          return;
        }
        queryClient.setQueryData(workDetailQueryKey(sessionKey, created.work.id, organizationId), created.work);
        // A bootstrap response proves only its entry graph, not that legacy
        // clients have not since added siblings. Preserve cached collections
        // and mark them stale so the normal hierarchy GET establishes sole-graph
        // completeness before any one-shot flattening.
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: chaptersQueryKey(sessionKey, created.work.id, organizationId),
          }),
          queryClient.invalidateQueries({
            queryKey: episodesQueryKey(sessionKey, created.chapter.id, organizationId),
          }),
        ]);
        const selected = await onWorkBootstrapped(created.work.id, created.chapter.id, created.episode.id);
        if (!isCurrentTitleOperation()) {
          return;
        }
        if (!selected) {
          throw new Error('Created work could not be selected in the active workspace');
        }
        await Promise.all([
          invalidateWorks(),
          queryClient.invalidateQueries({ queryKey: ['work-creation-metadata', sessionKey, organizationId ?? 'personal'] }),
        ]);
        if (workBootstrapRequestRef.current === bootstrapRequest) workBootstrapRequestRef.current = null;
      } else if (titleIntent.kind === 'rename-work') {
        await api.updateWork(titleIntent.work.id, { title, expected_updated_at: titleIntent.work.updated_at }, organizationId);
        confirmed = true;
        if (!isCurrentTitleOperation()) {
          return;
        }
        onWorkRenamed(titleIntent.work.id, title);
        await invalidateWorks();
      } else if (titleIntent.kind === 'create-chapter') {
        const create = async (force: boolean): Promise<ChapterRecord> => {
          const chapters = await chaptersFor(titleIntent.work.id, force);
          return api.createChapter(
            titleIntent.work.id,
            buildNewChapterPayload(title, chapters),
            organizationId
          );
        };
        let created: ChapterRecord;
        try {
          created = await create(false);
        } catch (createError) {
          if (!(createError instanceof ApiError) || createError.status !== 409) {
            throw createError;
          }
          created = await create(true);
        }
        confirmed = true;
        if (!isCurrentTitleOperation()) {
          return;
        }
        updateExpansionId(setWorkExpansion, titleIntent.work.id, true);
        updateExpansionId(setChapterExpansion, created.id, true);
        await invalidateChapters(titleIntent.work.id);
        onSelectChapter(titleIntent.work.id, created.id);
      } else if (titleIntent.kind === 'rename-chapter') {
        await api.updateChapter(titleIntent.chapter.id, { title, expected_updated_at: titleIntent.chapter.updated_at }, organizationId);
        confirmed = true;
        if (!isCurrentTitleOperation()) {
          return;
        }
        onChapterRenamed(titleIntent.chapter.id, title);
        await invalidateChapters(titleIntent.work.id);
      } else if (titleIntent.kind === 'create-episode') {
        const create = async (force: boolean): Promise<EpisodeRecord> => {
          const episodes = await episodesFor(titleIntent.chapter.id, force);
          return api.createEpisode(
            titleIntent.chapter.id,
            buildNewEpisodePayload(title, episodes),
            organizationId
          );
        };
        let created: EpisodeRecord;
        try {
          created = await create(false);
        } catch (createError) {
          if (!(createError instanceof ApiError) || createError.status !== 409) {
            throw createError;
          }
          created = await create(true);
        }
        confirmed = true;
        if (!isCurrentTitleOperation()) {
          return;
        }
        updateExpansionId(setWorkExpansion, titleIntent.work.id, true);
        updateExpansionId(setChapterExpansion, titleIntent.chapter.id, true);
        await queryClient.invalidateQueries({
          queryKey: episodesQueryKey(sessionKey, titleIntent.chapter.id, organizationId)
        });
        onSelectEpisode(titleIntent.work.id, titleIntent.chapter.id, created.id);
      } else {
        await api.updateEpisode(titleIntent.episode.id, { title, expected_updated_at: titleIntent.episode.updated_at }, organizationId);
        confirmed = true;
        if (!isCurrentTitleOperation()) {
          return;
        }
        onEpisodeRenamed(titleIntent.episode.id, title);
        await queryClient.invalidateQueries({
          queryKey: episodesQueryKey(sessionKey, titleIntent.chapter.id, organizationId)
        });
      }
      if (isCurrentTitleOperation()) {
        setTitleIntent(null);
        setTitleValue('');
      }
    } catch (submitError) {
      if (isCurrentTitleOperation()) {
        recordFailure(submitError, { operation: titleOperations[titleIntent.kind], targetLabel, retainedDraft: confirmed ? undefined : 'title', confirmed }, titleIntent);
      }
    } finally {
      if (isCurrentTitleOperation()) {
        setPending(false);
      }
    }
  };

  const moveChapter = async (
    target: Extract<MenuTarget, { kind: 'chapter' }>,
    direction: 'up' | 'down'
  ): Promise<void> => {
    setMenuTarget(null);
    setPending(true);
    setFailure(null);
    let confirmed = false;
    try {
      await api.moveChapter(target.chapter.id, direction, organizationId);
      confirmed = true;
      await invalidateChapters(target.work.id);
    } catch (moveError) {
      recordFailure(moveError, { operation: 'moveChapter', targetLabel: titleForChapter(target.chapter, language), confirmed });
    } finally {
      setPending(false);
    }
  };

  const moveEpisode = async (
    target: Extract<MenuTarget, { kind: 'episode' }>,
    direction: 'up' | 'down'
  ): Promise<void> => {
    setMenuTarget(null);
    setPending(true);
    setFailure(null);
    let confirmed = false;
    const crossChapter =
      (direction === 'up' && target.episodeIndex === 0) ||
      (direction === 'down' && target.episodeIndex === target.episodeCount - 1);
    try {
      const movedEpisode = await api.moveEpisode(target.episode.id, direction, organizationId, crossChapter);
      confirmed = true;
      if (
        crossChapter &&
        selectedEpisodeId === target.episode.id &&
        movedEpisode.chapter_id !== target.chapter.id
      ) {
        selectEpisodeFromTree(target.work.id, movedEpisode.chapter_id, movedEpisode.id);
      }
      await invalidateAllEpisodes();
      await invalidateChapters(target.work.id);
    } catch (moveError) {
      recordFailure(moveError, { operation: 'moveEpisode', targetLabel: titleForEpisode(target.episode, language), confirmed });
    } finally {
      setPending(false);
    }
  };

  const deleteChapter = (target: Extract<MenuTarget, { kind: 'chapter' }>): void => {
    setMenuTarget(null);
    confirmDestructiveAction({
      language,
      title: t(language, "generated.components.StoryHierarchySheet.delete.chapter.e0a09ce2"),
      message: t(language, 'component.storyHierarchySheet.deleteChapterMessage', {
        title: titleForChapter(target.chapter, language)
      }),
      onConfirm: () => {
        setPending(true);
        setFailure(null);
        let confirmed = false;
        void api.deleteChapter(target.chapter.id, organizationId)
          .then(async () => {
            confirmed = true;
            updateExpansionId(setChapterExpansion, target.chapter.id, false);
            onChapterDeleted(target.chapter.id);
            await invalidateChapters(target.work.id);
            await invalidateAllEpisodes();
          })
          .catch((cause: unknown) => recordFailure(cause, { operation: 'deleteChapter', targetLabel: titleForChapter(target.chapter, language), confirmed }))
          .finally(() => setPending(false));
      }
    });
  };

  const deleteEpisode = (target: Extract<MenuTarget, { kind: 'episode' }>): void => {
    setMenuTarget(null);
    confirmDestructiveAction({
      language,
      title: t(language, "generated.components.StoryHierarchySheet.delete.episode.547dddda"),
      message: t(language, 'component.storyHierarchySheet.deleteEpisodeMessage', {
        title: titleForEpisode(target.episode, language)
      }),
      onConfirm: () => {
        setPending(true);
        setFailure(null);
        let confirmed = false;
        void api.deleteEpisode(target.episode.id, organizationId)
          .then(async () => {
            confirmed = true;
            onEpisodeDeleted(target.episode.id);
            await queryClient.invalidateQueries({
              queryKey: episodesQueryKey(sessionKey, target.chapter.id, organizationId)
            });
          })
          .catch((cause: unknown) => recordFailure(cause, { operation: 'deleteEpisode', targetLabel: titleForEpisode(target.episode, language), confirmed }))
          .finally(() => setPending(false));
      }
    });
  };

  const deleteWork = (target: Extract<MenuTarget, { kind: 'work' }>): void => {
    setMenuTarget(null);
    const operationScope = errorScope;
    const isCurrentDeletion = (): boolean => {
      const live = liveWorkDeletionContextRef.current;
      return live.scope === operationScope && live.visible && live.canEdit;
    };
    confirmDestructiveAction({
      language,
      title: workDeletionMessage(language, 'deleteTitle'),
      message: workDeletionMessage(language, 'deleteWarning', { title: target.work.title }),
      onConfirm: () => {
        void (async () => {
          if (!isCurrentDeletion() || !await onBeforeWorkDelete(target.work.id) || !isCurrentDeletion()) return;
          setPending(true);
          setFailure(null);
          let confirmed = false;
          try {
            const deletion = await api.deleteWork(target.work.id, organizationId);
            confirmed = true;
            await Promise.allSettled([
              invalidateWorks(),
              queryClient.invalidateQueries({ queryKey: workDetailQueryKey(sessionKey, target.work.id, organizationId) }),
              queryClient.invalidateQueries({ queryKey: ['chapters', sessionKey] }),
              queryClient.invalidateQueries({ queryKey: ['episodes', sessionKey] }),
              queryClient.invalidateQueries({ queryKey: ['work-deletions', sessionKey, organizationId ?? 'personal'] })
            ]);
            if (isCurrentDeletion()) await onWorkDeletionAccepted(deletion);
          } catch (cause) {
            await Promise.allSettled([
              queryClient.invalidateQueries({ queryKey: ['work-deletions', sessionKey, organizationId ?? 'personal'] }),
              invalidateWorks(),
              queryClient.invalidateQueries({ queryKey: workDetailQueryKey(sessionKey, target.work.id, organizationId) })
            ]);
            if (isCurrentDeletion()) {
              recordFailure(cause, { operation: 'deleteWork', targetLabel: target.work.title, confirmed });
            }
          } finally {
            if (isCurrentDeletion()) setPending(false);
          }
        })();
      }
    });
  };

  const renderMenuItems = (): React.JSX.Element[] => {
    if (menuTarget === null) {
      return [];
    }
    const items: React.JSX.Element[] = [];
    const item = (
      key: string,
      label: string,
      icon: React.JSX.Element,
      onPress: () => void,
      disabled = false,
      danger = false
    ): void => {
      items.push(
        <Pressable
          accessibilityLabel={label}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          disabled={disabled || pending}
          key={key}
          onPress={onPress}
          style={[styles.menuItem, danger ? styles.menuItemDanger : null, disabled ? styles.disabled : null]}
        >
          {icon}
          <Text style={[styles.menuItemLabel, danger ? styles.menuItemLabelDanger : null]}>{label}</Text>
        </Pressable>
      );
    };

    if (menuTarget.kind === 'work') {
      const target = menuTarget;
      item(
        'rename',
        t(language, "generated.components.StoryHierarchySheet.rename.work.25fb474a"),
        <Pencil color={colors.ink} size={19} />,
        () => openTitleIntent({ kind: 'rename-work', work: menuTarget.work }, menuTarget.work.title)
      );
      if (!menuTarget.oneShot) {
        item(
          'add',
          t(language, "generated.components.StoryHierarchySheet.add.chapter.774ad8c0"),
          <Plus color={colors.primary} size={19} />,
          () => openTitleIntent({ kind: 'create-chapter', work: menuTarget.work })
        );
      }
      item(
        'delete',
        workDeletionMessage(language, 'deleteMenu'),
        <Trash2 color={colors.danger} size={19} />,
        () => deleteWork(target),
        false,
        true
      );
      return items;
    }

    if (menuTarget.kind === 'chapter') {
      const target = menuTarget;
      item(
        'rename',
        t(language, "generated.components.StoryHierarchySheet.rename.chapter.17ae9932"),
        <Pencil color={colors.ink} size={19} />,
        () => openTitleIntent(
          { kind: 'rename-chapter', work: target.work, chapter: target.chapter },
          titleForChapter(target.chapter, language)
        )
      );
      item(
        'up',
        t(language, "generated.components.StoryHierarchySheet.move.chapter.up.df887d97"),
        <ArrowUp color={colors.ink} size={19} />,
        () => void moveChapter(target, 'up'),
        target.chapterIndex === 0
      );
      item(
        'down',
        t(language, "generated.components.StoryHierarchySheet.move.chapter.down.47aaa561"),
        <ArrowDown color={colors.ink} size={19} />,
        () => void moveChapter(target, 'down'),
        target.chapterIndex === target.chapterCount - 1
      );
      item(
        'add',
        t(language, "generated.components.StoryHierarchySheet.add.episode.ad67475b"),
        <Plus color={colors.primary} size={19} />,
        () => openTitleIntent({ kind: 'create-episode', work: target.work, chapter: target.chapter })
      );
      item(
        'delete',
        t(language, "generated.components.StoryHierarchySheet.delete.chapter.f8d64810"),
        <Trash2 color={colors.danger} size={19} />,
        () => deleteChapter(target),
        false,
        true
      );
      return items;
    }

    const target = menuTarget;
    item(
      'rename',
      t(language, "generated.components.StoryHierarchySheet.rename.episode.4736dfbc"),
      <Pencil color={colors.ink} size={19} />,
      () => openTitleIntent(
        { kind: 'rename-episode', work: target.work, chapter: target.chapter, episode: target.episode },
        titleForEpisode(target.episode, language)
      )
    );
    item(
      'up',
      t(language, "generated.components.StoryHierarchySheet.move.episode.up.2d9e4ca9"),
      <ArrowUp color={colors.ink} size={19} />,
      () => void moveEpisode(target, 'up'),
      !canMoveEpisodeInHierarchy({ ...target, direction: 'up' })
    );
    item(
      'down',
      t(language, "generated.components.StoryHierarchySheet.move.episode.down.f34dd42c"),
      <ArrowDown color={colors.ink} size={19} />,
      () => void moveEpisode(target, 'down'),
      !canMoveEpisodeInHierarchy({ ...target, direction: 'down' })
    );
    item(
      'delete',
      t(language, "generated.components.StoryHierarchySheet.delete.episode.2ead8f62"),
      <Trash2 color={colors.danger} size={19} />,
      () => deleteEpisode(target),
      false,
      true
    );
    return items;
  };

  const failureContext = failure === null ? null : {
    ...failure.context,
    retainedDraft: failure.titleIntent === titleIntent ? failure.context.retainedDraft : undefined
  };
  const refreshConfirmedOperation = (): void => {
    if (pending || failure === null) return;
    setPending(true);
    void Promise.all([
      invalidateWorks(), invalidateAllEpisodes(),
      queryClient.invalidateQueries({ queryKey: ['chapters', sessionKey] })
    ]).then(() => {
      setFailure(null);
      if (failure.titleIntent !== null) { setTitleIntent(null); setTitleValue(''); }
    }).catch((cause: unknown) => recordFailure(cause, failure.context, failure.titleIntent))
      .finally(() => setPending(false));
  };
  const refreshDeleteStatus = (): void => {
    if (pending) return;
    setPending(true);
    void Promise.all([
      invalidateWorks(),
      queryClient.invalidateQueries({ queryKey: ['work-deletions', sessionKey, organizationId ?? 'personal'] })
    ]).then(() => setFailure(null))
      .catch((cause: unknown) => recordFailure(cause, { operation: 'loadWorkDeletions' }))
      .finally(() => setPending(false));
  };
  const deleteFailure = failureContext?.operation === 'deleteWork';
  const deleteRecoveryMessage = deleteFailure && error instanceof ApiError && error.status === 409
    ? workDeletionMessage(language, 'activeConflict')
    : undefined;
  const errorNotice = error === null || failureContext === null ? null : (
    <Notice
      announce
      message={operationErrorMessage(error, failureContext, language, deleteRecoveryMessage)}
      actionLabel={deleteFailure || failureContext.confirmed === true ? errorRefreshLabel(language) : undefined}
      onAction={deleteFailure ? refreshDeleteStatus : failureContext.confirmed === true ? refreshConfirmedOperation : undefined}
      tone="warning"
    />
  );
  const titleDialogHeading = titleIntent === null
    ? ''
    : titleIntent.kind === 'create-work'
      ? t(language, "generated.components.StoryHierarchySheet.add.work.3c9ddf25")
      : titleIntent.kind === 'rename-work'
        ? t(language, "generated.components.StoryHierarchySheet.rename.work.25fb474a")
        : titleIntent.kind === 'create-chapter'
          ? t(language, "generated.components.StoryHierarchySheet.add.chapter.774ad8c0")
          : titleIntent.kind === 'rename-chapter'
            ? t(language, "generated.components.StoryHierarchySheet.rename.chapter.17ae9932")
            : titleIntent.kind === 'create-episode'
              ? t(language, "generated.components.StoryHierarchySheet.add.episode.ad67475b")
              : t(language, "generated.components.StoryHierarchySheet.rename.episode.4736dfbc");

  const dismissTitle = (): void => {
    if (pending) return;
    liveTitleContextRef.current = { ...liveTitleContextRef.current, intent: null };
    setTitleIntent(null);
    setTitleValue('');
    setFailure(null);
  };
  const closeTopmostOverlay = (): void => {
    if (pending) return;
    if (titleIntent !== null) { dismissTitle(); return; }
    if (menuTarget !== null) { setMenuTarget(null); return; }
    onClose();
  };
  const overlayVisible = menuTarget !== null || titleIntent !== null;

  // One native presentation owns all safe-area insets. Menu/title overlays share
  // that coordinate space, so dismissing them cannot leave an iOS modal barrier.
  return (
    <>
      <Modal animationType="slide" onRequestClose={closeTopmostOverlay} presentationStyle="fullScreen" visible={visible}>
        <SafeAreaView
          accessibilityLabel={t(language, "generated.components.StoryHierarchySheet.story.hierarchy.28f3f754")}
          accessibilityViewIsModal
          edges={['top', 'right', 'bottom', 'left']}
          onAccessibilityEscape={closeTopmostOverlay}
          style={styles.sheet}
        >
        <View style={styles.sheetViewport}>
        <View collapsable={false} accessibilityElementsHidden={overlayVisible} importantForAccessibility={overlayVisible ? 'no-hide-descendants' : 'auto'} pointerEvents={overlayVisible ? 'none' : 'auto'} style={styles.sheetBody}>
          <View style={styles.sheetHeader}>
            <View style={styles.sheetHeaderTop}>
              <View style={styles.sheetHeading}>
                <Text style={styles.eyebrow}>{t(language, "generated.components.StoryHierarchySheet.story.hierarchy.28f3f754")}</Text>
                <Text style={styles.sheetTitle}>{t(language, "generated.components.StoryHierarchySheet.works.chapters.and.episodes.c73674e6")}</Text>
              </View>
              <Pressable
                accessibilityLabel={t(language, "generated.components.StoryHierarchySheet.close.603bc62f")}
                accessibilityRole="button"
                disabled={pending}
                onPress={closeTopmostOverlay}
                style={styles.headerIconButton}
              >
                <X color={colors.ink} size={23} strokeWidth={2.2} />
              </Pressable>
            </View>
            {canCreateWork ? (
              <View style={styles.headerCreateActions}>
                {(['one_shot', 'series'] as const).map((mode) => (
                <Pressable
                  accessibilityLabel={t(language, mode === 'one_shot' ? 'navigation.createOneShot' : 'navigation.createSeries')}
                  accessibilityRole="button"
                  disabled={pending}
                  key={mode}
                  onPress={() => openTitleIntent({ kind: 'create-work', mode })}
                  style={styles.headerCreateButton}
                >
                  <Plus color={colors.primary} size={17} strokeWidth={2.2} />
                  <Text style={styles.headerCreateLabel}>{t(language, mode === 'one_shot' ? 'navigation.createOneShot' : 'navigation.createSeries')}</Text>
                </Pressable>
                ))}
              </View>
            ) : null}
          </View>
          {titleIntent === null ? errorNotice : null}
          {!canEdit ? (
            <Notice
              message={t(language, "generated.components.StoryHierarchySheet.your.role.can.select.items.but.cannot.ed.3edca1a1")}
              tone="info"
            />
          ) : null}
          {hierarchyError === null || sortedWorks.length > 0 ? null : (
            <Notice
              actionLabel={onRetryHierarchy === undefined ? undefined : errorRefreshLabel(language)}
              message={operationErrorMessage(hierarchyError, { operation: 'loadHierarchy' }, language)}
              onAction={onRetryHierarchy}
              tone="warning"
            />
          )}
          <FlatList
            contentContainerStyle={styles.tree}
            data={sortedWorks}
            initialNumToRender={8}
            keyboardShouldPersistTaps="handled"
            keyExtractor={(work) => work.id}
            ListEmptyComponent={
              isLoadingWorks
                ? (
                    <View style={styles.loadingRow}>
                      <ActivityIndicator
                        accessibilityLabel={t(language, 'generated.components.OrganizationCollectionModal.loading.7c96f399')}
                        color={colors.primary}
                        size="small"
                      />
                    </View>
                  )
                : hierarchyError === null
                  ? (
                      <Text style={styles.emptyRoot}>
                        {t(language, "generated.components.StoryHierarchySheet.no.works.yet.use.to.create.one.b9c65592")}
                      </Text>
                    )
                  : null
            }
            ListFooterComponent={
              isFetchingNextWorks
                ? <ActivityIndicator color={colors.primary} size="small" />
                : null
            }
            maxToRenderPerBatch={8}
            onEndReached={() => {
              if (hasNextWorks && !isFetchingNextWorks) {
                onEndReachedWorks?.();
              }
            }}
            onEndReachedThreshold={0.5}
            renderItem={({ item: work, index: workIndex }) => (
              <WorkNode
                api={api}
                canEdit={canEdit}
                creationMetadata={creationMetadataByWork.get(work.id)}
                expanded={effectiveExpandedWorkIds.has(work.id)}
                expandedChapterIds={effectiveExpandedChapterIds}
                key={work.id}
                language={language}
                onOpenMenu={setMenuTarget}
                onCreateChapter={(work) => openTitleIntent({ kind: 'create-chapter', work })}
                onCreateEpisode={(work, chapter) => openTitleIntent({ kind: 'create-episode', work, chapter })}
                onSelectChapter={selectChapterFromTree}
                onSelectEpisode={selectEpisodeFromTree}
                onSelectWork={selectWorkFromTree}
                onToggleChapter={(chapterId) => updateExpansionId(setChapterExpansion, chapterId, null)}
                onToggleWork={(workId) => updateExpansionId(setWorkExpansion, workId, null)}
                organizationId={organizationId}
                selectedChapterId={selectedChapterId}
                selectedEpisodeId={selectedEpisodeId}
                selectedWorkId={selectedWorkId}
                sessionKey={sessionKey}
                visible={visible}
                work={work}
                workIndex={workIndex}
              />
            )}
            windowSize={7}
          />
          {pending ? (
            <View style={styles.pendingBar}>
              <ActivityIndicator color={colors.primary} size="small" />
              <Text style={styles.pendingLabel}>{t(language, "generated.components.StoryHierarchySheet.updating.246dcabf")}</Text>
            </View>
          ) : null}
        </View>

      {menuTarget === null ? null : (
        <Pressable
          accessibilityLabel={t(language, "generated.components.StoryHierarchySheet.close.603bc62f")}
          accessibilityRole="button"
          onPress={() => setMenuTarget(null)}
          style={[styles.overlay, styles.backdrop]}
        >
          <View style={styles.bottomModalSafeArea}>
            <View
              accessibilityLabel={t(language, "generated.components.StoryHierarchySheet.story.hierarchy.28f3f754")}
              accessibilityViewIsModal
              onAccessibilityEscape={() => setMenuTarget(null)}
              onStartShouldSetResponder={() => true}
              style={styles.menuSheet}
            >
              <Text numberOfLines={2} style={styles.menuTitle}>
                {menuTarget?.kind === 'work'
                  ? menuTarget.work.title
                  : menuTarget?.kind === 'chapter'
                    ? titleForChapter(menuTarget.chapter, language)
                    : menuTarget?.kind === 'episode'
                      ? titleForEpisode(menuTarget.episode, language)
                      : ''}
              </Text>
              {renderMenuItems()}
            </View>
          </View>
        </Pressable>
      )}

      {titleIntent === null ? null : (
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={[styles.overlay, styles.titleKeyboardAvoider]}
        >
          <Pressable
            accessibilityLabel={t(language, "generated.components.StoryHierarchySheet.close.603bc62f")}
            accessibilityRole="button"
            onPress={dismissTitle}
            style={styles.titleBackdrop}
          >
            <View style={styles.titleModalSafeArea}>
              <View
                accessibilityLabel={titleDialogHeading}
                accessibilityViewIsModal
                onAccessibilityEscape={dismissTitle}
                onStartShouldSetResponder={() => true}
                style={styles.titleDialog}
              >
                <Text style={styles.dialogTitle}>{titleDialogHeading}</Text>
                {errorNotice}
                <TextInput
                  accessibilityLabel={t(language, "generated.components.StoryHierarchySheet.title.d8135461")}
                  autoCapitalize="sentences"
                  autoCorrect={false}
                  autoFocus
                  maxLength={200}
                  onChangeText={setTitleValue}
                  onSubmitEditing={() => void submitTitle()}
                  placeholder={t(language, "generated.components.StoryHierarchySheet.enter.a.title.d4d3374f")}
                  placeholderTextColor={colors.placeholder}
                  returnKeyType="done"
                  style={styles.titleInput}
                  value={titleValue}
                />
                {!titleValid && titleValue.length > 0 ? (
                  <Text style={styles.validation}>
                    {t(language, "generated.components.StoryHierarchySheet.enter.a.title.from.1.to.200.characters.6b024aa4")}
                  </Text>
                ) : null}
                {titleHasStaleConflict ? (
                  <PrimaryButton
                    disabled={pending}
                    label={t(language, "generated.components.StoryHierarchySheet.reload.latest.state.327b1d0e")}
                    onPress={() => void reloadTitleFromIntent()}
                    variant="secondary"
                  />
                ) : null}
                <View style={styles.dialogButtons}>
                  <PrimaryButton
                    disabled={pending}
                    label={t(language, "generated.components.StoryHierarchySheet.cancel.3672b0b9")}
                    onPress={dismissTitle}
                    variant="ghost"
                  />
                  <PrimaryButton
                    disabled={!titleValid || titleHasStaleConflict || titleAlreadyConfirmed}
                    label={titleIntent?.kind.startsWith('create-')
                      ? t(language, "generated.components.StoryHierarchySheet.add.8b69f421")
                      : t(language, "generated.components.StoryHierarchySheet.save.80b89d5e")}
                    loading={pending}
                    onPress={() => void submitTitle()}
                  />
                </View>
              </View>
            </View>
          </Pressable>
        </KeyboardAvoidingView>
      )}
        </View>
        </SafeAreaView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  sheetViewport: { flex: 1, position: 'relative' },
  sheetBody: { flex: 1, minHeight: 0 },
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  backdrop: {
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.82)',
    flex: 1,
    justifyContent: 'flex-end',
    padding: spacing.md
  },
  bottomModalSafeArea: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'flex-end',
    width: '100%'
  },
  branch: {
    // FlatList cells must take their measured content height so nested episode rows remain scrollable.
  },
  branchAddButton: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.xs,
    minHeight: 44,
    paddingHorizontal: spacing.xl
  },
  branchAddLabel: {
    ...textStyles.body,
    color: colors.primary,
    fontWeight: '700'
  },
  chevronSpacer: {
    height: 44,
    width: 44
  },
  childBranch: {
    borderLeftColor: colors.borderStrong,
    borderLeftWidth: 1,
    marginLeft: 22
  },
  depthOne: {
    paddingLeft: spacing.xs
  },
  depthTwo: {
    paddingLeft: spacing.lg
  },
  dialogButtons: {
    flexDirection: 'row',
    gap: spacing.sm,
    justifyContent: 'flex-end'
  },
  dialogTitle: {
    ...textStyles.sectionTitle
  },
  disabled: {
    opacity: 0.4
  },
  emptyBranch: {
    ...textStyles.caption,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm
  },
  emptyRoot: {
    ...textStyles.body,
    color: colors.muted,
    padding: spacing.xl,
    textAlign: 'center'
  },
  eyebrow: {
    color: colors.primary,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0
  },
  headerCreateActions: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs
  },
  headerCreateButton: {
    alignItems: 'center',
    borderColor: colors.border,
    borderRadius: radius.sm,
    borderWidth: 1,
    flexDirection: 'row',
    flexGrow: 1,
    gap: 3,
    justifyContent: 'center',
    minHeight: 44,
    minWidth: 132,
    paddingHorizontal: spacing.xs,
  },
  headerCreateLabel: {
    ...textStyles.caption,
    color: colors.primary,
    fontWeight: '700',
  },
  headerIconButton: {
    alignItems: 'center',
    borderColor: colors.border,
    borderRadius: radius.sm,
    borderWidth: 1,
    height: 44,
    justifyContent: 'center',
    width: 44
  },
  iconButton: {
    alignItems: 'center',
    height: 44,
    justifyContent: 'center',
    width: 44
  },
  loadingLabel: {
    ...textStyles.caption
  },
  loadingRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.lg
  },
  menuItem: {
    alignItems: 'center',
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: 'row',
    gap: spacing.md,
    minHeight: 52,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  menuItemDanger: {
    backgroundColor: colors.dangerSurface
  },
  menuItemLabel: {
    ...textStyles.body,
    flex: 1,
    fontWeight: '700'
  },
  menuItemLabelDanger: {
    color: colors.danger
  },
  menuSheet: {
    backgroundColor: colors.surfaceRaised,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    borderWidth: 1,
    maxWidth: 560,
    overflow: 'hidden',
    width: '100%'
  },
  menuTitle: {
    ...textStyles.sectionTitle,
    borderBottomColor: colors.borderStrong,
    borderBottomWidth: 1,
    padding: spacing.md
  },
  pendingBar: {
    alignItems: 'center',
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: 'row',
    gap: spacing.sm,
    justifyContent: 'center',
    minHeight: 44
  },
  pendingLabel: {
    ...textStyles.caption,
    color: colors.primary,
    fontWeight: '700'
  },
  sheet: {
    backgroundColor: colors.canvas,
    flex: 1,
    paddingTop: spacing.md
  },
  sheetHeader: {
    borderBottomColor: colors.borderStrong,
    borderBottomWidth: 1,
    gap: spacing.xs,
    paddingBottom: spacing.md,
    paddingHorizontal: spacing.md
  },
  sheetHeaderTop: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between'
  },
  sheetHeading: {
    flex: 1,
    gap: 2
  },
  sheetTitle: {
    ...textStyles.title
  },
  titleDialog: {
    backgroundColor: colors.surfaceRaised,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    borderWidth: 1,
    gap: spacing.md,
    maxWidth: 560,
    padding: spacing.lg,
    width: '100%'
  },
  titleBackdrop: {
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.82)',
    flex: 1,
    padding: spacing.md
  },
  titleKeyboardAvoider: {
    flex: 1
  },
  titleModalSafeArea: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'flex-start',
    paddingTop: spacing.xxl * 2 - spacing.md,
    width: '100%'
  },
  titleInput: {
    backgroundColor: colors.field,
    borderColor: colors.controlBorder,
    borderRadius: radius.sm,
    borderWidth: 1,
    color: colors.ink,
    fontSize: 16,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  tree: {
    paddingBottom: spacing.xxl,
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.sm
  },
  treeRow: {
    alignItems: 'center',
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    minHeight: 48
  },
  treeRowSelected: {
    backgroundColor: 'rgba(229, 199, 107, 0.10)',
    borderLeftColor: colors.primary,
    borderLeftWidth: 3
  },
  treeTitle: {
    ...textStyles.body,
    flex: 1,
    fontWeight: '600'
  },
  treeTitleButton: {
    alignItems: 'center',
    flex: 1,
    flexDirection: 'row',
    gap: spacing.sm,
    minHeight: 44,
    minWidth: 0
  },
  treeTitleSelected: {
    color: colors.primary,
    fontWeight: '700'
  },
  validation: {
    ...textStyles.caption,
    color: colors.warning
  }
});
