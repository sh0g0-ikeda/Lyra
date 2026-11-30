import { AppError } from '../../domain/errors/index.js';

export interface NamedScreenplaySpeaker { name: string; name_quote: string }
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
  candidates: readonly { name: string; entityType: 'character' | 'nonhuman' | null }[],
): NamedScreenplaySpeaker[] {
  const complete = new Set(candidates.filter(candidate => candidate.entityType !== null).map(candidate => castNameKey(candidate.name)));
  return required.filter(speaker => !complete.has(castNameKey(speaker.name)));
}

export const CHARACTER_AUTOFILL_IDENTITY_RULES = [
  'Reconcile every required_named_speaker. A literal screenplay speaker label establishes that the named cast member exists, even when the dialogue contains negation. Do not omit a speaker because appearance is sparse or the speaker later becomes invisible.',
  'Classify the established base appearance, never guess a species from a name, nickname, occupation, magical ability or a temporary transformation. Use character for an ordinary person. A deceased human appearing as a human boy/girl/person remains character for the human appearance editor; ghost/invisibility alone must not turn the person into an animal or monster.',
  'Preserve explicitly authored dragons, animals, robots, elves and other nonhuman identities as nonhuman, including humanoid nonhuman species. Preserve any explicitly described human-shaped silhouette and clothing. Never invent a species or anatomy for an unspecified person.',
  'A nonhuman classification needs literal source-backed species/body evidence in base_form or a literal name-bound identity statement. Null or contradictory types are incomplete: recheck the ORIGINAL manuscript and return a complete corrected entry, not a duplicate logical character with a conflicting type.',
] as const;
