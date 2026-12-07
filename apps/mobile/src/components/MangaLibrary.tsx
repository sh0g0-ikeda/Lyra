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
  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);
  const mounted = useRef(true);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [openError, setOpenError] = useState<unknown>(null);
  const selectWork = async (workId: string): Promise<void> => {
    if (openingRef.current) return;
    openingRef.current = true; setOpening(true); setOpenError(null);
    const origin = deletionScope;
    try {
      const metadata = (metadataQuery.data ?? await api.getWorkCreationMetadata([workId], selection.organizationId)).metadata.find(item => item.work_id === workId);
      if (!mounted.current || liveDeletionContext.current.scope !== origin) return;
      if (metadata?.mode === 'one_shot' && metadata.entry_chapter_id !== null) {
        const chapters = await api.getChapters(workId, selection.organizationId);
        const episodes = chapters.chapters.length === 1 ? await api.getEpisodes(metadata.entry_chapter_id, selection.organizationId) : { episodes: [] };
        if (!mounted.current || liveDeletionContext.current.scope !== origin) return;
        const entry = resolveOneShotEntry(metadata, chapters.chapters, episodes.episodes);
        if (entry !== null) {
          await updateSelection({ workId, chapterId: entry.chapterId, episodeId: entry.episodeId, pageId: null, entityId: null });
          return;
        }
      }

    if (workId === selection.workId || await updateSelection({ workId, chapterId: null, episodeId: null, pageId: null, entityId: null })) {
      setHierarchyEntry('browse');
    }
    } catch (error) { if (liveDeletionContext.current.scope === origin) setOpenError(error); }
    finally { openingRef.current = false; if (liveDeletionContext.current.scope === origin) setOpening(false); }
  };

  return (
    <Screen chrome="language" showHeader={false} title={t(language, 'navigation.library')} testID="manga-library" footer={episode === undefined ? null : (
        <View style={styles.resume}>
          <Text numberOfLines={1} style={styles.title}>{metadataQuery.data?.metadata.find(item => item.work_id === work?.id)?.mode === 'one_shot' ? work?.title : `${work?.title} / ${chapter?.title ?? t(language, 'chapter')} / ${episode.title ?? t(language, 'episode')}`}</Text>
          {progressError === null ? null : (
            <ActionableErrorNotice context={{ operation: 'loadProgress' }} retryMode="refresh" error={progressError} language={language} actions={{ retry: onRetryProgress, login: () => void logout() }} />
          )}
          <PrimaryButton
            label={t(language, 'navigation.resume')}
            disabled={loadingProgress}
            disabledReason={loadingProgress ? t(language, 'navigation.loadingResume') : undefined}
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
          disabled={opening}
          accessibilityState={{ selected: item.id === context.selectedWorkId }}
          key={item.id}
          onPress={() => void selectWork(item.id)}
          style={[styles.work, item.id === context.selectedWorkId ? styles.selectedWork : null]}
          testID={`manga-work-${item.id}`}
        >
          <Text style={[styles.title, item.id === context.selectedWorkId ? styles.selectedText : null]}>{item.title}</Text>
          <Text style={[styles.help, { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: spacing.sm, backgroundColor: metadataQuery.data?.metadata.find(meta => meta.work_id === item.id)?.mode === 'one_shot' ? colors.secondarySurface : colors.warningSurface }, item.id === context.selectedWorkId ? styles.selectedText : null]}>{metadataQuery.data?.metadata.find(meta => meta.work_id === item.id)?.mode === 'one_shot' ? refreshMessage(language, 'oneShot') : refreshMessage(language, 'series')}</Text>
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
          void updateSelection({ workId, chapterId, episodeId, pageId: null, entityId: null }).then((allowed) => {
            if (allowed) setHierarchyEntry(null);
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
  selectedText: { color: colors.primaryText },
  title: { ...textStyles.sectionTitle },
  work: { borderColor: colors.controlBorder, borderWidth: 1, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs, backgroundColor: colors.surface }
});
