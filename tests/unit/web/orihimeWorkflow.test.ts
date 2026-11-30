import { describe, expect, it } from 'vitest';

import { OrihimeWorkflow } from '../../../apps/web/src/orihime/workflow.js';

const emptyBatch = (kind: 'character_references' | 'pages') => ({
  batch_id: `${kind}-batch`, work_id: 'work-1', kind, episode_id: kind === 'pages' ? 'episode-1' : null,
  status: 'completed', selection: 'missing_only', render_style: 'color', image_model: 'gpt-image-2.5-sunburst',
  pricing_version: 'v1', maximum_credits: 0, auto_confirm: true, expires_at: new Date().toISOString(),
  accepted_at: new Date().toISOString(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  progress: { total: 0, completed: 0, skipped: 0, failed: 0, active: 0, pending: 0 }, items: [], blockers: [], active_job_ids: [],
});

describe('OrihimeWorkflow', () => {
  it('単発の話を連番で作成し同じ作成要求から重複作成しない', async () => {
    const storage = new Map<string, string>();
    const calls: Array<{ title: string; mode: string; request_id: string }> = [];
    const api = {
      bootstrapWork: async (body: { title: string; mode: string; request_id: string }) => {
        calls.push(body);
        return { work: { id: 'work-1' }, chapter: { id: 'chapter-1' }, episode: { id: 'episode-1' }, mode: 'one_shot' };
      },
    };
    const workflow = new OrihimeWorkflow(api as never, { storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => void storage.set(key, value), removeItem: (key) => void storage.delete(key) } });

    const first = await workflow.create();
    const retry = await workflow.create();

    expect(first).toEqual({ workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: '織姫 001' });
    expect(retry).toEqual(first);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.mode).toBe('one_shot');
  });

  it('最新の話情報で脚本全文と4ページ固定を保存する', async () => {
    const updates: Record<string, unknown>[] = [];
    const api = {
      getEpisodes: async () => ({ episodes: [{ id: 'episode-1', version: 7, title: '織姫 001' }] }),
      updateEpisode: async (_id: string, body: Record<string, unknown>) => { updates.push(body); return {}; },
    };
    const workflow = new OrihimeWorkflow(api as never);
    await workflow.saveStory({ workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: '織姫 001' }, '本文');
    expect(updates).toEqual([{ expected_updated_at: undefined, title: '織姫 001', story_input_mode: 'full', story_full_draft: '本文', estimated_pages: 4 }]);
  });

  it('完了した処理を維持し一時停止した生成だけ元の受付キーで再開する', async () => {
    const resumed: string[] = [];
    const api = {
      listGenerationBatches: async () => [
        emptyBatch('character_references'),
        { ...emptyBatch('character_references'), batch_id: 'paused', status: 'paused' },
      ],
      resumeGenerationBatch: async (id: string) => { resumed.push(id); return emptyBatch('character_references'); },
      getGenerationBatch: async () => emptyBatch('character_references'),
    };
    const storage = new Map([['orihime.batch.paused.request-key', '00000000-0000-4000-8000-000000000001']]);
    const workflow = new OrihimeWorkflow(api as never, { storage: { getItem: (key) => storage.get(key) ?? null, setItem: () => undefined, removeItem: () => undefined } });
    await workflow.characters({ workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: '織姫 001' });
    expect(resumed).toEqual(['paused']);
  });

  it('受付直後に残高不足で停止した場合は自動再開せず理由を表示する', async () => {
    const resumed: string[] = [];
    const quoted = { ...emptyBatch('character_references'), status: 'quoted', accepted_at: null, expires_at: '2099-01-01T00:00:00.000Z' };
    const paused = { ...emptyBatch('character_references'), status: 'paused', blockers: [{ code: 'INSUFFICIENT_CREDITS', item_id: null, target_id: null, message: 'Credit balance is insufficient', retryable: true }] };
    const api = {
      listGenerationBatches: async () => [quoted],
      acceptGenerationBatch: async () => paused,
      resumeGenerationBatch: async (id: string) => { resumed.push(id); return emptyBatch('character_references'); },
    };
    const workflow = new OrihimeWorkflow(api as never, { storage: mapStorage(new Map()) });

    await expect(workflow.characters({ workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: 'test' })).rejects.toThrow('展示用アカウントのクレジットが不足');
    expect(resumed).toEqual([]);
  });

  it('停止中の一括生成を明示的に再試行した場合は一度だけ再開する', async () => {
    const resumed: string[] = [];
    const paused = { ...emptyBatch('character_references'), batch_id: 'paused', status: 'paused', blockers: [{ code: 'CAPACITY_WAIT', item_id: null, target_id: null, message: 'Generation capacity is temporarily unavailable', retryable: true }] };
    const api = {
      listGenerationBatches: async () => [paused],
      resumeGenerationBatch: async (id: string) => { resumed.push(id); return { ...paused, status: 'running', blockers: [] }; },
      getGenerationBatch: async () => paused,
    };
    const storage = new Map([['orihime.batch.paused.request-key', '00000000-0000-4000-8000-000000000001']]);
    const workflow = new OrihimeWorkflow(api as never, { storage: mapStorage(storage) });

    await expect(workflow.characters({ workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: 'test' })).rejects.toThrow('混み合っています');
    expect(resumed).toEqual(['paused']);
    expect(storage.get('orihime.batch.paused.request-key')).toBe('00000000-0000-4000-8000-000000000001');
  });

  it('入力内容の変更を検出した場合は確認方法を日本語で表示する', async () => {
    const review = { ...emptyBatch('character_references'), status: 'needs_review', blockers: [{ code: 'INPUT_CHANGED', item_id: null, target_id: null, message: 'Generation target changed after batch approval', retryable: false }] };
    const running = { ...emptyBatch('character_references'), status: 'running' };
    const api = { listGenerationBatches: async () => [running], getGenerationBatch: async () => review };
    const workflow = new OrihimeWorkflow(api as never);

    await expect(workflow.characters({ workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: 'test' })).rejects.toThrow('入力内容が更新');
  });

  it('画像生成が完了していても最新の脚本からキャラを抽出し不足分だけ生成する', async () => {
    const calls: unknown[] = [];
    const api = {
      listGenerationBatches: async () => [emptyBatch('character_references')],
      getEpisodes: async () => ({ episodes: [{ id: 'episode-1', version: 9 }] }),
      autofillEpisodeCharacters: async (id: string, body: { version: number }) => { calls.push(['extract', id, body]); return {}; },
      createGenerationBatchQuote: async (body: unknown) => { calls.push(['quote', body]); return emptyBatch('character_references'); },
    };
    const workflow = new OrihimeWorkflow(api as never);

    await workflow.characters({ workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: 'test' });

    expect(calls).toEqual([
      ['extract', 'episode-1', { version: 9 }],
      ['quote', { work_id: 'work-1', kind: 'character_references', selection: 'missing_only', render_style: 'color' }],
    ]);
  });

  it('生成したキャラと状態の候補を現行APIの形式で確定する', async () => {
    const confirmations: Record<string, unknown>[] = [];
    const stateConfirmations: Record<string, unknown>[] = [];
    const api = {
      updateEntity: async () => ({}),
      generatePreferredEntityReference: async () => ({ job_id: 'base-job' }),
      getJob: async (jobId: string) => ({
        status: 'completed', result: { candidates: [{ candidate_token: `${jobId}-candidate` }] },
      }),
      confirmEntityReference: async (_id: string, body: Record<string, unknown>) => { confirmations.push(body); return {}; },
      getEntityStates: async () => ({ entity_states: [{ id: 'state-1', updated_at: '2026-01-01T00:00:00.000Z' }] }),
      generateEntityStateReference: async () => ({ job_id: 'state-job', state_revision: '2026-01-02T00:00:00.000Z' }),
      confirmEntityStateReference: async (_entityId: string, _stateId: string, body: Record<string, unknown>) => { stateConfirmations.push(body); return {}; },
    };
    const workflow = new OrihimeWorkflow(api as never);

    await workflow.regenerateCharacter('entity-1', { name: 'new name' });

    expect(confirmations).toEqual([{ selected_candidate_tokens: ['base-job-candidate'], primary_candidate_token: 'base-job-candidate' }]);
    expect(stateConfirmations).toEqual([{ candidate_token: 'state-job-candidate', expected_state_revision: '2026-01-02T00:00:00.000Z' }]);
  });

  it('4ページの構成が存在しても失敗した自動入力から再試行する', async () => {
    let skeletons = 0;
    let autofills = 0;
    const pages = Array.from({ length: 4 }, (_, index) => ({ id: `page-${index}`, generated_image: { url: 'ready' } }));
    const api = {
      getPages: async () => ({ pages: skeletons === 0 ? [] : pages }),
      generatePageSkeleton: async () => { skeletons += 1; return {}; },
      autofillEpisodePagesFromStory: async () => {
        autofills += 1;
        if (autofills === 1) throw new Error('temporary failure');
        return { job_id: 'autofill-job' };
      },
      getJob: async () => ({ status: 'completed', result: {} }),
      listGenerationBatches: async () => [],
    };
    const storage = new Map<string, string>();
    const workflow = new OrihimeWorkflow(api as never, { storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => void storage.set(key, value), removeItem: (key) => void storage.delete(key) } });
    const session = { workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: '�D�P 001' };

    await expect(workflow.pages(session)).rejects.toThrow('temporary failure');
    await workflow.pages(session);

    expect(skeletons).toBe(1);
    expect(autofills).toBe(2);
  });

  it('終了した後に届く作成応答から前の作品を復元しない', async () => {
    let resolveCreate: ((value: unknown) => void) | undefined;
    const storage = new Map<string, string>();
    const api = {
      bootstrapWork: () => new Promise((resolve) => { resolveCreate = resolve; }),
    };
    const workflow = new OrihimeWorkflow(api as never, { storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => void storage.set(key, value), removeItem: (key) => void storage.delete(key) } });

    const creating = workflow.create();
    workflow.end();
    resolveCreate?.({ work: { id: 'work-1' }, chapter: { id: 'chapter-1' }, episode: { id: 'episode-1' } });

    await expect(creating).rejects.toThrow('aborted');
    expect(storage.get('orihime.active-session')).toBeUndefined();
  });

  it('失敗した自動入力の記録を戻し次の試行で新しいジョブを投入する', async () => {
    const storage = new Map([['orihime.pages.episode-1.stage', 'autofill-job:failed-job']]);
    let autofills = 0;
    const pages = Array.from({ length: 4 }, (_, index) => ({ id: `page-${index}`, generated_image: { url: 'ready' } }));
    const api = {
      getPages: async () => ({ pages }),
      getJob: async (id: string) => id === 'failed-job' ? { status: 'failed', error_message: 'provider failed' } : { status: 'completed', result: {} },
      autofillEpisodePagesFromStory: async () => ({ job_id: `new-job-${++autofills}` }),
      listGenerationBatches: async () => [],
    };
    const workflow = new OrihimeWorkflow(api as never, { storage: mapStorage(storage) });
    const session = { workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: 'test' };

    await expect(workflow.pages(session)).rejects.toThrow('provider failed');
    await workflow.pages(session);

    expect(autofills).toBe(1);
    expect(storage.get('orihime.pages.episode-1.stage')).toBe('autofilled');
  });

  it('記録済みのページ構成ジョブを待ち重複投入しない', async () => {
    const storage = new Map([['orihime.pages.episode-1.stage', 'skeleton-job:skeleton-job']]);
    const pages = Array.from({ length: 4 }, (_, index) => ({ id: `page-${index}`, generated_image: { url: 'ready' } }));
    let skeletons = 0;
    const api = {
      getPages: async () => ({ pages }), getJob: async () => ({ status: 'completed', result: {} }),
      generatePageSkeleton: async () => { skeletons += 1; return {}; },
      autofillEpisodePagesFromStory: async () => ({ job_id: 'autofill-job' }), listGenerationBatches: async () => [],
    };
    const workflow = new OrihimeWorkflow(api as never, { storage: mapStorage(storage) });
    await workflow.pages({ workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: 'test' });
    expect(skeletons).toBe(0);
  });

  it('未受付の一括生成を保存した受付キーで開始する', async () => {
    const accepted: string[] = [];
    const quoted = { ...emptyBatch('character_references'), status: 'quoted', accepted_at: null, expires_at: '2099-01-01T00:00:00.000Z' };
    const api = {
      listGenerationBatches: async () => [quoted],
      acceptGenerationBatch: async (_id: string, body: { request_key: string }) => { accepted.push(body.request_key); return emptyBatch('character_references'); },
    };
    const workflow = new OrihimeWorkflow(api as never, { storage: mapStorage(new Map([['orihime.batch.character_references-batch.request-key', 'saved-key']])) });
    await workflow.characters({ workId: 'work-1', chapterId: 'chapter-1', episodeId: 'episode-1', title: 'test' });
    expect(accepted).toEqual(['saved-key']);
  });
});

function mapStorage(values: Map<string, string>): Storage {
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value), removeItem: (key) => void values.delete(key) } as Storage;
}
