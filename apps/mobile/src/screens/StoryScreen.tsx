import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ScenariiPromo } from '@/components/ScenariiPromo';
import { persistStoryPageEstimate } from '@/domain/storyEstimatePersistence';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { editableEpisodePageLimit } from '@/domain/episodePageLimits';

import { ActionableErrorNotice } from '@/components/ActionableErrorNotice';
import { EpisodeImprovementPanel } from '@/components/EpisodeImprovementPanel';
import { FormField } from '@/components/FormField';
import { Notice } from '@/components/Notice';
import { PrimaryButton } from '@/components/PrimaryButton';
import { RecordPicker } from '@/components/RecordPicker';
import { Screen } from '@/components/Screen';
import { Section } from '@/components/Section';
import { StoryCollaborationPanel } from '@/components/StoryCollaborationPanel';
import { WorkspaceHierarchyNavigator } from '@/components/WorkspaceHierarchyNavigator';
import { useWorkspaceContextSelection } from '@/components/WorkspaceContextPicker';
import { colors, spacing, textStyles } from '@/constants/theme';
import { extractImprovedFullStory } from '@/domain/storyWorkflow';
import { storyEditorIsDirty } from '@/domain/editorDirtyPolicy';
import {
  evaluateEditorDraftBaseline,
  type EditorDraftBaseline,
} from '@/domain/editorDraftSyncPolicy';
import {
  buildEpisodeMobileUpdatePayload,
  episodeMobileDraft,
  separateProductionNoteLines,
} from '@/domain/episodeMobileDraft';
import {
  replaceEpisodeInResponse,
  runStoryAiAfterEpisodeSave,
  upsertSceneInResponse
} from '@/domain/storyEditorSavePolicy';
import type {
  EpisodeRecord,
  SceneRecord
} from '@/domain/types';
import { confirmStaleDraftReload } from '@/lib/confirmStaleDraftReload';
import { confirmAction, confirmDestructiveAction } from '@/lib/confirm';
import { appendAiProviderDisclosure } from '@/lib/aiProviderDisclosure';
import {
  flattenUniqueRecords,
  MOBILE_LIST_PAGE_SIZE,
  nextCursorFromPage,
} from '@/lib/listPagination';
import {
  chaptersQueryKey,
  episodesQueryKey,
  scenesQueryKey,
  workDetailQueryKey,
  worksInfiniteQueryKey,
  worksQueryKey
} from '@/lib/queryKeys';
import { t } from '@/lib/i18n';
import { editorMessage, formatEditorMessage } from '@/lib/editorUiMessages';
import { ApiError, type StoryEpisodeImprovementWithProductionNotes } from '@/lib/api';
import { mayApplyStoryPageEstimate } from '@/lib/storyPageEstimateGuard';
import { userErrorMessage } from '@/lib/userMessages';
import { collectOperationFailures, operationFailure } from '@/lib/operationErrorContext';
import { useResetOnScopeChange } from '@/hooks/useResetOnScopeChange';
import { navigationRef } from '@/navigation/navigationRef';
import { useAppState } from '@/state/appState';
import { useDirtyEditorRegistration, useDirtyState } from '@/state/dirtyState';

const storyAdvancedUiVisible = false;

const nullable = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

const MAX_STORY_ORDER = 1000;
const sameStringArray = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((entry, index) => entry === b[index]);

const parsePositiveInt = (value: string): number | null => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

const parseIntInRange = (value: string, min: number, max: number): number | null => {
  const parsed = parsePositiveInt(value);
  return parsed === null || parsed < min || parsed > max ? null : parsed;
};

const isResourceStaleError = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'RESOURCE_STALE';

const isAbortError = (error: unknown): boolean =>
  error instanceof Error && error.name === 'AbortError';

