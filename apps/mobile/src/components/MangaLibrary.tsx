import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ActionableErrorNotice } from '@/components/ActionableErrorNotice';
import { useQuery } from '@tanstack/react-query';
import { resolveOneShotEntry } from '@/domain/workCreation';
import { workCreationMetadataQueryKey } from '@/lib/queryKeys';
import { PrimaryButton } from '@/components/PrimaryButton';
import { Screen } from '@/components/Screen';
import { StoryHierarchySheet } from '@/components/StoryHierarchySheet';
import { WorkDeletionStatusList } from '@/components/WorkDeletionStatusList';
import type { WorkspaceContextData } from '@/components/WorkspaceContextPicker';
import { colors, radius, spacing, textStyles } from '@/constants/theme';
import type { MangaCreationStep } from '@/domain/mangaWorkflow';
import type { WorkDeletionRecord } from '@/domain/workDeletion';
import { t } from '@/lib/i18n';
import { refreshMessage } from '@/lib/i18nRefreshMessages';
import { useAppState } from '@/state/appState';
import { useDirtyState } from '@/state/dirtyState';

interface MangaLibraryProps {
  context: WorkspaceContextData;
  onCreatedEpisode: (workId: string, chapterId: string, episodeId: string) => Promise<boolean>;
  onResume: () => void;
  resumeStep: MangaCreationStep;
  loadingProgress: boolean;
  progressError: unknown;
  onRetryProgress: () => void;
}

interface PendingResumeTarget {
  scope: string;
  workId: string;
  chapterId: string | null;
  episodeId: string | null;
  title: string;
}

