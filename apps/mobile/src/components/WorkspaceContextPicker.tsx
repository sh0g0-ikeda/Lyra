import { useEffect, useMemo } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

import { ActionableErrorNotice } from '@/components/ActionableErrorNotice';
import { RecordPicker } from '@/components/RecordPicker';
import { Section } from '@/components/Section';
import { colors, textStyles } from '@/constants/theme';
import type { ChapterRecord, EpisodeRecord, WorkRecord } from '@/domain/types';
import { ApiError } from '@/lib/api';
import { t } from '@/lib/i18n';
import {
  chaptersQueryKey,
  episodesQueryKey,
  workDetailQueryKey,
  worksInfiniteQueryKey,
} from '@/lib/queryKeys';
import {
  flattenUniqueRecords,
  MOBILE_LIST_PAGE_SIZE,
  nextCursorFromPage,
} from '@/lib/listPagination';
import { navigationRef } from '@/navigation/navigationRef';
import { currentQueryError } from '@/lib/queryErrorPolicy';
import { useAppState } from '@/state/appState';
import { useDirtyState } from '@/state/dirtyState';

export interface WorkspaceContextSelection {
  selectedWorkId: string | null;
  selectedChapterId: string | null;
  selectedEpisodeId: string | null;
}

export interface WorkspaceContextData extends WorkspaceContextSelection {
  works: WorkRecord[];
  chapters: ChapterRecord[];
  episodes: EpisodeRecord[];
  error: unknown;
  hasMoreWorks: boolean;
  isFetchingMoreWorks: boolean;
  isLoadingWorks: boolean;
  isLoadingChapters: boolean;
  isLoadingEpisodes: boolean;
  loadMoreWorks: () => void;
  retry: () => void;
}

interface WorkspaceContextPickerProps {
  context: WorkspaceContextData;
}

