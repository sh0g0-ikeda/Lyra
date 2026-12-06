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
import {
  CHARACTER_AUTOFILL_IDENTITY_RULES, CharacterAutofillIncompleteError, castNameKey,
  isDialogueOnlyReference, missingRequiredCast, namedScreenplaySpeakers, resolveRequiredCast,
  screenplaySpeakerLabels, validateIdentityBindings, verifiedNonvisualCast,
  type CharacterIdentityBinding, type CharacterIdentityBindingClaim, type NonvisualCastClaim,
} from './CharacterCastCoverage.js';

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
  identityBindings?: CharacterIdentityBinding[];
  nonvisualCast?: NonvisualCastClaim[];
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
const identityBindingSchema = z.object({
  surface_name: z.string().trim().min(1).max(100),
  canonical_name: z.string().trim().min(1).max(100),
  quote: quoteSchema,
  relation: z.enum(['same_character', 'different_characters', 'uncertain']),
}).strict();
const identityIssueSchema = z.object({
  surface_name: z.string().trim().min(1).max(100),
  quote: quoteSchema,
  reason: z.enum(['ambiguous_identity', 'conflicting_identity', 'unresolved_identity']),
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
  nonvisual_cast: z.array(z.object({
    name: z.string().trim().min(1).max(100), quote: quoteSchema,
    reason: z.enum(['voice_only', 'mention_only']),
  }).strict()).max(30),
  additions: z.array(additionSchema).max(30),
  identity_bindings: z.array(identityBindingSchema).max(30),
  identity_issues: z.array(identityIssueSchema).max(30),
  unresolved: z.array(z.object({ quote: quoteSchema, reason: z.enum(characterAppearanceCoverageReasons) }).strict()).max(120),
}).strict();
type CharacterAppearanceCoverageWireResponse = z.infer<typeof characterAppearanceCoverageResponseSchema>;
export type CharacterAppearanceCoverageResponse = Omit<CharacterAppearanceCoverageWireResponse, 'identity_bindings' | 'identity_issues' | 'nonvisual_cast'> & {
  nonvisual_cast?: NonvisualCastClaim[];
  identity_bindings?: CharacterAppearanceCoverageWireResponse['identity_bindings'];
  identity_issues?: CharacterAppearanceCoverageWireResponse['identity_issues'];
};
type CharacterIdentityIssue = CharacterAppearanceCoverageWireResponse['identity_issues'][number];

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
  const named = namedScreenplaySpeakers(source);
  const observedSpeakers = screenplaySpeakerLabels(source);
  // Reconciliation must compare the manuscript with usable evidence. Passing
  // rejected first-pass quotes as completed extraction hides missing details.
  const unresolved: CharacterAppearanceCoverageResult['unresolved'] = [];
  const conflictedFields = new Set<string>();
  const normalizedFirst = mergeExtractions(source, [], first, [], new Set<string>());
  const coverage = await client.reconcileCharacterAutofillCoverage({
    systemPrompt: COVERAGE_SYSTEM_PROMPT,
    userPrompt: JSON.stringify({ original_manuscript: source, first_extraction: normalizedFirst.filter(person => isCharacterAutofillNameGrounded(source, person)), required_named_speakers: named, observed_speaker_labels: observedSpeakers, allowed_human_catalog: characterAppearanceCatalogForModel }),
  });
  const nonvisualCast = verifiedNonvisualCast(source, coverage.nonvisual_cast ?? []);
  const excluded = (name: string): boolean => nonvisualCast.some(item => castNameKey(item.name) === castNameKey(name));
  const required = named.filter(speaker => !excluded(speaker.name));
  unresolved.push(...coverage.unresolved.filter(item => source.some(part => part.includes(item.quote))));
  const additions = toExtraction(coverage.additions);
  let providerRaw: CharacterAutofillExtraction = [...first, ...additions].filter(person => !excluded(person.name));
  let bindingClaims: CharacterIdentityBindingClaim[] = [...(coverage.identity_bindings ?? [])];
  let identityIssueClaims: CharacterIdentityIssue[] = validateIdentityIssues(
    source, coverage.identity_issues ?? [],
  );
  let identityBindings = validateIdentityBindings(
    source,
    identityValidationCandidates(source, providerRaw),
    bindingClaims,
  );
  let providerMerged = mergeRawExtractions(
    source, providerRaw, unresolved, conflictedFields, identityBindings,
  );
  const missing = missingRequiredCast(
    required,
    buildCharacterAutofillCandidates(source, providerMerged, identityBindings),
    source,
    identityBindings,
  );
  const pendingIdentityIssues = unresolvedIdentityIssues(identityBindings, identityIssueClaims)
    .filter(issue => !excluded(issue.surface_name));
  const repairTargets = mergeRequiredSpeakers(
    missing,
    observedSpeakers.filter(speaker => pendingIdentityIssues.some(issue =>
      castNameKey(issue.surface_name) === castNameKey(speaker.name))),
  );
  if (repairTargets.length > 0) {
    // This is a bounded semantic reconciliation, not a retry of a failed HTTP request.
    const repair = await client.reconcileCharacterAutofillCoverage({
      systemPrompt: COVERAGE_SYSTEM_PROMPT,
      userPrompt: JSON.stringify({ original_manuscript: source, first_extraction: providerMerged.filter(person => isCharacterAutofillNameGrounded(source, person)), first_identity_bindings: bindingClaims, first_identity_issues: identityIssueClaims, required_named_speakers: required, observed_speaker_labels: observedSpeakers, required_missing_names: repairTargets.map(speaker => speaker.name), allowed_human_catalog: characterAppearanceCatalogForModel }),
    });
    unresolved.push(...repair.unresolved.filter(item => source.some(part => part.includes(item.quote))));
    nonvisualCast.push(...verifiedNonvisualCast(source, repair.nonvisual_cast ?? [])
      .filter(item => repairTargets.some(target => castNameKey(target.name) === castNameKey(item.name))));
    const repairAdditions = toExtraction(repair.additions).filter(person => !excluded(person.name));
    bindingClaims = [...bindingClaims, ...(repair.identity_bindings ?? [])];
    identityIssueClaims = deduplicateIdentityIssues([
      ...identityIssueClaims,
      ...validateIdentityIssues(source, repair.identity_issues ?? []),
    ]);
    const repairRawPool: CharacterAutofillExtraction = [...providerRaw, ...repairAdditions];
    identityBindings = validateIdentityBindings(
      source,
      identityValidationCandidates(source, repairRawPool),
      bindingClaims,
    );
    const acceptedRepairNames = new Set(resolveRequiredCast(
      source,
      repairTargets,
      buildCharacterAutofillCandidates(source, repairAdditions, identityBindings),
      identityBindings,
    ).resolvedNames.map(castNameKey));
    const repaired = repairAdditions.filter(person => acceptedRepairNames.has(
      castNameKey(canonicalIdentityName(person.name, identityBindings)),
    ));
    // A complete repair replaces only conflicted/incomplete identities. Other cast
    // and their accepted traits remain intact, and the same evidence gates still apply.
    const repairedMerged = mergeExtractions(
      source, [], repaired, unresolved, conflictedFields, identityBindings,
    );
    const repairedNames = new Set(buildCharacterAutofillCandidates(source, repairedMerged).filter(person => {
      if (person.entityType === null) return false;
      const personKey = castNameKey(canonicalIdentityName(person.name, identityBindings));
      const prior = providerMerged.filter(entry =>
        castNameKey(canonicalIdentityName(entry.name, identityBindings)) === personKey);
      return !prior.some(entry => (person.entityType === 'character' && entry.entity_type === 'nonhuman'
        && hasGroundedNonhumanIdentity(source, entry, providerMerged, identityBindings))
        || (person.entityType === 'nonhuman' && entry.entity_type === 'character'
          && hasGroundedHumanIdentity(source, entry, providerMerged, identityBindings)));
    }).map(person => castNameKey(person.name)));
    providerRaw = [
      ...providerRaw.filter(person => !repairedNames.has(
        castNameKey(canonicalIdentityName(person.name, identityBindings)),
      )),
      ...repaired,
    ];
    providerMerged = mergeRawExtractions(
      source, providerRaw, unresolved, conflictedFields, identityBindings,
    );
  }
  const scanned = scanDeterministicOmissions(source, providerMerged, unresolved);
  const combined = mergeExtractions(
    source, providerMerged, scanned, unresolved, conflictedFields, identityBindings,
  );
  unresolved.push(...rejectedAppearanceWarnings(source, providerRaw, combined, identityBindings));
  identityBindings = validateIdentityBindings(
    source,
    buildCharacterAutofillCandidates(source, combined, identityBindings),
    bindingClaims,
  );
  const candidates = buildCharacterAutofillCandidates(source, combined, identityBindings)
    .filter((person, _, cast) => !excluded(person.name) && !isDialogueOnlyReference(source, person.name, identityBindings, cast));
  if (missingRequiredCast(required.filter(speaker => !excluded(speaker.name)), candidates, source, identityBindings).length > 0
    || unresolvedIdentityIssues(identityBindings, identityIssueClaims).some(issue => !excluded(issue.surface_name))) {
    throw new CharacterAutofillIncompleteError();
  }
  return {
    candidates,
    ...(nonvisualCast.length > 0 ? { nonvisualCast } : {}),
    unresolved: deduplicateUnresolved(unresolved),
    ...(identityBindings.length > 0 ? { identityBindings } : {}),
  };
}

