import { afterEach, describe, expect, it, vi } from 'vitest';
import { LyraMobileApiClient } from '@/lib/api';

const workId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';
const episodeId = '33333333-3333-4333-8333-333333333333';
const requestId = '44444444-4444-4444-8444-444444444444';
const timestamp = '2026-11-28T00:00:00.000Z';
const responseBody = {
  mode: 'one_shot',
  work: { id: workId, organization_id: null, title: '読み切り', genre: null, world_setting: null, theme: null, main_entity_ids: [], starting_point: null, ending_point: null, overall_flow: null, version: 1, status: 'draft', created_at: timestamp, updated_at: timestamp },
  chapter: { id: chapterId, work_id: workId, order: 1, title: '第1章', purpose: null, starting_state: null, ending_state: null, emotion_curve: null, entities_involved: [], key_beats: [], version: 1, status: 'draft', created_at: timestamp, updated_at: timestamp },
  episode: { id: episodeId, chapter_id: chapterId, order: 1, title: '読み切り', purpose: null, story_input_mode: 'structured', story_full_draft: null, introduction: null, middle: null, climax: null, ending_hook: null, estimated_pages: 4, entities_involved: [], starting_entity_states: [], page_skeleton_generated: false, version: 1, status: 'draft', created_at: timestamp, updated_at: timestamp },
};
const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

describe('読み切り作成API', () => {
  it('タイトルと同じ再試行キーを送信し、一括作成結果を検証する', async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(reply(responseBody, 201)));
    vi.stubGlobal('fetch', fetcher);
    const client = new LyraMobileApiClient(() => 'token');
    const payload = { title: ' 読み切り ', mode: 'one_shot' as const, request_id: requestId };
    await expect(client.bootstrapWork(payload, 'organization-1')).resolves.toMatchObject({ mode: 'one_shot', episode: { id: episodeId } });
    await client.bootstrapWork(payload, 'organization-1');
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const call of fetcher.mock.calls) {
      expect(call[0]).toContain('/api/work-bootstraps?organization_id=organization-1');
      expect(call[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ ...payload, title: '読み切り' }) });
    }
  });
  it.each([
    ['別の章の話', { ...responseBody, episode: { ...responseBody.episode, chapter_id: workId } }],
    ['別作品の章', { ...responseBody, chapter: { ...responseBody.chapter, work_id: episodeId } }],
    ['異なる作成種別', { ...responseBody, mode: 'series' }],
  ])('%sという応答の場合に編集対象へ採用しない', async (_case, body) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(body, 201)));
    const client = new LyraMobileApiClient(() => 'token');
    await expect(client.bootstrapWork({ title: '読み切り', mode: 'one_shot', request_id: requestId })).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
  });
  it('タイトルの上限とUUIDが不正な場合に送信しない', async () => {
    const fetcher = vi.fn();vi.stubGlobal('fetch', fetcher);
    const client = new LyraMobileApiClient(() => 'token');
    await expect(client.bootstrapWork({ title: 'a'.repeat(201), mode: 'one_shot', request_id: requestId })).rejects.toThrow();
    await expect(client.bootstrapWork({ title: '読み切り', mode: 'one_shot', request_id: 'invalid' })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('metadataが空の対象では通信せず、101作品を100件ずつ同じ組織で取得する', async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(reply({ metadata: [] })));vi.stubGlobal('fetch', fetcher);
    const client = new LyraMobileApiClient(() => 'token');
    await expect(client.getWorkCreationMetadata([], 'organization-1')).resolves.toEqual({ metadata: [] });
    expect(fetcher).not.toHaveBeenCalled();
    const ids = Array.from({ length: 101 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    await client.getWorkCreationMetadata(ids, 'organization-1');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new URL(fetcher.mock.calls[0][0], 'https://app.lyra-editor.com').searchParams.get('work_ids')?.split(',')).toHaveLength(100);
    expect(new URL(fetcher.mock.calls[1][0], 'https://app.lyra-editor.com').searchParams.get('work_ids')?.split(',')).toHaveLength(1);
    for (const call of fetcher.mock.calls) expect(new URL(call[0], 'https://app.lyra-editor.com').searchParams.get('organization_id')).toBe('organization-1');
  });
  it('要求外の作品のmetadataを応答した場合に採用しない', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply({ metadata: [{ work_id: chapterId, mode: 'one_shot', entry_chapter_id: chapterId, entry_episode_id: episodeId }] })));
    await expect(new LyraMobileApiClient(() => 'token').getWorkCreationMetadata([workId])).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
  });
});
