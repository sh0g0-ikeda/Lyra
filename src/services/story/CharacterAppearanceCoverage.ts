import { z } from 'zod';
import { humanAppearanceChoices } from '../../../packages/api-contract/src/characterAppearanceCatalog.js';
import { ConfigurationError } from '../../domain/errors/index.js';
import { CHARACTER_STATE_EXTRACTION_RULES } from '../../domain/state/CharacterStateExtractionPolicy.js';
import type { Episode } from '../../domain/types/story.js';
import {
  buildCharacterAutofillCandidates,
  characterAutofillExtractionSchema,
  characterAutofillHumanFieldIds,
  characterAutofillNonhumanFieldIds,
  extractCharacterAutofillEvidence,
  isCharacterAppearanceEvidenceGrounded,
  normalizeHumanAppearanceChoiceEvidence,
  isCharacterAutofillNameGrounded,
  normalizeCharacterAutofillIdentityEvidence,
  hasGroundedHumanIdentity,
  hasGroundedNonhumanIdentity,
  type CharacterAutofillCandidate,
  type CharacterAutofillExtraction,
} from './CharacterAutofillFields.js';
import type { StoryAiClientPort } from './StoryAiClientPort.js';
import { CHARACTER_AUTOFILL_IDENTITY_RULES, CharacterAutofillIncompleteError, castNameKey, missingRequiredCast, namedScreenplaySpeakers, resolveRequiredCast } from './CharacterCastCoverage.js';

export const characterAppearanceCoverageReasons = [
  'ambiguous_character', 'conflicting_traits', 'unverified_trait',
] as const;
type CoverageReason = (typeof characterAppearanceCoverageReasons)[number];
// Keep the released review contract's maximum (30 characters × 64 traits),
// including issues contributed by both provider passes and server validation.
const MAX_APPEARANCE_REVIEW_ITEMS = 1_920;

export interface CharacterAppearanceCoverageResult {
  candidates: CharacterAutofillCandidate[];
  unresolved: Array<{ quote: string; reason: CoverageReason }>;
}

const humanFieldSchema = z.enum(asNonEmptyTuple(characterAutofillHumanFieldIds));
const nonhumanFieldSchema = z.enum(asNonEmptyTuple(characterAutofillNonhumanFieldIds));
const optionIds = [...new Set(Object.values(humanAppearanceChoices)
  .flatMap(choices => choices.map(choice => choice.value)).filter(Boolean))];
const optionIdSchema = z.enum(asNonEmptyTuple(optionIds));
const quoteSchema = z.string().trim().min(1).max(500);
const valueSchema = z.string().trim().min(1).max(300);

// Validates provider response structure. Every saved choice is derived again
// from grounded literal evidence in buildCharacterAutofillCandidates because
// JSON Schema cannot express the field/value/quote correlation.
const humanTraitSchema = z.object({
  field: humanFieldSchema, option_id: optionIdSchema.nullable(), value: valueSchema, quote: quoteSchema,
}).strict();
const nonhumanTraitSchema = z.object({
  field: nonhumanFieldSchema, option_id: z.null(), value: valueSchema, quote: quoteSchema,
}).strict();
const changeSchema = z.object({
  name: z.string().trim().min(1).max(100), description: valueSchema, quote: quoteSchema,
}).strict();
const common = {
  name: z.string().trim().min(1).max(100), name_quote: quoteSchema,
  changes: z.array(changeSchema).max(12),
};
const additionSchema = z.union([
  z.object({ ...common, entity_type: z.literal('character'), appearance: z.array(humanTraitSchema).max(64) }).strict(),
  z.object({ ...common, entity_type: z.literal('nonhuman'), appearance: z.array(nonhumanTraitSchema).max(64) }).strict(),
  z.object({ ...common, entity_type: z.null(), appearance: z.array(humanTraitSchema).max(64) }).strict(),
]);

export const characterAppearanceCoverageResponseSchema = z.object({
  additions: z.array(additionSchema).max(30),
  unresolved: z.array(z.object({ quote: quoteSchema, reason: z.enum(characterAppearanceCoverageReasons) }).strict()).max(120),
}).strict();
export type CharacterAppearanceCoverageResponse = z.infer<typeof characterAppearanceCoverageResponseSchema>;

