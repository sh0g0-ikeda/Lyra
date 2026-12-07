import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MangaLibrary } from '@/components/MangaLibrary';
import type { WorkspaceContextData } from '@/components/WorkspaceContextPicker';
import type { WorkRecord } from '@/domain/types';
import { colors } from '@/constants/theme';
import { defaultSelection } from '@/lib/queryKeys';
import { t } from '@/lib/i18n';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let canCreate = true;
let language: 'en' | 'ja' = 'ja';
let selection = { ...defaultSelection, organizationId: 'org', workId: 'old-work' };
const updateSelection = vi.fn<() => Promise<boolean>>();
const onCreatedEpisode = vi.fn<() => Promise<boolean>>();
const onResume = vi.fn();
let root: ReactTestRenderer | undefined;
const { resolveDirtyEditors } = vi.hoisted(() => ({ resolveDirtyEditors: vi.fn() }));
let metadata: { work_id: string; mode: 'one_shot' | 'series'; entry_chapter_id: string | null; entry_episode_id: string | null }[] = [];
const getChapters = vi.fn(); const getEpisodes = vi.fn();
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: { metadata } }) }));
vi.mock('react-native', () => ({
  KeyboardAvoidingView: 'keyboard', Platform: { OS: 'android' }, Pressable: 'button', RefreshControl: 'refresh',
  ScrollView: 'scroll', StatusBar: 'status', Text: 'text', View: 'view', StyleSheet: { create: <T,>(styles: T): T => styles }
}));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'safe-area' }));
vi.mock('@/components/MangaTutorial', () => ({ MangaTutorial: (props: Record<string, unknown>) => React.createElement('tutorial', props) }));
vi.mock('@/components/Notice', () => ({ Notice: 'notice' }));
vi.mock('@/components/PrimaryButton', () => ({ PrimaryButton: (props: Record<string, unknown>) => React.createElement('button', props) }));
vi.mock('@/components/ActionableErrorNotice', () => ({ ActionableErrorNotice: (props: Record<string, unknown>) => React.createElement('error', props) }));
vi.mock('@/components/StoryHierarchySheet', () => ({ StoryHierarchySheet: (props: Record<string, unknown>) => React.createElement('hierarchy', props) }));
vi.mock('@/components/WorkDeletionStatusList', () => ({ WorkDeletionStatusList: (props: Record<string, unknown>) => React.createElement('work-deletions', props) }));
vi.mock('@/state/appState', () => ({
  useAppState: () => ({ api: { getChapters, getEpisodes }, hasCapability: () => canCreate, language, logout: vi.fn(), selection, session: { user: { id: 'user' } }, sessionKey: 'session', updateSelection }),
  useOptionalAppState: () => ({ session: { user: { id: 'user' } } })
}));
vi.mock('@/state/dirtyState', () => ({ useDirtyState: () => ({ resolveDirtyEditors }) }));
vi.mock('@/state/networkStatus', () => ({ useNetworkStatus: () => ({ language, online: true, setLanguage: vi.fn() }) }));
const work = { id: 'work', title: '漫画作品' } as WorkRecord;
function context(works: WorkRecord[] = []): WorkspaceContextData {
  return { works, chapters: [], episodes: [], selectedWorkId: null, selectedChapterId: null, selectedEpisodeId: null, error: null, isLoadingWorks: false, isLoadingChapters: false, isLoadingEpisodes: false, hasMoreWorks: false, isFetchingMoreWorks: false, loadMoreWorks: vi.fn(), retry: vi.fn() };
}
async function render(value = context()): Promise<void> {
  await act(async () => { root = create(<MangaLibrary context={value} onCreatedEpisode={onCreatedEpisode} onResume={onResume} resumeStep="story" loadingProgress={false} progressError={null} onRetryProgress={vi.fn()} />); });
}
async function press(id: string): Promise<void> {
  await act(async () => { root?.root.findAll((node) => node.type === 'button' && node.props.testID === id)[0].props.onPress(); });
}

