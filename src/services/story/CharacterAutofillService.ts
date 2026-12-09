import type { DatabaseClient } from '../../lib/db.js';
import type { CharacterAppearanceIssue, CharacterAutofillResult } from '../../../packages/api-contract/src/characterAutofill.js';
import { NotFoundError, ResourceStaleError } from '../../domain/errors/index.js';
import type { Episode } from '../../domain/types/story.js';
import type { CharacterAutofillRepository } from '../../repositories/CharacterAutofillRepository.js';
import type { StoryRepository } from '../../repositories/StoryRepository.js';
import type { CharacterAutofillCandidate } from './CharacterAutofillFields.js';
import { extractCharacterAutofillWithCoverage } from './CharacterAppearanceCoverage.js';
import type { StoryAiClientPort } from './StoryAiClientPort.js';

export interface CharacterAutofillServicePort {
  autofillEpisodeCharacters(
    userId: string,
    episodeId: string,
    version: number,
    organizationId?: string | null,
    includeAppearanceReview?: boolean,
  ): Promise<CharacterAutofillResult>;
}

export type CharacterAutofillExtractor = (
  client: StoryAiClientPort,
  episode: Episode,
) => Promise<{ candidates: CharacterAutofillCandidate[]; unresolved: CharacterAppearanceIssue[] }>;

export interface PreparedCharacterAutofill {
  userId: string; episodeId: string; version: number; organizationId: string | null;
  includeAppearanceReview: boolean; candidates: CharacterAutofillCandidate[]; unresolved: CharacterAppearanceIssue[];
}

/**
 * Keeps provider work outside the database transaction, then checks the episode
 * revision again before handing the result to the repository's locked save.
 */
export class CharacterAutofillService implements CharacterAutofillServicePort {
  public constructor(
    private readonly storyRepository: StoryRepository,
    private readonly storyAiClient: StoryAiClientPort,
    private readonly characterAutofillRepository: CharacterAutofillRepository,
    private readonly extractor: CharacterAutofillExtractor = extractCharacterAutofillWithCoverage,
  ) {}

  public async autofillEpisodeCharacters(
    userId: string,
    episodeId: string,
    version: number,
    organizationId: string | null = null,
    includeAppearanceReview = false,
  ): Promise<CharacterAutofillResult> {
    const prepared = await this.prepareEpisodeCharacters(userId, episodeId, version, organizationId, includeAppearanceReview);
    return this.applyPreparedEpisodeCharacters(prepared);
  }

  public async prepareEpisodeCharacters(
    userId: string, episodeId: string, version: number, organizationId: string | null = null,
    includeAppearanceReview = false,
  ): Promise<PreparedCharacterAutofill> {
    const episode = await this.readCurrentEpisode(userId, episodeId, organizationId);
    if (episode.version !== version) throw new ResourceStaleError();

    const { candidates, unresolved } = await this.extractor(this.storyAiClient, episode);

    const current = await this.readCurrentEpisode(userId, episodeId, organizationId);
    if (current.version !== version) throw new ResourceStaleError();

    return JSON.parse(JSON.stringify({ userId, episodeId, version, organizationId, includeAppearanceReview, candidates, unresolved })) as PreparedCharacterAutofill;
  }

  public applyPreparedEpisodeCharacters(prepared: PreparedCharacterAutofill, client?: DatabaseClient): Promise<CharacterAutofillResult> {
    return this.characterAutofillRepository.saveCandidates({
      userId: prepared.userId, episodeId: prepared.episodeId, version: prepared.version,
      organizationId: prepared.organizationId, candidates: prepared.candidates,
      ...(prepared.includeAppearanceReview ? { review: { unresolved: prepared.unresolved } } : {}),
    }, client);
  }

  private async readCurrentEpisode(
    userId: string,
    episodeId: string,
    organizationId: string | null,
  ): Promise<Episode> {
    const episode = await this.storyRepository.findEpisodeByIdAndUserId(episodeId, userId, organizationId);
    if (episode === null) throw new NotFoundError('Episode not found');
    return episode;
  }
}
