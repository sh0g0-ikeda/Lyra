import { parseOrihimeScreenplay } from './OrihimeStoryDialogue.js';
import { ValidationError } from '../../domain/errors/index.js';
import { orihimeStorySetupSchema } from '../../domain/agent/OrihimeStorySetup.js';
import type { Episode } from '../../domain/types/story.js';
import { buildCharacterAutofillCandidates, characterAutofillExtractionSchema } from '../story/CharacterAutofillFields.js';
import { episodeCharacterSource } from '../story/EpisodeCharacterSuggestions.js';

export type OrihimeStorySetupEpisode = Pick<Episode,
  'storyInputMode' | 'storyFullDraft' | 'introduction' | 'middle' | 'climax' | 'endingHook' | 'productionNotesEnabled'>;

/**
 * Fails closed unless the planner's claimed cast and physical evidence still
 * survive the same manuscript-grounding rules used by editor character autofill.
 */
export function validateOrihimeStorySetup(episode: OrihimeStorySetupEpisode, setup: unknown): void {
  if (setup === undefined) {
    throw new ValidationError('キャラクター自動入力の前に、保存済み本文から登場人物の名前と具体的な身体的外見を確認してください。');
  }
  const parsedSetup = orihimeStorySetupSchema.safeParse(setup);
  if (!parsedSetup.success) {
    throw new ValidationError('登場人物の名前、種別、外見の根拠は、指定された長さと形式で入力してください。');
  }
  const declared = parsedSetup.data;
  const source = episodeCharacterSource(episode, episode.productionNotesEnabled === true);
  if (source.length === 0) {
    throw new ValidationError('保存済みの本文がありません。脚本本文に登場人物の名前と具体的な身体的外見を記載してから実行してください。');
  }
  const parsedExtraction = characterAutofillExtractionSchema.safeParse({
    characters: declared.characters.map((character) => ({ ...character, changes: [] })),
  });
  if (!parsedExtraction.success) {
    throw new ValidationError('外見項目は既存のキャラクター自動入力で使える項目を指定してください。');
  }
  const extraction = parsedExtraction.data.characters;
  const candidates = buildCharacterAutofillCandidates(source, extraction);
  for (const character of declared.characters) {
    const candidate = candidates.find((value) => sameName(value.name, character.name));
    if (candidate === undefined || candidate.entityType !== character.entity_type) {
      throw missingEvidence(character.name);
    }
    if (!hasConcreteStructuredAppearance(character.entity_type, candidate.structuredFields)) {
      throw new ValidationError(`「${character.name}」の具体的な身体的外見が保存済み本文で確認できません。髪・目・体格・服装・形・大きさなどを明記してください。`);
    }
  }
  // A valid subset is insufficient: every declared screenplay cast member needs
  // a name and grounded physical evidence before extracting the whole manuscript.
  const cast = parseOrihimeScreenplay(source.join(String.fromCharCode(10))).characters;
  const proofNames = new Set(declared.characters.map(character => character.name.trim().normalize('NFKC').toLocaleLowerCase()));
  if (proofNames.size !== cast.length || cast.some(character => !proofNames.has(character.name.trim().normalize('NFKC').toLocaleLowerCase()))) {
    throw new ValidationError('冒頭の登場人物全員の名前と具体的な身体的外見を揃えてから抽出してください。');
  }
}

function sameName(left: string, right: string): boolean {
  return left.trim().normalize('NFKC').toLocaleLowerCase() === right.trim().normalize('NFKC').toLocaleLowerCase();
}

const humanPhysicalFields = new Set([
  'skin_tone', 'height', 'build', 'face_shape', 'eyebrow_shape', 'nose_shape', 'mouth_shape',
  'eyes', 'face_detail', 'hair', 'hair_detail', 'clothing', 'outfit_detail',
  'distinguishing_features', 'proportions',
]);
const nonhumanPhysicalFields = new Set(['base_form', 'size', 'distinctive_features']);

function hasConcreteStructuredAppearance(entityType: 'character' | 'nonhuman', value: Record<string, unknown>): boolean {
  const allowed = entityType === 'character' ? humanPhysicalFields : nonhumanPhysicalFields;
  return Object.entries(value).some(([field, entry]) => {
    if (!allowed.has(field)) return false;
    if (typeof entry === 'string') return entry.trim().length > 0;
    if (Array.isArray(entry)) return entry.some((item) => typeof item === 'string' && item.trim().length > 0);
    if (typeof entry === 'object' && entry !== null) return hasStructuredValue(entry as Record<string, unknown>);
    return false;
  });
}

function hasStructuredValue(value: Record<string, unknown>): boolean {
  return Object.values(value).some((entry) => typeof entry === 'string' && entry.trim().length > 0);
}

function missingEvidence(name: string): ValidationError {
  return new ValidationError(`「${name}」の名前または外見の根拠が保存済み本文で確認できません。本人の名前と具体的な身体的外見を同じ記述に明記してください。`);
}