/** Both provider passes finish before any candidate is exposed to persistence. */
export async function extractCharacterAutofillWithCoverage(
  client: StoryAiClientPort,
  episode: Episode,
): Promise<CharacterAppearanceCoverageResult> {
  if (client.reconcileCharacterAutofillCoverage === undefined) {
    throw new ConfigurationError('Character autofill coverage is unavailable');
  }
  const { source, extraction: first } = await extractCharacterAutofillEvidence(client, episode);
  if (source.length === 0) return { candidates: [], unresolved: [] };
  const required = namedScreenplaySpeakers(source);
  // Reconciliation must compare the manuscript with usable evidence. Passing
  // rejected first-pass quotes as completed extraction hides missing details.
  const unresolved: CharacterAppearanceCoverageResult['unresolved'] = [];
  const conflictedFields = new Set<string>();
  const normalizedFirst = mergeExtractions(source, [], first, unresolved, conflictedFields);
  const coverage = await client.reconcileCharacterAutofillCoverage({
    systemPrompt: COVERAGE_SYSTEM_PROMPT,
    userPrompt: JSON.stringify({ original_manuscript: source, first_extraction: normalizedFirst.filter(person => isCharacterAutofillNameGrounded(source, person)), required_named_speakers: required, allowed_human_catalog: characterAppearanceCatalogForModel }),
  });
  unresolved.push(...coverage.unresolved.filter(item => source.some(part => part.includes(item.quote))));
  const additions = toExtraction(coverage.additions);
  let providerMerged = mergeExtractions(
    source, normalizedFirst, additions, unresolved, conflictedFields,
  );
  const missing = missingRequiredCast(required, buildCharacterAutofillCandidates(source, providerMerged), source);
  if (missing.length > 0) {
    // This is a bounded semantic reconciliation, not a retry of a failed HTTP request.
    const repair = await client.reconcileCharacterAutofillCoverage({
      systemPrompt: COVERAGE_SYSTEM_PROMPT,
      userPrompt: JSON.stringify({ original_manuscript: source, first_extraction: providerMerged.filter(person => isCharacterAutofillNameGrounded(source, person)), required_named_speakers: required, required_missing_names: missing.map(speaker => speaker.name), allowed_human_catalog: characterAppearanceCatalogForModel }),
    });
    unresolved.push(...repair.unresolved.filter(item => source.some(part => part.includes(item.quote))));
    const repairAdditions = toExtraction(repair.additions);
    const acceptedRepairNames = new Set(resolveRequiredCast(
      source,
      missing,
      buildCharacterAutofillCandidates(source, repairAdditions),
    ).resolvedNames.map(castNameKey));
    const repaired = repairAdditions.filter(person => acceptedRepairNames.has(castNameKey(person.name)));
    // A complete repair replaces only conflicted/incomplete identities. Other cast
    // and their accepted traits remain intact, and the same evidence gates still apply.
    const repairedMerged = mergeExtractions(source, [], repaired, unresolved, conflictedFields);
    const repairedNames = new Set(buildCharacterAutofillCandidates(source, repairedMerged).filter(person => {
      if (person.entityType === null) return false;
      const prior = providerMerged.filter(entry => castNameKey(entry.name) === castNameKey(person.name));
      return !prior.some(entry => (person.entityType === 'character' && entry.entity_type === 'nonhuman' && hasGroundedNonhumanIdentity(source, entry, providerMerged))
        || (person.entityType === 'nonhuman' && entry.entity_type === 'character' && hasGroundedHumanIdentity(source, entry, providerMerged)));
    }).map(person => castNameKey(person.name)));
    providerMerged = mergeExtractions(source, providerMerged.filter(person => !repairedNames.has(castNameKey(person.name))), repairedMerged, unresolved, conflictedFields);
  }
  const scanned = scanDeterministicOmissions(source, providerMerged, unresolved);
  const combined = mergeExtractions(source, providerMerged, scanned, unresolved, conflictedFields);
  unresolved.push(...rejectedAppearanceWarnings(source, [...first, ...additions], combined));
  const candidates = buildCharacterAutofillCandidates(source, combined);
  if (missingRequiredCast(required, candidates, source).length > 0) throw new CharacterAutofillIncompleteError();
  return { candidates, unresolved: deduplicateUnresolved(unresolved) };
}

