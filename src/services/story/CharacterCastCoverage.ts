import { AppError } from '../../domain/errors/index.js';

export interface NamedScreenplaySpeaker { name: string; name_quote: string }
export interface RequiredCastResolution {
  resolvedNames: string[];
  missing: NamedScreenplaySpeaker[];
}

export type CharacterIdentityBindingRelation = 'same_character' | 'different_characters' | 'uncertain';
export interface CharacterIdentityBindingClaim {
  surface_name: string;
  canonical_name: string;
  quote: string;
  relation: CharacterIdentityBindingRelation;
}
export interface CharacterIdentityBinding {
  surfaceName: string;
  canonicalName: string;
  quote: string;
}

interface CastCandidate {
  name: string;
  entityType: 'character' | 'nonhuman' | null;
}

const MAX_NAMED_CAST = 30;
const MAX_ALIASES_PER_CHARACTER = 12;
const unnamedRole = /^(?:通行人|群衆|誰か|兵士|店員|少年|少女|先生|生徒|男の子|女の子|男性|女性|主人公|ナレーター|ナレーション|心の声|モノローグ|セリフ|台詞|声|全員|一同|作者|読者|(?:a |the )?(?:passerby|stranger|narrator|narration|guard|shopkeeper|boy|girl|crowd|student))(?:[\s\dＡ-ＺA-Z]*)$/iu;
export const isUnnamedCharacterRole = (name: string): boolean => unnamedRole.test(name.normalize('NFKC').trim());
export const castNameKey = (name: string): string => name.normalize('NFKC').trim().toLowerCase().replace(/[_\s-]+/gu, ' ');

export class CharacterAutofillIncompleteError extends AppError {
  public constructor() {
    super('CHARACTER_AUTOFILL_INCOMPLETE', 'Character extraction is incomplete. Retry extraction before generating images.', 503);
  }
}

export interface NonvisualCastClaim {
  name: string;
  quote: string;
  reason: 'voice_only' | 'mention_only';
}

// A channel can be the entire attribution. Match the complete label so roles
// such as a broadcaster or a radio operator still require a cast decision.
const audioChannel = /^(?:(?:(?:校内|館内|場内|構内|車内|機内|院内|店内|駅構内|会場|防災|緊急|公共|街頭|自動|録音|音声|ラジオ|テレビ|一斉)の?)?(?:放送|アナウンス)|(?:自動|合成|録音|機械|案内|電子)音声|録音|留守番電話|留守電|無線(?:機)?|トランシーバー|ラジオ|スピーカー|拡声器|インターホン|intercom|loudspeaker|radio|broadcast|announcement|pa system|recorded (?:voice|message))(?:の(?:声|音声))?$/iu;

function isChannelOnlyLabel(source: readonly string[], name: string): boolean {
  const key = castNameKey(name);
  if (!audioChannel.test(key)) return false;
  // Leave profiles, stage directions and later appearances to the full audit.
  // The automatic exemption applies only to occurrences in speaker position.
  return source.every(part => part.split(/\r\n?|\n/u).every(line => {
    if (!mentionsLiteralName(line, name)) return true;
    const speaker = parseSpeakerLabel(line);
    if (speaker === null) return false;
    // Ignore spoken text and distinct speaker labels (放送委員 vs 放送),
    // but retain any action following the closing quote.
    if (/[「『]$/u.test(speaker.name_quote)) {
      if (/[はがもをにへとの]$/u.test(speaker.name)) return false;
      const close = line.indexOf(speaker.name_quote.endsWith('「') ? '」' : '』');
      return close >= 0 && !mentionsLiteralName(line.slice(close + 1), name);
    }
    return castNameKey(speaker.name) === key && line.trimStart().startsWith(speaker.name_quote)
      && !mentionsLiteralName(line.trimStart().slice(speaker.name_quote.length), name);
  }));
}

/** A speaker label proves attribution, not that the episode needs a character image. */
export function verifiedNonvisualCast(
  source: readonly string[],
  claims: readonly NonvisualCastClaim[],
): NonvisualCastClaim[] {
  const labels = screenplaySpeakerLabels(source);
  const speakers = new Set(labels.map(speaker => castNameKey(speaker.name)));
  const channels = labels.filter(label => isChannelOnlyLabel(source, label.name))
    .map(({ name, name_quote }): NonvisualCastClaim => ({ name, quote: name_quote, reason: 'voice_only' }));
  const verified = claims.filter(({ name, quote, reason }) => {
    if (channels.some(channel => castNameKey(channel.name) === castNameKey(name))) return false;
    if (!source.some(part => part.includes(quote)) || !mentionsLiteralName(quote, name)
      || castNameKey(quote) === castNameKey(name)) return false;
    if (speakers.has(castNameKey(name))) {
      if (reason !== 'voice_only') return false;
      // A bare turn cannot waive the required-cast gate. Require the surrounding cue.
      if (quote.trim().startsWith(name) && /^\s*[「『:：]/u.test(quote.trim().slice(name.length))
        && !/[\r\n]/u.test(quote)) return false;
    }
    // An isolated remote turn must not erase an independently staged entrance.
    return !source.some(part => part.replaceAll(quote, '\n').split(/\r\n?|\n/u).some(line => {
      const stage = line.replace(/「[^「」]*」|『[^『』]*』/gu, '').normalize('NFKC');
      if (!stage.includes(name.normalize('NFKC'))) return false;
      return literalNameRanges(stage, name).some(({ end }) => /^(?:は|が|、)\s*\S/u.test(stage.slice(end)));
    }));
  });
  return [...channels, ...verified];
}

