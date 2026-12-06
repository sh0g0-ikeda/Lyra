// Unified Spec §§2, 6, 7, 10 — Web refresh design boundary:
// keep persistence/admission in the existing authenticated API, save the exact
// submitted story before estimation, and confirm only candidates returned by the
// newly completed character-image job. Hidden editor data is never rewritten.

export async function saveSubmittedStoryBeforeEstimate<TDraft, TSaved, TEstimate>(
  submittedDraft: TDraft,
  save: (draft: TDraft) => Promise<TSaved>,
  estimate: (draft: TDraft) => Promise<TEstimate>,
): Promise<{ saved: TSaved; estimate: TEstimate }> {
  const saved = await save(submittedDraft);
  const estimateResult = await estimate(submittedDraft);
  return { saved, estimate: estimateResult };
}

export async function confirmNewGeneratedCharacterPreview(
  candidates: readonly { candidate_token: string }[],
  confirm: (request: {
    selected_candidate_tokens: string[];
    primary_candidate_token: string;
  }) => Promise<unknown>,
): Promise<void> {
  const tokens = candidates.map((candidate) => candidate.candidate_token);
  const primary = tokens[0];
  if (primary === undefined) return;
  await confirm({
    selected_candidate_tokens: tokens,
    primary_candidate_token: primary,
  });
}

export function hasSufficientCreditsForMaximumQuote(balance: number, maximumCredits: number): boolean {
  return Number.isFinite(balance) && Number.isFinite(maximumCredits) && balance >= maximumCredits;
}

export async function admitQuotedGeneration<TQuote, TValue>(input: {
  createQuote: () => Promise<TQuote>;
  getBalance: () => Promise<number>;
  requiredCredits: (quote: TQuote) => number;
  isCurrent: () => boolean;
  review: (quote: TQuote, state: { balance: number; sufficient: boolean }) => Promise<boolean>;
  makeRequestKey: () => string;
  accept: (quote: TQuote, requestKey: string) => Promise<TValue>;
}): Promise<
  | { status: 'accepted'; value: TValue }
  | { status: 'cancelled' | 'insufficient' | 'stale' }
> {
  const quote = await input.createQuote();
  if (!input.isCurrent()) return { status: 'stale' };
  const balance = await input.getBalance();
  if (!input.isCurrent()) return { status: 'stale' };
  const sufficient = hasSufficientCreditsForMaximumQuote(balance, input.requiredCredits(quote));
  const confirmed = await input.review(quote, { balance, sufficient });
  if (!input.isCurrent()) return { status: 'stale' };
  if (!sufficient) return { status: 'insufficient' };
  if (!confirmed) return { status: 'cancelled' };
  const value = await input.accept(quote, input.makeRequestKey());
  return input.isCurrent() ? { status: 'accepted', value } : { status: 'stale' };
}