export const characterAppearanceCatalogForModel: Readonly<Record<string, readonly string[]>> = Object.freeze(
  Object.fromEntries(Object.entries(humanAppearanceChoices).map(([field, choices]) => [
    field, choices.filter(choice => choice.value.length > 0).map(choice => choice.value),
  ])),
);

const COVERAGE_SYSTEM_PROMPT = [
  ...CHARACTER_AUTOFILL_IDENTITY_RULES,
  'Independently reconcile character appearance coverage against the entire ORIGINAL manuscript.',
  'Compare the first extraction with the manuscript. Return only omitted literal source-grounded traits or omitted individually named characters in additions.',
  'first_extraction contains only evidence accepted by source checks. Re-extract missing details from the original manuscript, including clothes and equipment described after several appearance sentences.',
  'Recheck every first-extraction name_quote and appearance value/quote for verbatim containment and single-character ownership. A trait is still omitted when its first-pass quote is invented, paraphrased or joins noncontiguous source text; return corrected literal evidence in additions.',
  'For an omitted subject, quote the continuous original span from the character name through the appearance detail, including intervening appearance sentences. Never prepend the name to a shorter quotation or cross another subject, action or paragraph.',
  'Also correct first-pass general-field misclassification when the same literal belongs to a specific catalog field.',
  'Never invent a character, trait, quotation or option. Exclude unnamed, hypothetical, negated and changed-only base appearances.',
  'Keep value and quote as literal source text. field and option_id are separate canonical identifiers. Catalog fields require an exact allowed option_id; otherwise report unverified_trait. Nonhuman and free-text fields use null option_id.',
  'A detail without an exact editor choice still belongs in a free-text appearance field. Preserve the whole source phrase linking a garment to its unsupported color, material or decoration (for example 銀色の甲冑), instead of omitting it or guessing a different color.',
  // Design: use the same persistence boundary as first-pass extraction without
  // changing coverage's independent literal-evidence or ownership validation.
  'Preserve exact colors, shapes and part counts. Keep each nonhuman body part with its color and count in one literal value. Put only qualifying lasting appearance changes in changes; do not add panel-only effects to appearance or changes.',
  ...CHARACTER_STATE_EXTRACTION_RULES,
  'Report ambiguous ownership, conflicting traits and unverifiable evidence in unresolved.',
].join(' ');

interface MutableTrait { field: string; value: string; quote: string }
interface MutableCharacter {
  name: string; name_quote: string; entity_type: 'character' | 'nonhuman' | null;
  appearance: MutableTrait[]; changes: Array<{ name: string; description: string; quote: string }>;
}

function toExtraction(additions: CharacterAppearanceCoverageResponse['additions']): CharacterAutofillExtraction {
  return characterAutofillExtractionSchema.parse({ characters: additions.map(addition => ({
    name: addition.name, name_quote: addition.name_quote, entity_type: addition.entity_type,
    appearance: addition.appearance.map(({ field, value, quote }) => ({ field, value, quote })),
    changes: addition.changes,
  })) }).characters;
}

