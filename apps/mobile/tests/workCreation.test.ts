import { describe, expect, it } from 'vitest';
import { resolveOneShotEntry } from '@/domain/workCreation';

const metadata = { work_id: 'work', mode: 'one_shot' as const, entry_chapter_id: 'chapter', entry_episode_id: 'episode' };
const chapters = [{ id: 'chapter', work_id: 'work' }];
const episodes = [{ id: 'episode', chapter_id: 'chapter' }];

describe('読み切りの編集先', () => {
  it('保存された唯一の章と話が一致する場合に本文を直接開く', () => {
    expect(resolveOneShotEntry(metadata, chapters, episodes)).toEqual({ chapterId: 'chapter', episodeId: 'episode' });
  });
  it.each([
    ['metadata未取得', undefined, chapters, episodes],
    ['シリーズ', { ...metadata, mode: 'series' as const }, chapters, episodes],
    ['章削除済み', { ...metadata, entry_chapter_id: null }, chapters, episodes],
    ['話削除済み', { ...metadata, entry_episode_id: null }, chapters, episodes],
    ['章追加済み', metadata, [...chapters, { id: 'second', work_id: 'work' }], episodes],
    ['話追加済み', metadata, chapters, [...episodes, { id: 'second', chapter_id: 'chapter' }]],
    ['章が別作品', metadata, [{ id: 'chapter', work_id: 'other' }], episodes],
    ['話が別章', metadata, chapters, [{ id: 'episode', chapter_id: 'other' }]],
    ['別の話', metadata, chapters, [{ id: 'other', chapter_id: 'chapter' }]],
    ['空の階層', metadata, [], []],
  ] as const)('%sの場合に既存の階層表示へ戻す', (_case, record, workChapters, chapterEpisodes) => {
    expect(resolveOneShotEntry(record, workChapters, chapterEpisodes)).toBeNull();
  });
});
