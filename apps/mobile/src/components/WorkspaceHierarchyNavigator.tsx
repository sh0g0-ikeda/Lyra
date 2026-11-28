import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, ChevronRight } from 'lucide-react-native';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ActionableErrorNotice } from '@/components/ActionableErrorNotice';
import { StoryHierarchySheet } from '@/components/StoryHierarchySheet';
import type { WorkspaceContextData } from '@/components/WorkspaceContextPicker';
import { colors, radius, spacing, textStyles } from '@/constants/theme';
import type { WorkDeletionRecord } from '@/domain/workDeletion';
import { resolveOneShotEntry } from '@/domain/workCreation';
import { t } from '@/lib/i18n';
import { workCreationMetadataQueryKey } from '@/lib/queryKeys';
import { navigationRef } from '@/navigation/navigationRef';
import { useAppState } from '@/state/appState';
import { useDirtyState } from '@/state/dirtyState';

interface WorkspaceHierarchyNavigatorProps {
  context: WorkspaceContextData;
}

export function WorkspaceHierarchyNavigator({
  context
}: WorkspaceHierarchyNavigatorProps): React.JSX.Element {
  const {
    api,
    hasCapability,
    language,
    logout,
    selection,
    session,
    sessionKey,
    updateSelection
  } = useAppState();
  const { resolveDirtyEditors } = useDirtyState();
  const [visible, setVisible] = useState(false);
  const canEdit = hasCapability('edit_work');
  const canCreateWork = hasCapability('create_work');
  const deletionScope = JSON.stringify([sessionKey, selection.organizationId]);
  const liveDeletionContext = useRef({ canCreateWork, canEdit, scope: deletionScope, selectedWorkId: selection.workId, visible });
  useLayoutEffect(() => {
    liveDeletionContext.current = { canCreateWork, canEdit, scope: deletionScope, selectedWorkId: selection.workId, visible };
  }, [canCreateWork, canEdit, deletionScope, selection.workId, visible]);
  useEffect(() => () => {
    liveDeletionContext.current = { ...liveDeletionContext.current, visible: false };
  }, []);
  const work =
    context.works.find((candidate) => candidate.id === context.selectedWorkId) ??
    null;
  const chapter =
    context.chapters.find(
      (candidate) => candidate.id === context.selectedChapterId
    ) ?? null;
  const episode =
    context.episodes.find(
      (candidate) => candidate.id === context.selectedEpisodeId
    ) ?? null;
  const creationMetadataQuery = useQuery({
    enabled: work !== null,
    queryKey: workCreationMetadataQueryKey(
      sessionKey,
      selection.organizationId,
      work === null ? [] : [work.id]
    ),
    queryFn: () => api.getWorkCreationMetadata(work === null ? [] : [work.id], selection.organizationId),
  });
  const creationMetadata = creationMetadataQuery.isSuccess
    && !creationMetadataQuery.isFetching
    && creationMetadataQuery.error === null
    ? creationMetadataQuery.data.metadata.find((candidate) => candidate.work_id === work?.id)
    : undefined;
  const oneShotEntry = resolveOneShotEntry(creationMetadata, context.chapters, context.episodes);
  const oneShotSelected = oneShotEntry !== null
    && oneShotEntry.chapterId === context.selectedChapterId
    && oneShotEntry.episodeId === context.selectedEpisodeId;
  const chapterTitle = chapter === null
    ? null
    : chapter.title?.trim() || t(language, 'component.storyHierarchySheet.chapterFallbackTitle', {
      order: chapter.order
    });
  const episodeTitle = episode === null
    ? t(language, 'component.workspaceHierarchy.selectEpisode')
    : episode.title?.trim() || t(language, 'component.storyHierarchySheet.episodeFallbackTitle', {
      order: episode.order
    });
  const workChapterContext = oneShotSelected || work === null || chapterTitle === null
    ? null
    : `${work.title} / ${chapterTitle}`;
  const primaryTitle = oneShotSelected && work !== null ? work.title : episodeTitle;

  const selectEpisode = (
    workId: string,
    chapterId: string,
    episodeId: string
  ): void => {
    void updateSelection({
      workId,
      chapterId,
      episodeId,
      pageId: null,
      entityId: null
    }).then((changed) => {
      if (changed) {
        setVisible(false);
      }
    });
  };

  return (
    <>
      <Pressable
        accessibilityLabel={t(language, 'component.workspaceHierarchy.open')}
        accessibilityRole="button"
        onPress={() => setVisible(true)}
        style={({ pressed }) => [
          styles.trigger,
          pressed ? styles.triggerPressed : null
        ]}
      >
        <View style={styles.icon}>
          <BookOpen color={colors.primary} size={21} strokeWidth={2.1} />
        </View>
        <View style={styles.copy}>
          <Text style={styles.title}>
            {t(language, 'component.workspaceHierarchy.title')}
          </Text>
          <Text numberOfLines={1} style={styles.episode} testID="workspace-current-episode">
            {primaryTitle}
          </Text>
          {workChapterContext === null ? null : (
            <Text numberOfLines={1} style={styles.current} testID="workspace-current-context">
              {workChapterContext}
            </Text>
          )}
        </View>
        <ChevronRight color={colors.primary} size={22} strokeWidth={2.2} />
      </Pressable>
      {context.error === null ? null : (
        <ActionableErrorNotice
          actions={{
            login: () => {
              void logout();
            },
            retry: context.retry,
            workspace: () => {
              void resolveDirtyEditors(language).then((canLeave) => {
                if (canLeave && navigationRef.isReady()) {
                  navigationRef.navigate('Account');
                }
              });
            }
          }}
          error={context.error}
          context={{ operation: 'loadHierarchy', essential: context.works.length === 0 }}
          language={language}
          retryMode="refresh"
        />
      )}
      <StoryHierarchySheet
        api={api}
        canCreateWork={canCreateWork}
        canEdit={canEdit}
        hasNextWorks={context.hasMoreWorks}
        isFetchingNextWorks={context.isFetchingMoreWorks}
        isLoadingWorks={context.isLoadingWorks}
        hierarchyError={context.error}
        onRetryHierarchy={context.retry}
        language={language}
        onChapterDeleted={(chapterId) => {
          if (selection.chapterId === chapterId) {
            void updateSelection(
              { chapterId: null, episodeId: null, pageId: null },
              { skipDirtyCheck: true }
            );
          }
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
          const live = liveDeletionContext.current;
          return allowed && live.visible && live.canCreateWork && live.scope === scope;
        }}
        onClose={() => setVisible(false)}
        onEndReachedWorks={context.loadMoreWorks}
        onEpisodeDeleted={(episodeId) => {
          if (selection.episodeId === episodeId) {
            void updateSelection(
              { episodeId: null, pageId: null },
              { skipDirtyCheck: true }
            );
          }
        }}
        onEpisodeRenamed={() => undefined}
        onSelectChapter={(workId, chapterId) => {
          void updateSelection({
            workId,
            chapterId,
            episodeId: null,
            pageId: null,
            entityId: null
          });
        }}
        onSelectEpisode={selectEpisode}
        onSelectWork={(workId) => {
          void updateSelection({
            workId,
            chapterId: null,
            episodeId: null,
            pageId: null,
            entityId: null
          });
        }}
        onWorkDeletionAccepted={async (deletion: WorkDeletionRecord) => {
          const live = liveDeletionContext.current;
          if (!live.visible || !live.canEdit || live.scope !== deletionScope || live.selectedWorkId !== deletion.work_id) return;
          await updateSelection(
            { workId: null, chapterId: null, episodeId: null, pageId: null, entityId: null },
            { skipDirtyCheck: true }
          );
        }}
        onWorkBootstrapped={async (workId, chapterId, episodeId) => {
          const changed = await updateSelection(
            { workId, chapterId, episodeId, pageId: null, entityId: null },
            { skipDirtyCheck: true }
          );
          if (changed) setVisible(false);
          return changed;
        }}
        onWorkRenamed={() => undefined}
        organizationId={selection.organizationId}
        selectedChapterId={context.selectedChapterId}
        selectedEpisodeId={context.selectedEpisodeId}
        selectedWorkId={context.selectedWorkId}
        sessionKey={sessionKey}
        userId={session?.user.id ?? sessionKey}
        visible={visible}
        works={context.works}
      />
    </>
  );
}

const styles = StyleSheet.create({
  copy: {
    flex: 1,
    gap: 2,
    minWidth: 0
  },
  current: {
    ...textStyles.caption,
    color: colors.ink
  },
  episode: {
    ...textStyles.body,
    color: colors.inkStrong,
    fontWeight: '700'
  },
  icon: {
    alignItems: 'center',
    backgroundColor: 'rgba(229, 199, 107, 0.12)',
    borderRadius: radius.sm,
    height: 38,
    justifyContent: 'center',
    width: 38
  },
  title: {
    ...textStyles.body,
    color: colors.inkStrong,
    fontWeight: '700'
  },
  trigger: {
    alignItems: 'center',
    backgroundColor: colors.controlSurface,
    borderColor: colors.controlBorder,
    borderRadius: radius.md,
    borderWidth: 1.5,
    flexDirection: 'row',
    gap: spacing.sm,
    minHeight: 62,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  triggerPressed: {
    backgroundColor: colors.controlSurfaceFocus,
    borderColor: colors.primary
  }
});