function mergeExtractions(
  source: readonly string[],
  first: CharacterAutofillExtraction,
  additions: CharacterAutofillExtraction,
  unresolved: CharacterAppearanceCoverageResult['unresolved'],
  conflictedFields: Set<string>,
): CharacterAutofillExtraction {
  const merged = first.map(toMutable);
  const allNames = [...merged.map(character => character.name), ...additions.map(character => character.name)];
  for (const addition of normalizeCharacterAutofillIdentityEvidence(source, additions).map(toMutable)) {
    let existing = merged.find(character => normalizeName(character.name) === normalizeName(addition.name)
      && character.entity_type === addition.entity_type);
    if (existing === undefined) {
      existing = { ...addition, appearance: [], changes: [] };
      merged.push(existing);
    }
    if (!isCharacterAutofillNameGrounded(source, existing) && isCharacterAutofillNameGrounded(source, addition)) {
      existing.name_quote = addition.name_quote;
    }
    for (const trait of addition.appearance) {
      if (existing.appearance.some(current => sameTrait(current, trait))) continue;
      const otherNames = allNames.filter(name => normalizeName(name) !== normalizeName(existing.name));
      if (!isCharacterAppearanceEvidenceGrounded({
        source, characterName: existing.name, otherCharacterNames: otherNames,
        quote: trait.quote, value: trait.value,
      })) continue;
      const incomingChoices = normalizeHumanAppearanceChoiceEvidence(trait.field, trait.value, trait.quote);
      const alreadyConflicted = incomingChoices.some(choice =>
        conflictedFields.has(`${normalizeName(existing.name)}\u0000${choice.field}`));
      if (alreadyConflicted) {
        unresolved.push({ quote: trait.quote, reason: 'conflicting_traits' });
        continue;
      }
      const groundedCurrent = existing.appearance.filter(current => isCharacterAppearanceEvidenceGrounded({
        source, characterName: existing.name, otherCharacterNames: otherNames,
        quote: current.quote, value: current.value,
      }));
      const conflicts = groundedCurrent.filter(current => {
        const choices = normalizeHumanAppearanceChoiceEvidence(current.field, current.value, current.quote);
        return incomingChoices.some(incoming => choices.some(choice =>
          choice.field === incoming.field && choice.value !== incoming.value));
      });
      if (conflicts.length > 0) {
        const conflictKeys = new Set(conflicts.map(current => `${current.field}\u0000${current.value}\u0000${current.quote}`));
        existing.appearance = existing.appearance.filter(current =>
          !conflictKeys.has(`${current.field}\u0000${current.value}\u0000${current.quote}`));
        for (const conflict of conflicts) unresolved.push({ quote: conflict.quote, reason: 'conflicting_traits' });
        unresolved.push({ quote: trait.quote, reason: 'conflicting_traits' });
        for (const choice of incomingChoices) {
          conflictedFields.add(`${normalizeName(existing.name)}\u0000${choice.field}`);
        }
        continue;
      }
      // A specific catalog assignment supersedes the same literal previously
      // misclassified into a general/free-description field.
      if (incomingChoices.length > 0) existing.appearance = existing.appearance.filter(current => !(
        current.quote === trait.quote && current.value === trait.value
        && normalizeHumanAppearanceChoiceEvidence(current.field, current.value, current.quote).length === 0
      ));
      existing.appearance.push(trait);
    }
    for (const change of addition.changes) if (!existing.changes.some(current =>
      current.name === change.name && current.description === change.description && current.quote === change.quote)) {
      existing.changes.push(change);
    }
  }
  return characterAutofillExtractionSchema.parse({ characters: merged }).characters;
}

function toMutable(character: CharacterAutofillExtraction[number]): MutableCharacter {
  return {
    name: character.name, name_quote: character.name_quote, entity_type: character.entity_type,
    appearance: character.appearance.map(trait => ({ ...trait })),
    changes: character.changes.map(change => ({ ...change })),
  };
}
function sameTrait(a: MutableTrait, b: MutableTrait): boolean {
  return a.field === b.field && a.value === b.value && a.quote === b.quote;
}

/** Keep source-backed losses reviewable after all repair passes have finished. */
function rejectedAppearanceWarnings(
  source: readonly string[], proposed: CharacterAutofillExtraction, accepted: CharacterAutofillExtraction,
): CharacterAppearanceCoverageResult['unresolved'] {
  const warnings: CharacterAppearanceCoverageResult['unresolved'] = [];
  const names = [...new Set(proposed.map(character => character.name))];
  for (const character of proposed) {
    const final = accepted.find(candidate => normalizeName(candidate.name) === normalizeName(character.name)
      && candidate.entity_type === character.entity_type);
    if (final === undefined) continue;
    for (const trait of character.appearance) {
      if (final.appearance.some(candidate => candidate.field === trait.field && candidate.value === trait.value)) continue;
      if (isCharacterAppearanceEvidenceGrounded({
        source, characterName: character.name,
        otherCharacterNames: names.filter(name => normalizeName(name) !== normalizeName(character.name)),
        quote: trait.quote, value: trait.value,
      })) continue;
      if (trait.quote.includes(trait.value) && source.some(part => part.includes(trait.quote))) {
        warnings.push({ quote: trait.quote, reason: 'ambiguous_character' });
      } else if (source.some(part => part.includes(trait.value))) {
        warnings.push({ quote: trait.value, reason: 'unverified_trait' });
      }
    }
  }
  return warnings;
}

