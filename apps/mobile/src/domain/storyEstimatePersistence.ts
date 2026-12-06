/** Save the submitted prose first; use that returned version for the estimate write. */
export async function persistStoryPageEstimate<Episode>(input: {
  episode: Episode;
  initialPages: number;
  maxPages: number;
  save: (episode: Episode, pages: number) => Promise<Episode>;
  estimate: () => Promise<number>;
  isCurrent: () => boolean;
}): Promise<{ episode: Episode; pages: number } | null> {
  const saved = await input.save(input.episode, input.initialPages);
  if (!input.isCurrent()) return null;
  const pages = await input.estimate();
  if (!input.isCurrent()) return null;
  if (!Number.isInteger(pages) || pages < 1 || pages > input.maxPages) throw new Error('PAGE_ESTIMATE_OVER_LIMIT');
  const episode = await input.save(saved, pages);
  return input.isCurrent() ? { episode, pages } : null;
}
