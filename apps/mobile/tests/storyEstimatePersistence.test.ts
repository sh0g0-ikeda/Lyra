import { describe, expect, it, vi } from 'vitest';
import { persistStoryPageEstimate } from '@/domain/storyEstimatePersistence';

describe('話の長さの推定と保存', () => {
  it('推定を押した場合に本文を先に保存して最新バージョンでページ数を保存する', async () => {
    const events: string[] = [];
    const save = vi.fn(async (episode: { version: number }, pages: number) => {
      events.push(`save:${episode.version}:${pages}`);
      return { version: episode.version + 1 };
    });
    const result = await persistStoryPageEstimate({ episode: { version: 1 }, initialPages: 4, maxPages: 20,
      save, estimate: async () => { events.push('estimate'); return 7; }, isCurrent: () => true });
    expect(events).toEqual(['save:1:4', 'estimate', 'save:2:7']);
    expect(result).toEqual({ episode: { version: 3 }, pages: 7 });
  });
  it('推定中に入力か選択が変わった場合に推定結果を保存しない', async () => {
    let current = true;
    const save = vi.fn(async () => ({ version: 2 }));
    const result = await persistStoryPageEstimate({ episode: { version: 1 }, initialPages: 4, maxPages: 20,
      save, estimate: async () => { current = false; return 7; }, isCurrent: () => current });
    expect(save).toHaveBeenCalledTimes(1);
    expect(result).toBeNull();
  });
  it('最初の保存が失敗した場合に推定を送らない', async () => {
    const estimate = vi.fn(async () => 7);
    await expect(persistStoryPageEstimate({ episode: {}, initialPages: 4, maxPages: 20,
      save: async () => { throw new Error('save failed'); }, estimate, isCurrent: () => true })).rejects.toThrow('save failed');
    expect(estimate).not.toHaveBeenCalled();
  });
});