const normalizedProductionNote = (value: string): string =>
  value.replace(/^\s*#\s*/u, '').trim();

export function StoryScreen({ onOpenCharacters }: { onOpenCharacters?: () => void } = {}): React.JSX.Element {
  const queryClient = useQueryClient();
  const { api, hasCapability, language, logout, selection, sessionKey } = useAppState();
  const { resolveDirtyEditors } = useDirtyState();
  const organizationId = selection.organizationId;
  const canEdit = hasCapability('edit_work');
  const [episodeTitle, setEpisodeTitle] = useState('');
  const [episodeDraft, setEpisodeDraft] = useState('');
  const [productionNotesEnabled, setProductionNotesEnabled] = useState(false);
  const [estimatedPages, setEstimatedPages] = useState('4');
  const [pageEstimateError, setPageEstimateError] = useState<string | null>(null);
  const [pageEstimateSummary, setPageEstimateSummary] = useState<string | null>(null);
  const [estimatingPages, setEstimatingPages] = useState(false);
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [sceneOrder, setSceneOrder] = useState('1');
  const [sceneLocation, setSceneLocation] = useState('');
  const [sceneTime, setSceneTime] = useState('');
  const [sceneAtmosphere, setSceneAtmosphere] = useState('');
  const [sceneEntityIds, setSceneEntityIds] = useState<string[]>([]);
  const [storyInstruction, setStoryInstruction] = useState('');
  const [improvement, setImprovement] = useState<StoryEpisodeImprovementWithProductionNotes | null>(null);
  const [selectedProductionNotes, setSelectedProductionNotes] = useState<string[]>([]);
  const [collaborationInstruction, setCollaborationInstruction] = useState('');
  const [collaborationProposal, setCollaborationProposal] = useState('');
  const [collaborationError, setCollaborationError] = useState<string | null>(null);
  const [staleResource, setStaleResource] = useState<{
    id: string;
    kind: 'episode';
  } | null>(null);
  const [staleActionPending, setStaleActionPending] = useState<'reload' | 'retry' | null>(null);
  const staleActionPendingRef = useRef<'reload' | 'retry' | null>(null);
  const staleActionSaveErrorRef = useRef<Error | null>(null);
  const [dirtySaveError, setDirtySaveError] = useState<Error | null>(null);
  const [episodeDraftBaseline, setEpisodeDraftBaseline] = useState<EditorDraftBaseline | null>(null);
  const [sceneDraftBaseline, setSceneDraftBaseline] = useState<EditorDraftBaseline | null>(null);
  const collaborationAbortRef = useRef<AbortController | null>(null);
  const collaborationRequestIdRef = useRef(0);
  const workspaceContext = useWorkspaceContextSelection();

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
  const works = useMemo(
    () => flattenUniqueRecords(worksQuery.data?.pages.map((page) => page.works) ?? []),
    [worksQuery.data?.pages],
  );

  const selectedWorkFromList = useMemo(
    () => works.find((work) => work.id === selection.workId) ?? null,
    [selection.workId, works],
  );
  const selectedWorkQuery = useQuery({
    enabled: selection.workId !== null && selectedWorkFromList === null,
    queryKey: workDetailQueryKey(sessionKey, selection.workId, organizationId),
    queryFn: () => api.getWork(selection.workId ?? '', organizationId),
  });
  const selectedWork = selectedWorkFromList ?? selectedWorkQuery.data ?? null;
  const chaptersQuery = useQuery({
    enabled: selectedWork !== null,
    queryKey: chaptersQueryKey(sessionKey, selectedWork?.id ?? null, organizationId),
    queryFn: () => api.getChapters(selectedWork?.id ?? '', organizationId)
  });

  const selectedChapter = useMemo(
    () => chaptersQuery.data?.chapters.find((chapter) => chapter.id === selection.chapterId) ?? null,
    [selection.chapterId, chaptersQuery.data?.chapters]
  );

  const productionNotesCapabilitiesQuery = useQuery({
    enabled: selectedChapter !== null,
    queryKey: ['production-notes-capabilities', sessionKey],
    queryFn: () => api.getProductionNotesCapabilities(),
    retry: false,
  });
  const productionNotesV2 = productionNotesCapabilitiesQuery.data?.enabled === true;
  const episodesQuery = useQuery({
    enabled: selectedChapter !== null,
    queryKey: [...episodesQueryKey(sessionKey, selectedChapter?.id ?? null, organizationId), productionNotesV2 ? 'v2' : 'v1'],
    queryFn: () => api.getEpisodes(selectedChapter?.id ?? '', organizationId, productionNotesV2)
  });

  const selectedEpisode = useMemo(
    () => episodesQuery.data?.episodes.find((episode) => episode.id === selection.episodeId) ?? null,
    [selection.episodeId, episodesQuery.data?.episodes]
  );

  const scenesQuery = useQuery({
    enabled: selectedEpisode !== null,
    queryKey: scenesQueryKey(sessionKey, selectedEpisode?.id ?? null, organizationId),
    queryFn: () => api.getScenes(selectedEpisode?.id ?? '', organizationId)
  });

  const selectedScene = useMemo(
    () => scenesQuery.data?.scenes.find((scene) => scene.id === sceneId) ?? null,
    [sceneId, scenesQuery.data?.scenes]
  );

  const episodeScopeKey = JSON.stringify([sessionKey, organizationId, selectedEpisode?.id ?? null]);
  const productionNotesOptedIn = productionNotesEnabled;
  const separatedProductionNotes = separateProductionNoteLines(
    episodeDraft,
    productionNotesEnabled,
    selectedEpisode?.production_notes ?? [],
  );
  // With the manual toggle removed, an existing sidecar remains durable even if its rendered line is not in the edited text.
  const productionNotesForSave = [...new Set([
    ...(selectedEpisode?.production_notes ?? []),
    ...separatedProductionNotes.notes,
  ])];
  const productionNotesPending = selectedEpisode !== null && productionNotesV2 && (
    productionNotesEnabled !== (selectedEpisode.production_notes_enabled === true)
    || !sameStringArray(separatedProductionNotes.notes, selectedEpisode.production_notes ?? [])
  );
  const episodeDraftRevision = JSON.stringify([
    episodeTitle,
    episodeDraft,
    productionNotesEnabled,
    estimatedPages,
  ]);
  const serverEpisodeDraftRevision = JSON.stringify([
    selectedEpisode?.title ?? '',
    selectedEpisode === null ? '' : episodeMobileDraft(selectedEpisode),
    selectedEpisode?.production_notes_enabled === true,
    String(selectedEpisode?.estimated_pages ?? 4),
  ]);
  const episodeDraftSync = evaluateEditorDraftBaseline({
    baseline: episodeDraftBaseline,
    hasServerSnapshot: selectedEpisode !== null,
    localDraftRevision: episodeDraftRevision,
    resourceId: selectedEpisode?.id ?? null,
    scope: episodeScopeKey,
    serverDraftRevision: serverEpisodeDraftRevision,
    serverRevision: selectedEpisode?.updated_at ?? null,
  });
  const episodeDirty = episodeDraftSync.hasUnsavedChanges || productionNotesPending;

  const sceneDraftScope = JSON.stringify([episodeScopeKey, sceneId]);
  const sceneDraftRevision = JSON.stringify([
    sceneOrder,
    sceneLocation,
    sceneTime,
    sceneAtmosphere,
    sceneEntityIds,
  ]);
  const serverSceneDraftRevision = JSON.stringify([
    String(selectedScene?.order ?? (scenesQuery.data?.scenes.length ?? 0) + 1),
    selectedScene?.location ?? '',
    selectedScene?.time ?? '',
    selectedScene?.atmosphere ?? '',
    selectedScene?.involved_entity_ids ?? [],
  ]);
  const sceneDraftSync = evaluateEditorDraftBaseline({
    baseline: sceneDraftBaseline,
    hasServerSnapshot: scenesQuery.data !== undefined,
    localDraftRevision: sceneDraftRevision,
    resourceId: selectedScene?.id ?? null,
    scope: sceneDraftScope,
    serverDraftRevision: serverSceneDraftRevision,
    serverRevision: selectedScene?.updated_at ?? null,
  });
  const sceneDirty = sceneDraftSync.hasUnsavedChanges;
  const storyDirty = storyEditorIsDirty({
    work: false,
    chapter: false,
    episode: episodeDirty,
    scene: sceneDirty
  });

  const storyEditorRevision = JSON.stringify({
    episode: {
      draft: episodeDraft,
      estimatedPages,
      id: selectedEpisode?.id ?? null,
      productionNotesOptedIn,
      title: episodeTitle,
    },
    scene: {
      atmosphere: sceneAtmosphere,
      entityIds: sceneEntityIds,
      id: sceneId,
      location: sceneLocation,
      order: sceneOrder,
      time: sceneTime
    }
  });

  const currentStoryDraftRef = useRef({ scope: episodeScopeKey, revision: storyEditorRevision });
  useLayoutEffect(() => {
    currentStoryDraftRef.current = { scope: episodeScopeKey, revision: storyEditorRevision };
  }, [episodeScopeKey, storyEditorRevision]);

  const storyErrorScope = JSON.stringify([sessionKey, organizationId, selectedWork?.id, selectedChapter?.id, selectedEpisode?.id, sceneId]);
  const storyErrorScopeRef = useRef(storyErrorScope);
  useLayoutEffect(() => { storyErrorScopeRef.current = storyErrorScope; }, [storyErrorScope]);

  const maxEstimatedPages = editableEpisodePageLimit(selectedEpisode?.estimated_pages);
  const estimatedPagesInvalid = parseIntInRange(estimatedPages, 1, maxEstimatedPages) === null;
  const sceneOrderInvalid = parseIntInRange(sceneOrder, 1, MAX_STORY_ORDER) === null;
  useEffect(() => {
    if (!episodeDraftSync.shouldHydrate) return;
    // External query snapshots intentionally replace only a clean local draft.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEpisodeDraftBaseline({
      draftRevision: serverEpisodeDraftRevision,
      resourceId: selectedEpisode?.id ?? null,
      scope: episodeScopeKey,
      serverRevision: selectedEpisode?.updated_at ?? null,
    });
    setEpisodeTitle(selectedEpisode?.title ?? '');
    setEpisodeDraft(selectedEpisode === null ? '' : episodeMobileDraft(selectedEpisode));
    setProductionNotesEnabled(selectedEpisode?.production_notes_enabled === true);
    setEstimatedPages(String(selectedEpisode?.estimated_pages ?? 4));
    setImprovement(null);
    setSelectedProductionNotes([]);
    collaborationAbortRef.current?.abort();
    collaborationRequestIdRef.current += 1;
    setCollaborationProposal('');
    setCollaborationError(null);
  }, [episodeDraftSync.shouldHydrate, episodeScopeKey, selectedEpisode, serverEpisodeDraftRevision]);

  useEffect(() => () => collaborationAbortRef.current?.abort(), []);

  // Save the submitted draft immediately; subsequent writes remain bound to the same editor revision.
  const estimatePagesFromStory = async (): Promise<void> => {
    if (selectedEpisode === null || !canEdit || episodeDraft.trim().length === 0 || estimatingPages) return;
    const submitted = { scope: episodeScopeKey, revision: storyEditorRevision };
    setEstimatingPages(true);
    setPageEstimateError(null);
    setPageEstimateSummary(null);
    try {
      let estimateResult: Awaited<ReturnType<typeof api.estimateStoryPages>> | null = null;
      const persisted = await persistStoryPageEstimate({
        episode: selectedEpisode, initialPages: parseIntInRange(estimatedPages, 1, maxEstimatedPages) ?? 4, maxPages: maxEstimatedPages,
        isCurrent: () => mayApplyStoryPageEstimate(submitted, currentStoryDraftRef.current),
        save: async (episode, pages) => {
          const payload = buildEpisodeMobileUpdatePayload({ draft: separatedProductionNotes.body, episode, estimatedPages: pages, title: episodeTitle });
          const updated = await api.updateEpisode(episode.id, productionNotesV2 ? { ...payload, production_notes_enabled: productionNotesEnabled, production_notes: productionNotesForSave } : payload, organizationId, productionNotesV2);
          queryClient.setQueryData<{ episodes: EpisodeRecord[] }>([...episodesQueryKey(sessionKey, selectedChapter?.id ?? null, organizationId), productionNotesV2 ? 'v2' : 'v1'], current => replaceEpisodeInResponse(current, updated));
          return updated;
        },
        estimate: async () => {
          const result = await api.estimateStoryPages({
        episode_id: selectedEpisode.id,
        production_notes_enabled: productionNotesEnabled,
        language,
        base_draft: {
          title: nullable(episodeTitle),
          purpose: selectedEpisode.purpose ?? null,
          story_input_mode: 'full',
          story_full_draft: nullable(separatedProductionNotes.body),
          introduction: null,
          middle: null,
          climax: null,
          ending_hook: null,
        },
      }, organizationId);
          estimateResult = result;
          return result.explicit_page_count ?? result.estimated_pages;
        },
      });
      if (persisted === null || estimateResult === null || !mayApplyStoryPageEstimate(submitted, currentStoryDraftRef.current)) return;
      const result = estimateResult as Awaited<ReturnType<typeof api.estimateStoryPages>>;
      const nextPages = persisted.pages;
      if (nextPages > editableEpisodePageLimit(selectedEpisode.estimated_pages)) {
        const limit = editableEpisodePageLimit(selectedEpisode.estimated_pages);
        setPageEstimateError(formatEditorMessage(language, 'pageEstimateOverLimit', { pages: nextPages, limit }));
        return;
      }
      setEstimatedPages(String(nextPages));
      const hasManualBounds = result.explicit_page_count !== null || result.estimated_pages !== result.calculated_pages;
      setPageEstimateSummary(formatEditorMessage(
        language,
        hasManualBounds ? 'pageEstimateManualSummary' : 'pageEstimateSummary',
        { panels: result.panel_count, pages: nextPages },
      ));
    } catch (error) {
      if (mayApplyStoryPageEstimate(submitted, currentStoryDraftRef.current)) {
        setPageEstimateError(userErrorMessage(error, language));
      }
    } finally {
      setEstimatingPages(false);
    }
  };

  useEffect(() => {
    if (!sceneDraftSync.shouldHydrate) return;
    // External query snapshots intentionally replace only a clean local draft.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSceneDraftBaseline({
      draftRevision: serverSceneDraftRevision,
      resourceId: selectedScene?.id ?? null,
      scope: sceneDraftScope,
      serverRevision: selectedScene?.updated_at ?? null,
    });
    setSceneOrder(String(selectedScene?.order ?? (scenesQuery.data?.scenes.length ?? 0) + 1));
    setSceneLocation(selectedScene?.location ?? '');
    setSceneTime(selectedScene?.time ?? '');
    setSceneAtmosphere(selectedScene?.atmosphere ?? '');
    setSceneEntityIds(selectedScene?.involved_entity_ids ?? []);
  }, [sceneDraftScope, sceneDraftSync.shouldHydrate, scenesQuery.data?.scenes.length, selectedScene, serverSceneDraftRevision]);

  const activeStaleResource =
    staleResource?.id === selectedEpisode?.id ? 'episode' : null;

  const invalidateWorks = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: worksQueryKey(sessionKey, organizationId) });
  };

  const invalidateChapters = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: chaptersQueryKey(sessionKey, selectedWork?.id ?? null, organizationId) });
  };

  const invalidateEpisodes = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: episodesQueryKey(sessionKey, selectedChapter?.id ?? null, organizationId) });
  };

  const invalidateScenes = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: scenesQueryKey(sessionKey, selectedEpisode?.id ?? null, organizationId) });
  };

  const updateEpisodeMutation = useMutation({
    mutationFn: () => {
      if (staleActionPendingRef.current !== null) {
        const pendingError = new Error(t(language, 'screen.story.savePending'));
        staleActionSaveErrorRef.current = pendingError;
        throw pendingError;
      }
      if (selectedEpisode === null) {
        throw new Error(t(language, "generated.screens.StoryScreen.select.an.episode.first.65b38fbb"));
      }
      const parsedEstimatedPages = parseIntInRange(estimatedPages, 1, maxEstimatedPages);
      if (parsedEstimatedPages === null) {
        throw new Error(t(language, 'screen.story.estimatedPagesOutOfRange', { maximum: maxEstimatedPages }));
      }
      const payload = buildEpisodeMobileUpdatePayload({
        draft: separatedProductionNotes.body,
        episode: {
          ...selectedEpisode,
          updated_at: episodeDraftBaseline?.scope === episodeScopeKey &&
            episodeDraftBaseline.resourceId === selectedEpisode.id &&
            episodeDraftBaseline.serverRevision !== null
            ? episodeDraftBaseline.serverRevision
            : selectedEpisode.updated_at,
        },
        estimatedPages: parsedEstimatedPages,
        title: episodeTitle,
      });
      return productionNotesV2 ? api.updateEpisode(
        selectedEpisode.id,
        {
          ...payload,
          production_notes_enabled: productionNotesEnabled,
          production_notes: productionNotesForSave,
        },
        organizationId,
        true,
      ) : api.updateEpisode(selectedEpisode.id, payload, organizationId);
    },
    onSuccess: async (updatedEpisode) => {
      if (currentStoryDraftRef.current.scope === episodeScopeKey
        && currentStoryDraftRef.current.revision === storyEditorRevision) {
        setEpisodeDraft(episodeMobileDraft(updatedEpisode));
        setProductionNotesEnabled(updatedEpisode.production_notes_enabled === true);
      }
      queryClient.setQueryData<{ episodes: EpisodeRecord[] }>(
        [...episodesQueryKey(sessionKey, selectedChapter?.id ?? null, organizationId), productionNotesV2 ? 'v2' : 'v1'],
        (current) => replaceEpisodeInResponse(current, updatedEpisode)
      );
      setStaleResource((current) =>
        current?.kind === 'episode' && current.id === selectedEpisode?.id ? null : current
      );
      await invalidateEpisodes();
    },
    onError: (error) => {
      if (currentStoryDraftRef.current.scope !== episodeScopeKey) return;
      if (isResourceStaleError(error)) {
        setStaleResource({ id: selectedEpisode?.id ?? '', kind: 'episode' });
      }
    }
  });

  const createSceneMutation = useMutation({
    mutationFn: () =>
      api.createScene(
        selectedEpisode?.id ?? '',
        {
          order: parseIntInRange(sceneOrder, 1, MAX_STORY_ORDER) ?? (scenesQuery.data?.scenes.length ?? 0) + 1,
          location: nullable(sceneLocation),
          time: nullable(sceneTime),
          atmosphere: nullable(sceneAtmosphere),
          involved_entity_ids: sceneEntityIds
        },
        organizationId
      ),
    onSuccess: async (createdScene) => {
      queryClient.setQueryData<{ scenes: SceneRecord[] }>(
        scenesQueryKey(sessionKey, selectedEpisode?.id ?? null, organizationId),
        (current) => upsertSceneInResponse(current, createdScene)
      );
      setSceneId(createdScene.id);
      await invalidateScenes();
    }
  });

  const updateSceneMutation = useMutation({
    mutationFn: () => {
      if (sceneDraftSync.hasServerConflict) {
        throw new Error(t(language, 'generated.screens.StoryScreen.your.draft.is.preserved.reloading.the.la.613ed976'));
      }
      return api.updateScene(
        selectedScene?.id ?? '',
        {
          order: parseIntInRange(sceneOrder, 1, MAX_STORY_ORDER) ?? (selectedScene?.order ?? 1),
          location: nullable(sceneLocation),
          time: nullable(sceneTime),
          atmosphere: nullable(sceneAtmosphere),
          involved_entity_ids: sceneEntityIds,
          status: selectedScene?.status ?? 'draft'
        },
        organizationId
      );
    },
    onSuccess: async (updatedScene) => {
      queryClient.setQueryData<{ scenes: SceneRecord[] }>(
        scenesQueryKey(sessionKey, selectedEpisode?.id ?? null, organizationId),
        (current) => upsertSceneInResponse(current, updatedScene)
      );
      await invalidateScenes();
    }
  });

  const deleteSceneMutation = useMutation({
    mutationFn: () => api.deleteScene(selectedScene?.id ?? '', organizationId),
    onSuccess: async () => {
      setSceneId(null);
      await invalidateScenes();
    }
  });
  const saveEpisodeMutation = updateEpisodeMutation.mutateAsync;
  const saveNewSceneMutation = createSceneMutation.mutateAsync;
  const saveExistingSceneMutation = updateSceneMutation.mutateAsync;

  const discardStoryDrafts = useCallback((): void => {
    setEpisodeTitle(selectedEpisode?.title ?? '');
    setEpisodeDraft(selectedEpisode === null ? '' : episodeMobileDraft(selectedEpisode));
      setProductionNotesEnabled(selectedEpisode?.production_notes_enabled === true);
    setEstimatedPages(String(selectedEpisode?.estimated_pages ?? 4));
    setSceneOrder(String(selectedScene?.order ?? (scenesQuery.data?.scenes.length ?? 0) + 1));
    setSceneLocation(selectedScene?.location ?? '');
    setSceneTime(selectedScene?.time ?? '');
    setSceneAtmosphere(selectedScene?.atmosphere ?? '');
    setSceneEntityIds(selectedScene?.involved_entity_ids ?? []);
    setImprovement(null);
    collaborationAbortRef.current?.abort();
    collaborationRequestIdRef.current += 1;
    setCollaborationProposal('');
    setCollaborationError(null);
    setDirtySaveError(null);
  }, [
    scenesQuery.data?.scenes.length,
    selectedEpisode,
    selectedScene,
    setDirtySaveError,
    setEpisodeDraft,
    setEpisodeTitle,
    setEstimatedPages,
    setImprovement,
    setSceneAtmosphere,
    setSceneEntityIds,
    setSceneLocation,
    setSceneOrder,
    setSceneTime,
  ]);

  const saveStoryDrafts = useCallback(async (): Promise<void> => {
    setDirtySaveError(null);
    try {
      if (episodeDirty) {
        if (selectedEpisode === null) {
          throw new Error(t(language, "generated.screens.StoryScreen.select.an.episode.to.save.134a75d1"));
        }
        if (estimatedPagesInvalid) {
          const maximum = editableEpisodePageLimit(selectedEpisode.estimated_pages);
          throw new Error(
            t(language, 'screen.story.estimatedPagesOutOfRange', {
              maximum
            })
          );
        }
        await saveEpisodeMutation();
      }
      if (sceneDirty) {
        if (selectedEpisode === null) {
          throw new Error(t(language, "generated.screens.StoryScreen.select.an.episode.first.65b38fbb"));
        }
        if (sceneOrderInvalid) {
          throw new Error(
            t(language, 'screen.story.sceneOrderOutOfRange', { maximum: MAX_STORY_ORDER })
          );
        }
        if (selectedScene === null) {
          await saveNewSceneMutation();
        } else {
          await saveExistingSceneMutation();
        }
      }
    } catch (error) {
      if (storyErrorScopeRef.current === storyErrorScope) {
        setDirtySaveError(
          error instanceof Error
            ? error
            : new Error(t(language, "generated.screens.StoryScreen.unsaved.changes.could.not.be.saved.88963a72"))
        );
      }
      throw error;
    }
  }, [
    episodeDirty,
    storyErrorScope,
    estimatedPagesInvalid,
    language,
    sceneDirty,
    sceneOrderInvalid,
    saveEpisodeMutation,
    saveExistingSceneMutation,
    saveNewSceneMutation,
    selectedEpisode,
    selectedScene,
    setDirtySaveError,
  ]);

  useDirtyEditorRegistration({
    id: 'story-editor',
    revision: storyEditorRevision,
    dirty: storyDirty,
    discard: discardStoryDrafts,
    save: saveStoryDrafts
  });

  const saveCurrentEpisode = async (): Promise<void> => {
    if (estimatedPagesInvalid) {
      throw new Error(
        t(language, 'screen.story.estimatedPagesOutOfRange', {
          maximum: maxEstimatedPages
        })
      );
    }
    await updateEpisodeMutation.mutateAsync();
  };

  const clearPendingStaleActionSaveError = (): void => {
    const pendingError = staleActionSaveErrorRef.current;
    if (pendingError === null) return;
    updateEpisodeMutation.reset();
    setDirtySaveError((current) => current === pendingError ? null : current);
    staleActionSaveErrorRef.current = null;
  };

  const reloadStaleResource = async (): Promise<void> => {
    if (staleActionPendingRef.current !== null || updateEpisodeMutation.isPending) return;
    const stillApproved = (): boolean => currentStoryDraftRef.current.scope === episodeScopeKey &&
      currentStoryDraftRef.current.revision === storyEditorRevision;
    if (!stillApproved() || activeStaleResource !== 'episode' || selectedEpisode === null || selectedChapter === null) return;
    staleActionSaveErrorRef.current = null;
    staleActionPendingRef.current = 'reload';
    setStaleActionPending('reload');
    try {
      const response = await queryClient.fetchQuery({
        queryKey: [...episodesQueryKey(sessionKey, selectedChapter.id, organizationId), productionNotesV2 ? 'v2' : 'v1'],
        queryFn: () => api.getEpisodes(selectedChapter.id, organizationId, productionNotesV2),
        staleTime: 0,
      });
      if (!stillApproved()) return;
      clearPendingStaleActionSaveError();
      const latest = response.episodes.find((episode) => episode.id === selectedEpisode.id);
      setEpisodeTitle(latest?.title ?? '');
      setEpisodeDraft(latest === undefined ? '' : episodeMobileDraft(latest));
      setProductionNotesEnabled(latest?.production_notes_enabled === true);
      setEstimatedPages(String(latest?.estimated_pages ?? 4));
      setImprovement(null);
      setStaleResource((current) => current?.id === selectedEpisode.id ? null : current);
    } catch (error: unknown) {
      if (stillApproved()) setDirtySaveError(error instanceof Error ? error :
        new Error(t(language, 'generated.screens.StoryScreen.unsaved.changes.could.not.be.saved.88963a72')));
    } finally {
      staleActionPendingRef.current = null;
      setStaleActionPending(null);
    }
  };

  const retryStaleEpisodeSave = async (): Promise<void> => {
    if (staleActionPendingRef.current !== null || updateEpisodeMutation.isPending ||
      activeStaleResource !== 'episode' || selectedEpisode === null || selectedChapter === null ||
      !canEdit || estimatedPagesInvalid || episodeTitle.trim().length === 0) return;
    const submitted = {
      title: episodeTitle,
      draft: episodeDraft,
      estimatedPages: parseIntInRange(estimatedPages, 1, maxEstimatedPages),
      productionNotesOptedIn,
      productionNotes: separateProductionNoteLines(
        episodeDraft,
        productionNotesOptedIn,
        selectedEpisode.production_notes ?? [],
      ).notes,
      proseDraft: separateProductionNoteLines(
        episodeDraft,
        productionNotesOptedIn,
        selectedEpisode.production_notes ?? [],
      ).body,
      scope: episodeScopeKey,
      revision: storyEditorRevision,
      episodeId: selectedEpisode.id,
      chapterId: selectedChapter.id,
    };
    if (submitted.estimatedPages === null) return;
    const sameScope = (): boolean => currentStoryDraftRef.current.scope === submitted.scope;
    const unchangedDraft = (): boolean => sameScope() &&
      currentStoryDraftRef.current.revision === submitted.revision;
    // A synchronous ref closes the gap before React commits its loading state.
    // A concurrent reload/navigation-save cannot replace this accepted draft.
    staleActionSaveErrorRef.current = null;
    staleActionPendingRef.current = 'retry';
    setStaleActionPending('retry');
    setDirtySaveError(null);
    updateEpisodeMutation.reset();
    try {
      const response = await queryClient.fetchQuery({
        queryKey: [...episodesQueryKey(sessionKey, submitted.chapterId, organizationId), productionNotesV2 ? 'v2' : 'v1'],
        queryFn: () => api.getEpisodes(submitted.chapterId, organizationId, productionNotesV2),
        staleTime: 0,
      });
      if (!unchangedDraft()) return;
      const latest = response.episodes.find((episode) => episode.id === submitted.episodeId &&
        episode.chapter_id === submitted.chapterId);
      if (latest === undefined) throw new Error(t(language, 'screen.story.latestEpisodeMissing'));
      const payload = buildEpisodeMobileUpdatePayload({
        draft: submitted.proseDraft,
        episode: latest,
        estimatedPages: submitted.estimatedPages,
        title: submitted.title,
      });
      const updatedEpisode = productionNotesV2 ? await api.updateEpisode(
        latest.id,
        {
          ...payload,
          production_notes_enabled: submitted.productionNotesOptedIn,
          production_notes: submitted.productionNotes,
        },
        organizationId,
        true,
      ) : await api.updateEpisode(latest.id, payload, organizationId);
      queryClient.setQueryData<{ episodes: EpisodeRecord[] }>(
        [...episodesQueryKey(sessionKey, submitted.chapterId, organizationId), productionNotesV2 ? 'v2' : 'v1'],
        (current) => replaceEpisodeInResponse(current, updatedEpisode),
      );
      if (sameScope()) {
        clearPendingStaleActionSaveError();
        setStaleResource((current) => current?.id === submitted.episodeId ? null : current);
      }
      await queryClient.invalidateQueries({ queryKey: episodesQueryKey(sessionKey, submitted.chapterId, organizationId) });
    } catch (error: unknown) {
      if (sameScope()) setDirtySaveError(error instanceof Error ? error :
        new Error(t(language, 'generated.screens.StoryScreen.unsaved.changes.could.not.be.saved.88963a72')));
    } finally {
      staleActionPendingRef.current = null;
      setStaleActionPending(null);
    }
  };

  const improveEpisodeMutation = useMutation({
    mutationFn: async () => {
      if (selectedEpisode === null) {
        throw new Error(t(language, "generated.screens.StoryScreen.select.an.episode.first.65b38fbb"));
      }
      return runStoryAiAfterEpisodeSave({
        episodeDirty,
        request: () => api.improveEpisodeDraft(
          {
            episode_id: selectedEpisode.id,
            instruction: storyInstruction.trim(),
            language,
            ...(productionNotesCapabilitiesQuery.data?.enabled === true
              ? { include_production_notes: true as const }
              : {}),
            base_draft: {
              title: nullable(episodeTitle),
              purpose: selectedEpisode.purpose ?? null,
              story_input_mode: 'full',
              story_full_draft: nullable(separateProductionNoteLines(
                episodeDraft,
                productionNotesEnabled,
                selectedEpisode.production_notes ?? [],
              ).body),
              introduction: null,
              middle: null,
              climax: null,
              ending_hook: null
            }
          },
          organizationId
        ),
        save: saveCurrentEpisode,
        selectedEpisodeId: selectedEpisode.id
      });
    },
    onSuccess: (result) => {
      setImprovement(result);
      setSelectedProductionNotes([]);
    }
  });

  const applyImprovementToDraft = (): void => {
    if (improvement === null) {
      return;
    }
    const improvedStory = extractImprovedFullStory(improvement);
    if (improvedStory.trim().length > 0) {
      const existingNotes = separateProductionNoteLines(
        episodeDraft,
        true,
        selectedEpisode?.production_notes ?? [],
      ).notes;
      const appliedNotes = [...new Set([
        ...existingNotes,
        ...selectedProductionNotes.map(normalizedProductionNote),
      ])];
      setEpisodeDraft([
        improvedStory.trimEnd(),
        ...appliedNotes.map((note) => `# ${note}`),
      ].filter(Boolean).join('\n'));
      if (selectedProductionNotes.length > 0) {
        setProductionNotesEnabled(true);
      }
    }
  };

  const confirmEpisodeImprovement = (): void => {
    confirmAction({
      language,
      title: t(language, 'storyAi'),
      message: appendAiProviderDisclosure(
        t(language, "generated.screens.StoryScreen.improve.the.current.episode.and.apply.it.5fc027c6"),
        language,
        'text'
      ),
      confirmLabel: t(language, 'storyAi'),
      onConfirm: () => improveEpisodeMutation.mutate()
    });
  };

  const collaborationMutation = useMutation({
    mutationFn: async () => {
      if (selectedEpisode === null) {
        return;
      }
      collaborationAbortRef.current?.abort();
      const controller = new AbortController();
      const requestId = collaborationRequestIdRef.current + 1;
      collaborationRequestIdRef.current = requestId;
      collaborationAbortRef.current = controller;
      setCollaborationProposal('');
      setCollaborationError(null);
      try {
        await api.streamStoryCollaboration(
          {
            layer: 'episode',
            target_id: selectedEpisode.id,
            instruction: collaborationInstruction.trim(),
            language,
            context: {
              current_draft: nullable(episodeDraft),
              selected_text: null,
              user_notes: null,
              focus_points: [],
              constraints: []
            }
          },
          {
            onMessage: (data) => {
              if (
                collaborationRequestIdRef.current !== requestId ||
                typeof data !== 'object' ||
                data === null ||
                Array.isArray(data)
              ) {
                return;
              }
              const text = (data as { text?: unknown }).text;
              if (typeof text === 'string') {
                setCollaborationProposal((current) => current + text);
              }
            },
            signal: controller.signal
          },
          organizationId
        );
      } catch (error) {
        if (collaborationRequestIdRef.current === requestId && !isAbortError(error)) {
          setCollaborationError(userErrorMessage(error, language));
        }
      } finally {
        if (collaborationRequestIdRef.current === requestId) {
          collaborationAbortRef.current = null;
        }
      }
    }
  });

  const confirmStoryCollaboration = (): void => {
    confirmAction({
      language,
      title: t(language, 'component.storyCollaboration.request'),
      message: appendAiProviderDisclosure(
        t(language, 'component.storyCollaboration.description'),
        language,
        'text'
      ),
      confirmLabel: t(language, 'component.storyCollaboration.request'),
      onConfirm: () => collaborationMutation.mutate()
    });
  };

  const applyCollaborationProposalToDraft = (): void => {
    if (collaborationProposal.trim().length === 0 || collaborationProposal.length > 8000) {
      return;
    }
    setEpisodeDraft(collaborationProposal);
  };

  const cancelCollaboration = (): void => {
    collaborationAbortRef.current?.abort();
  };

  const confirmDeleteScene = (): void => {
    if (selectedScene === null) {
      return;
    }
    const sceneName = `${t(language, 'scene')} ${selectedScene.order}${
      selectedScene.location === null ? '' : `: ${selectedScene.location}`
    }`;
    confirmDestructiveAction({
      language,
      title: t(language, "generated.screens.StoryScreen.delete.scene.2b9e5ad6"),
      message: t(language, 'screen.story.deleteScene', { sceneName }),
      onConfirm: () => deleteSceneMutation.mutate()
    });
  };

  const switchScene = (nextSceneId: string): void => {
    if (sceneId === nextSceneId) {
      return;
    }
    void (async () => {
      if (await resolveDirtyEditors(language)) {
        setSceneId(nextSceneId);
      }
    })();
  };

  const beginNewSceneDraft = (): void => {
    const action = (): void => {
      setSceneId(null);
      setSceneOrder(String((scenesQuery.data?.scenes.length ?? 0) + 1));
      setSceneLocation('');
      setSceneTime('');
      setSceneAtmosphere('');
      setSceneEntityIds([]);
    };
    void (async () => {
      if (await resolveDirtyEditors(language)) {
        action();
      }
    })();
  };

  useResetOnScopeChange(storyErrorScope, [
    updateEpisodeMutation.reset,
    createSceneMutation.reset,
    updateSceneMutation.reset,
    deleteSceneMutation.reset,
    improveEpisodeMutation.reset,
    () => setDirtySaveError(null)
  ]);

  const storyErrors = collectOperationFailures([
    operationFailure('loadWorks', worksQuery.error),
    operationFailure('loadWorks', selectedWorkQuery.error),
    operationFailure('loadChapters', chaptersQuery.error),
    operationFailure('loadEpisodes', episodesQuery.error),
    operationFailure('loadScenes', scenesQuery.error),
    operationFailure('saveEpisode', updateEpisodeMutation.error, episodeDirty ? 'episode' : undefined),
    operationFailure('createScene', createSceneMutation.error, sceneDirty ? 'scene' : undefined),
    operationFailure('saveScene', updateSceneMutation.error, sceneDirty ? 'scene' : undefined),
    operationFailure('deleteScene', deleteSceneMutation.error, sceneDirty ? 'scene' : undefined),
    operationFailure('saveStoryDrafts', dirtySaveError, episodeDirty || sceneDirty ? 'story' : undefined),
    operationFailure('improveEpisode', improveEpisodeMutation.error, episodeDirty ? 'episode' : undefined)
  ]).filter((failure) => failure.error !== workspaceContext.error);

  const refreshing =
    worksQuery.isFetching ||
    chaptersQuery.isFetching ||
    episodesQuery.isFetching ||
    scenesQuery.isFetching;
  const refreshStory = (): void => {
    void invalidateWorks();
    void invalidateChapters();
    void invalidateEpisodes();
    void invalidateScenes();
  };
  const navigateAfterDirtyCheck = (target: 'Account' | 'Characters'): void => {
    if (target === 'Characters' && onOpenCharacters !== undefined) {
      onOpenCharacters();
      return;
    }
    void resolveDirtyEditors(language).then((canLeave) => {
      if (canLeave && navigationRef.isReady()) {
        navigationRef.navigate(target);
      }
    });
  };

  return (
    <Screen
      onRefresh={refreshStory}
      refreshing={refreshing}
      title={editorMessage(language, 'storyTitle')}
    >
      {!canEdit ? (
        <Notice
          message={t(language, "generated.screens.StoryScreen.this.workspace.is.read.only.for.your.rol.44102b53")}
          tone="info"
        />
      ) : null}
      {storyErrors.map((failure, index) => (
        <ActionableErrorNotice
          key={`${failure.context.operation}-${index}`}
          actions={{
            characters: () => navigateAfterDirtyCheck('Characters'),
            credits: () => navigateAfterDirtyCheck('Account'),
            jobs: () => navigateAfterDirtyCheck('Account'),
            login: () => {
              void resolveDirtyEditors(language).then((canLeave) => {
                if (canLeave) {
                  void logout();
                }
              });
            },
            retry: refreshStory,
            workspace: () => navigateAfterDirtyCheck('Account')
          }}
          context={failure.context}
          error={failure.error}
          language={language}
          retryMode="refresh"
        />
      ))}
      {activeStaleResource === null ? null : (
        <View style={styles.buttonRow}>
          <Notice
            message={t(language, "generated.screens.StoryScreen.your.draft.is.preserved.reloading.the.la.613ed976")}
            tone="warning"
          />
          <PrimaryButton
            disabled={staleActionPending !== null || updateEpisodeMutation.isPending}
            label={t(language, "generated.screens.StoryScreen.reload.latest.state.327b1d0e")}
            loading={staleActionPending === 'reload'}
            onPress={() => confirmStaleDraftReload({ language, scope: 'story', onConfirm: () => { void reloadStaleResource(); } })}
            variant="secondary"
          />
          <PrimaryButton
            disabled={!canEdit || staleActionPending !== null || updateEpisodeMutation.isPending || estimatedPagesInvalid || episodeTitle.trim().length === 0}
            label={t(language, 'screen.story.retryCurrentDraft')}
            loading={staleActionPending === 'retry'}
            onPress={() => { void retryStaleEpisodeSave(); }}
          />
        </View>
      )}
      <WorkspaceHierarchyNavigator context={workspaceContext} />

      <Section collapsible persistKey="story:episode" title={editorMessage(language, 'storyEntry')}>
        {selectedEpisode === null ? (
          <Notice message={t(language, "generated.screens.StoryScreen.select.an.episode.from.the.hierarchy.874ba80d")} tone="info" />
        ) : (
          <>
            <FormField editable={canEdit} label={t(language, 'title')} placeholder={editorMessage(language, 'titleExample')} help={editorMessage(language, 'titleHelp')} helpDisclosureLabel={editorMessage(language, 'fieldHelp')} maxLength={200} onChangeText={setEpisodeTitle} value={episodeTitle} />
            <FormField editable={canEdit} label={t(language, 'fullDraft')} placeholder={editorMessage(language, 'storyExample')} help={editorMessage(language, 'storyInputHelp')} helpDisclosureLabel={editorMessage(language, 'fieldHelp')} maxLength={8000} multiline multilineMaxHeight={260} onChangeText={setEpisodeDraft} value={episodeDraft} />
            {productionNotesCapabilitiesQuery.data?.enabled === true ? (
              <View style={styles.productionNotes}>
                <Text style={styles.productionNotesHint}>
                  {t(language, 'screen.story.productionNotes.help')}
                </Text>
              </View>
            ) : null}
            <Text style={styles.label}>{t(language, 'estimatedPages')}</Text>
            <View style={styles.pageEstimateRow}>
              <View style={styles.pageEstimateButton}><PrimaryButton disabled={!canEdit || episodeDraft.trim().length === 0 || estimatingPages} label={editorMessage(language, estimatingPages ? 'estimatePagesLoading' : 'estimatePages')} loading={estimatingPages} onPress={() => { void estimatePagesFromStory(); }} variant="secondary" /></View>
              <View style={styles.pageEstimateInput}><FormField hideLabel editable={canEdit} keyboardType="numeric" label={t(language, 'estimatedPages')} placeholder={editorMessage(language, 'pagesExample')} help={editorMessage(language, 'pagesHelp')} helpDisclosureLabel={editorMessage(language, 'fieldHelp')} onChangeText={setEstimatedPages} value={estimatedPages} /></View>
            </View>
            {estimatedPagesInvalid ? <Notice message={t(language, 'screen.story.estimatedPagesOutOfRange', { maximum: maxEstimatedPages })} tone="warning" /> : null}
            {pageEstimateError === null ? null : <Notice message={pageEstimateError} tone="warning" />}
            {pageEstimateSummary === null ? null : <Notice message={pageEstimateSummary} tone="info" />}
            <View style={[styles.buttonRow, styles.saveActions]}>
              <PrimaryButton disabled={!canEdit || activeStaleResource === 'episode' || estimatedPagesInvalid || episodeTitle.trim().length === 0} label={t(language, 'save')} loading={updateEpisodeMutation.isPending} onPress={() => updateEpisodeMutation.mutate()} />
            </View>
          </>
        )}
      </Section>

      <ScenariiPromo language={language} onError={setPageEstimateError} />
      {storyAdvancedUiVisible ? <>
      <Section collapsible mobileDefaultCollapsed persistKey="story:story-ai" subtitle={editorMessage(language, 'storyAiHelp')} title={editorMessage(language, 'storyAi')}>
        <EpisodeImprovementPanel
          canEdit={canEdit}
          improvement={improvement}
          improveLoading={improveEpisodeMutation.isPending || updateEpisodeMutation.isPending}
          instruction={storyInstruction}
          language={language}
          onApply={applyImprovementToDraft}
          onImprove={confirmEpisodeImprovement}
          onImprovementChange={(value) =>
            setImprovement((current) =>
              current === null
                ? null
                : {
                    ...current,
                    draft: {
                      ...current.draft,
                      story_input_mode: 'full',
                      story_full_draft: nullable(value),
                      introduction: null,
                      middle: null,
                      climax: null,
                      ending_hook: null
                    }
                  }
            )
          }
          onInstructionChange={setStoryInstruction}
          onToggleProductionNote={(note) => {
            setSelectedProductionNotes((current) =>
              current.includes(note)
                ? current.filter((selected) => selected !== note)
                : [...current, note],
            );
          }}
          productionNotes={improvement?.production_notes ?? []}
          selectedEpisode={selectedEpisode !== null}
          selectedProductionNotes={selectedProductionNotes}
        />
        <StoryCollaborationPanel
          canEdit={canEdit}
          error={collaborationError}
          instruction={collaborationInstruction}
          language={language}
          loading={collaborationMutation.isPending}
          onApply={applyCollaborationProposalToDraft}
          onCancel={cancelCollaboration}
          onInstructionChange={setCollaborationInstruction}
          onRequest={confirmStoryCollaboration}
          proposal={collaborationProposal}
          reportContentId={selectedEpisode?.id}
          selectedEpisode={selectedEpisode !== null}
        />
      </Section>

      <Section
        collapsible
        defaultCollapsed
        persistKey="story:scenes"
        title={editorMessage(language, 'scenes')}
      >
        <RecordPicker
          emptyLabel={t(language, 'emptyScenes')}
          items={scenesQuery.data?.scenes ?? []}
          language={language}
          labelForItem={(scene) => `${t(language, 'scene')} ${scene.order}${scene.location === null ? '' : `: ${scene.location}`}`}
          onSelect={switchScene}
          selectedId={sceneId}
        />
        {selectedScene === null ? null : (
          <PrimaryButton disabled={!canEdit || createSceneMutation.isPending || updateSceneMutation.isPending} label={t(language, "generated.screens.StoryScreen.create.a.new.scene.5a7af1dc")} onPress={beginNewSceneDraft} variant="ghost" />
        )}
        <FormField keyboardType="numeric" label={t(language, "generated.screens.StoryScreen.order.da168b36")} placeholder={editorMessage(language, 'orderExample')} help={editorMessage(language, 'orderHelp')} helpDisclosureLabel={editorMessage(language, 'fieldHelp')} onChangeText={setSceneOrder} value={sceneOrder} />
        {sceneOrderInvalid ? <Notice message={t(language, "generated.screens.StoryScreen.order.must.be.a.number.from.1.to.1000.c52e4fa8")} tone="warning" /> : null}
        <FormField label={t(language, 'location')} placeholder={editorMessage(language, 'locationExample')} help={editorMessage(language, 'locationHelp')} helpDisclosureLabel={editorMessage(language, 'fieldHelp')} maxLength={200} onChangeText={setSceneLocation} value={sceneLocation} />
        <FormField label={t(language, 'time')} placeholder={editorMessage(language, 'timeExample')} help={editorMessage(language, 'timeHelp')} helpDisclosureLabel={editorMessage(language, 'fieldHelp')} maxLength={200} onChangeText={setSceneTime} value={sceneTime} />
        <FormField label={t(language, 'atmosphere')} placeholder={editorMessage(language, 'atmosphereExample')} help={editorMessage(language, 'atmosphereHelp')} helpDisclosureLabel={editorMessage(language, 'fieldHelp')} maxLength={2000} multiline onChangeText={setSceneAtmosphere} value={sceneAtmosphere} />
        <View style={styles.buttonRow}>
          <PrimaryButton disabled={!canEdit || selectedEpisode === null || selectedScene !== null || scenesQuery.isLoading || sceneOrderInvalid || updateSceneMutation.isPending} disabledReason={!canEdit ? t(language, "generated.screens.StoryScreen.editing.permission.is.required.6d3b86ee") : selectedEpisode === null ? t(language, "generated.screens.StoryScreen.select.an.episode.first.437356a6") : selectedScene !== null ? t(language, "generated.screens.StoryScreen.choose.create.a.new.scene.first.754b6b6c") : sceneOrderInvalid ? t(language, "generated.screens.StoryScreen.check.order.2ff9d500") : undefined} label={t(language, 'createScene')} loading={createSceneMutation.isPending} onPress={() => createSceneMutation.mutate()} variant="secondary" />
          <PrimaryButton disabled={!canEdit || selectedScene === null || sceneOrderInvalid || createSceneMutation.isPending} disabledReason={!canEdit ? t(language, "generated.screens.StoryScreen.editing.permission.is.required.6d3b86ee") : selectedScene === null ? t(language, "generated.screens.StoryScreen.select.a.scene.to.save.63d8c002") : sceneOrderInvalid ? t(language, "generated.screens.StoryScreen.check.order.2ff9d500") : undefined} label={t(language, 'saveScene')} loading={updateSceneMutation.isPending} onPress={() => updateSceneMutation.mutate()} variant="secondary" />
          <PrimaryButton disabled={!canEdit || selectedScene === null} disabledReason={!canEdit ? t(language, "generated.screens.StoryScreen.editing.permission.is.required.6d3b86ee") : selectedScene === null ? t(language, "generated.screens.StoryScreen.select.a.scene.to.delete.ec3b0582") : undefined} label={t(language, "generated.screens.StoryScreen.delete.scene.19681cb7")} loading={deleteSceneMutation.isPending} onPress={confirmDeleteScene} variant="danger" />
        </View>
      </Section>
      </> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  caption: {
    ...textStyles.caption
  },
  chip: {
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    borderColor: colors.border,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 44,
    minWidth: 96,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  chipLabel: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 18
  },
  chipLabelSelected: {
    color: colors.primary,
    fontWeight: '700'
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  chipSelected: {
    backgroundColor: 'rgba(229, 199, 107, 0.14)',
    borderColor: 'rgba(229, 199, 107, 0.42)'
  },
  emptySmall: {
    ...textStyles.caption,
    color: colors.muted
  },
  label: {
    ...textStyles.caption,
    color: colors.ink,
    fontWeight: '700'
  },
  pageEstimateButton: { flex: 1, minWidth: 0 },
  saveActions: { justifyContent: 'flex-end' },
  pageEstimateInput: { flex: 0.55, minWidth: 72, maxWidth: 120 },
  pageEstimateRow: { alignItems: 'flex-end', flexDirection: 'row', gap: spacing.sm },
  productionNotes: {
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: 8,
    borderWidth: 1,
    gap: spacing.xs,
    padding: spacing.sm
  },
  productionNotesHint: {
    ...textStyles.caption,
    color: colors.muted
  },
  result: {
    backgroundColor: 'rgba(16, 16, 16, 0.82)',
    borderColor: colors.border,
    borderRadius: 8,
    borderWidth: 1,
    gap: spacing.sm,
    padding: spacing.md
  },
  resultText: {
    ...textStyles.body
  },
  resultTitle: {
    ...textStyles.body,
    fontWeight: '700'
  }
});