const scanners: ReadonlyArray<{
  field: 'hair.color' | 'eyes.color' | 'eyes.eyelid_type';
  pattern: RegExp;
  value: (match: RegExpMatchArray) => string;
}> = [
  { field: 'hair.color', pattern: /(?:黒髪|茶髪|金髪|銀髪|白髪|青髪|赤髪|緑髪|ピンク髪|紫髪|灰色の髪|グレーの髪|焦げ茶(?:色)?の髪)/gu, value: match => match[0] },
  { field: 'hair.color', pattern: /(?:髪|前髪|後ろ髪)(?:の色)?[はが](黒い|茶色|金色|銀色|白い|青い|赤い|緑色|ピンク|紫色|灰色|グレー)/gu, value: match => match[1] ?? match[0] },
  { field: 'eyes.color', pattern: /(?:黒|茶|青|緑|赤|金|銀|紫)(?:い|色の)?(?:目|瞳)/gu, value: match => match[0] },
  { field: 'eyes.color', pattern: /(?:目|瞳)(?:の色)?[はが](黒い|茶色|青い|緑色|赤い|金色|銀色|紫色)/gu, value: match => match[1] ?? match[0] },
  { field: 'eyes.eyelid_type', pattern: /(?:目|瞳)(?:の形|まぶた|瞼)?[はが](一重|二重)(?:まぶた|瞼)?/gu, value: match => match[1] ?? match[0] },
  { field: 'eyes.color', pattern: /(?:目|瞳)(?:の色)?[はが](?:(?:一重|二重)(?:まぶた|瞼)?(?:で|、|,)\s*)?(黒い|茶色|青い|緑色|赤い|金色|銀色|紫色)/gu, value: match => match[1] ?? match[0] },
];
const unsafeContext = /(?:もし|ならば|かもしれ|ではない|じゃない|染め|変わ(?:る|っ)|変化(?:し|す)|にな(?:る|っ)|\b(?:if|might|not|dyed?|changed?|turned?)\b)/iu;
const unclassifiedAppearance = /(?:傷|痣|ほくろ|刺青|紋様|斑点|角|翼|尾|牙)/u;

// Deterministic recovery may add only stable base traits. This deliberately
// requires all three signals so a sustained awakening or innate glow remains
// available to the model-backed, source-grounded extraction path.
function isTransientPanelAppearanceEffect(sentence: string): boolean {
  const momentary = /(?:一コマ(?:だけ)?|一瞬(?:だけ)?|その瞬間(?:だけ)?|すぐに)/u.test(sentence);
  const stagingCause = /(?:照明|反射|影|フラッシュ|火花|風)/u.test(sentence);
  const perceivedAppearance = /(?:見え(?:る|た)|輝(?:く|い)|揺(?:れる|れた))/u.test(sentence);
  return momentary && stagingCause && perceivedAppearance;
}