export const characterAppearanceCatalogForModel: Readonly<Record<string, readonly string[]>> = Object.freeze(
  Object.fromEntries(Object.entries(humanAppearanceChoices).map(([field, choices]) => [
    field, choices.filter(choice => choice.value.length > 0).map(choice => choice.value),
  ])),
);

const COVERAGE_SYSTEM_PROMPT = [
  ...CHARACTER_AUTOFILL_IDENTITY_RULES,
  'Independently reconcile character appearance coverage against the entire ORIGINAL manuscript.',
  'Audit first_extraction, required_named_speakers, observed_speaker_labels and missing names for actual depiction across all scenes. For each identity never shown, return nonvisual_cast with its exact name, reason voice_only or mention_only and a short verbatim quote containing the name AND the evidence (include the channel or stage direction, not just a speaker label). Include such labels even when absent from first_extraction. Do not add, repair, bind or report identity issues for these nonvisual entries. If any scene depicts that identity under any name, keep the character instead. A spoken recollection is not a depicted flashback.',
  'Audit material identity relations throughout the manuscript, including prose and profiles even when observed_speaker_labels is empty. Return source-backed aliases even when first_extraction already uses the full canonical name; these aliases are needed to attribute appearance and reuse existing character IDs. A self-binding that repeats a surface label does not replace checking a full-name introduction elsewhere in the same multiline dialogue block.',
  'Semantically audit observed_speaker_labels against grounded canonical character names. These are syntax-derived candidates and can include non-character headings, settings or explanatory labels; ignore those structural labels instead of creating a character or identity issue. For each actual character label, return an identity_binding for each material relationship with one exact continuous source quote containing both surface_name and canonical_name. Prefer the formal canonical name when the source establishes one identity. A same_character binding corrects the existing surface extraction row to that canonical identity; it must not create a second person, and its canonical target must correspond to that same row. Use different_characters for a mention of someone else and uncertain when the relationship is not established. Do not rely on name substrings, titles, occupations or a fixed wording.',
  'Return one identity audit outcome for every observed_speaker_label that actually denotes a character. When the manuscript leaves that character label ambiguous, conflicting, or unresolved, add identity_issues with the exact source quote and do not create a new character solely from that literal label. Keep identity ambiguity separate from appearance unresolved items. A repair may clear an identity issue only by returning a unique source-grounded same_character binding; an empty later audit or profile-like heading does not clear it.',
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

function mergeRawExtractions(
  source: readonly string[],
  raw: CharacterAutofillExtraction,
  unresolved: CharacterAppearanceCoverageResult['unresolved'],
  conflictedFields: Set<string>,
  identityBindings: readonly CharacterIdentityBinding[],
): CharacterAutofillExtraction {
  let merged: CharacterAutofillExtraction = [];
  for (let index = 0; index < raw.length; index += 30) {
    merged = mergeExtractions(
      source, merged, raw.slice(index, index + 30), unresolved, conflictedFields, identityBindings,
    );
  }
  return merged;
}

function mergeExtractions(
  source: readonly string[],
  first: CharacterAutofillExtraction,
  additions: CharacterAutofillExtraction,
  unresolved: CharacterAppearanceCoverageResult['unresolved'],
  conflictedFields: Set<string>,
  identityBindings: readonly CharacterIdentityBinding[] = [],
): CharacterAutofillExtraction {
  const merged = first.map(toMutable);
  const allNames = [...merged.map(character => character.name), ...additions.map(character => character.name)];
  for (const addition of normalizeCharacterAutofillIdentityEvidence(source, additions, identityBindings).map(toMutable)) {
    const additionIdentity = normalizeName(canonicalIdentityName(addition.name, identityBindings));
    let existing = merged.find(character =>
      normalizeName(canonicalIdentityName(character.name, identityBindings)) === additionIdentity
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
      const identityNames = acceptedIdentityNames(existing.name, identityBindings);
      const existingIdentity = normalizeName(canonicalIdentityName(existing.name, identityBindings));
      const otherNames = [...new Set(allNames.flatMap(name => {
        const canonicalName = canonicalIdentityName(name, identityBindings);
        return normalizeName(canonicalName) === existingIdentity
          ? []
          : acceptedIdentityNames(canonicalName, identityBindings);
      }))];
      if (!isCharacterAppearanceEvidenceGrounded({
        source, characterName: existing.name,
        characterAliases: identityNames.filter(name => normalizeName(name) !== normalizeName(existing.name)),
        otherCharacterNames: otherNames,
        quote: trait.quote, value: trait.value,
      })) continue;
      const incomingChoices = normalizeHumanAppearanceChoiceEvidence(trait.field, trait.value, trait.quote);
      const alreadyConflicted = incomingChoices.some(choice =>
        conflictedFields.has(`${existingIdentity}\u0000${choice.field}`));
      if (alreadyConflicted) {
        unresolved.push({ quote: trait.quote, reason: 'conflicting_traits' });
        continue;
      }
      const groundedCurrent = existing.appearance.filter(current => isCharacterAppearanceEvidenceGrounded({
        source, characterName: existing.name,
        characterAliases: identityNames.filter(name => normalizeName(name) !== normalizeName(existing.name)),
        otherCharacterNames: otherNames,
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
          conflictedFields.add(`${existingIdentity}\u0000${choice.field}`);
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
  identityBindings: readonly CharacterIdentityBinding[] = [],
): CharacterAppearanceCoverageResult['unresolved'] {
  const warnings: CharacterAppearanceCoverageResult['unresolved'] = [];
  const names = [...new Set(proposed.map(character => character.name))];
  for (const character of proposed) {
    const characterIdentity = normalizeName(canonicalIdentityName(character.name, identityBindings));
    const final = accepted.find(candidate =>
      normalizeName(canonicalIdentityName(candidate.name, identityBindings)) === characterIdentity
      && candidate.entity_type === character.entity_type);
    if (final === undefined) continue;
    const identityNames = acceptedIdentityNames(character.name, identityBindings);
    const otherNames = names.flatMap(name => {
      const canonicalName = canonicalIdentityName(name, identityBindings);
      return normalizeName(canonicalName) === characterIdentity
        ? []
        : acceptedIdentityNames(canonicalName, identityBindings);
    });
    for (const trait of character.appearance) {
      if (final.appearance.some(candidate => candidate.field === trait.field && candidate.value === trait.value)) continue;
      if (isCharacterAppearanceEvidenceGrounded({
        source, characterName: character.name,
        characterAliases: identityNames.filter(name => normalizeName(name) !== normalizeName(character.name)),
        otherCharacterNames: otherNames,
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

function canonicalIdentityName(
  name: string,
  identityBindings: readonly CharacterIdentityBinding[],
): string {
  return identityBindings.find(binding => castNameKey(binding.surfaceName) === castNameKey(name))
    ?.canonicalName ?? name;
}

function acceptedIdentityNames(
  name: string,
  identityBindings: readonly CharacterIdentityBinding[],
): string[] {
  const canonicalName = canonicalIdentityName(name, identityBindings);
  return [...new Map([canonicalName, ...identityBindings
    .filter(binding => castNameKey(binding.canonicalName) === castNameKey(canonicalName))
    .map(binding => binding.surfaceName)]
    .map(identityName => [castNameKey(identityName), identityName])).values()];
}

function identityValidationCandidates(
  source: readonly string[],
  extraction: CharacterAutofillExtraction,
): Array<{ name: string; entityType: 'character' | 'nonhuman' | null }> {
  return extraction.filter(person => isCharacterAutofillNameGrounded(source, person)).map(person => ({
    name: person.name,
    // This type is provisional only for binding validation. The alias-aware
    // normalization below must still prove body/species evidence before save.
    entityType: person.entity_type,
  }));
}

function normalizeName(value: string): string { return value.normalize('NFKC').trim().toLowerCase(); }
function validateIdentityIssues(
  source: readonly string[],
  issues: readonly CharacterIdentityIssue[],
): CharacterIdentityIssue[] {
  const observed = new Set(screenplaySpeakerLabels(source).map(speaker => castNameKey(speaker.name)));
  return deduplicateIdentityIssues(issues.filter(issue =>
    observed.has(castNameKey(issue.surface_name))
    && source.some(part => part.includes(issue.quote))
    && issue.quote.normalize('NFKC').includes(issue.surface_name.normalize('NFKC').trim())));
}

function unresolvedIdentityIssues(
  bindings: readonly CharacterIdentityBinding[],
  issues: readonly CharacterIdentityIssue[],
): CharacterIdentityIssue[] {
  return issues.filter(issue => {
    const matchingBindings = new Set(bindings
      .filter(binding => castNameKey(binding.surfaceName) === castNameKey(issue.surface_name))
      .map(binding => castNameKey(binding.canonicalName)));
    return matchingBindings.size !== 1;
  });
}

function deduplicateIdentityIssues(issues: readonly CharacterIdentityIssue[]): CharacterIdentityIssue[] {
  return [...new Map(issues.map(issue => [
    `${castNameKey(issue.surface_name)}\u0000${issue.reason}\u0000${issue.quote}`,
    issue,
  ])).values()];
}

function mergeRequiredSpeakers(
  first: readonly { name: string; name_quote: string }[],
  second: readonly { name: string; name_quote: string }[],
): Array<{ name: string; name_quote: string }> {
  return [...new Map([...first, ...second].map(speaker => [castNameKey(speaker.name), speaker])).values()];
}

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
