import type { CharacterAppearanceIssue, CharacterAutofillResult } from '../../../packages/api-contract/src/characterAutofill.js';
import { NotFoundError, ResourceStaleError } from '../../domain/errors/index.js';
import type { Episode } from '../../domain/types/story.js';
import type { CharacterAutofillRepository } from '../../repositories/CharacterAutofillRepository.js';
import type { StoryRepository } from '../../repositories/StoryRepository.js';
import type { CharacterAutofillCandidate } from './CharacterAutofillFields.js';
import { extractCharacterAutofillWithCoverage } from './CharacterAppearanceCoverage.js';
import type { StoryAiClientPort } from './StoryAiClientPort.js';
import { CharacterAutofillIncompleteError, namedScreenplaySpeakers, resolveRequiredCast } from './CharacterCastCoverage.js';
import { episodeCharacterSource } from './EpisodeCharacterSuggestions.js';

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
    const episode = await this.readCurrentEpisode(userId, episodeId, organizationId);
    if (episode.version !== version) throw new ResourceStaleError();
    const source = episodeCharacterSource(episode, episode.productionNotesEnabled === true);
    const required = namedScreenplaySpeakers(source);

    const { candidates, unresolved } = await this.extractor(this.storyAiClient, episode);

    const current = await this.readCurrentEpisode(userId, episodeId, organizationId);
    if (current.version !== version) throw new ResourceStaleError();
    const requiredCast = resolveRequiredCast(source, required, candidates);
    if (requiredCast.missing.length > 0) throw new CharacterAutofillIncompleteError();

    return this.characterAutofillRepository.saveCandidates({
      userId,
      episodeId,
      version,
      organizationId,
      candidates,
      ...(requiredCast.resolvedNames.length > 0 ? { requiredNames: requiredCast.resolvedNames } : {}),
      ...(includeAppearanceReview ? { review: { unresolved } } : {}),
    });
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
