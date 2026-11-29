import type { EntityRecord } from '../types/api';
import { humanAppearanceChoices } from '../../../../packages/api-contract/src/characterAppearanceCatalog';

export interface CharacterUpdateDraft {
  entityType: EntityRecord['entity_type'];
  name: string;
  freeDescription: string;
  promptSupplement: string;
  structuredFields: Record<string, unknown>;
}

const humanKeys = [...new Set(Object.keys(humanAppearanceChoices).map(field=>field.split('.')[0])), 'character_identity', 'proportions', 'style_reference', 'distinguishing_features'];
const fieldKeys: Record<EntityRecord['entity_type'], readonly string[]> = {
  character: humanKeys,
  nonhuman: ['base_form', 'size', 'movement', 'threat_level', 'art_style', 'distinctive_features'],
  object: ['category', 'material', 'size', 'distinctive_features'],
};
interface CharacterUpdatePayload extends Record<string, unknown> {
  entity_type: EntityRecord['entity_type'];
  structured_fields: Record<string, unknown>;
  expected_updated_at: string;
}

export function buildCharacterUpdatePayload(entity: EntityRecord, draft: CharacterUpdateDraft): CharacterUpdatePayload {
  const allowed = new Set(fieldKeys[draft.entityType]);
  const structuredFields = structuredClone(Object.fromEntries(Object.entries(draft.structuredFields).filter(([key])=>allowed.has(key))));
  return {
    expected_updated_at: entity.updated_at,
    entity_type: draft.entityType,
    name: draft.name.trim(),
    free_description: draft.freeDescription.trim() || null,
    prompt_supplement: draft.promptSupplement.trim() || null,
    structured_fields: structuredFields,
    speech_profile: entity.speech_profile,
  };
}
