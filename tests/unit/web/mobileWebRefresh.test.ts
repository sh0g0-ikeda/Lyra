import { describe, expect, it, vi } from 'vitest';

import {
  admitQuotedGeneration,
  confirmNewGeneratedCharacterPreview,
  hasSufficientCreditsForMaximumQuote,
  saveSubmittedStoryBeforeEstimate,
} from '../../../apps/web/src/domain/mobileWebRefresh.js';

describe('Web 編集画面の 2026-12-07 更新', () => {
  it('見積後に最新残高と確認を通過した場合だけ同じrequest keyでacceptする', async () => {
    const events: string[] = [];
    const result = await admitQuotedGeneration({
      createQuote: async () => { events.push('quote'); return { amount: 4 }; },
      getBalance: async () => { events.push('balance'); return 7; },
      requiredCredits: (quote) => quote.amount,
      isCurrent: () => true,
      review: async () => { events.push('review'); return true; },
      makeRequestKey: () => 'stable-key',
      accept: async (_quote, requestKey) => { events.push(`accept:${requestKey}`); return 'job'; },
    });
    expect(events).toEqual(['quote', 'balance', 'review', 'accept:stable-key']);
    expect(result).toEqual({ status: 'accepted', value: 'job' });
  });

  it.each([
    { balance: 3, confirm: true, status: 'insufficient' as const },
    { balance: 7, confirm: false, status: 'cancelled' as const },
  ])('残高不足またはCancelではacceptせず課金を開始しない', async ({ balance, confirm, status }) => {
    const accept = vi.fn(async () => 'job');
    const result = await admitQuotedGeneration({
      createQuote: async () => ({ amount: 4 }), getBalance: async () => balance,
      requiredCredits: (quote) => quote.amount, isCurrent: () => true,
      review: async () => confirm, makeRequestKey: () => 'stable-key', accept,
    });
    expect(result.status).toBe(status);
    expect(accept).not.toHaveBeenCalled();
  });

  it('残高確認中にworkspaceが変わった場合は確認もacceptもしない', async () => {
    let current = true;
    const review = vi.fn(async () => true);
    const accept = vi.fn(async () => 'job');
    const result = await admitQuotedGeneration({
      createQuote: async () => ({ amount: 4 }),
      getBalance: async () => { current = false; return 7; },
      requiredCredits: (quote) => quote.amount, isCurrent: () => current,
      review, makeRequestKey: () => 'stable-key', accept,
    });
    expect(result).toEqual({ status: 'stale' });
    expect(review).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it('ページ数推定の前に送信時点の本文を保存し、同じ本文だけを推定へ渡す', async () => {
    const events: string[] = [];
    const submitted = { title: '第1話', story_full_draft: '送信時点の本文' };
    const save = vi.fn(async (draft: typeof submitted) => {
      events.push(`save:${draft.story_full_draft}`);
      return { version: 8 };
    });
    const estimate = vi.fn(async (draft: typeof submitted) => {
      events.push(`estimate:${draft.story_full_draft}`);
      return { estimated_pages: 12 };
    });

    const result = await saveSubmittedStoryBeforeEstimate(submitted, save, estimate);

    expect(events).toEqual(['save:送信時点の本文', 'estimate:送信時点の本文']);
    expect(save).toHaveBeenCalledWith(submitted);
    expect(estimate).toHaveBeenCalledWith(submitted);
    expect(result).toEqual({ saved: { version: 8 }, estimate: { estimated_pages: 12 } });
  });

  it('保存に失敗した場合は推定を開始しない', async () => {
    const estimate = vi.fn();
    await expect(saveSubmittedStoryBeforeEstimate(
      { story_full_draft: '本文' },
      async () => { throw new Error('save failed'); },
      estimate,
    )).rejects.toThrow('save failed');
    expect(estimate).not.toHaveBeenCalled();
  });

  it('生成完了した新規候補だけをまとめて自動確定する', async () => {
    const confirm = vi.fn(async () => undefined);
    const candidates = [
      { candidate_token: 'new-a' },
      { candidate_token: 'new-b' },
    ];

    await confirmNewGeneratedCharacterPreview(candidates, confirm);

    expect(confirm).toHaveBeenCalledWith({
      selected_candidate_tokens: ['new-a', 'new-b'],
      primary_candidate_token: 'new-a',
    });
  });

  it('生成候補が空なら確定 API を呼ばない', async () => {
    const confirm = vi.fn(async () => undefined);
    await confirmNewGeneratedCharacterPreview([], confirm);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('一括生成は最新残高が最大見積額以上の場合だけ確認へ進める', () => {
    expect(hasSufficientCreditsForMaximumQuote(5, 5)).toBe(true);
    expect(hasSufficientCreditsForMaximumQuote(4, 5)).toBe(false);
  });
});