export function useWorkspaceContextSelection(): WorkspaceContextData {
  const { api, selection, sessionKey, updateSelection } = useAppState();
  const organizationId = selection.organizationId;
  const worksQuery = useInfiniteQuery({
    queryKey: worksInfiniteQueryKey(sessionKey, organizationId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api.getWorksPage({
      organizationId,
      limit: MOBILE_LIST_PAGE_SIZE,
      cursor: pageParam,
    }),
    getNextPageParam: nextCursorFromPage,
  });
  const loadedWorks = useMemo(
    () => flattenUniqueRecords(worksQuery.data?.pages.map((page) => page.works) ?? []),
    [worksQuery.data?.pages],
  );
  const fetchNextWorksPage = worksQuery.fetchNextPage;
  const hasNextWorksPage = worksQuery.hasNextPage;
  const isFetchingNextWorksPage = worksQuery.isFetchingNextPage;
  const selectedWorkFromList =
    loadedWorks.find((work) => work.id === selection.workId) ?? null;
  const shouldFetchSelectedWorkDetail =
    worksQuery.isSuccess &&
    selection.workId !== null &&
    selectedWorkFromList === null;
  const selectedWorkQuery = useQuery({
    enabled: shouldFetchSelectedWorkDetail,
    queryKey: workDetailQueryKey(sessionKey, selection.workId, organizationId),
    queryFn: () => api.getWork(selection.workId ?? '', organizationId),
  });
  const selectedWork = selectedWorkFromList ?? selectedWorkQuery.data ?? null;
  const selectedWorkDetailNotFound =
    shouldFetchSelectedWorkDetail &&
    selectedWorkQuery.error instanceof ApiError &&
    selectedWorkQuery.error.status === 404;
  const selectedWorkListIncomplete =
    hasNextWorksPage || isFetchingNextWorksPage;
  const selectedWorkDetailError =
    shouldFetchSelectedWorkDetail &&
    !(selectedWorkDetailNotFound && selectedWorkListIncomplete)
      ? currentQueryError({
          data: selectedWorkQuery.data,
          enabled: true,
          error: selectedWorkQuery.error,
        })
      : null;
  const selectedWorkNotFound =
    selection.workId !== null &&
    selectedWork === null &&
    selectedWorkDetailNotFound &&
    !selectedWorkListIncomplete;
  const works = useMemo(
    () => selectedWork === null || loadedWorks.some((work) => work.id === selectedWork.id)
      ? loadedWorks
      : [selectedWork, ...loadedWorks],
    [loadedWorks, selectedWork],
  );

  const chaptersQuery = useQuery({
    enabled: selectedWork !== null,
    queryKey: chaptersQueryKey(sessionKey, selectedWork?.id ?? null, organizationId),
    queryFn: () => api.getChapters(selectedWork?.id ?? '', organizationId)
  });
  const chapters = useMemo(() => chaptersQuery.data?.chapters ?? [], [chaptersQuery.data?.chapters]);
  const selectedChapter = chapters.find((chapter) => chapter.id === selection.chapterId) ?? null;

  const episodesQuery = useQuery({
    enabled: selectedChapter !== null,
    queryKey: episodesQueryKey(sessionKey, selectedChapter?.id ?? null, organizationId),
    queryFn: () => api.getEpisodes(selectedChapter?.id ?? '', organizationId)
  });
  const episodes = useMemo(() => episodesQuery.data?.episodes ?? [], [episodesQuery.data?.episodes]);
  const selectedEpisode = episodes.find((episode) => episode.id === selection.episodeId) ?? null;
  const isLoadingWorks = worksQuery.data === undefined && worksQuery.isPending === true;
  const isLoadingSelectedWork =
    shouldFetchSelectedWorkDetail &&
    selectedWorkQuery.data === undefined &&
    selectedWorkQuery.isPending === true;
  const isLoadingChapters =
    selection.workId !== null &&
    !selectedWorkNotFound &&
    (
      isLoadingWorks ||
      isLoadingSelectedWork ||
      (selectedWork !== null && chaptersQuery.data === undefined && chaptersQuery.isPending === true)
    );
  const isLoadingEpisodes =
    selection.chapterId !== null &&
    (
      isLoadingChapters ||
      (selectedChapter !== null && episodesQuery.data === undefined && episodesQuery.isPending === true)
    );
  const worksError = currentQueryError({
    data: worksQuery.data,
    enabled: true,
    error: worksQuery.error,
  });
  const chaptersError = currentQueryError({
    data: chaptersQuery.data,
    enabled: selectedWork !== null,
    error: chaptersQuery.error,
  });
  const episodesError = currentQueryError({
    data: episodesQuery.data,
    enabled: selectedChapter !== null,
    error: episodesQuery.error,
  });
  const hierarchyFailure = [
    { error: worksError, retry: worksQuery.refetch },
    { error: selectedWorkDetailError, retry: selectedWorkQuery.refetch },
    { error: chaptersError, retry: chaptersQuery.refetch },
    { error: episodesError, retry: episodesQuery.refetch },
  ].find((candidate) => candidate.error !== null) ?? null;

  useEffect(() => {
    if (
      !selectedWorkDetailNotFound ||
      !hasNextWorksPage ||
      isFetchingNextWorksPage
    ) {
      return;
    }
    void fetchNextWorksPage();
  }, [
    fetchNextWorksPage,
    hasNextWorksPage,
    isFetchingNextWorksPage,
    selectedWorkDetailNotFound,
  ]);

  useEffect(() => {
    if (!worksQuery.isSuccess) {
      return;
    }
    if (selectedWorkNotFound) {
      void updateSelection(
        { workId: null, chapterId: null, episodeId: null, pageId: null, entityId: null },
        { skipDirtyCheck: true }
      );
      return;
    }
    if (selectedWork !== null && chaptersQuery.isSuccess && !chaptersQuery.isFetching && selection.chapterId !== null && selectedChapter === null) {
      void updateSelection(
        { chapterId: null, episodeId: null, pageId: null },
        { skipDirtyCheck: true }
      );
      return;
    }
    if (selectedChapter !== null && episodesQuery.isSuccess && !episodesQuery.isFetching && selection.episodeId !== null && selectedEpisode === null) {
      void updateSelection(
        { episodeId: null, pageId: null },
        { skipDirtyCheck: true }
      );
    }
  }, [
    chaptersQuery.isSuccess,
    chaptersQuery.isFetching,
    episodesQuery.isSuccess,
    episodesQuery.isFetching,
    selectedChapter,
    selectedEpisode,
    selectedWork,
    selectedWorkNotFound,
    selection.chapterId,
    selection.episodeId,
    selection.workId,
    updateSelection,
    worksQuery.isSuccess
  ]);

  return {
    works,
    chapters,
    episodes,
    selectedWorkId: selectedWorkNotFound ? null : selection.workId,
    selectedChapterId: selectedChapter?.id ?? null,
    selectedEpisodeId: selectedEpisode?.id ?? null,
    error: hierarchyFailure?.error ?? null,
    hasMoreWorks: worksQuery.hasNextPage,
    isFetchingMoreWorks: worksQuery.isFetchingNextPage,
    isLoadingWorks,
    isLoadingChapters,
    isLoadingEpisodes,
    loadMoreWorks: () => {
      void worksQuery.fetchNextPage();
    },
    retry: () => {
      void (hierarchyFailure?.retry ?? worksQuery.refetch)();
    },
  };
}

export function WorkspaceContextPicker({ context }: WorkspaceContextPickerProps): React.JSX.Element {
  const { language, logout, updateSelection } = useAppState();
  const { resolveDirtyEditors } = useDirtyState();

  return (
    <Section
      collapsible
      persistKey="workspace:current-episode"
      subtitle={t(language, "generated.components.WorkspaceContextPicker.choose.the.work.chapter.and.episode.to.e.2f66fcff")}
      title={t(language, "generated.components.WorkspaceContextPicker.current.episode.selection.97428a78")}
    >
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
            },
          }}
          error={context.error}
          context={{ operation: 'loadHierarchy', essential: context.works.length === 0 }}
          language={language}
          retryMode="refresh"
        />
      )}
      <Text style={styles.label}>{t(language, 'works')}</Text>
      {context.isLoadingWorks ? (
        <View style={styles.loading}>
          <ActivityIndicator accessibilityLabel={t(language, 'generated.components.OrganizationCollectionModal.loading.7c96f399')} color={colors.primary} />
        </View>
      ) : context.error === null || context.works.length > 0 ? (
        <RecordPicker
          emptyLabel={t(language, 'emptyWorks')}
          hasNextPage={context.hasMoreWorks}
          isFetchingNextPage={context.isFetchingMoreWorks}
          items={context.works}
          language={language}
          labelForItem={(work) => work.title}
          onEndReached={context.loadMoreWorks}
          onSelect={(workId) => {
            void updateSelection({ workId, chapterId: null, episodeId: null, pageId: null, entityId: null });
          }}
          selectedId={context.selectedWorkId}
        />
      ) : null}
      {context.selectedWorkId === null ? null : (
        <>
          <Text style={styles.label}>{t(language, 'chapters')}</Text>
          {context.isLoadingChapters ? (
            <View style={styles.loading}>
              <ActivityIndicator accessibilityLabel={t(language, 'generated.components.StoryHierarchySheet.loading.chapters.62730c70')} color={colors.primary} />
            </View>
          ) : context.error === null || context.chapters.length > 0 ? (
            <RecordPicker
              emptyLabel={t(language, 'emptyChapters')}
              items={context.chapters}
              language={language}
              labelForItem={(chapter) => `${chapter.order}. ${chapter.title ?? t(language, 'chapter')}`}
              onSelect={(chapterId) => {
                void updateSelection({ chapterId, episodeId: null, pageId: null });
              }}
              selectedId={context.selectedChapterId}
            />
          ) : null}
        </>
      )}
      {context.selectedChapterId === null ? null : (
        <>
          <Text style={styles.label}>{t(language, 'episodes')}</Text>
          {context.isLoadingEpisodes ? (
            <View style={styles.loading}>
              <ActivityIndicator accessibilityLabel={t(language, 'generated.components.StoryHierarchySheet.loading.episodes.e4ed2ecc')} color={colors.primary} />
            </View>
          ) : context.error === null || context.episodes.length > 0 ? (
            <RecordPicker
              emptyLabel={t(language, 'emptyEpisodes')}
              items={context.episodes}
              language={language}
              labelForItem={(episode) => `${episode.order}. ${episode.title ?? t(language, 'episode')}`}
              onSelect={(episodeId) => {
                void updateSelection({ episodeId, pageId: null });
              }}
              selectedId={context.selectedEpisodeId}
            />
          ) : null}
        </>
      )}
    </Section>
  );
}

const styles = StyleSheet.create({
  label: {
    ...textStyles.caption,
    color: colors.ink,
    fontWeight: '700'
  },
  loading: {
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center'
  }
});
