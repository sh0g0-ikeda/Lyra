import { z } from 'zod';
import { chapterSchema, episodeSchema, workSchema } from '@/domain/apiSchemas';
import type { ChapterRecord, EpisodeRecord } from '@/domain/types';

export const workCreationModeSchema = z.enum(['series', 'one_shot']);
export type WorkCreationMode = z.infer<typeof workCreationModeSchema>;

export const bootstrapWorkBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
  mode: workCreationModeSchema,
  request_id: z.uuid(),
}).strict();
export type WorkBootstrapPayload = z.infer<typeof bootstrapWorkBodySchema>;

// The bootstrap selects a graph atomically. The episode response is deliberately
// not a v2 editor snapshot: callers must hydrate the normal episode query before
// editing so separately stored production notes cannot be lost.
export const workBootstrapResultSchema = z.object({
  work: workSchema,
  chapter: chapterSchema,
  episode: episodeSchema,
  mode: workCreationModeSchema,
}).strict().refine(result => result.chapter.work_id === result.work.id
  && result.episode.chapter_id === result.chapter.id, 'Bootstrap graph does not match');
export type WorkBootstrapResult = z.infer<typeof workBootstrapResultSchema>;

export const workCreationMetadataSchema = z.object({
  work_id: z.uuid(),
  mode: workCreationModeSchema,
  entry_chapter_id: z.uuid().nullable(),
  entry_episode_id: z.uuid().nullable(),
}).strict();
export const workCreationMetadataResponseSchema = z.object({
  metadata: z.array(workCreationMetadataSchema).max(100),
}).strict();
export type WorkCreationMetadata = z.infer<typeof workCreationMetadataSchema>;

/** Legacy clients may change the hierarchy; flatten only the exact saved sole graph. */
export function resolveOneShotEntry(
  metadata: WorkCreationMetadata | undefined,
  chapters: readonly Pick<ChapterRecord, 'id' | 'work_id'>[],
  episodes: readonly Pick<EpisodeRecord, 'id' | 'chapter_id'>[],
): { chapterId: string; episodeId: string } | null {
  if (metadata?.mode !== 'one_shot' || metadata.entry_chapter_id === null
    || metadata.entry_episode_id === null || chapters.length !== 1 || episodes.length !== 1) return null;
  const chapter = chapters[0];
  const episode = episodes[0];
  if (chapter.id !== metadata.entry_chapter_id || chapter.work_id !== metadata.work_id
    || episode.id !== metadata.entry_episode_id || episode.chapter_id !== chapter.id) return null;
  return { chapterId: chapter.id, episodeId: episode.id };
}