// Reuse the established hierarchy CRUD and its authorization/dirty selection path.
// The library only chooses context; opening a work never generates or saves it.
export function MangaLibrary({
  context, onCreatedEpisode, onResume, loadingProgress, progressError, onRetryProgress
}: MangaLibraryProps): React.JSX.Element {
  const { api, hasCapability, language, logout, selection, session, sessionKey, updateSelection } = useAppState();
  const { resolveDirtyEditors } = useDirtyState();
  const [hierarchyEntry, setHierarchyEntry] = useState<'browse' | 'create-series' | 'create-one-shot' | null>(null);
  const canEdit = hasCapability('edit_work');
  const canCreateWork = hasCapability('create_work');
  const deletionScope = JSON.stringify([sessionKey, selection.organizationId]);
  const deletionVisible = hierarchyEntry !== null;
  const liveDeletionContext = useRef({ canCreateWork, canEdit, scope: deletionScope, selectedWorkId: selection.workId, visible: deletionVisible });
  useLayoutEffect(() => {
    liveDeletionContext.current = { canCreateWork, canEdit, scope: deletionScope, selectedWorkId: selection.workId, visible: deletionVisible };
  }, [canCreateWork, canEdit, deletionScope, deletionVisible, selection.workId]);
  useEffect(() => () => {
    liveDeletionContext.current = { ...liveDeletionContext.current, visible: false };
  }, []);
  const episode = context.episodes.find((item) => item.id === context.selectedEpisodeId);
  const work = context.works.find((item) => item.id === context.selectedWorkId);
  const chapter = context.chapters.find((item) => item.id === context.selectedChapterId);
  const workIds = context.works.map(item => item.id);
  const metadataQuery = useQuery({ queryKey: workCreationMetadataQueryKey(sessionKey, selection.organizationId, workIds), enabled: workIds.length > 0, queryFn: () => api.getWorkCreationMetadata(workIds, selection.organizationId) });
  const [pendingResumeTarget, setPendingResumeTarget] = useState<PendingResumeTarget | null>(null);
  const [pendingScope, setPendingScope] = useState(deletionScope);
  const selectionRequest = useRef(0);
  const selectionUpdateInFlight = useRef<Promise<boolean> | null>(null);
  const mounted = useRef(true);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => { selectionRequest.current += 1; }, [deletionScope]);
  if (pendingScope !== deletionScope) {
    setPendingScope(deletionScope);
    setPendingResumeTarget(null);
  }
  const [openError, setOpenError] = useState<unknown>(null);
  const scopedPendingResumeTarget = pendingResumeTarget?.scope === deletionScope ? pendingResumeTarget : null;
  const pendingEpisode = scopedPendingResumeTarget?.episodeId === null ? undefined : context.episodes.find((item) => item.id === scopedPendingResumeTarget?.episodeId);
  const pendingWork = scopedPendingResumeTarget === null ? undefined : context.works.find((item) => item.id === scopedPendingResumeTarget.workId);
  const pendingChapter = scopedPendingResumeTarget === null ? undefined : context.chapters.find((item) => item.id === scopedPendingResumeTarget.chapterId);
  const resumeEpisode = scopedPendingResumeTarget === null ? episode : pendingEpisode;
  const resumeWork = scopedPendingResumeTarget === null ? work : pendingWork;
  const resumeChapter = scopedPendingResumeTarget === null ? chapter : pendingChapter;
  const resumePending = scopedPendingResumeTarget !== null && (
    scopedPendingResumeTarget.episodeId === null ||
    pendingEpisode === undefined ||
    context.selectedWorkId !== scopedPendingResumeTarget.workId ||
    context.selectedChapterId !== scopedPendingResumeTarget.chapterId ||
    context.selectedEpisodeId !== scopedPendingResumeTarget.episodeId
  );
  const activePendingResumeTarget = resumePending ? scopedPendingResumeTarget : null;
  const commitLatestSelection = async (
    request: number,
    origin: string,
    nextSelection: Parameters<typeof updateSelection>[0]
  ): Promise<boolean | null> => {
    const preceding = selectionUpdateInFlight.current;
    if (preceding !== null && !(await preceding)) return false;
    if (!mounted.current || liveDeletionContext.current.scope !== origin || request !== selectionRequest.current) return null;
    const pending = updateSelection(nextSelection);
    selectionUpdateInFlight.current = pending;
    try {
      return await pending;
    } finally {
      if (selectionUpdateInFlight.current === pending) selectionUpdateInFlight.current = null;
    }
  };
  const selectWork = async (workId: string): Promise<void> => {
    const request = ++selectionRequest.current;
    const origin = deletionScope;
    const requestedWork = context.works.find((item) => item.id === workId);
    setPendingResumeTarget({ scope: origin, workId, chapterId: null, episodeId: null, title: requestedWork?.title ?? t(language, 'navigation.library') });
    setOpenError(null);
    try {
      const metadata = (metadataQuery.data ?? await api.getWorkCreationMetadata([workId], selection.organizationId)).metadata.find(item => item.work_id === workId);
      if (!mounted.current || liveDeletionContext.current.scope !== origin || request !== selectionRequest.current) return;
      if (metadata?.mode === 'one_shot' && metadata.entry_chapter_id !== null) {
        const chapters = await api.getChapters(workId, selection.organizationId);
        const episodes = chapters.chapters.length === 1 ? await api.getEpisodes(metadata.entry_chapter_id, selection.organizationId) : { episodes: [] };
        if (!mounted.current || liveDeletionContext.current.scope !== origin || request !== selectionRequest.current) return;
        const entry = resolveOneShotEntry(metadata, chapters.chapters, episodes.episodes);
        if (entry !== null) {
          setPendingResumeTarget({ scope: origin, workId, chapterId: entry.chapterId, episodeId: entry.episodeId, title: requestedWork?.title ?? t(language, 'navigation.library') });
          const allowed = await commitLatestSelection(request, origin, { workId, chapterId: entry.chapterId, episodeId: entry.episodeId, pageId: null, entityId: null });
          if (request === selectionRequest.current && allowed !== null) setPendingResumeTarget(null);
          return;
        }
      }

      const allowed = workId === selection.workId
        ? true
        : await commitLatestSelection(request, origin, { workId, chapterId: null, episodeId: null, pageId: null, entityId: null });
      if (allowed) setHierarchyEntry('browse');
      if (request === selectionRequest.current && allowed !== null) setPendingResumeTarget(null);
    } catch (error) { if (liveDeletionContext.current.scope === origin && request === selectionRequest.current) { setOpenError(error); setPendingResumeTarget(null); } }
    finally { /* the pending target itself controls the disabled footer */ }
  };

  return (
    <Screen chrome="language" showHeader={false} title={t(language, 'navigation.library')} testID="manga-library" footer={resumeEpisode === undefined && activePendingResumeTarget === null ? null : (
        <View style={styles.resume}>
          <Text numberOfLines={1} style={styles.title}>{activePendingResumeTarget?.title ?? (metadataQuery.data?.metadata.find(item => item.work_id === resumeWork?.id)?.mode === 'one_shot' ? resumeWork?.title : `${resumeWork?.title} / ${resumeChapter?.title ?? t(language, 'chapter')} / ${resumeEpisode?.title ?? t(language, 'episode')}`)}</Text>
          {progressError === null ? null : (
            <ActionableErrorNotice context={{ operation: 'loadProgress' }} retryMode="refresh" error={progressError} language={language} actions={{ retry: onRetryProgress, login: () => void logout() }} />
          )}
          <PrimaryButton
            label={t(language, 'navigation.resume')}
            disabled={loadingProgress || resumePending}
            disabledReason={loadingProgress || resumePending ? t(language, 'navigation.loadingResume') : undefined}
            onPress={onResume}
            testID="manga-resume"
          />
        </View>
      )}>
      {context.error === null ? null : (
        <ActionableErrorNotice context={{ operation: 'loadHierarchy' }} retryMode="refresh" error={context.error} language={language} actions={{ retry: context.retry, login: () => void logout() }} />
      )}
      {canCreateWork ? (
        <View style={styles.creationActions}>
          <PrimaryButton label={t(language, 'navigation.createOneShot')} onPress={() => setHierarchyEntry('create-one-shot')} testID="manga-create-one-shot" />
          <PrimaryButton label={t(language, 'navigation.createSeries')} onPress={() => setHierarchyEntry('create-series')} testID="manga-create-series" variant="secondary" />
        </View>
      ) : (
        <PrimaryButton label={t(language, 'navigation.chooseWork')} onPress={() => setHierarchyEntry('browse')} testID="manga-create" />
      )}
      <View>
        <Text accessibilityRole="header" style={styles.title}>{t(language, 'navigation.library')}</Text>
      </View>
      {context.works.length === 0 && !context.isLoadingWorks && context.error === null ? <Text style={styles.help}>{t(language, 'emptyWorks')}</Text> : null}
      {context.works.map((item) => (
        <Pressable
          accessibilityLabel={t(language, 'navigation.openWork', { title: item.title })}
          accessibilityRole="button"
          disabled={false}
          accessibilityState={{ selected: item.id === context.selectedWorkId }}
          key={item.id}
          onPress={() => void selectWork(item.id)}
          style={[styles.work, item.id === context.selectedWorkId ? styles.selectedWork : null]}
          testID={`manga-work-${item.id}`}
        >
          <Text style={[styles.title, item.id === context.selectedWorkId ? styles.selectedText : null]}>{item.title}</Text>
          <Text style={[styles.help, styles.workBadge, { backgroundColor: metadataQuery.data?.metadata.find(meta => meta.work_id === item.id)?.mode === 'one_shot' ? colors.secondarySurface : colors.warningSurface }, item.id === context.selectedWorkId ? styles.selectedBadge : null]}>{metadataQuery.data?.metadata.find(meta => meta.work_id === item.id)?.mode === 'one_shot' ? refreshMessage(language, 'oneShot') : refreshMessage(language, 'series')}</Text>
        </Pressable>
      ))}
      {openError === null ? null : <ActionableErrorNotice context={{ operation: 'loadHierarchy' }} retryMode="refresh" error={openError} language={language} actions={{ retry: context.retry, login: () => void logout() }} />}
      <WorkDeletionStatusList api={api} language={language} organizationId={selection.organizationId} sessionKey={sessionKey} />
      {context.hasMoreWorks ? (
        <PrimaryButton label={t(language, 'navigation.moreWorks')} onPress={context.loadMoreWorks} loading={context.isFetchingMoreWorks} variant="secondary" />
      ) : null}
      <StoryHierarchySheet
        api={api}
        canCreateWork={canCreateWork}
        canEdit={canEdit}
        hasNextWorks={context.hasMoreWorks}
        isFetchingNextWorks={context.isFetchingMoreWorks}
        isLoadingWorks={context.isLoadingWorks}
        hierarchyError={context.error}
        onRetryHierarchy={context.retry}
        initialAction={hierarchyEntry === 'create-one-shot' || hierarchyEntry === 'create-series' ? hierarchyEntry : undefined}
        language={language}
        onChapterDeleted={(chapterId) => {
          if (selection.chapterId === chapterId) void updateSelection({ chapterId: null, episodeId: null, pageId: null }, { skipDirtyCheck: true });
        }}
        onChapterRenamed={() => undefined}
        onBeforeWorkDelete={async () => {
          const scope = deletionScope;
          if (!liveDeletionContext.current.visible || !liveDeletionContext.current.canEdit || liveDeletionContext.current.scope !== scope) return false;
          const allowed = await resolveDirtyEditors(language);
          const live = liveDeletionContext.current;
          return allowed && live.visible && live.canEdit && live.scope === scope;
        }}
        onBeforeWorkCreate={async () => {
          const scope = deletionScope;
          if (!liveDeletionContext.current.visible || !liveDeletionContext.current.canCreateWork || liveDeletionContext.current.scope !== scope) return false;
          const allowed = await resolveDirtyEditors(language);
          return allowed && liveDeletionContext.current.visible && liveDeletionContext.current.canCreateWork && liveDeletionContext.current.scope === scope;
        }}
        onClose={() => setHierarchyEntry(null)}
        onEndReachedWorks={context.loadMoreWorks}
        onEpisodeDeleted={(episodeId) => {
          if (selection.episodeId === episodeId) void updateSelection({ episodeId: null, pageId: null }, { skipDirtyCheck: true });
        }}
        onEpisodeRenamed={() => undefined}
        onSelectChapter={(workId, chapterId) => { void updateSelection({ workId, chapterId, episodeId: null, pageId: null, entityId: null }); }}
        onSelectEpisode={(workId, chapterId, episodeId) => {
          const request = ++selectionRequest.current;
          const origin = deletionScope;
          setPendingResumeTarget({ scope: origin, workId, chapterId, episodeId, title: context.works.find((item) => item.id === workId)?.title ?? t(language, 'navigation.library') });
          void commitLatestSelection(request, origin, { workId, chapterId, episodeId, pageId: null, entityId: null }).then((allowed) => {
            if (request !== selectionRequest.current) return;
            if (allowed) {
              setHierarchyEntry(null);
              setPendingResumeTarget(null);
            }
            else if (allowed !== null) setPendingResumeTarget(null);
          }).catch((error: unknown) => {
            if (request !== selectionRequest.current || liveDeletionContext.current.scope !== origin) return;
            setOpenError(error);
            setPendingResumeTarget(null);
          });
        }}
        onSelectWork={(workId) => { void updateSelection({ workId, chapterId: null, episodeId: null, pageId: null, entityId: null }); }}
        onWorkDeletionAccepted={async (deletion: WorkDeletionRecord) => {
          const live = liveDeletionContext.current;
          if (!live.visible || !live.canEdit || live.scope !== deletionScope || live.selectedWorkId !== deletion.work_id) return;
          await updateSelection(
            { workId: null, chapterId: null, episodeId: null, pageId: null, entityId: null },
            { skipDirtyCheck: true }
          );
        }}
        onWorkBootstrapped={onCreatedEpisode}
        onWorkRenamed={() => undefined}
        organizationId={selection.organizationId}
        selectedChapterId={context.selectedChapterId}
        selectedEpisodeId={context.selectedEpisodeId}
        selectedWorkId={context.selectedWorkId}
        sessionKey={sessionKey}
        userId={session?.user.id ?? sessionKey}
        visible={hierarchyEntry !== null}
        works={context.works}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  creationActions: { gap: spacing.sm },
  help: { ...textStyles.body, color: colors.muted },
  resume: { gap: spacing.sm, paddingVertical: spacing.xs },
  selectedWork: { borderColor: colors.primary, backgroundColor: colors.primary },
  selectedBadge: { backgroundColor: colors.primaryText, color: colors.primary },
  selectedText: { color: colors.primaryText },
  title: { ...textStyles.sectionTitle },
  workBadge: { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: spacing.sm },
  work: { borderColor: colors.controlBorder, borderWidth: 1, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs, backgroundColor: colors.surface }
});
