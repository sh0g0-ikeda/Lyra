import { AppError } from '../../domain/errors/index.js';

export interface NamedScreenplaySpeaker { name: string; name_quote: string }
export interface RequiredCastResolution {
  resolvedNames: string[];
  missing: NamedScreenplaySpeaker[];
}

interface CastCandidate {
  name: string;
  entityType: 'character' | 'nonhuman' | null;
}

const MAX_NAMED_CAST = 30;
const unnamedRole = /^(?:通行人|群衆|誰か|兵士|店員|少年|少女|先生|生徒|男の子|女の子|男性|女性|主人公|ナレーター|ナレーション|心の声|モノローグ|セリフ|台詞|声|全員|一同|作者|読者|(?:a |the )?(?:passerby|stranger|narrator|narration|guard|shopkeeper|boy|girl|crowd|student))(?:[\s\dＡ-ＺA-Z]*)$/iu;
export const isUnnamedCharacterRole = (name: string): boolean => unnamedRole.test(name.normalize('NFKC').trim());
export const castNameKey = (name: string): string => name.normalize('NFKC').trim().toLowerCase().replace(/[_\s-]+/gu, ' ');

export class CharacterAutofillIncompleteError extends AppError {
  public constructor() {
    super('CHARACTER_AUTOFILL_INCOMPLETE', 'Character extraction is incomplete. Retry extraction before generating images.', 503);
  }
}

/** Only literal line-start screenplay labels establish mandatory named cast. */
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
  return [...result.values()];
}

export function missingRequiredCast(
  required: readonly NamedScreenplaySpeaker[],
  candidates: readonly CastCandidate[],
  source: readonly string[] = [],
): NamedScreenplaySpeaker[] {
  return resolveRequiredCast(source, required, candidates).missing;
}

/**
 * Resolve a screenplay label to a complete extracted candidate without
 * weakening the exact-name gate. A different formal name is accepted only
 * when that speaker explicitly self-identifies with it on the same line.
 */
export function resolveRequiredCast(
  source: readonly string[],
  required: readonly NamedScreenplaySpeaker[],
  candidates: readonly CastCandidate[],
): RequiredCastResolution {
  const complete = candidates.filter(candidate => candidate.entityType !== null);
  const resolvedNames: string[] = [];
  const missing: NamedScreenplaySpeaker[] = [];
  for (const speaker of required) {
    const exact = complete.find(candidate => castNameKey(candidate.name) === castNameKey(speaker.name));
    if (exact !== undefined) {
      resolvedNames.push(exact.name);
      continue;
    }
    const aliases = [...new Map(complete.filter(candidate =>
      explicitlySelfIdentifiesAs(source, speaker.name, candidate.name))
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

const unsafeSelfIdentification = /(?:もし|仮に|例えば|たとえば|かもしれ|ならば|だったら|ではない|じゃない|ではありません|とは申しません|と申していません)/u;

function explicitlySelfIdentifiesAs(
  source: readonly string[],
  speakerName: string,
  candidateName: string,
): boolean {
  const speaker = escapeRegex(speakerName.normalize('NFKC').trim());
  const candidate = escapeRegex(candidateName.normalize('NFKC').trim());
  const speech = new RegExp(`^[\\t 　]*${speaker}[\\t 　]*[「『](.*)$`, 'u');
  const directIntroduction = new RegExp(`^(?:(?:私|わたし|わたくし)は\\s*)?${candidate}\\s*(?:と申します|といいます|と申す)$`, 'u');
  const namedIntroduction = new RegExp(`^(?:(?:私|わたし|わたくし)の)?名前は\\s*${candidate}\\s*です$`, 'u');
  const firstPersonCopula = new RegExp(`^(?:私|わたし|わたくし)は\\s*${candidate}\\s*です$`, 'u');
  return source.some(part => part.normalize('NFKC').split(/\r\n|\r|\n/u).some(line => {
    const match = speech.exec(line);
    const body = match?.[1]?.split(/[」』]/u)[0]?.trim();
    if (!body) return false;
    return body.split(/[。！？!?]/u).map(statement => statement.trim()).some(statement =>
      !unsafeSelfIdentification.test(statement)
      && (directIntroduction.test(statement) || namedIntroduction.test(statement) || firstPersonCopula.test(statement)));
  }));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export const CHARACTER_AUTOFILL_IDENTITY_RULES = [
  'Reconcile every required_named_speaker. A literal screenplay speaker label establishes that the named cast member exists, even when the dialogue contains negation. Do not omit a speaker because appearance is sparse or the speaker later becomes invisible.',
  'Classify the established base appearance, never guess a species from a name, nickname, occupation, magical ability or a temporary transformation. Use character for an ordinary person. A deceased human appearing as a human boy/girl/person remains character for the human appearance editor; ghost/invisibility alone must not turn the person into an animal or monster.',
  'Preserve explicitly authored dragons, animals, robots, elves and other nonhuman identities as nonhuman, including humanoid nonhuman species. Preserve any explicitly described human-shaped silhouette and clothing. Never invent a species or anatomy for an unspecified person.',
  'A nonhuman classification needs literal source-backed species/body evidence in base_form or a literal name-bound identity statement. Null or contradictory types are incomplete: recheck the ORIGINAL manuscript and return a complete corrected entry, not a duplicate logical character with a conflicting type.',
] as const;