function scanDeterministicOmissions(
  source: readonly string[], cast: CharacterAutofillExtraction,
  unresolved: CharacterAppearanceCoverageResult['unresolved'],
): CharacterAutofillExtraction {
  const humans = cast.filter(character => character.entity_type === 'character');
  const additions = new Map<string, MutableCharacter>();
  let previous: CharacterAutofillExtraction[number] | null = null;
  let anchoredQuote = '';
  for (const text of source) {
    previous = null;
    anchoredQuote = '';
    for (const sentenceValue of text.match(/[^\n。！？!?]+[\n。！？!?]?/gu) ?? []) {
      const sentence = sentenceValue.trim();
      if (!sentence) continue;
      const mentionedCast = cast.filter(character => sentence.includes(character.name));
      const mentionedHuman = mentionedCast.filter(character => character.entity_type === 'character');
      const unknownLeadingSubject = detectUnknownLeadingSubject(sentence, cast)
        && !unclassifiedAppearance.test(sentence);
      const canContinue = mentionedCast.length === 0 && !unknownLeadingSubject
        && (scanners.some(scanner => {
          scanner.pattern.lastIndex = 0;
          return scanner.pattern.test(sentence);
        }) || unclassifiedAppearance.test(sentence));
      const subject = mentionedHuman.length === 1 && mentionedCast.length === 1
        ? mentionedHuman[0]
        : canContinue ? previous : null;
      if (mentionedHuman.length === 1 && mentionedCast.length === 1) {
        previous = mentionedHuman[0] ?? null;
        anchoredQuote = sentence;
      } else if (canContinue && previous !== null) {
        anchoredQuote = `${anchoredQuote}${sentence}`;
      } else {
        previous = null;
        anchoredQuote = '';
      }
      if (subject === null || subject === undefined || unsafeContext.test(sentence)
        || isTransientPanelAppearanceEffect(sentence)) continue;
      const others = humans
        .filter(candidate => normalizeName(candidate.name) !== normalizeName(subject.name))
        .map(candidate => candidate.name);
      const evidenceQuote = mentionedCast.length === 0 ? anchoredQuote : sentence;
      if (evidenceQuote.length > 500) continue;
      let matched = false;
      for (const scanner of scanners) {
        scanner.pattern.lastIndex = 0;
        for (const match of sentence.matchAll(scanner.pattern)) {
          const value = scanner.value(match);
          if (!isCharacterAppearanceEvidenceGrounded({
            source,
            characterName: subject.name,
            otherCharacterNames: others,
            quote: evidenceQuote,
            value,
          })) continue;
          if (normalizeHumanAppearanceChoiceEvidence(scanner.field, value, evidenceQuote).length === 0) continue;
          const key = normalizeName(subject.name);
          const addition = additions.get(key) ?? {
            name: subject.name,
            name_quote: subject.name_quote,
            entity_type: 'character',
            appearance: [],
            changes: [],
          };
          addition.appearance.push({ field: scanner.field, value, quote: evidenceQuote });
          additions.set(key, addition);
          matched = true;
        }
      }
      // Unclassified visible evidence stays reviewable unless the first pass
      // already retained the same literal in a general field.
      const alreadyCovered = subject.appearance.some(trait =>
        sentence.includes(trait.value)
        || trait.quote.includes(sentence.replace(/[。！？!?]$/u, '')));
      const unresolvedValue = sentence.replace(/[。！？!?]$/u, '');
      if (!matched && !alreadyCovered && sentence.length <= 500
        && mentionedCast.length === 0 && unclassifiedAppearance.test(sentence)
        && isCharacterAppearanceEvidenceGrounded({
          source,
          characterName: subject.name,
          otherCharacterNames: others,
          quote: evidenceQuote,
          value: unresolvedValue,
        })) {
        unresolved.push({ quote: sentence, reason: 'unverified_trait' });
      }
    }
  }
  return characterAutofillExtractionSchema.parse({ characters: [...additions.values()] }).characters;
}

function detectUnknownLeadingSubject(
  sentence: string,
  cast: CharacterAutofillExtraction,
): boolean {
  const match = /^([^\s、。！？!?]{1,30})[はが]/u.exec(sentence);
  if (match === null) return false;
  const subject = match[1] ?? '';
  if (/^(?:髪|前髪|後ろ髪|目|瞳|左頬|右頬|顔|服|衣装)$/u.test(subject)) return false;
  return !cast.some(character => character.name === subject);
}

function normalizeName(value: string): string { return value.normalize('NFKC').trim().toLowerCase(); }
function deduplicateUnresolved(items: CharacterAppearanceCoverageResult['unresolved']): CharacterAppearanceCoverageResult['unresolved'] {
  const seen = new Set<string>();
  return items.filter(item => { const key = `${item.reason}\u0000${item.quote}`; if (seen.has(key)) return false; seen.add(key); return true; })
    .slice(0, MAX_APPEARANCE_REVIEW_ITEMS);
}
function asNonEmptyTuple(values: readonly string[]): [string, ...string[]] {
  const [first, ...rest] = values;
  if (first === undefined) throw new Error('Character appearance catalog must not be empty');
  return [first, ...rest];
}