// Spec §10 Mobile: one-tap creation reuses authorized hierarchy CRUD; browsing
// never creates. Pending hierarchy is not empty and selection stays legible.
describe('漫画一覧と既存階層の保持', () => {
  beforeEach(() => { metadata = []; getChapters.mockReset(); getEpisodes.mockReset(); canCreate = true; language = 'ja'; selection = { ...defaultSelection, organizationId: 'org', workId: 'old-work' }; updateSelection.mockReset().mockResolvedValue(true); onCreatedEpisode.mockReset().mockResolvedValue(true); resolveDirtyEditors.mockReset().mockResolvedValue(true); onResume.mockReset(); });
  afterEach(async () => { await act(async () => { root?.unmount(); }); root = undefined; });

  it.each([[], [work]])('空一覧と既存一覧の両方で読み切り作成CTAが既存階層UIを開く', async (item) => {
    await render(context(item === undefined ? [] : [item]));
    await press('manga-create-one-shot');
    expect(root?.root.findByType('hierarchy').props.visible).toBe(true);
    expect(root?.root.findByType('hierarchy').props.initialAction).toBe('create-one-shot');
    expect(updateSelection).not.toHaveBeenCalled();
  });

  it('読み切りの唯一の章・話が一致する場合にツリーを開かず話を選択する', async () => {
    metadata = [{ work_id: 'work', mode: 'one_shot', entry_chapter_id: 'chapter', entry_episode_id: 'episode' }];
    getChapters.mockResolvedValue({ chapters: [{ id: 'chapter', work_id: 'work' }] });
    getEpisodes.mockResolvedValue({ episodes: [{ id: 'episode', chapter_id: 'chapter' }] });
    await render(context([work])); await press('manga-work-work');
    expect(updateSelection).toHaveBeenCalledWith({ workId: 'work', chapterId: 'chapter', episodeId: 'episode', pageId: null, entityId: null });
    expect(root!.root.findByType('hierarchy').props.visible).toBe(false);
  });

  it('読み切りworkの唯一entry取得とdirty検証待ちでも最新の継続導線を無効で即時表示する', async () => {
    metadata = [{ work_id: 'work', mode: 'one_shot', entry_chapter_id: 'chapter', entry_episode_id: 'episode' }];
    let finishChapters!: (value: { chapters: { id: string; work_id: string }[] }) => void;
    getChapters.mockImplementation(() => new Promise((resolve) => { finishChapters = resolve; }));
    await render(context([work]));
    await press('manga-work-work');
    const pending = root!.root.findByProps({ testID: 'manga-resume' });
    expect(pending.props.disabled).toBe(true);
    expect(JSON.stringify(root!.toJSON())).toContain(work.title);
    finishChapters({ chapters: [{ id: 'chapter', work_id: 'work' }] });
    getEpisodes.mockResolvedValue({ episodes: [{ id: 'episode', chapter_id: 'chapter', title: '第1話' }] });
    await act(async () => undefined);
    expect(updateSelection).toHaveBeenCalledWith({ workId: 'work', chapterId: 'chapter', episodeId: 'episode', pageId: null, entityId: null });
    await act(async () => { root!.update(<MangaLibrary context={{ ...context([work]), chapters: [{ id: 'chapter', work_id: 'work' }], episodes: [{ id: 'episode', chapter_id: 'chapter', title: '第1話' }], selectedWorkId: 'work', selectedChapterId: 'chapter', selectedEpisodeId: 'episode' }} onCreatedEpisode={onCreatedEpisode} onResume={onResume} resumeStep="story" loadingProgress={false} progressError={null} onRetryProgress={vi.fn()} />); });
    expect(root!.root.findByProps({ testID: 'manga-resume' }).props.disabled).toBe(false);
  });

  it('作品Aの取得中に作品Bを選ぶと遅れて完了したAを選択へ反映しない', async () => {
    const workA = { ...work, id: 'work-a', title: '作品A' };
    const workB = { ...work, id: 'work-b', title: '作品B' };
    metadata = [workA, workB].map((item) => ({
      work_id: item.id,
      mode: 'one_shot' as const,
      entry_chapter_id: `chapter-${item.id}`,
      entry_episode_id: `episode-${item.id}`
    }));
    const chapterResolvers = new Map<string, (value: { chapters: { id: string; work_id: string }[] }) => void>();
    getChapters.mockImplementation((workId: string) => new Promise((resolve) => {
      chapterResolvers.set(workId, resolve);
    }));
    getEpisodes.mockImplementation(async (chapterId: string) => ({
      episodes: [{ id: chapterId.replace('chapter-', 'episode-'), chapter_id: chapterId }]
    }));

    await render(context([workA, workB]));
    await press('manga-work-work-a');
    await press('manga-work-work-b');
    expect(JSON.stringify(root!.toJSON())).toContain(workB.title);

    await act(async () => {
      chapterResolvers.get(workA.id)?.({ chapters: [{ id: 'chapter-work-a', work_id: workA.id }] });
    });
    expect(updateSelection).not.toHaveBeenCalled();

    await act(async () => {
      chapterResolvers.get(workB.id)?.({ chapters: [{ id: 'chapter-work-b', work_id: workB.id }] });
    });
    expect(updateSelection).toHaveBeenCalledTimes(1);
    expect(updateSelection).toHaveBeenCalledWith({
      workId: workB.id,
      chapterId: 'chapter-work-b',
      episodeId: 'episode-work-b',
      pageId: null,
      entityId: null
    });
  });

  it('作品Bの読込中は以前選択していた作品Aの話名を継続表示へ混ぜない', async () => {
    const oldWork = { ...work, id: 'old-work', title: '以前の作品A' };
    const workB = { ...work, id: 'work-b', title: '新しい作品B' };
    metadata = [{ work_id: workB.id, mode: 'series', entry_chapter_id: null, entry_episode_id: null }];
    updateSelection.mockImplementation(() => new Promise(() => undefined));
    await render({
      ...context([oldWork, workB]),
      chapters: [
        { id: 'chapter-old', work_id: oldWork.id, title: '以前の章' },
        { id: 'chapter-b', work_id: workB.id, title: '新しい章' }
      ],
      episodes: [{ id: 'episode-old', chapter_id: 'chapter-old', title: '以前の第1話' }],
      selectedWorkId: oldWork.id,
      selectedChapterId: 'chapter-old',
      selectedEpisodeId: 'episode-old'
    });

    await act(async () => {
      root!.root.findByType('hierarchy').props.onSelectEpisode(workB.id, 'chapter-b', 'episode-b');
    });
    const resume = root!.root.findByProps({ testID: 'manga-resume' });
    expect(resume.parent?.findByType('text').props.children).toBe(workB.title);
    expect(resume.props.disabled).toBe(true);
  });

  it('作品Aのdirty確認中に作品Bを選んでも確認を重複させず最後にBを選択する', async () => {
    const workA = { ...work, id: 'work-a', title: '作品A' };
    const workB = { ...work, id: 'work-b', title: '作品B' };
    metadata = [workA, workB].map((item) => ({
      work_id: item.id,
      mode: 'one_shot' as const,
      entry_chapter_id: `chapter-${item.id}`,
      entry_episode_id: `episode-${item.id}`
    }));
    getChapters.mockImplementation(async (workId: string) => ({
      chapters: [{ id: `chapter-${workId}`, work_id: workId }]
    }));
    getEpisodes.mockImplementation(async (chapterId: string) => ({
      episodes: [{ id: chapterId.replace('chapter-', 'episode-'), chapter_id: chapterId }]
    }));
    let finishFirstSelection!: (allowed: boolean) => void;
    updateSelection.mockImplementationOnce(() => new Promise((resolve) => {
      finishFirstSelection = resolve;
    })).mockResolvedValue(true);

    await render(context([workA, workB]));
    await press('manga-work-work-a');
    await act(async () => undefined);
    expect(updateSelection).toHaveBeenCalledTimes(1);

    await press('manga-work-work-b');
    await act(async () => undefined);
    expect(updateSelection).toHaveBeenCalledTimes(1);

    await act(async () => { finishFirstSelection(true); });
    expect(updateSelection).toHaveBeenCalledTimes(2);
    expect(updateSelection).toHaveBeenLastCalledWith({
      workId: workB.id,
      chapterId: 'chapter-work-b',
      episodeId: 'episode-work-b',
      pageId: null,
      entityId: null
    });
  });

  it('先行するdirty確認が取消された場合は最新作品でも同じ確認を自動で繰り返さない', async () => {
    const workA = { ...work, id: 'work-a', title: '作品A' };
    const workB = { ...work, id: 'work-b', title: '作品B' };
    metadata = [workA, workB].map((item) => ({
      work_id: item.id,
      mode: 'one_shot' as const,
      entry_chapter_id: `chapter-${item.id}`,
      entry_episode_id: `episode-${item.id}`
    }));
    getChapters.mockImplementation(async (workId: string) => ({
      chapters: [{ id: `chapter-${workId}`, work_id: workId }]
    }));
    getEpisodes.mockImplementation(async (chapterId: string) => ({
      episodes: [{ id: chapterId.replace('chapter-', 'episode-'), chapter_id: chapterId }]
    }));
    let cancelFirstSelection!: (allowed: boolean) => void;
    updateSelection.mockImplementationOnce(() => new Promise((resolve) => {
      cancelFirstSelection = resolve;
    })).mockResolvedValue(true);

    await render(context([workA, workB]));
    await press('manga-work-work-a');
    await act(async () => undefined);
    await press('manga-work-work-b');
    await act(async () => undefined);
    await act(async () => { cancelFirstSelection(false); });

    expect(updateSelection).toHaveBeenCalledTimes(1);
    expect(root!.root.findAllByProps({ testID: 'manga-resume' })).toHaveLength(0);
  });

  it('選択成功をcontextで確認したintentは後の外部選択へ再利用しない', async () => {
    const otherWork = { ...work, id: 'other-work', title: '別の作品' };
    metadata = [{ work_id: work.id, mode: 'one_shot', entry_chapter_id: 'chapter', entry_episode_id: 'episode' }];
    getChapters.mockResolvedValue({ chapters: [{ id: 'chapter', work_id: work.id }] });
    getEpisodes.mockResolvedValue({ episodes: [{ id: 'episode', chapter_id: 'chapter', title: '第1話' }] });
    await render(context([work, otherWork]));
    await press('manga-work-work');

    await act(async () => {
      root!.update(<MangaLibrary context={{
        ...context([work, otherWork]),
        chapters: [{ id: 'chapter', work_id: work.id, title: '第1章' }],
        episodes: [{ id: 'episode', chapter_id: 'chapter', title: '第1話' }],
        selectedWorkId: work.id,
        selectedChapterId: 'chapter',
        selectedEpisodeId: 'episode'
      }} onCreatedEpisode={onCreatedEpisode} onResume={onResume} resumeStep="story" loadingProgress={false} progressError={null} onRetryProgress={vi.fn()} />);
    });
    await act(async () => undefined);

    await act(async () => {
      root!.update(<MangaLibrary context={{
        ...context([work, otherWork]),
        chapters: [{ id: 'other-chapter', work_id: otherWork.id, title: '別の章' }],
        episodes: [{ id: 'other-episode', chapter_id: 'other-chapter', title: '別の第1話' }],
        selectedWorkId: otherWork.id,
        selectedChapterId: 'other-chapter',
        selectedEpisodeId: 'other-episode'
      }} onCreatedEpisode={onCreatedEpisode} onResume={onResume} resumeStep="story" loadingProgress={false} progressError={null} onRetryProgress={vi.fn()} />);
    });
    const resume = root!.root.findByProps({ testID: 'manga-resume' });
    expect(resume.props.disabled).toBe(false);
    expect(resume.parent?.findByType('text').props.children).toContain(otherWork.title);
  });

  it('組織scopeが変わると以前のpending intentを継続表示へ残さない', async () => {
    metadata = [{ work_id: work.id, mode: 'one_shot', entry_chapter_id: 'chapter', entry_episode_id: 'episode' }];
    getChapters.mockImplementation(() => new Promise(() => undefined));
    await render(context([work]));
    await press('manga-work-work');
    expect(root!.root.findByProps({ testID: 'manga-resume' }).props.disabled).toBe(true);

    selection = { ...selection, organizationId: 'other-org' };
    await act(async () => {
      root!.update(<MangaLibrary context={context([work])} onCreatedEpisode={onCreatedEpisode} onResume={onResume} resumeStep="story" loadingProgress={false} progressError={null} onRetryProgress={vi.fn()} />);
    });
    expect(root!.root.findAllByProps({ testID: 'manga-resume' })).toHaveLength(0);
  });

  it('読み切りでも旧アプリで章が増えた場合はツリーを保持する', async () => {
    metadata = [{ work_id: 'work', mode: 'one_shot', entry_chapter_id: 'chapter', entry_episode_id: 'episode' }];
    getChapters.mockResolvedValue({ chapters: [{ id: 'chapter', work_id: 'work' }, { id: 'chapter-2', work_id: 'work' }] });
    await render(context([work])); await press('manga-work-work');
    expect(root!.root.findByType('hierarchy').props.visible).toBe(true);
    expect(getEpisodes).not.toHaveBeenCalled();
  });

  it('シリーズ作成CTAはseries bootstrap入口を開く', async () => {
    await render();
    await press('manga-create-series');
    expect(root?.root.findByType('hierarchy').props.initialAction).toBe('create-series');
  });

  it('作品を選ぶと法人を変えず階層の古い子選択だけを解除する', async () => {
    await render(context([work])); await press('manga-work-work');
    expect(updateSelection).toHaveBeenCalledWith({ workId: 'work', chapterId: null, episodeId: null, pageId: null, entityId: null });
    expect(root?.root.findByType('hierarchy').props.organizationId).toBe('org');
    expect(root?.root.findByType('hierarchy').props.visible).toBe(true);
  });

  it('作品変更のdirty確認キャンセル時には一覧と元選択を維持する', async () => {
    updateSelection.mockResolvedValue(false);
    await render(context([work])); await press('manga-work-work');
    expect(root?.root.findByType('hierarchy').props.visible).toBe(false);
    expect(selection.workId).toBe('old-work');
  });

  it('同じ作品を開く場合に選択中の章や話を初期化しない', async () => {
    selection.workId = 'work';
    await render(context([work])); await press('manga-work-work');
    expect(updateSelection).not.toHaveBeenCalled();
  });

  it('閲覧者には作成権限を渡さず通常の階層表示を開く', async () => {
    canCreate = false;
    await render(); await press('manga-create');
    const hierarchy = root?.root.findByType('hierarchy');
    expect(hierarchy?.props.initialAction).toBeUndefined();
    expect(hierarchy?.props.canCreateWork).toBe(false);
    expect(hierarchy?.props.canEdit).toBe(false);
  });
  it('ホームはログイン中でも言語切替を表示し選択した話の編集入口だけを残す', async () => {
    await render(context([work]));
    expect(root?.root.findByProps({ accessibilityLabel: 'English' })).toBeDefined();
    expect(root?.root.findAll((node) => node.props.testID === 'manga-start-story')).toHaveLength(0);
  });

  // Screen's normal header precedes children, so this uses its real header contract.
  // The home CTA and tutorial must stay above the explicit library context in both locales.
  it.each(['ja', 'en'] as const)('ホームの通常表示は%sで作成・一覧・作品の順に表示する', async (locale) => {
    language = locale;
    const works = [
      { ...work, id: 'work-a', title: locale === 'ja' ? '作品A' : 'Work A' },
      { ...work, id: 'work-b', title: locale === 'ja' ? '作品B' : 'Work B' },
      { ...work, id: 'work-c', title: locale === 'ja' ? '作品C' : 'Work C' }
    ];
    await render(context(works));

    const expected = [
      t(locale, 'navigation.createOneShot'),
      t(locale, 'navigation.createSeries'),
      t(locale, 'navigation.library'),
      ...works.map((item) => item.title)
    ];
    const visibleOrder = root!.root.findByProps({ testID: 'manga-library' }).findAll((node) => (
      (node.type === 'button' && (node.props.testID === 'manga-create-one-shot' || node.props.testID === 'manga-create-series'))
      || node.type === 'tutorial'
      || (node.type === 'text' && typeof node.props.children === 'string' && expected.includes(node.props.children))
    )).map((node) => node.type === 'tutorial' ? 'tutorial' : node.type === 'button' ? node.props.label : node.props.children);

    expect(visibleOrder).toEqual(expected);
  });

  it('新規作成を閉じてから作品を開く場合に作成ポップアップを再表示しない', async () => {
    await render(context([work])); await press('manga-create-one-shot');
    await act(async () => { root?.root.findByType('hierarchy').props.onClose(); });
    await press('manga-work-work');
    expect(root?.root.findByType('hierarchy').props.visible).toBe(true);
    expect(root?.root.findByType('hierarchy').props.initialAction).toBeUndefined();
  });

  it('一覧読み込み中は空作品と表示せず階層へ状態と再試行を渡す', async () => {
    const value = { ...context(), isLoadingWorks: true, error: new Error('temporarily unavailable') };
    await render(value);
    const hierarchy = root?.root.findByType('hierarchy');
    expect(hierarchy?.props.isLoadingWorks).toBe(true);
    expect(hierarchy?.props.hierarchyError).toBe(value.error);
    expect(hierarchy?.props.onRetryHierarchy).toBe(value.retry);
    expect(root?.root.findAll((node) => node.type === 'text' && node.props.children === t('ja', 'emptyWorks'))).toHaveLength(0);
  });

  it('選択中の作品は黄色背景と黒文字でほかの作品と区別できる', async () => {
    const other = { ...work, id: 'other', title: '別の作品' };
    await render({ ...context([work, other]), selectedWorkId: work.id });
    const selected = root!.root.findByProps({ testID: 'manga-work-work' });
    const unselected = root!.root.findByProps({ testID: 'manga-work-other' });
    const flatten = (style: unknown): Record<string, unknown> => Object.assign({}, ...(Array.isArray(style) ? style : [style])) as Record<string, unknown>;
    expect(flatten(selected.props.style).backgroundColor).toBe(colors.primary);
    expect(flatten(selected.findAllByType('text')[0].props.style).color).toBe(colors.primaryText);
    const badge = selected.findAllByType('text')[1];
    expect(flatten(badge.props.style).backgroundColor).toBe(colors.primaryText);
    expect(flatten(badge.props.style).color).toBe(colors.primary);
    expect(flatten(unselected.props.style).backgroundColor).toBe(colors.surface);
    expect(flatten(unselected.findAllByType('text')[0].props.style).color).toBe(colors.inkStrong);
  });

  it('取得待ちのホームは作品なしと表示せず成功した空一覧だけに案内を出す', async () => {
    await render({ ...context(), isLoadingWorks: true });
    expect(root?.root.findAll((node) => node.type === 'text' && node.props.children === t('ja', 'emptyWorks'))).toHaveLength(0);
    await act(async () => { root?.unmount(); }); root = undefined;
    await render(context());
    expect(root?.root.findAll((node) => node.type === 'text' && node.props.children === t('ja', 'emptyWorks'))).toHaveLength(1);
  });

  it('削除受付前にdirty確認し、受付後は選択中作品を再確認なしで解除する', async () => {
    const selected = { ...work, id: 'old-work' };
    await render({ ...context([selected]), selectedWorkId: selected.id });
    await press('manga-create-one-shot');
    const hierarchy = root!.root.findByType('hierarchy');

    await expect(hierarchy.props.onBeforeWorkDelete(selected.id)).resolves.toBe(true);
    expect(resolveDirtyEditors).toHaveBeenCalledWith('ja');
    await act(async () => hierarchy.props.onWorkDeletionAccepted({
      deletion_id: '11111111-1111-4111-8111-111111111111',
      work_id: selected.id,
      status: 'pending',
      blocker_code: null
    }));
    expect(updateSelection).toHaveBeenLastCalledWith(
      { workId: null, chapterId: null, episodeId: null, pageId: null, entityId: null },
      { skipDirtyCheck: true }
    );
  });

  it('別作品の削除受付では現在の選択を変更しない', async () => {
    await render(context([work]));
    await press('manga-create-one-shot');
    await act(async () => root!.root.findByType('hierarchy').props.onWorkDeletionAccepted({
      deletion_id: '11111111-1111-4111-8111-111111111111',
      work_id: 'other-work',
      status: 'pending',
      blocker_code: null
    }));
    expect(updateSelection).not.toHaveBeenCalled();
  });

  it('階層を閉じていても削除状態一覧をmountする', async () => {
    await render(context([work]));
    expect(root?.root.findByType('work-deletions').props.organizationId).toBe('org');
    expect(root?.root.findByType('hierarchy').props.visible).toBe(false);
  });

  it('bootstrap後は返された話をMangaScreenへ引き渡す', async () => {
    await render();
    await press('manga-create-one-shot');
    const hierarchy = root!.root.findByType('hierarchy');
    await expect(hierarchy.props.onWorkBootstrapped('new-work', 'new-chapter', 'new-episode')).resolves.toBe(true);
    expect(onCreatedEpisode).toHaveBeenCalledWith('new-work', 'new-chapter', 'new-episode');
  });

});
