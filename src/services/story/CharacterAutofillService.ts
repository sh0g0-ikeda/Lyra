import type { CharacterAutofillResult } from '../../../packages/api-contract/src/characterAutofill.js';
import { NotFoundError, ResourceStaleError } from '../../domain/errors/index.js';
import type { Episode } from '../../domain/types/story.js';
import type { CharacterAutofillRepository } from '../../repositories/CharacterAutofillRepository.js';
import type { StoryRepository } from '../../repositories/StoryRepository.js';
import type { CharacterAutofillCandidate } from './CharacterAutofillFields.js';
import { extractCharacterAutofillWithCoverage, type CharacterAppearanceCoverageResult } from './CharacterAppearanceCoverage.js';
import type { StoryAiClientPort } from './StoryAiClientPort.js';
import {
  CharacterAutofillIncompleteError,
  castNameKey,
  namedScreenplaySpeakers,
  resolveRequiredCast,
  validateIdentityBindings,
  verifiedNonvisualCast,
} from './CharacterCastCoverage.js';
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
) => Promise<CharacterAppearanceCoverageResult>;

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
    const { candidates, unresolved, identityBindings = [], nonvisualCast = [] } = await this.extractor(this.storyAiClient, episode);

    const current = await this.readCurrentEpisode(userId, episodeId, organizationId);
    if (current.version !== version) throw new ResourceStaleError();
    const currentSource = episodeCharacterSource(current, current.productionNotesEnabled === true);
    const validatedBindings = validateIdentityBindings(currentSource, candidates, identityBindings.map(binding => ({
      surface_name: binding.surfaceName,
      canonical_name: binding.canonicalName,
      quote: binding.quote,
      relation: 'same_character' as const,
    })));
    const candidatesWithVerifiedAliases = candidates.map(({ verifiedAliases: _unvalidatedAliases, ...candidate }): CharacterAutofillCandidate => {
      const verifiedAliases = validatedBindings
        .filter(binding => castNameKey(binding.canonicalName) === castNameKey(candidate.name))
        .map(binding => binding.surfaceName);
      return verifiedAliases.length === 0 ? candidate : { ...candidate, verifiedAliases };
    });
    const excluded = new Set(verifiedNonvisualCast(currentSource, nonvisualCast).map(item => castNameKey(item.name)));
    const required = namedScreenplaySpeakers(currentSource).filter(speaker => !excluded.has(castNameKey(speaker.name)));
    const requiredCast = resolveRequiredCast(currentSource, required, candidatesWithVerifiedAliases, validatedBindings);
    if (requiredCast.missing.length > 0) throw new CharacterAutofillIncompleteError();

    return this.characterAutofillRepository.saveCandidates({
      userId,
      episodeId,
      version,
      organizationId,
      candidates: candidatesWithVerifiedAliases,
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