/** Conservative fallback for unambiguous screenplay syntax missed by the audit.
 * A verified introduction can name a visible character only inside dialogue. */
export function isDialogueOnlyReference(
  source: readonly string[],
  name: string,
  bindings: readonly CharacterIdentityBinding[],
  cast: readonly CastCandidate[],
): boolean {
  if (bindings.some(binding => castNameKey(binding.canonicalName) === castNameKey(name)
    || castNameKey(binding.surfaceName) === castNameKey(name))) return false;
  let found = false;
  for (const part of source) {
    for (const line of part.split(/\r\n?|\n/u)) {
      if (!line.includes(name)) continue;
      found = true;
      const speaker = parseSpeakerLabel(line);
      if (speaker === null || !/[「『]$/u.test(speaker.name_quote)) return false;
      if (speaker.name === name + 'の声' || (speaker.name === name && /の声$/u.test(name))) continue;
      if (!cast.some(person => castNameKey(person.name) === castNameKey(speaker.name))) return false;
      const close = line.indexOf(speaker.name_quote.endsWith('「') ? '」' : '』');
      if (close < 0 || speaker.name.includes(name) || line.slice(close + 1).includes(name)) return false;
    }
  }
  return found;
}

/** Literal line-start labels are checked again against episode-wide visibility before save. */
export function namedScreenplaySpeakers(source: readonly string[]): NamedScreenplaySpeaker[] {
  const result = new Map<string, NamedScreenplaySpeaker>();
  for (const text of source) {
    for (const line of text.split(/\r\n|\r|\n/u)) {
      const match = /^[\t 　]*([\p{L}\p{N}_・ー .'-]{1,100}?)[\t 　]*[「『]/u.exec(line);
      if (match === null) continue;
      const name = match?.[1]?.trim();
      // Conservatively leave prose particles to the semantic extractor rather
      // than treating e.g. アキは「引用」と語る as a mandatory name "アキは".
      if (!name || isUnnamedCharacterRole(name) || /^(?:もし|仮に|例えば|たとえば)/u.test(name) || /[はがもをにへとの]$/u.test(name)) continue;
      if (/^\d+[.)．]/u.test(name) || /(?:の声|のモノローグ|の心の声)$/u.test(name) || /^.{2,}と.{2,}$/u.test(name)) continue;
      const nameQuote = match[0].trim();
      const key = castNameKey(name);
      if (!result.has(key)) result.set(key, { name, name_quote: nameQuote });
      if (result.size > MAX_NAMED_CAST) throw new CharacterAutofillIncompleteError();
    }
  }
  return [...result.values()].filter(speaker => !isChannelOnlyLabel(source, speaker.name));
}

/** Collect bounded syntactic speaker labels, including generic roles, for semantic audit. */
export function screenplaySpeakerLabels(source: readonly string[]): NamedScreenplaySpeaker[] {
  const result = new Map<string, NamedScreenplaySpeaker>();
  for (const text of source) {
    for (const line of text.split(/\r\n|\r|\n/u)) {
      const parsed = parseSpeakerLabel(line);
      if (parsed === null) continue;
      const { name, name_quote: nameQuote } = parsed;
      if (/^(?:もし|仮に|例えば|たとえば)/u.test(name)
        || /(?:の声|のモノローグ|の心の声)$/u.test(name)
        || /^(?:ナレーター|ナレーション|心の声|モノローグ|全員|一同)$/u.test(name)
        || /^.{2,}と.{2,}$/u.test(name)) continue;
      const key = castNameKey(name);
      if (!result.has(key)) result.set(key, { name, name_quote: nameQuote });
      if (result.size > MAX_NAMED_CAST) throw new CharacterAutofillIncompleteError();
    }
  }
  return [...result.values()];
}

export function missingRequiredCast(
  required: readonly NamedScreenplaySpeaker[],
  candidates: readonly CastCandidate[],
  source: readonly string[] = [],
  bindings: readonly CharacterIdentityBinding[] = [],
): NamedScreenplaySpeaker[] {
  return resolveRequiredCast(source, required, candidates, bindings).missing;
}

/**
 * Resolve exact names first, then only source-grounded identity bindings that
 * survived the independent semantic coverage audit and local ambiguity gates.
 */
export function resolveRequiredCast(
  source: readonly string[],
  required: readonly NamedScreenplaySpeaker[],
  candidates: readonly CastCandidate[],
  bindings: readonly CharacterIdentityBinding[] = [],
): RequiredCastResolution {
  const complete = candidates.filter(candidate => candidate.entityType !== null);
  const verifiedBindings = validateIdentityBindings(source, complete, bindings.map(binding => ({
    surface_name: binding.surfaceName,
    canonical_name: binding.canonicalName,
    quote: binding.quote,
    relation: 'same_character',
  })));
  const resolvedNames: string[] = [];
  const missing: NamedScreenplaySpeaker[] = [];
  for (const speaker of required) {
    const exact = complete.find(candidate => castNameKey(candidate.name) === castNameKey(speaker.name));
    if (exact !== undefined) {
      resolvedNames.push(exact.name);
      continue;
    }
    const boundCanonicalNames = new Set(verifiedBindings
      .filter(binding => castNameKey(binding.surfaceName) === castNameKey(speaker.name))
      .map(binding => castNameKey(binding.canonicalName)));
    const aliases = [...new Map(complete.filter(candidate => boundCanonicalNames.has(castNameKey(candidate.name)))
      .map(candidate => [castNameKey(candidate.name), candidate])).values()];
    const alias = aliases.length === 1 ? aliases[0] : undefined;
    if (alias !== undefined) {
      resolvedNames.push(alias.name);
      continue;
    }
    missing.push(speaker);
  }
  return { resolvedNames, missing };
}

const unsafeIdentityContext = /(?:(?:^|[「『、。！？!?\s])もし(?!もし)|仮に|例えば|たとえば|かもしれ|ならば|だったら|ではない|じゃない|ではありません|とは限ら|\b(?:if|maybe|might|not|isn't|aren't)\b)/iu;

export function validateIdentityBindings(
  source: readonly string[],
  candidates: readonly CastCandidate[],
  claims: readonly CharacterIdentityBindingClaim[],
): CharacterIdentityBinding[] {
  const complete = candidates.filter(candidate => candidate.entityType !== null);
  const candidateByKey = new Map(complete.map(candidate => [castNameKey(candidate.name), candidate]));
  const candidateKeys = new Set(candidates.map(candidate => castNameKey(candidate.name)));
  const sourceValidClaims = claims.filter(claim => claim.surface_name.trim().length > 0 && claim.surface_name.length <= 100
    && claim.canonical_name.trim().length > 0 && claim.canonical_name.length <= 100
    && claim.quote.trim().length > 0 && claim.quote.length <= 500
    && (candidateByKey.has(castNameKey(claim.canonical_name))
      || (!candidateKeys.has(castNameKey(claim.canonical_name))
        && candidateByKey.has(castNameKey(claim.surface_name))))
    && castNameKey(claim.surface_name) !== castNameKey(claim.canonical_name)
    && source.some(part => part.includes(claim.quote))
    && mentionsLiteralName(claim.quote, claim.canonical_name)
    && hasIndependentSurfaceOccurrence(claim.quote, claim.surface_name, claim.canonical_name));
  const contradictedSurfaces = new Set(sourceValidClaims
    .filter(claim => claim.relation !== 'same_character')
    .map(claim => castNameKey(claim.surface_name)));
  const proposed = sourceValidClaims.filter(claim => claim.relation === 'same_character'
    && !contradictedSurfaces.has(castNameKey(claim.surface_name))
    && !unsafeIdentityContext.test(claim.quote)
    && !complete.some(candidate => {
      const key = castNameKey(candidate.name);
      return key !== castNameKey(claim.surface_name) && key !== castNameKey(claim.canonical_name)
        && mentionsLiteralName(claim.quote, candidate.name);
    }));
  const canonicalBySurface = new Map<string, Set<string>>();
  for (const claim of proposed) {
    const key = castNameKey(claim.surface_name);
    const values = canonicalBySurface.get(key) ?? new Set<string>();
    values.add(castNameKey(claim.canonical_name));
    canonicalBySurface.set(key, values);
  }
  const proposedSurfaces = new Set(proposed.map(claim => castNameKey(claim.surface_name)));
  const countsByCanonical = new Map<string, number>();
  const accepted: CharacterIdentityBinding[] = [];
  const seen = new Set<string>();
  for (const claim of proposed) {
    const surfaceKey = castNameKey(claim.surface_name);
    const canonicalKey = castNameKey(claim.canonical_name);
    if (canonicalBySurface.get(surfaceKey)?.size !== 1 || proposedSurfaces.has(canonicalKey)) continue;
    const bindingKey = `${surfaceKey}\u0000${canonicalKey}`;
    if (seen.has(bindingKey)) continue;
    const count = countsByCanonical.get(canonicalKey) ?? 0;
    if (count >= MAX_ALIASES_PER_CHARACTER) continue;
    seen.add(bindingKey);
    countsByCanonical.set(canonicalKey, count + 1);
    accepted.push({ surfaceName: claim.surface_name.trim(), canonicalName: claim.canonical_name.trim(), quote: claim.quote.trim() });
  }
  return accepted;
}

function parseSpeakerLabel(line: string): NamedScreenplaySpeaker | null {
  const bracket = /^[\t 　]*([\p{L}\p{N}_・ー .'-]{1,100}?)[\t 　]*[「『]/u.exec(line);
  if (bracket?.[1]) return { name: bracket[1].trim(), name_quote: bracket[0].trim() };
  const corner = /^[\t 　]*【([^】\r\n]{1,100})】/u.exec(line);
  if (corner?.[1]) return { name: corner[1].trim(), name_quote: corner[0].trim() };
  const colon = /^[\t 　]*([\p{L}\p{N}_・ー .'-]{1,100}?)[\t 　]*([:：])(?=[\t 　]*\S)/u.exec(line);
  if (colon?.[1] && colon[2]) return { name: colon[1].trim(), name_quote: `${colon[1].trim()}${colon[2]}` };
  return null;
}

function hasIndependentSurfaceOccurrence(quote: string, surfaceName: string, canonicalName: string): boolean {
  const canonicalRanges = literalNameRanges(quote, canonicalName);
  return literalNameRanges(quote, surfaceName).some(surfaceRange => !canonicalRanges.some(range =>
    surfaceRange.start >= range.start && surfaceRange.end <= range.end));
}

function mentionsLiteralName(text: string, name: string): boolean {
  return literalNameRanges(text, name).length > 0;
}

function literalNameRanges(text: string, name: string): Array<{ start: number; end: number }> {
  const normalizedText = text.normalize('NFKC').toLowerCase();
  const normalizedName = name.normalize('NFKC').trim().toLowerCase();
  if (normalizedName.length === 0) return [];
  const needsAsciiBoundary = /^[a-z\d .'-]+$/u.test(normalizedName);
  const ranges: Array<{ start: number; end: number }> = [];
  for (let at = normalizedText.indexOf(normalizedName); at >= 0;
    at = normalizedText.indexOf(normalizedName, at + Math.max(1, normalizedName.length))) {
    const before = at > 0 ? normalizedText[at - 1] ?? '' : '';
    const after = normalizedText[at + normalizedName.length] ?? '';
    if (needsAsciiBoundary && (/[a-z\d]/u.test(before) || /[a-z\d]/u.test(after))) continue;
    ranges.push({ start: at, end: at + normalizedName.length });
  }
  return ranges;
}

export const CHARACTER_AUTOFILL_IDENTITY_RULES = [
  'Extract only identities to be depicted somewhere in the whole episode. Check every required_named_speaker as a possible identity, not an automatic cast row. Exclude voice-only sources (including calls, broadcasts, recordings and unseen narrators), sound-source labels, and people only mentioned, addressed or remembered in words. A profile, age, relationship, or quoted turn alone cannot override evidence that they are never shown.',
  'Keep ordinary in-scene speakers even with sparse description, silent actors, and anyone actually shown at any point, including a depicted flashback, photograph, video or later entrance. A moment off panel or later invisibility does not remove a visible identity. Check aliases across the whole manuscript. Keep a canonical full name, nicknames and role labels for the same individual together.',
  'Read a dialogue block across physical line breaks until its closing quotation or a clear next-speaker boundary. An introduction on a continuation line belongs to the same speaker. Audit explicit identity relations in profiles and prose as well as dialogue, without relying on a list of introduction phrases or name similarity.',
  'Classify the established base appearance, never guess a species from a name, nickname, occupation, magical ability or a temporary transformation. Use character for an ordinary person. A deceased human appearing as a human boy/girl/person remains character for the human appearance editor; ghost/invisibility alone must not turn the person into an animal or monster.',
  'Preserve explicitly authored dragons, animals, robots, elves and other nonhuman identities as nonhuman, including humanoid nonhuman species. Preserve any explicitly described human-shaped silhouette and clothing. Never invent a species or anatomy for an unspecified person.',
  'A nonhuman classification needs literal source-backed species/body evidence in base_form or a literal name-bound identity statement. Null or contradictory types are incomplete: recheck the ORIGINAL manuscript and return a complete corrected entry, not a duplicate logical character with a conflicting type.',
] as const;
