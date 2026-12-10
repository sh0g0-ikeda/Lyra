import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { useNavigation } from '@react-navigation/native';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { mayAutoConfirmEntityCandidate } from '@/domain/entityReferencePolicy';
import { ActionableErrorNotice } from '@/components/ActionableErrorNotice';
import { GenerationBatchControls } from '@/components/GenerationBatchControls';
import { CharacterChoiceField as ChoiceField } from '@/components/CharacterChoiceField';
import { CharacterThumbnailPicker } from '@/components/CharacterThumbnailPicker';
import { editorMessage } from '@/lib/editorUiMessages';
import { CharacterOutfitField } from '@/components/CharacterOutfitField';
import { AssetGenerationQuoteDialog } from '@/components/AssetGenerationQuoteDialog';
import { QuotedEntityImport, type ImportedEntityApplyMode, type ImportedEntityApplyOutcome, type ImportedEntityDetails } from '@/components/QuotedEntityImport';
import { FormField } from '@/components/FormField';
import { ImagePreviewModal } from '@/components/ImagePreviewModal';
import { JobStatusCard } from '@/components/JobStatusCard';
import { Notice } from '@/components/Notice';
import { PrimaryButton } from '@/components/PrimaryButton';
import { RecordPicker } from '@/components/RecordPicker';
import { ResilientImage } from '@/components/ResilientImage';
import { Screen } from '@/components/Screen';
import { Section } from '@/components/Section';
import { SegmentedControl } from '@/components/SegmentedControl';
import { WorkspaceHierarchyNavigator } from '@/components/WorkspaceHierarchyNavigator';
import { useWorkspaceContextSelection } from '@/components/WorkspaceContextPicker';
import { entityTypes } from '@/constants/options';
import { characterContinuityStateUiEnabled } from '@/constants/mobileFeatureVisibility';
import { colors, spacing, textStyles } from '@/constants/theme';
import {
  ageOptions,
  artStyleOptions,
  bodyOptions,
  eyebrowShapeOptions,
  eyeAngleOptions,
  eyeColorOptions,
  eyeShapeOptions,
  eyeSizeOptions,
  eyelidTypeOptions,
  expressionOptions,
  faceShapeOptions,
  firstImpressionOptions,
  genderOptions,
  hairArrangementOptions,
  hairBackShapeOptions,
  hairBangsOptions,
  hairColorOptions,
  hairFrontShapeOptions,
  hairLengthOptions,
  hairSideOptions,
  hairStyleOptions,
  heightOptions,
  humanAppearanceChoices,
  mouthShapeOptions,
  noseShapeOptions,
  pupilStyleOptions,
  skinToneOptions,
  standingStyleOptions,
  underEyeDetailOptions,
} from '@/domain/characterAppearanceCatalog';
import { mergeCharacterClothingDescription } from '@/domain/characterClothing';
import {
  buildCreateEntityPayload,
  buildUpdateEntityPayload,
  hasEntityUpdateChanges,
  type EntityVisibleDraft,
} from '@/domain/entityMutationPayload';
import { buildEntityReferenceImageSources } from '@/domain/entityImageSources';
import { entityDirtySaveIntent } from '@/domain/editorDirtyPolicy';
import {
  evaluateEditorDraftBaseline,
  type EditorDraftBaseline,
} from '@/domain/editorDraftSyncPolicy';
import {
  deduplicateImageSources,
  imageSourceListIdentity,
  publicHttpsImageSource,
  type RemoteImageSource
} from '@/domain/imageSourceCandidates';
import {
  buildEntityReferenceGenerationBlockers,
  buildSingleCandidateConfirmation,
  selectSingleReferenceCandidate,
  type EntityReferenceCandidate
} from '@/domain/entityReferencePolicy';
import type { CompatibleGenerationJobRecord } from '@/domain/generationJobCompatibility';
import type { AssetQuoteTarget } from '@/domain/assetGenerationQuote';
import { useAssetGenerationQuote } from '@/hooks/useAssetGenerationQuote';
import { assetQuoteMessages } from '@/lib/assetQuoteMessages';
import { pageWorkflowMessage } from '@/lib/pageWorkflowMessages';
import { collectOperationFailures, operationFailure } from '@/lib/operationErrorContext';
import { canDisplayMobileImage, imageAccessNotice } from '@/domain/imageAccess';
import type { EntityRecord, EntityStateRecord, EntityType, SceneRecord } from '@/domain/types';
import { useActiveResourceJobId } from '@/hooks/useActiveResourceJobId';
import { useResetOnScopeChange } from '@/hooks/useResetOnScopeChange';
import { config } from '@/lib/config';
import { confirmAction, confirmDestructiveAction } from '@/lib/confirm';
import { appendAiProviderDisclosure } from '@/lib/aiProviderDisclosure';
import {
  entitiesInfiniteQueryKey,
  entitiesQueryKey,
  entityDetailQueryKey,
  entityReferenceSetQueryKey,
  entityStatesQueryKey,
  jobQueryKey,
  scenesQueryKey,
} from '@/lib/queryKeys';
import { t } from '@/lib/i18n';
import { refreshMessage } from '@/lib/i18nRefreshMessages';
import type { ScreenTranslationKey } from '@/lib/i18nScreenMessages';
import { appendOrganizationQuery, downloadAuthenticatedFile } from '@/lib/download';
import { ApiError, type CharacterSuggestion } from '@/lib/api';
import { isRetryableRequestError } from '@/lib/requestPolicy';
import type { CharacterAppearanceSuggestion, CharacterAutofillResult } from '@/domain/characterAutofillContract';
import {
  flattenUniqueRecords,
  MOBILE_LIST_PAGE_SIZE,
  nextCursorFromPage,
} from '@/lib/listPagination';
import type { MobileTabParamList } from '@/navigation/tabs';
import { EntityStateEditor } from '@/components/EntityStateEditor';
import type { InitialStateCandidate } from '@/domain/entityStateEditor';
import { reloadCharacterSnapshot } from '@/domain/characterReload';
import { confirmStaleDraftReload } from '@/lib/confirmStaleDraftReload';
import { useAppState } from '@/state/appState';
import { useDirtyEditorRegistration, useDirtyState } from '@/state/dirtyState';

type DraftRecord = Record<string, string>;
type ImageRequestHeaders = Record<string, string>;
interface EntityStateDraft {
  sceneId: string | null;
  costumeNote: string;
  conditionNote: string;
  hairNote: string;
  expressionDefault: string;
  extraNote: string;
}

interface EntityStateSceneOption {
  id: string;
  sceneId: string | null;
  label: string;
}

interface SuggestedCharacterDraft {
  entityType: EntityType;
  name: string;
  description: string;
  structuredFields: DraftRecord;
}

const draftFromCharacterSuggestion = (
  suggestion: CharacterSuggestion,
): SuggestedCharacterDraft => {
  const structuredFields: DraftRecord = {};
  const featureValues: string[] = [];
  for (const appearance of suggestion.appearance) {
    // Nonhuman forms use the free description for anatomical details.
    if (appearance.field === 'features' || suggestion.entity_type === 'nonhuman') {
      featureValues.push(appearance.value);
    } else {
      const field = appearance.field === 'clothing' ? 'clothing_description' : appearance.field;
      structuredFields[field] = [structuredFields[field], appearance.value].filter(Boolean).join(' / ');
    }
  }
  return {
    entityType: suggestion.entity_type ?? 'character',
    name: suggestion.name,
    description: featureValues.join('\n'),
    structuredFields,
  };
};

const NEW_ENTITY_PICKER_ID = 'new-entity';
const isResourceStaleError = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'RESOURCE_STALE';
const NO_SCENE_OPTION_ID = '__no-scene__';

const emptyEntityStateDraft = (): EntityStateDraft => ({
  sceneId: null,
  costumeNote: '',
  conditionNote: '',
  hairNote: '',
  expressionDefault: 'neutral',
  extraNote: '',
});

const nullable = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

const entityStateDraftFromRecord = (entityState: EntityStateRecord | null): EntityStateDraft =>
  entityState === null
    ? emptyEntityStateDraft()
    : {
        sceneId: entityState.scene_id,
        costumeNote: entityState.costume_note ?? '',
        conditionNote: entityState.condition_note ?? '',
        hairNote: entityState.hair_note ?? '',
        expressionDefault: entityState.expression_default,
        extraNote: entityState.extra_note ?? '',
      };

const entityStateLabel = (entityState: EntityStateRecord, language: 'ja' | 'en'): string => {
  const appearance = entityState.costume_note ?? entityState.condition_note ?? entityState.hair_note;
  const fallback = t(language, "generated.screens.CharactersScreen.state.eeaa111e");
  return `${appearance ?? fallback} · ${entityState.expression_default}`;
};

const sceneLabel = (scene: SceneRecord, language: 'ja' | 'en'): string => {
  const details = [scene.location, scene.time, scene.atmosphere].filter((value): value is string => value !== null);
  const fallback = t(language, "generated.screens.CharactersScreen.scene.38cab595");
  return `${scene.order}. ${details.join(' · ') || fallback}`;
};

const readString = (record: Record<string, unknown>, key: string): string =>
  typeof record[key] === 'string' ? record[key] : '';

const toRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const draftFromRecord = (record: Record<string, unknown>, keys: string[]): DraftRecord =>
  Object.fromEntries(keys.map((key) => [key, readString(record, key)]));

const extrasFromRecord = (record: Record<string, unknown>, keys: string[]): string => {
  const knownKeys = new Set(keys);
  const extras = Object.fromEntries(Object.entries(record).filter(([key]) => !knownKeys.has(key)));
  return Object.keys(extras).length === 0 ? '' : JSON.stringify(extras, null, 2);
};

const safeParseRecord = (value: string): Record<string, unknown> => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return {};
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const splitCsv = (value: string): string[] =>
  value
    .split(/,|\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

const assignOrDelete = (target: Record<string, unknown>, key: string, value: string): void => {
  const trimmed = value.trim();
  if (trimmed.length > 0) {
    target[key] = trimmed;
    return;
  }
  delete target[key];
};

const assignArrayOrDelete = (
  target: Record<string, unknown>,
  key: string,
  value: string,
  maxEntries: number,
): void => {
  const entries = splitCsv(value)
    .slice(0, maxEntries)
    .map((entry) => entry.slice(0, 100));
  if (entries.length > 0) {
    target[key] = entries;
    return;
  }
  delete target[key];
};

const pickKeys = (
  record: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> =>
  Object.fromEntries(
    keys
      .filter((key) => record[key] !== undefined)
      .map((key) => [key, record[key]]),
  );

const assignRecordOrDelete = (target: Record<string, unknown>, key: string, value: Record<string, unknown>): void => {
  if (Object.keys(value).length > 0) {
    target[key] = value;
    return;
  }
  delete target[key];
};

const extractGeneratedReferenceCandidates = (
  job: CompatibleGenerationJobRecord | undefined,
): EntityReferenceCandidate[] => {
  if (
    job === undefined ||
    job.job_type !== 'entity_generate' ||
    job.params.target === 'entity_state' ||
    job.status !== 'completed' ||
    job.result === null ||
    !Array.isArray(job.result.candidates)
  ) {
    return [];
  }

  if (job.result.provider_result === false) {
    return [];
  }

  return job.result.candidates.flatMap((candidate) => {
    if (
      typeof candidate !== 'object' ||
      candidate === null ||
      Array.isArray(candidate) ||
      typeof (candidate as { candidate_token?: unknown }).candidate_token !== 'string'
    ) {
      return [];
    }

    if (!canDisplayMobileImage(candidate)) return [];
    return [
      {
        candidate_token: (candidate as { candidate_token: string }).candidate_token,
        ...(typeof (candidate as { cdn_url?: unknown }).cdn_url === 'string'
          ? { cdn_url: (candidate as { cdn_url: string }).cdn_url }
          : {}),
        source: 'generated' as const
      }
    ];
  });
};

const candidateImageUri = (
  entityId: string | null,
  candidateToken: string,
  organizationId: string | null
): string | null => {
  if (entityId === null || candidateToken.trim().length === 0) {
    return null;
  }

  const params = new URLSearchParams({ candidate_token: candidateToken.trim() });
  if (organizationId !== null && organizationId.trim().length > 0) {
    params.set('organization_id', organizationId);
  }

  const baseUrl = config.apiBaseUrl.replace(/\/+$/, '');
  return `${baseUrl}/api/entities/${encodeURIComponent(entityId)}/reference-candidate-image?${params.toString()}`;
};

interface ReferenceCandidatePreviewProps {
  candidate: EntityReferenceCandidate;
  fallbackUri: string | null;
  headers: ImageRequestHeaders | undefined;
  language: 'ja' | 'en';
  onOpen: (sources: readonly RemoteImageSource[]) => void;
}

function ReferenceCandidatePreview({
  candidate,
  fallbackUri,
  headers,
  language,
  onOpen
}: ReferenceCandidatePreviewProps): React.JSX.Element {
  const directUri = candidate.cdn_url?.trim() ?? '';
  const sources = useMemo(
    () =>
      deduplicateImageSources([
        publicHttpsImageSource(directUri),
        fallbackUri === null
          ? null
          : {
              uri: fallbackUri,
              ...(headers === undefined ? {} : { headers })
            }
      ]),
    [directUri, fallbackUri, headers]
  );
  const sourceIdentity = imageSourceListIdentity(sources);
  const [resolvedSource, setResolvedSource] = useState<{
    sourceIdentity: string;
    source: RemoteImageSource;
  } | null>(null);
  const [failedSourceIdentity, setFailedSourceIdentity] =
    useState<string | null>(null);
  const activeSource =
    resolvedSource?.sourceIdentity === sourceIdentity
      ? resolvedSource.source
      : sources[0] ?? null;
  const failed = failedSourceIdentity === sourceIdentity;

  if (activeSource === null || failed) {
    return (
      <View style={styles.candidateImageError}>
        <Text style={styles.caption}>{t(language, "generated.screens.CharactersScreen.could.not.load.image.c9ff565e")}</Text>
      </View>
    );
  }

  return (
    <Pressable
      accessibilityLabel={t(language, "generated.components.ImagePreviewModal.image.preview.0f884bd2")}
      accessibilityRole="imagebutton"
      onPress={() => onOpen(sources)}
    >
      <ResilientImage
        contentFit="cover"
        onExhausted={() => setFailedSourceIdentity(sourceIdentity)}
        onSourceChange={(source) =>
          setResolvedSource({
            sourceIdentity,
            source
          })
        }
        sources={sources}
        style={styles.candidateImage}
      />
    </Pressable>
  );
}

function ConfirmedReferencePreview({
  language,
  onOpen,
  sources
}: {
  language: 'ja' | 'en';
  onOpen: (sources: readonly RemoteImageSource[]) => void;
  sources: readonly RemoteImageSource[];
}): React.JSX.Element {
  const sourceIdentity = imageSourceListIdentity(sources);
  const [resolvedSource, setResolvedSource] = useState<{
    sourceIdentity: string;
    source: RemoteImageSource;
  } | null>(null);
  const [failedSourceIdentity, setFailedSourceIdentity] =
    useState<string | null>(null);
  const activeSource =
    resolvedSource?.sourceIdentity === sourceIdentity
      ? resolvedSource.source
      : sources[0] ?? null;
  const failed = failedSourceIdentity === sourceIdentity;

  if (activeSource === null || failed) {
    return (
      <View style={styles.candidateImageError}>
        <Text style={styles.caption}>{t(language, "generated.screens.CharactersScreen.could.not.load.image.c9ff565e")}</Text>
      </View>
    );
  }

  return (
    <Pressable
      accessibilityLabel={t(language, "generated.components.ImagePreviewModal.image.preview.0f884bd2")}
      accessibilityRole="imagebutton"
      onPress={() => onOpen(sources)}
    >
      <ResilientImage
        contentFit="cover"
        onExhausted={() => setFailedSourceIdentity(sourceIdentity)}
        onSourceChange={(source) =>
          setResolvedSource({
            sourceIdentity,
            source
          })
        }
        sources={sources}
        style={styles.referenceImage}
      />
    </Pressable>
  );
}

const characterFieldKeys = [
  'aliases',
  'gender_expression',
  'age_range',
  'skin_tone',
  'first_impression',
  'standing_style',
  'default_expression',
  'height',
  'build',
  'art_style',
  'visual_anchor',
  'signature_feature',
  'silhouette_keywords',
  'distinguishing_features',
  'head_to_body_ratio',
  'shoulder_width',
  'leg_length',
  'posture_axis',
  'face_shape',
  'eyebrow_shape',
  'nose_shape',
  'mouth_shape',
  'eye_color',
  'eye_shape',
  'eyelid_type',
  'eye_size',
  'eye_angle',
  'pupil_style',
  'under_eye_detail',
  'mouth_default',
  'hair_color',
  'hair_length',
  'hair_style',
  'hair_arrangement',
  'hair_bangs',
  'hair_front_shape',
  'hair_side_hair',
  'hair_back_shape',
  'clothing_category',
  'clothing_main_color',
  'clothing_impression',
  'collar_shape',
  'sleeve_length',
  'skirt_or_pants_shape',
  'clothing_description',
  'shoes',
  'socks_or_legwear'
];

const appearanceReviewFieldLabels: Record<string, { ja: string; en: string }> = {
  gender_expression: { ja: '性別表現', en: 'Gender' },
  age_range: { ja: '年齢帯', en: 'Age range' },
  skin_tone: { ja: '肌の色', en: 'Skin tone' },
  first_impression: { ja: '第一印象', en: 'First impression' },
  standing_style: { ja: '立ち姿', en: 'Standing style' },
  default_expression: { ja: '標準表情', en: 'Default expression' },
  height: { ja: '身長', en: 'Height' },
  build: { ja: '体格', en: 'Body type' },
  art_style: { ja: '絵柄', en: 'Art style' },
  face_shape: { ja: '顔の形', en: 'Face shape' },
  eyebrow_shape: { ja: '眉の形', en: 'Eyebrow shape' },
  nose_shape: { ja: '鼻の形', en: 'Nose shape' },
  mouth_shape: { ja: '口の形', en: 'Mouth shape' },
  'eyes.color': { ja: '目の色', en: 'Eye color' },
  'eyes.shape': { ja: '目の形', en: 'Eye shape' },
  'eyes.eyelid_type': { ja: 'まぶた', en: 'Eyelid type' },
  'face_detail.eye_size': { ja: '目の大きさ', en: 'Eye size' },
  'face_detail.eye_angle': { ja: '目の角度', en: 'Eye angle' },
  'face_detail.pupil_style': { ja: '瞳の表現', en: 'Pupil style' },
  'face_detail.under_eye_detail': { ja: '目の下の特徴', en: 'Under-eye detail' },
  'face_detail.mouth_default': { ja: '標準の口元', en: 'Default mouth' },
  'hair.color': { ja: '髪の色', en: 'Hair color' },
  'hair.length': { ja: '髪の長さ', en: 'Hair length' },
  'hair.style': { ja: '髪型', en: 'Hair style' },
  'hair.arrangement': { ja: '髪のアレンジ', en: 'Hair arrangement' },
  'hair.bangs': { ja: '前髪', en: 'Bangs' },
  'hair_detail.front_shape': { ja: '前髪の形', en: 'Front hair shape' },
  'hair_detail.side_hair': { ja: '横髪', en: 'Side hair' },
  'hair_detail.back_shape': { ja: '後ろ髪の形', en: 'Back hair shape' },
  'clothing.category': { ja: '服装の種類', en: 'Clothing category' },
  'clothing.main_color': { ja: '服装のメイン色', en: 'Clothing main color' },
  'clothing.impression': { ja: '服装の印象', en: 'Clothing impression' },
  'outfit_detail.collar_shape': { ja: '襟の形', en: 'Collar shape' },
  'outfit_detail.sleeve_length': { ja: '袖の長さ', en: 'Sleeve length' },
  'outfit_detail.skirt_or_pants_shape': { ja: 'ボトムスの形', en: 'Skirt or pants' },
  'outfit_detail.shoes': { ja: '靴', en: 'Shoes' },
  'outfit_detail.socks_or_legwear': { ja: '靴下・レッグウェア', en: 'Legwear' },
};

const appearanceReviewFieldLabel = (field: string, language: 'ja' | 'en'): string =>
  appearanceReviewFieldLabels[field]?.[language] ?? field.replace(/[._]/g, ' ');

const appearanceReviewValueLabel = (field: string, value: string, language: 'ja' | 'en'): string => {
  const choices = (humanAppearanceChoices as Record<string, readonly { value: string; labelJa: string; labelEn: string }[]>)[field];
  const choice = choices?.find((item) => item.value === value);
  return choice === undefined ? value.replace(/_/g, ' ') : language === 'ja' ? choice.labelJa : choice.labelEn;
};

const faceDetailFieldKeys = [
  'face_shape', 'eyebrow_shape', 'nose_shape', 'mouth_shape', 'eye_color', 'eye_shape',
  'eyelid_type', 'eye_size', 'eye_angle', 'pupil_style', 'under_eye_detail', 'mouth_default',
] as const;

const outfitDetailFieldKeys = [
  'clothing_category', 'clothing_main_color', 'clothing_impression', 'clothing_description',
] as const;

const genericFieldKeys = [
  'category',
  'shape',
  'size',
  'main_color',
  'material',
  'surface_texture',
  'condition',
  'signature_feature',
  'function',
  'movement',
  'visual_anchor'
];

// Adopted new-person form defaults (front-end design §2/§6, reference §4.4).
// Never use these when hydrating a saved record or applying imported suggestions.
const newCharacterDefaults: Readonly<DraftRecord> = {
  gender_expression: 'male',
  age_range: 'twenties',
  skin_tone: 'fair',
  first_impression: 'bright_friendly',
  standing_style: 'upright_neat',
  default_expression: 'soft_smile',
};

const newStructuredDraft = (entityType: EntityType): DraftRecord =>
  draftFromRecord(
    entityType === 'character' ? newCharacterDefaults : {},
    entityType === 'character' ? characterFieldKeys : genericFieldKeys,
  );

const genericFieldLabels: Record<string, ScreenTranslationKey> = {
  category: 'screen.characters.genericField.category',
  shape: 'screen.characters.genericField.shape',
  size: 'screen.characters.genericField.size',
  main_color: 'screen.characters.genericField.mainColor',
  material: 'screen.characters.genericField.material',
  surface_texture: 'screen.characters.genericField.surfaceTexture',
  condition: 'screen.characters.genericField.condition',
  signature_feature: 'screen.characters.genericField.signatureFeature',
  function: 'screen.characters.genericField.function',
  movement: 'screen.characters.genericField.movement',
  visual_anchor: 'screen.characters.genericField.visualAnchor'
};

const nonhumanBaseForms = ['dragon', 'wolf', 'spirit', 'robot', 'zombie', 'deity', 'custom'] as const;
const nonhumanSizes = ['tiny', 'small', 'human_scale', 'large', 'enormous'] as const;
const nonhumanMovements = ['bipedal', 'quadruped', 'flying', 'floating', 'slithering', 'custom'] as const;
const nonhumanThreatLevels = ['harmless', 'low', 'medium', 'high', 'catastrophic'] as const;
const genericArtStyles = ['anime', 'semi_realistic', 'manga', 'painterly'] as const;
const objectCategories = ['weapon', 'tool', 'vehicle', 'structure', 'consumable', 'magical', 'custom'] as const;
const objectMaterials = ['metal', 'wood', 'stone', 'crystal', 'organic', 'energy', 'custom'] as const;
const objectSizes = ['small', 'medium', 'large', 'enormous'] as const;

const enumValue = <T extends string>(value: string, allowedValues: readonly T[]): T | undefined => {
  const trimmed = value.trim();
  return allowedValues.includes(trimmed as T) ? (trimmed as T) : undefined;
};

const appendFeature = (features: string[], label: string, value: string): void => {
  const trimmed = value.trim();
  if (trimmed.length > 0) {
    features.push(`${label}: ${trimmed}`);
  }
};

const characterDraftFromStructuredFields = (record: Record<string, unknown>): DraftRecord => {
  const hair = toRecord(record.hair);
  const eyes = toRecord(record.eyes);
  const clothing = toRecord(record.clothing);
  const characterIdentity = toRecord(record.character_identity);
  const proportions = toRecord(record.proportions);
  const faceDetail = toRecord(record.face_detail);
  const hairDetail = toRecord(record.hair_detail);
  const outfitDetail = toRecord(record.outfit_detail);
  const silhouetteKeywords = Array.isArray(characterIdentity.silhouette_keywords)
    ? characterIdentity.silhouette_keywords.filter((entry): entry is string => typeof entry === 'string').join(', ')
    : readString(record, 'silhouette_keywords');
  const aliases = Array.isArray(characterIdentity.aliases)
    ? characterIdentity.aliases.filter((entry): entry is string => typeof entry === 'string').join(', ')
    : readString(record, 'aliases');

  return {
    aliases,
    gender_expression: readString(record, 'gender_expression'),
    age_range: readString(record, 'age_range'),
    skin_tone: readString(record, 'skin_tone'),
    first_impression: readString(record, 'first_impression'),
    standing_style: readString(record, 'standing_style'),
    default_expression: readString(record, 'default_expression'),
    height: readString(record, 'height'),
    build: readString(record, 'build'),
    art_style: readString(record, 'art_style'),
    visual_anchor: readString(characterIdentity, 'visual_anchor') || readString(record, 'visual_anchor'),
    signature_feature: readString(characterIdentity, 'signature_feature') || readString(record, 'signature_feature'),
    silhouette_keywords: silhouetteKeywords,
    distinguishing_features: readString(record, 'distinguishing_features'),
    head_to_body_ratio: readString(proportions, 'head_to_body_ratio') || readString(record, 'head_to_body_ratio'),
    shoulder_width: readString(proportions, 'shoulder_width') || readString(record, 'shoulder_width'),
    leg_length: readString(proportions, 'leg_length') || readString(record, 'leg_length'),
    posture_axis: readString(proportions, 'posture_axis') || readString(record, 'posture_axis'),
    face_shape: readString(record, 'face_shape'),
    eyebrow_shape: readString(record, 'eyebrow_shape'),
    nose_shape: readString(record, 'nose_shape'),
    mouth_shape: readString(record, 'mouth_shape'),
    eye_color: readString(eyes, 'color') || readString(record, 'eye_color'),
    eye_shape: readString(eyes, 'shape') || readString(record, 'eye_shape'),
    eyelid_type: readString(eyes, 'eyelid_type') || readString(record, 'eyelid_type'),
    eye_size: readString(faceDetail, 'eye_size') || readString(record, 'eye_size'),
    eye_angle: readString(faceDetail, 'eye_angle') || readString(record, 'eye_angle'),
    pupil_style: readString(faceDetail, 'pupil_style') || readString(record, 'pupil_style'),
    under_eye_detail: readString(faceDetail, 'under_eye_detail') || readString(record, 'under_eye_detail'),
    mouth_default: readString(faceDetail, 'mouth_default') || readString(record, 'mouth_default'),
    hair_color: readString(hair, 'color') || readString(record, 'hair_color'),
    hair_length: readString(hair, 'length') || readString(record, 'hair_length'),
    hair_style: readString(hair, 'style') || readString(record, 'hair_style'),
    hair_arrangement: readString(hair, 'arrangement') || readString(record, 'hair_arrangement'),
    hair_bangs: readString(hair, 'bangs') || readString(record, 'hair_bangs'),
    hair_front_shape: readString(hairDetail, 'front_shape') || readString(record, 'hair_front_shape'),
    hair_side_hair: readString(hairDetail, 'side_hair') || readString(record, 'hair_side_hair'),
    hair_back_shape: readString(hairDetail, 'back_shape') || readString(record, 'hair_back_shape'),
    clothing_category: readString(clothing, 'category') || readString(record, 'clothing_category'),
    clothing_main_color: readString(clothing, 'main_color') || readString(record, 'clothing_main_color'),
    clothing_impression: readString(clothing, 'impression') || readString(record, 'clothing_impression'),
    collar_shape: readString(outfitDetail, 'collar_shape') || readString(record, 'collar_shape'),
    sleeve_length: readString(outfitDetail, 'sleeve_length') || readString(record, 'sleeve_length'),
    skirt_or_pants_shape: readString(outfitDetail, 'skirt_or_pants_shape') || readString(record, 'skirt_or_pants_shape'),
    clothing_description: readString(clothing, 'description') || readString(record, 'clothing_description'),
    shoes: readString(outfitDetail, 'shoes') || readString(record, 'shoes'),
    socks_or_legwear: readString(outfitDetail, 'socks_or_legwear') || readString(record, 'socks_or_legwear')
  };
};

const genericDraftFromStructuredFields = (record: Record<string, unknown>, entityType: EntityType): DraftRecord => {
  const distinctiveFeatures = readString(record, 'distinctive_features');
  return {
    category: entityType === 'nonhuman' ? readString(record, 'base_form') || readString(record, 'category') : readString(record, 'category'),
    shape: readString(record, 'shape'),
    size: readString(record, 'size'),
    main_color: readString(record, 'main_color'),
    material: readString(record, 'material'),
    surface_texture: readString(record, 'surface_texture'),
    condition: readString(record, 'condition'),
    signature_feature: readString(record, 'signature_feature') || distinctiveFeatures,
    function: readString(record, 'function'),
    movement: readString(record, 'movement'),
    visual_anchor: readString(record, 'visual_anchor')
  };
};

const structuredDraftFromRecord = (record: Record<string, unknown>, entityType: EntityType): DraftRecord =>
  entityType === 'character'
    ? characterDraftFromStructuredFields(record)
    : genericDraftFromStructuredFields(record, entityType);

const styleReferenceFromExtras = (extras: string): Record<string, unknown> | undefined => {
  const parsed = safeParseRecord(extras);
  const styleReference = toRecord(parsed.style_reference);
  const title = readString(styleReference, 'title').trim();
  if (title.length === 0) {
    return undefined;
  }
  return {
    title,
    notes: nullable(readString(styleReference, 'notes'))
  };
};

const toCharacterStructuredFieldsPayload = (draft: DraftRecord, extras: string): Record<string, unknown> => {
  const structuredFields = safeParseRecord(extras);
  assignOrDelete(structuredFields, 'gender_expression', draft.gender_expression ?? '');
  assignOrDelete(structuredFields, 'age_range', draft.age_range ?? '');
  assignOrDelete(structuredFields, 'skin_tone', draft.skin_tone ?? '');
  assignOrDelete(structuredFields, 'first_impression', draft.first_impression ?? '');
  assignOrDelete(structuredFields, 'standing_style', draft.standing_style ?? '');
  assignOrDelete(structuredFields, 'default_expression', draft.default_expression ?? '');
  assignOrDelete(structuredFields, 'face_shape', draft.face_shape ?? '');
  assignOrDelete(structuredFields, 'eyebrow_shape', draft.eyebrow_shape ?? '');
  assignOrDelete(structuredFields, 'nose_shape', draft.nose_shape ?? '');
  assignOrDelete(structuredFields, 'mouth_shape', draft.mouth_shape ?? '');
  assignOrDelete(structuredFields, 'height', draft.height ?? '');
  assignOrDelete(structuredFields, 'build', draft.build ?? '');
  assignOrDelete(structuredFields, 'distinguishing_features', draft.distinguishing_features ?? '');
  assignOrDelete(structuredFields, 'art_style', draft.art_style ?? '');

  const hair = { ...toRecord(structuredFields.hair) };
  assignOrDelete(hair, 'color', draft.hair_color ?? '');
  assignOrDelete(hair, 'length', draft.hair_length ?? '');
  assignOrDelete(hair, 'style', draft.hair_style ?? '');
  assignOrDelete(hair, 'arrangement', draft.hair_arrangement ?? '');
  assignOrDelete(hair, 'bangs', draft.hair_bangs ?? '');
  assignRecordOrDelete(structuredFields, 'hair', hair);

  const eyes = { ...toRecord(structuredFields.eyes) };
  assignOrDelete(eyes, 'color', draft.eye_color ?? '');
  assignOrDelete(eyes, 'shape', draft.eye_shape ?? '');
  assignOrDelete(eyes, 'eyelid_type', draft.eyelid_type ?? '');
  assignRecordOrDelete(structuredFields, 'eyes', eyes);

  const clothingChoices = { ...toRecord(structuredFields.clothing) };
  assignOrDelete(clothingChoices, 'category', draft.clothing_category ?? '');
  assignOrDelete(clothingChoices, 'main_color', draft.clothing_main_color ?? '');
  assignOrDelete(clothingChoices, 'impression', draft.clothing_impression ?? '');
  const clothing = mergeCharacterClothingDescription(
    clothingChoices,
    draft.clothing_description ?? '',
  );
  assignRecordOrDelete(structuredFields, 'clothing', clothing);

  const characterIdentity = { ...toRecord(structuredFields.character_identity) };
  // Aliases are now hidden: do not split a saved name containing commas or trim its identity.
  if (!Array.isArray(characterIdentity.aliases)) {
    assignArrayOrDelete(characterIdentity, 'aliases', draft.aliases ?? '', 12);
  }
  assignOrDelete(characterIdentity, 'visual_anchor', draft.visual_anchor ?? '');
  assignOrDelete(characterIdentity, 'signature_feature', draft.signature_feature ?? '');
  if (!Array.isArray(characterIdentity.silhouette_keywords)) {
    assignArrayOrDelete(characterIdentity, 'silhouette_keywords', draft.silhouette_keywords ?? '', 6);
  }
  assignRecordOrDelete(
    structuredFields,
    'character_identity',
    pickKeys(characterIdentity, [
      'aliases',
      'visual_anchor',
      'signature_feature',
      'silhouette_keywords',
    ]),
  );

  const proportions = { ...toRecord(structuredFields.proportions) };
  assignOrDelete(proportions, 'head_to_body_ratio', draft.head_to_body_ratio ?? '');
  assignOrDelete(proportions, 'shoulder_width', draft.shoulder_width ?? '');
  assignOrDelete(proportions, 'leg_length', draft.leg_length ?? '');
  assignOrDelete(proportions, 'posture_axis', draft.posture_axis ?? '');
  assignRecordOrDelete(
    structuredFields,
    'proportions',
    pickKeys(proportions, [
      'head_to_body_ratio',
      'shoulder_width',
      'leg_length',
      'posture_axis',
    ]),
  );

  const faceDetail = { ...toRecord(structuredFields.face_detail) };
  assignOrDelete(faceDetail, 'eye_size', draft.eye_size ?? '');
  assignOrDelete(faceDetail, 'eye_angle', draft.eye_angle ?? '');
  assignOrDelete(faceDetail, 'pupil_style', draft.pupil_style ?? '');
  assignOrDelete(faceDetail, 'under_eye_detail', draft.under_eye_detail ?? '');
  assignOrDelete(faceDetail, 'mouth_default', draft.mouth_default ?? '');
  assignRecordOrDelete(
    structuredFields,
    'face_detail',
    pickKeys(faceDetail, [
      'eye_size',
      'eye_angle',
      'pupil_style',
      'under_eye_detail',
      'mouth_default',
    ]),
  );

  const hairDetail = { ...toRecord(structuredFields.hair_detail) };
  assignOrDelete(hairDetail, 'front_shape', draft.hair_front_shape ?? '');
  assignOrDelete(hairDetail, 'side_hair', draft.hair_side_hair ?? '');
  assignOrDelete(hairDetail, 'back_shape', draft.hair_back_shape ?? '');
  assignRecordOrDelete(
    structuredFields,
    'hair_detail',
    pickKeys(hairDetail, ['front_shape', 'side_hair', 'back_shape']),
  );

  const outfitDetail = { ...toRecord(structuredFields.outfit_detail) };
  assignOrDelete(outfitDetail, 'collar_shape', draft.collar_shape ?? '');
  assignOrDelete(outfitDetail, 'sleeve_length', draft.sleeve_length ?? '');
  assignOrDelete(outfitDetail, 'skirt_or_pants_shape', draft.skirt_or_pants_shape ?? '');
  assignOrDelete(outfitDetail, 'shoes', draft.shoes ?? '');
  assignOrDelete(outfitDetail, 'socks_or_legwear', draft.socks_or_legwear ?? '');
  assignRecordOrDelete(
    structuredFields,
    'outfit_detail',
    pickKeys(outfitDetail, [
      'collar_shape',
      'sleeve_length',
      'skirt_or_pants_shape',
      'shoes',
      'socks_or_legwear',
    ]),
  );

  const styleReference = styleReferenceFromExtras(extras);
  if (styleReference !== undefined) {
    structuredFields.style_reference = styleReference;
  }

  return pickKeys(structuredFields, [
    'gender_expression',
    'age_range',
    'skin_tone',
    'first_impression',
    'standing_style',
    'default_expression',
    'face_shape',
    'eyebrow_shape',
    'nose_shape',
    'mouth_shape',
    'height',
    'build',
    'hair',
    'eyes',
    'clothing',
    'character_identity',
    'proportions',
    'face_detail',
    'hair_detail',
    'outfit_detail',
    'style_reference',
    'distinguishing_features',
    'art_style',
  ]);
};

const toGenericStructuredFieldsPayload = (entityType: EntityType, draft: DraftRecord): Record<string, unknown> => {
  const structuredFields: Record<string, unknown> = {};
  const features: string[] = [];

  if (entityType === 'nonhuman') {
    const baseForm = enumValue(draft.category ?? '', nonhumanBaseForms);
    const size = enumValue(draft.size ?? '', nonhumanSizes);
    const movement = enumValue(draft.movement ?? '', nonhumanMovements);
    if (baseForm === undefined) appendFeature(features, 'category', draft.category ?? '');
    else structuredFields.base_form = baseForm;
    if (size === undefined) appendFeature(features, 'size', draft.size ?? '');
    else structuredFields.size = size;
    if (movement === undefined) appendFeature(features, 'movement', draft.movement ?? '');
    else structuredFields.movement = movement;
    const threatLevel = enumValue((draft.threat_level ?? ''), nonhumanThreatLevels);
    if (threatLevel !== undefined) structuredFields.threat_level = threatLevel;
    const artStyle = enumValue((draft.art_style ?? ''), genericArtStyles);
    if (artStyle !== undefined) structuredFields.art_style = artStyle;
  } else {
    const category = enumValue(draft.category ?? '', objectCategories);
    const material = enumValue(draft.material ?? '', objectMaterials);
    const size = enumValue(draft.size ?? '', objectSizes);
    if (category === undefined) appendFeature(features, 'category', draft.category ?? '');
    else structuredFields.category = category;
    if (material === undefined) appendFeature(features, 'material', draft.material ?? '');
    else structuredFields.material = material;
    if (size === undefined) appendFeature(features, 'size', draft.size ?? '');
    else structuredFields.size = size;
  }

  appendFeature(features, 'shape', draft.shape ?? '');
  appendFeature(features, 'main_color', draft.main_color ?? '');
  appendFeature(features, 'surface_texture', draft.surface_texture ?? '');
  appendFeature(features, 'condition', draft.condition ?? '');
  appendFeature(features, 'signature_feature', draft.signature_feature ?? '');
  appendFeature(features, 'function', draft.function ?? '');
  if (entityType !== 'nonhuman') {
    appendFeature(features, 'movement', draft.movement ?? '');
  }
  appendFeature(features, 'visual_anchor', draft.visual_anchor ?? '');

  if (features.length > 0) {
    structuredFields.distinctive_features = features.join('\n').slice(0, 500);
  }

  return structuredFields;
};

const toStructuredFieldsPayload = (entityType: EntityType, draft: DraftRecord, extras: string): Record<string, unknown> =>
  entityType === 'character'
    ? toCharacterStructuredFieldsPayload(draft, extras)
    : toGenericStructuredFieldsPayload(entityType, draft);

const visibleEntityDraftFromSnapshot = (
  snapshot: EntityRecord | null,
  newDraft: boolean,
): EntityVisibleDraft => {
  const entityType = snapshot?.entity_type ?? 'character';
  const structuredFields = snapshot === null && newDraft
    ? newStructuredDraft('character')
    : structuredDraftFromRecord(snapshot?.structured_fields ?? {}, entityType);
  const extras = extrasFromRecord(
    snapshot?.structured_fields ?? {},
    entityType === 'character' ? characterFieldKeys : genericFieldKeys,
  );
  return {
    entityType,
    freeDescription: snapshot?.free_description ?? null,
    name: snapshot?.name ?? '',
    promptSupplement: snapshot?.prompt_supplement ?? null,
    structuredFields: toStructuredFieldsPayload(entityType, structuredFields, extras),
  };
};

interface CollapsibleGroupProps {
  title: string;
  defaultCollapsed?: boolean;
  children: React.ReactNode;
}

function CollapsibleGroup({ title, defaultCollapsed = false, children }: CollapsibleGroupProps): React.JSX.Element {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);

  return (
    <View style={styles.group}>
      <Pressable accessibilityLabel={title} accessibilityRole="button" accessibilityState={{ expanded: !collapsed }} onPress={() => setCollapsed((current) => !current)} style={styles.groupHeader}>
        <Text style={styles.groupTitle}>{title}</Text>
        <Text style={styles.groupChevron}>{collapsed ? 'v' : '^'}</Text>
      </Pressable>
      {collapsed ? null : <View style={styles.groupBody}>{children}</View>}
    </View>
  );
}

export interface CharactersScreenProps {
  secondaryActions?: boolean;
  initialStateCandidate?: InitialStateCandidate;
  onReturnToPages?: () => void;
}

export function CharactersScreen({ initialStateCandidate, onReturnToPages, secondaryActions = false }: CharactersScreenProps = {}): React.JSX.Element {
  const navigation = useNavigation<BottomTabNavigationProp<MobileTabParamList>>();
  const queryClient = useQueryClient();
  const { api, hasCapability, language, logout, selection, session, sessionKey, tokens, trackJob, updateSelection } = useAppState();
  const { resolveDirtyEditors, saveDirtyEditors } = useDirtyState();
  const organizationId = selection.organizationId;
  const canEdit = hasCapability('edit_work');
  const paidGenerationBlocked = selection.organizationId === null
    ? session?.personal_credits?.paid_generation_blocked === true
    : session?.organizations.find((organization) => organization.id === selection.organizationId)?.paid_generation_blocked === true;
  const canGenerate = hasCapability('generate') && !paidGenerationBlocked;
  const paidGenerationBlockedReason = paidGenerationBlocked ? t(language, 'shared.error.creditRecoveryRequired') : undefined;
  const canExport = hasCapability('export');
  const [entityType, setEntityType] = useState<EntityType>('character');
  const [entityEditorMode, setEntityEditorMode] = useState<'create' | 'edit'>('create');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [promptSupplement, setPromptSupplement] = useState('');
  const [structuredDraft, setStructuredDraft] = useState<DraftRecord>(() =>
    selection.entityId === null
      ? newStructuredDraft('character')
      : draftFromRecord({}, characterFieldKeys));
  const [structuredExtras, setStructuredExtras] = useState('');
  const [draftResetVersion, setDraftResetVersion] = useState(0);
  const [candidateToken, setCandidateToken] = useState('');
  const [importResult, setImportResult] = useState<string | null>(null);
  const [lastImportedCandidateToken, setLastImportedCandidateToken] = useState<string | null>(null);
  const [lastImportedCandidateEntityId, setLastImportedCandidateEntityId] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [pendingImageImportTarget, setPendingImageImportTarget] = useState<{
    entityId: string;
    workspaceScope: string;
  } | null>(null);
  const imageImportPreparation = useRef<Promise<void> | null>(null);
  const unknownImageImportCreateIntent = useRef<string | null>(null);
  const [localJob, setLocalJob] = useState<{
    id: string;
    resourceId: string;
    scopeKey: string;
    revision: string;
  } | null>(null);
  const [previewImageSources, setPreviewImageSources] = useState<readonly RemoteImageSource[]>([]);
  const [selectedEntityStateId, setSelectedEntityStateId] = useState<string | null>(null);
  const [entityStateDraft, setEntityStateDraft] = useState<EntityStateDraft>(emptyEntityStateDraft);
  const lastSyncedEntityStateId = useRef<string | null>(null);
  const [entityDraftBaseline, setEntityDraftBaseline] = useState<EditorDraftBaseline | null>(null);
  const [entityStale, setEntityStale] = useState(false);
  const [stateEditorResetVersion, setStateEditorResetVersion] = useState(0);
  const [discardedStateCandidate, setDiscardedStateCandidate] = useState<InitialStateCandidate | undefined>(undefined);
  const [characterSuggestions, setCharacterSuggestions] = useState<readonly CharacterSuggestion[]>([]);
  const [selectedCharacterSuggestion, setSelectedCharacterSuggestion] = useState<CharacterSuggestion | null>(null);
  const [characterAutofillResult, setCharacterAutofillResult] = useState<CharacterAutofillResult | null>(null);
  const [characterGenerationTrigger, setCharacterGenerationTrigger] = useState(0);
  const [dirtySaveError, setDirtySaveError] = useState<Error | null>(null);
  const [reloadError, setReloadError] = useState<Error | null>(null);
  const screenScrollRef = useRef<ScrollView | null>(null);
  const [sectionOffsets, setSectionOffsets] = useState({ editor: 0, import: 0 });
  const workspaceContext = useWorkspaceContextSelection();
  const activeWorkId = workspaceContext.selectedWorkId;
  const characterSuggestionScope = JSON.stringify([
    sessionKey,
    organizationId,
    workspaceContext.selectedChapterId,
    workspaceContext.selectedEpisodeId,
  ]);
  const characterSuggestionScopeRef = useRef(characterSuggestionScope);
  useLayoutEffect(() => { characterSuggestionScopeRef.current = characterSuggestionScope; }, [characterSuggestionScope]);
  const draftScope = JSON.stringify([sessionKey, organizationId, activeWorkId, selection.entityId]);
  const draftScopeRef = useRef(draftScope);
  useLayoutEffect(() => { draftScopeRef.current = draftScope; }, [draftScope]);
  const imageImportWorkspaceScope = JSON.stringify([sessionKey, organizationId, activeWorkId]);
  const imageImportWorkspaceScopeRef = useRef(imageImportWorkspaceScope);
  useLayoutEffect(() => { imageImportWorkspaceScopeRef.current = imageImportWorkspaceScope; }, [imageImportWorkspaceScope]);

  const activeFieldKeys = entityType === 'character' ? characterFieldKeys : genericFieldKeys;
  const faceDetailsKey = faceDetailFieldKeys.map((key) => structuredDraft[key] ?? '').join('\u0000');
  const outfitDetailsKey = outfitDetailFieldKeys.map((key) => structuredDraft[key] ?? '').join('\u0000');
  const hasFaceDetails = faceDetailFieldKeys.some((key) => (structuredDraft[key] ?? '').trim().length > 0);
  const hasOutfitDetails = outfitDetailFieldKeys.some((key) => (structuredDraft[key] ?? '').trim().length > 0);

  const entitiesQuery = useInfiniteQuery({
    enabled: activeWorkId !== null,
    queryKey: entitiesInfiniteQueryKey(sessionKey, activeWorkId, organizationId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api.getEntitiesPage(activeWorkId ?? '', {
      organizationId,
      limit: MOBILE_LIST_PAGE_SIZE,
      cursor: pageParam,
    }),
    getNextPageParam: nextCursorFromPage,
  });
  const entities = useMemo(
    () => flattenUniqueRecords(entitiesQuery.data?.pages.map((page) => page.entities) ?? []),
    [entitiesQuery.data?.pages],
  );
  const generationAvailabilityQuery = useQuery({
    queryKey: ['entity-reference-generation-availability', sessionKey],
    queryFn: () => api.getEntityReferenceGenerationAvailability()
  });
  const characterSuggestionCapabilitiesQuery = useQuery({
    enabled: workspaceContext.selectedEpisodeId !== null,
    queryKey: ['character-suggestion-capabilities', sessionKey],
    queryFn: () => api.getCharacterSuggestionCapabilities(),
    retry: false,
  });
  const characterAutofillCapabilitiesQuery = useQuery({
    enabled: workspaceContext.selectedEpisodeId !== null,
    queryKey: ['character-autofill-capabilities', sessionKey],
    queryFn: () => api.getCharacterAutofillCapabilities(),
    retry: false,
  });
  const characterAutofillMutation = useMutation({
    mutationFn: async () => {
      const scope = characterSuggestionScope;
      const chapterId = workspaceContext.selectedChapterId;
      const episodeId = workspaceContext.selectedEpisodeId;
      if (chapterId === null || episodeId === null) {
        throw new Error('Select an episode before saving characters');
      }
      if (!await saveDirtyEditors()) {
        return { result: null, scope };
      }
      const latestEpisodes = await api.getEpisodes(chapterId, organizationId);
      const latestEpisode = latestEpisodes.episodes.find((episode) => episode.id === episodeId);
      if (latestEpisode === undefined) {
        throw new Error('The selected episode is no longer available');
      }
      const result = await api.autofillEpisodeCharacters(episodeId, { version: latestEpisode.version }, organizationId);
      return { result, scope };
    },
    onSuccess: async ({ result, scope }) => {
      if (result === null || characterSuggestionScopeRef.current !== scope) return;
      setCharacterAutofillResult(result);
      await invalidateEntities();
      setCharacterGenerationTrigger((value) => value + 1);
    },
  });
  const appearanceReviewMutation = useMutation({
    mutationFn: async (input: { suggestion: CharacterAppearanceSuggestion; scope: string; organizationId: string | null }) => {
      const { suggestion } = input;
      try {
        const saved = await api.approveCharacterAppearance(suggestion, input.organizationId);
        return { saved, input };
      } catch (error) {
        if (isResourceStaleError(error)) {
          const fresh = await api.getEntity(suggestion.entity_id, input.organizationId);
          if (characterSuggestionScopeRef.current !== input.scope) throw error;
          setCharacterAutofillResult((current) => current?.appearance_review === undefined ? current : ({
            ...current,
            appearance_review: {
              ...current.appearance_review,
              suggestions: current.appearance_review.suggestions.map((item) => item.entity_id === fresh.id
                ? { ...item, expected_updated_at: fresh.updated_at }
                : item),
            },
          }));
          await invalidateEntities();
        }
        throw error;
      }
    },
    onSuccess: async ({ saved, input }) => {
      if (characterSuggestionScopeRef.current !== input.scope) return;
      const { suggestion } = input;
      // Updating the query cache must never hydrate over a locally dirty editor;
      // the existing entity hydration guard retains that draft.
      setCharacterAutofillResult((current) => current?.appearance_review === undefined ? current : ({
        ...current,
        appearance_review: {
          ...current.appearance_review,
          suggestions: current.appearance_review.suggestions
            .filter((item) => item.entity_id !== suggestion.entity_id || item.field !== suggestion.field)
            .map((item) => item.entity_id === saved.id
              ? { ...item, expected_updated_at: saved.updated_at }
              : item),
        },
      }));
      await invalidateEntities();
    },
  });
  const appearanceReviewPendingForCurrentScope = appearanceReviewMutation.isPending &&
    appearanceReviewMutation.variables?.scope === characterSuggestionScope;
  const characterSuggestionsMutation = useMutation({
    mutationFn: async () => {
      const chapterId = workspaceContext.selectedChapterId;
      const episodeId = workspaceContext.selectedEpisodeId;
      if (chapterId === null || episodeId === null) {
        throw new Error('Select an episode before requesting character suggestions');
      }
      const latestEpisodes = await api.getEpisodes(chapterId, organizationId);
      const latestEpisode = latestEpisodes.episodes.find((episode) => episode.id === episodeId);
      if (latestEpisode === undefined) {
        throw new Error('The selected episode is no longer available');
      }
      return api.suggestEpisodeCharacters(episodeId, { version: latestEpisode.version }, organizationId);
    },
    onSuccess: (result) => {
      setCharacterSuggestions(result.characters);
      setSelectedCharacterSuggestion(null);
    },
  });

  const selectedEntityFromList = useMemo(
    () => entities.find((entity) => entity.id === selection.entityId) ?? null,
    [entities, selection.entityId],
  );
  const selectedEntityQuery = useQuery({
    enabled: selection.entityId !== null && selectedEntityFromList === null,
    queryKey: entityDetailQueryKey(sessionKey, selection.entityId, organizationId),
    queryFn: () => api.getEntity(selection.entityId ?? '', organizationId),
  });
  const selectedEntity = selectedEntityFromList ?? selectedEntityQuery.data ?? null;
  const selectedEntityIdRef = useRef(selectedEntity?.id ?? null);
  useLayoutEffect(() => { selectedEntityIdRef.current = selectedEntity?.id ?? null; }, [selectedEntity?.id]);
  const activeServerJobId = useActiveResourceJobId({
    api,
    jobTypes: ['entity_generate'],
    organizationId,
    resourceId: selectedEntity?.id ?? null,
    resourceParam: 'entity_id',
    sessionKey,
  });
  const displayedJobId =
    localJob !== null && localJob.resourceId === selectedEntity?.id
      ? localJob.id
      : activeServerJobId;

  const visibleEntityDraft = useMemo<EntityVisibleDraft>(() => ({
    entityType,
    freeDescription: nullable(description),
    name,
    promptSupplement: nullable(promptSupplement),
    structuredFields: toStructuredFieldsPayload(entityType, structuredDraft, structuredExtras),
  }), [description, entityType, name, promptSupplement, structuredDraft, structuredExtras]);
  const serverEntityDraft = useMemo(
    () => visibleEntityDraftFromSnapshot(selectedEntity, selection.entityId === null),
    [selectedEntity, selection.entityId],
  );
  const entityDraftSync = evaluateEditorDraftBaseline({
    baseline: entityDraftBaseline,
    hasServerSnapshot: selectedEntity !== null || selection.entityId === null,
    localDraftRevision: JSON.stringify(visibleEntityDraft),
    resourceId: selectedEntity?.id ?? null,
    scope: draftScope,
    serverDraftRevision: JSON.stringify(serverEntityDraft),
    serverRevision: selectedEntity?.updated_at ?? null,
  });
  const quoteCopy = assetQuoteMessages(language);
  const entityDraftRevision = JSON.stringify([
    draftScope, draftResetVersion, visibleEntityDraft, lastImportedCandidateToken,
  ]);
  const entityDraftRevisionRef = useRef(entityDraftRevision);
  const autoConfirmedCandidateTokens = useRef(new Set<string>());
  const savedImportedCandidateTokens = useRef(new Set<string>());
  useLayoutEffect(() => { entityDraftRevisionRef.current = entityDraftRevision; }, [entityDraftRevision]);

  const structuredFieldsChanged =
    selectedEntity !== null &&
    (
      JSON.stringify(structuredDraft) !==
        JSON.stringify(
          structuredDraftFromRecord(
            selectedEntity.structured_fields ?? {},
            selectedEntity.entity_type,
          ),
        ) ||
      structuredExtras !==
        extrasFromRecord(
          selectedEntity.structured_fields ?? {},
          selectedEntity.entity_type === 'character'
            ? characterFieldKeys
            : genericFieldKeys,
        )
    );
  const entityDirty = selectedEntity === null
    ? selection.entityId === null && (
        name.trim().length > 0 ||
        description.trim().length > 0 ||
        promptSupplement.trim().length > 0 ||
        structuredExtras.trim().length > 0 ||
        activeFieldKeys.some((key) =>
          (structuredDraft[key] ?? '').trim() !==
          (entityType === 'character' ? newCharacterDefaults[key] ?? '' : ''))
      )
    : entityDraftSync.hasUnsavedChanges;

  const referenceQuery = useQuery({
    enabled: selectedEntity !== null,
    queryKey: entityReferenceSetQueryKey(sessionKey, selectedEntity?.id ?? null, organizationId),
    queryFn: () => api.getEntityReferenceSet(selectedEntity?.id ?? '', organizationId)
  });

  const entityStatesQuery = useQuery({
    enabled: characterContinuityStateUiEnabled && selectedEntity !== null,
    queryKey: entityStatesQueryKey(sessionKey, selectedEntity?.id ?? null, organizationId),
    queryFn: () => api.getEntityStates(selectedEntity?.id ?? '', organizationId),
  });

  const scenesQuery = useQuery({
    enabled:
      characterContinuityStateUiEnabled &&
      workspaceContext.selectedEpisodeId !== null,
    queryKey: scenesQueryKey(sessionKey, workspaceContext.selectedEpisodeId, organizationId),
    queryFn: () => api.getScenes(workspaceContext.selectedEpisodeId ?? '', organizationId),
  });

  const selectedEntityState = useMemo(
    () => entityStatesQuery.data?.entity_states.find((entityState) => entityState.id === selectedEntityStateId) ?? null,
    [entityStatesQuery.data?.entity_states, selectedEntityStateId],
  );

  const entityStateSceneOptions = useMemo<EntityStateSceneOption[]>(() => {
    const scenes = scenesQuery.data?.scenes ?? [];
    const currentScene = entityStateDraft.sceneId === null
      ? null
      : scenes.find((scene) => scene.id === entityStateDraft.sceneId) ?? null;
    const retainedScene = entityStateDraft.sceneId === null || currentScene !== null
      ? []
      : [{
          id: entityStateDraft.sceneId,
          sceneId: entityStateDraft.sceneId,
          label: t(language, "generated.screens.CharactersScreen.linked.scene.in.another.episode.5d80da85"),
        }];
    return [
      {
        id: NO_SCENE_OPTION_ID,
        sceneId: null,
        label: t(language, "generated.screens.CharactersScreen.no.linked.scene.1a565443"),
      },
      ...retainedScene,
      ...scenes.map((scene) => ({
        id: scene.id,
        sceneId: scene.id,
        label: sceneLabel(scene, language),
      })),
    ];
  }, [entityStateDraft.sceneId, language, scenesQuery.data?.scenes]);

  const jobQuery = useQuery({
    enabled: displayedJobId !== null,
    queryKey: jobQueryKey(sessionKey, displayedJobId, organizationId),
    queryFn: () => api.getJob(displayedJobId ?? '', organizationId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'queued' || status === 'processing' ? 2500 : false;
    }
  });

  const imageRequestHeaders = useMemo<ImageRequestHeaders | undefined>(
    () => (tokens === null ? undefined : { Authorization: `Bearer ${tokens.idToken}` }),
    [tokens]
  );

  const activeReferenceCandidate = useMemo(
    () =>
      selectSingleReferenceCandidate({
        importedCandidate:
          lastImportedCandidateToken === null
            ? null
            : { candidate_token: lastImportedCandidateToken, source: 'import' },
        generatedCandidates: extractGeneratedReferenceCandidates(jobQuery.data)
      }),
    [jobQuery.data, lastImportedCandidateToken]
  );

  const blockedPreviewCandidates = Array.isArray(jobQuery.data?.result?.candidates) && jobQuery.data.result.candidates.some((candidate) => typeof candidate === 'object' && candidate !== null && !canDisplayMobileImage(candidate));
  const candidateTokenIsImported = lastImportedCandidateToken !== null && candidateToken.trim() === lastImportedCandidateToken;
  const importedCandidateMatchesEntity =
    selectedEntity !== null && lastImportedCandidateEntityId !== null && lastImportedCandidateEntityId === selectedEntity.id;
  const candidateTokenUsable =
    candidateToken.trim().length > 0 && (!candidateTokenIsImported || importedCandidateMatchesEntity);
  const activeOrganization = session?.organizations.find(
    (organization) => organization.id === organizationId
  );
  const availableCredits =
    organizationId === null
      ? session?.personal_credits?.total_credits ?? null
      : activeOrganization?.total_credits ?? null;
  const hasActivePreviewJob =
    displayedJobId !== null &&
    (jobQuery.data === undefined ||
      jobQuery.data.status === 'queued' ||
      jobQuery.data.status === 'processing');
  const openImagePreview = (sources: readonly RemoteImageSource[]): void => {
    setPreviewImageSources(sources);
  };

  const closeImagePreview = (): void => {
    setPreviewImageSources([]);
  };

  const applyEntitySnapshot = useCallback((snapshot: EntityRecord | null): void => {
    setDraftResetVersion((version) => version + 1);
    setEntityDraftBaseline({
      draftRevision: JSON.stringify(visibleEntityDraftFromSnapshot(snapshot, selection.entityId === null)),
      resourceId: snapshot?.id ?? null,
      scope: draftScopeRef.current,
      serverRevision: snapshot?.updated_at ?? null,
    });
    setEntityEditorMode(snapshot !== null || selection.entityId !== null ? 'edit' : 'create');
    setEntityType(snapshot?.entity_type ?? 'character');
    setName(snapshot?.name ?? '');
    setDescription(snapshot?.free_description ?? '');
    setPromptSupplement(snapshot?.prompt_supplement ?? '');
    setStructuredDraft(snapshot === null && selection.entityId === null
      ? newStructuredDraft('character')
      : structuredDraftFromRecord(snapshot?.structured_fields ?? {}, snapshot?.entity_type ?? 'character'));
    setStructuredExtras(extrasFromRecord(snapshot?.structured_fields ?? {}, snapshot?.entity_type === 'character' ? characterFieldKeys : genericFieldKeys));
    setImportResult(null);
    setLastImportedCandidateToken(null);
    setLastImportedCandidateEntityId(null);
    setCandidateToken('');
    setLocalJob(null);
    setSelectedEntityStateId(null);
    setEntityStateDraft(emptyEntityStateDraft());
    lastSyncedEntityStateId.current = null;
  }, [selection.entityId, setDraftResetVersion, setEntityEditorMode, setEntityType, setName, setDescription, setPromptSupplement,
    setStructuredDraft, setStructuredExtras, setImportResult, setLastImportedCandidateToken,
    setLastImportedCandidateEntityId, setCandidateToken, setLocalJob, setSelectedEntityStateId,
    setEntityStateDraft]);

  useEffect(() => {
    // A null snapshot in the same scope is an existing local draft, not a new
    // initialization request. In particular, clearing defaults must stay cleared.
    if (!entityDraftSync.shouldHydrate) return;
    applyEntitySnapshot(selectedEntity);
  }, [applyEntitySnapshot, draftScope, entityDraftSync.shouldHydrate, selectedEntity]);

  const entityReloadScope = JSON.stringify([sessionKey, organizationId, activeWorkId, selectedEntity?.id ?? null]);
  const entityReloadScopeRef = useRef(entityReloadScope);
  useLayoutEffect(() => { entityReloadScopeRef.current = entityReloadScope; }, [entityReloadScope]);

  useEffect(() => {
    setEntityStale(false);
  }, [selectedEntity?.id]);

  useEffect(() => {
    if (lastSyncedEntityStateId.current === selectedEntityStateId) {
      return;
    }
    lastSyncedEntityStateId.current = selectedEntityStateId;
    setEntityStateDraft(entityStateDraftFromRecord(selectedEntityState));
  }, [selectedEntityState, selectedEntityStateId]);

  const changeEntityType = (nextEntityType: EntityType): void => {
    setEntityType(nextEntityType);
    setStructuredDraft((current) => {
      const nextKeys = nextEntityType === 'character' ? characterFieldKeys : genericFieldKeys;
      const nextDraft = Object.fromEntries(nextKeys.map((key) => [key, current[key] ?? '']));
      // A type round trip within a new form retains edits, including explicit
      // blanks. Payload builders still select only the active entity type's keys.
      return selection.entityId === null ? { ...current, ...nextDraft } : nextDraft;
    });
  };

  useEffect(() => {
    const nextCandidateToken = activeReferenceCandidate?.candidate_token ?? '';
    setCandidateToken((current) => current === nextCandidateToken ? current : nextCandidateToken);
  }, [activeReferenceCandidate?.candidate_token]);

  const setStructuredValue = (key: string, value: string): void => {
    setStructuredDraft((current) => ({ ...current, [key]: value }));
  };

  const invalidateEntities = useCallback(async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: entitiesQueryKey(sessionKey, activeWorkId, organizationId) });
  }, [activeWorkId, organizationId, queryClient, sessionKey]);

  const invalidateReference = useCallback(async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: entityReferenceSetQueryKey(sessionKey, selectedEntity?.id ?? null, organizationId) });
  }, [organizationId, queryClient, selectedEntity?.id, sessionKey]);

  const invalidateEntityStates = async (): Promise<void> => {
    await queryClient.invalidateQueries({
      queryKey: entityStatesQueryKey(sessionKey, selectedEntity?.id ?? null, organizationId),
    });
  };

  const applyCharacterSuggestionAsNewDraft = async (
    suggestion: CharacterSuggestion,
  ): Promise<void> => {
    if (!await resolveDirtyEditors(language)) return;
    if (!await updateSelection({ entityId: null }, { skipDirtyCheck: true })) return;
    const suggestedDraft = draftFromCharacterSuggestion(suggestion);
    setDraftResetVersion((version) => version + 1);
    setEntityEditorMode('create');
    setEntityType(suggestedDraft.entityType);
    setName(suggestedDraft.name);
    setDescription(suggestedDraft.description);
    setPromptSupplement('');
    setStructuredDraft(suggestedDraft.structuredFields);
    setStructuredExtras('');
    setSelectedCharacterSuggestion(suggestion);
  };

  const selectExistingSuggestedCharacter = async (
    entityId: string,
    suggestion: CharacterSuggestion,
  ): Promise<void> => {
    if (!await resolveDirtyEditors(language)) return;
    if (!await updateSelection({ entityId }, { skipDirtyCheck: true })) return;
    setSelectedCharacterSuggestion(suggestion);
  };

  const suggestedExistingCharacters = useMemo(
    () => entities.filter((entity) => characterSuggestions.some(
      (suggestion) => suggestion.status === 'existing' &&
        suggestion.entity_ids.length === 1 &&
        suggestion.entity_ids[0] === entity.id,
    )),
    [characterSuggestions, entities],
  );

  const suggestedStateCandidate = useMemo<InitialStateCandidate | undefined>(() => {
    if (
      selectedEntity === null ||
      selectedCharacterSuggestion?.status !== 'existing' ||
      selectedCharacterSuggestion.entity_ids.length !== 1 ||
      selectedCharacterSuggestion.entity_ids[0] !== selectedEntity.id ||
      selectedCharacterSuggestion.changes.length === 0
    ) return undefined;
    return {
      entityId: selectedEntity.id,
      name: selectedCharacterSuggestion.name,
      description: selectedCharacterSuggestion.changes
        .map((change) => `${change.label}: ${change.description}`)
        .join('\n'),
    };
  }, [selectedCharacterSuggestion, selectedEntity]);

  const toEntityStatePayload = () => ({
    scene_id: entityStateDraft.sceneId,
    costume_note: nullable(entityStateDraft.costumeNote),
    costume_ref_id: null,
    condition_note: nullable(entityStateDraft.conditionNote),
    hair_note: nullable(entityStateDraft.hairNote),
    expression_default: entityStateDraft.expressionDefault.trim() || 'neutral',
    extra_note: nullable(entityStateDraft.extraNote),
  });

  const toEntityPayload = useCallback(() => buildCreateEntityPayload(visibleEntityDraft), [visibleEntityDraft]);

  const toEntityUpdatePayload = () =>
    selectedEntity === null
      ? null
      : buildUpdateEntityPayload({
          ...selectedEntity,
          updated_at: entityDraftBaseline?.scope === draftScope &&
            entityDraftBaseline.resourceId === selectedEntity.id &&
            entityDraftBaseline.serverRevision !== null
            ? entityDraftBaseline.serverRevision
            : selectedEntity.updated_at,
        }, visibleEntityDraft, {
          structuredFieldsChanged,
        });

  const createEntityMutation = useMutation({
    mutationFn: (input?: { expectedImageImportWorkspaceScope?: string; importPayload?: ReturnType<typeof toEntityPayload> }) =>
      api.createEntity(activeWorkId ?? '', input?.importPayload ?? toEntityPayload(), organizationId),
    onSuccess: async (entity, input) => {
      if (
        input?.expectedImageImportWorkspaceScope !== undefined &&
        imageImportWorkspaceScopeRef.current !== input.expectedImageImportWorkspaceScope
      ) return;
      setEntityEditorMode('edit');
      await updateSelection({ entityId: entity.id }, { skipDirtyCheck: true });
      await invalidateEntities();
    }
  });

  const updateEntityMutation = useMutation({
    mutationFn: () => {
      const payload = toEntityUpdatePayload();
      if (selectedEntity === null || payload === null || !hasEntityUpdateChanges(payload)) {
        throw new Error('No character changes to save.');
      }
      return api.updateEntity(selectedEntity.id, payload, organizationId);
    },
    onSuccess: async () => {
      setEntityStale(false);
      await invalidateEntities();
    },
    onError: (error) => {
      if (entityReloadScopeRef.current !== entityReloadScope) return;
      if (isResourceStaleError(error)) {
        setEntityStale(true);
      }
    }
  });

  const deleteEntityMutation = useMutation({
    mutationFn: () => api.deleteEntity(selectedEntity?.id ?? '', organizationId),
    onSuccess: async () => {
      setEntityEditorMode('create');
      await updateSelection({ entityId: null }, { skipDirtyCheck: true });
      await invalidateEntities();
    }
  });
  const saveNewEntityMutation = createEntityMutation.mutateAsync;
  const saveExistingEntityMutation = updateEntityMutation.mutateAsync;

  const requireSavedEntityForImageImport = async (): Promise<void> => {
    if (selectedEntity !== null) return;
    if (imageImportPreparation.current !== null) {
      await imageImportPreparation.current;
      return;
    }
    const originWorkspaceScope = imageImportWorkspaceScope;
    const createIntent = JSON.stringify([originWorkspaceScope, draftResetVersion]);
    const preparation = (async (): Promise<void> => {
      if (!canEdit || activeWorkId === null) {
        throw new Error('A saved character is required before image import.');
      }
      if (unknownImageImportCreateIntent.current === createIntent) {
        await invalidateEntities();
        throw new Error('Character creation may already have completed. The character list was refreshed; select the saved character or start a new character before importing again.');
      }
      const importedName = name.trim().length === 0 ? quoteCopy.importFallbackName : null;
      if (importedName !== null) setName(importedName);
      let created: EntityRecord;
      try {
        created = await createEntityMutation.mutateAsync({
          expectedImageImportWorkspaceScope: originWorkspaceScope,
          ...(importedName === null ? {} : { importPayload: { ...toEntityPayload(), name: importedName } }),
        });
      } catch (error) {
        if (isRetryableRequestError(error)) {
          unknownImageImportCreateIntent.current = createIntent;
          await invalidateEntities();
          throw new Error('Character creation may already have completed. The character list was refreshed; select the saved character or start a new character before importing again.');
        }
        throw error;
      }
      unknownImageImportCreateIntent.current = null;
      if (imageImportWorkspaceScopeRef.current !== originWorkspaceScope) return;
      setPendingImageImportTarget({
        entityId: created.id,
        workspaceScope: originWorkspaceScope,
      });
    })();
    imageImportPreparation.current = preparation;
    try {
      await preparation;
    } finally {
      if (imageImportPreparation.current === preparation) imageImportPreparation.current = null;
    }
  };

  const discardEntityDraft = useCallback((): void => {
    setDraftResetVersion((version) => version + 1);
    setEntityEditorMode(selectedEntity === null ? 'create' : 'edit');
    setEntityType(selectedEntity?.entity_type ?? 'character');
    setName(selectedEntity?.name ?? '');
    setDescription(selectedEntity?.free_description ?? '');
    setPromptSupplement(selectedEntity?.prompt_supplement ?? '');
    setStructuredDraft(
      selectedEntity === null && selection.entityId === null
        ? newStructuredDraft('character')
        : structuredDraftFromRecord(
            selectedEntity?.structured_fields ?? {},
            selectedEntity?.entity_type ?? 'character'
          )
    );
    setStructuredExtras(
      extrasFromRecord(
        selectedEntity?.structured_fields ?? {},
        selectedEntity?.entity_type === 'character' ? characterFieldKeys : genericFieldKeys
      )
    );
    setCandidateToken('');
    setImportResult(null);
    setLastImportedCandidateToken(null);
    setLastImportedCandidateEntityId(null);
    setLocalJob(null);
    setEntityStale(false);
    setDirtySaveError(null);
  }, [
    selectedEntity,
    selection.entityId,
    setDraftResetVersion,
    setCandidateToken,
    setDescription,
    setDirtySaveError,
    setEntityEditorMode,
    setEntityStale,
    setEntityType,
    setImportResult,
    setLastImportedCandidateEntityId,
    setLastImportedCandidateToken,
    setLocalJob,
    setName,
    setPromptSupplement,
    setStructuredDraft,
    setStructuredExtras
  ]);

  const draftSaveIntent = entityDirtySaveIntent({
    dirty: entityDirty,
    selectedEntityId: selectedEntity?.id ?? null,
  });
  const saveEntityDraft = useCallback(async (): Promise<void> => {
    if (draftSaveIntent === null) {
      return;
    }
    setDirtySaveError(null);
    try {
      if (name.trim().length === 0) {
        throw new Error(t(language, "generated.screens.CharactersScreen.enter.a.name.4cb35ca6"));
      }
      if (draftSaveIntent === 'create') {
        if (activeWorkId === null) {
          throw new Error(t(language, "generated.screens.CharactersScreen.select.a.work.first.d7bcfe9f"));
        }
        await saveNewEntityMutation(undefined);
        return;
      }
      await saveExistingEntityMutation();
    } catch (error) {
      if (entityReloadScopeRef.current === entityReloadScope) {
        setDirtySaveError(
          error instanceof Error
            ? error
            : new Error(t(language, "generated.screens.CharactersScreen.unsaved.changes.could.not.be.saved.88963a72"))
        );
      }
      throw error;
    }
  }, [
    activeWorkId,
    draftSaveIntent,
    entityReloadScope,
    language,
    name,
    saveExistingEntityMutation,
    saveNewEntityMutation,
    setDirtySaveError
  ]);

  useDirtyEditorRegistration({
    id: 'character-editor',
    dirty: entityDirty,
    discard: discardEntityDraft,
    save: saveEntityDraft
  });

  const createEntityStateMutation = useMutation({
    mutationFn: () => api.createEntityState(selectedEntity?.id ?? '', toEntityStatePayload(), organizationId),
    onSuccess: async (entityState) => {
      setSelectedEntityStateId(entityState.id);
      await invalidateEntityStates();
    },
  });

  const updateEntityStateMutation = useMutation({
    mutationFn: () =>
      api.updateEntityState(selectedEntity?.id ?? '', selectedEntityStateId ?? '', toEntityStatePayload(), organizationId),
    onSuccess: invalidateEntityStates,
  });

  const generateReferenceMutation = useMutation({
    mutationFn: async (target: AssetQuoteTarget) => {
      if (selectedEntity === null || target.request.target_id !== selectedEntity.id || target.revision !== entityDraftRevisionRef.current || entityStale || !canGenerate) throw new Error('Quote target changed');
      const updatePayload = toEntityUpdatePayload();
      if (
        selectedEntity !== null &&
        name.trim().length > 0 &&
        updatePayload !== null &&
        hasEntityUpdateChanges(updatePayload)
      ) {
        try {
          await api.updateEntity(selectedEntity.id, updatePayload, organizationId);
        } catch (error) {
          if (isResourceStaleError(error)) {
            setEntityStale(true);
          }
          throw error;
        }
      }
      return target;
    }
  });
  const assetQuote = useAssetGenerationQuote({
    api, contextKey: entityReloadScope, organizationId,
    enabled: session?.capabilities?.generation_quotes === true && canGenerate,
    revision: entityDraftRevision,
    prepare: (target) => generateReferenceMutation.mutateAsync(target),
    onAccepted: async (receipt, target, originKey) => {
      if (receipt.job_id === null || originKey !== entityReloadScopeRef.current || target.request.target_id === undefined) return;
      setLocalJob({ id: receipt.job_id, resourceId: target.request.target_id, scopeKey: originKey, revision: target.revision });
      await trackJob(receipt.job_id).catch(() => undefined);
      await Promise.all([invalidateEntities(), queryClient.invalidateQueries({ queryKey: ['session', sessionKey] })]);
    }
  });
  const previewBusy = generateReferenceMutation.isPending || assetQuote.state.phase === 'quoting' || assetQuote.state.phase === 'accepting';

  const confirmReferenceMutation = useMutation({
    mutationFn: () => {
      const confirmation = buildSingleCandidateConfirmation(
        candidateTokenUsable ? candidateToken : ''
      );
      if (confirmation === null) {
        throw new Error('A valid reference candidate is required.');
      }
      return api.confirmEntityReference(
        selectedEntity?.id ?? '',
        {
          ...confirmation,
          prompt_supplement: nullable(promptSupplement)
        },
        organizationId
      );
    },
    onSuccess: async () => {
      setCandidateToken('');
      setLastImportedCandidateToken(null);
      setLastImportedCandidateEntityId(null);
      setPendingImageImportTarget(null);
      unknownImageImportCreateIntent.current = null;
      setLocalJob(null);
      await Promise.all([invalidateEntities(), invalidateReference()]);
    }
  });

  useEffect(() => {
    const candidate = activeReferenceCandidate;
    if (candidate?.source !== 'generated' || selectedEntity === null || !mayAutoConfirmEntityCandidate({ localJob, job: jobQuery.data, entityId: selectedEntity.id, scopeKey: entityReloadScope, revision: entityDraftRevision }) || !candidateTokenUsable || confirmReferenceMutation.isPending || autoConfirmedCandidateTokens.current.has(candidate.candidate_token)) return;
    autoConfirmedCandidateTokens.current.add(candidate.candidate_token);
    confirmReferenceMutation.mutate();
  }, [activeReferenceCandidate, candidateTokenUsable, confirmReferenceMutation, entityDraftRevision, entityReloadScope, jobQuery.data, localJob, selectedEntity]);

  const deleteReferenceMutation = useMutation({
    mutationFn: (refId: string) => api.deleteEntityReference(selectedEntity?.id ?? '', refId, organizationId),
    onSuccess: invalidateReference
  });

  const downloadReferenceMutation = useMutation({
    mutationFn: (refId: string) =>
      downloadAuthenticatedFile({
        path: appendOrganizationQuery(
          `/api/entities/${encodeURIComponent(selectedEntity?.id ?? '')}/reference/${encodeURIComponent(refId)}/image`,
          organizationId
        ),
        filename: `lyra-reference-${refId}.png`,
        tokens,
        mimeType: 'image/png'
      })
  });

  const generationBlockers = buildEntityReferenceGenerationBlockers({
    availableCredits,
    canGenerate,
    entityType,
    featureEnabled:
      generationAvailabilityQuery.data === undefined
        ? null
        : generationAvailabilityQuery.data.enabled,
    hasActiveJob: hasActivePreviewJob,
    importPending: importBusy,
    name,
    selectedEntityId: selectedEntity?.id ?? null
  });

  const recordSectionOffset =
    (section: 'editor' | 'import') =>
    (event: LayoutChangeEvent): void => {
      const nextOffset = event.nativeEvent.layout.y;
      setSectionOffsets((current) =>
        current[section] === nextOffset ? current : { ...current, [section]: nextOffset }
      );
    };

  const scrollToCharacterSection = (section: 'editor' | 'import'): void => {
    screenScrollRef.current?.scrollTo({
      animated: true,
      y: Math.max(0, sectionOffsets[section] - spacing.sm)
    });
  };

  const confirmDeleteEntity = (): void => {
    if (selectedEntity === null) {
      return;
    }

    confirmDestructiveAction({
      language,
      title: t(language, "generated.screens.CharactersScreen.delete.character.7657942c"),
      message: t(language, 'screen.characters.deleteCharacter', {
        entityName: selectedEntity.name
      }),
      onConfirm: () => deleteEntityMutation.mutate()
    });
  };

  const confirmDeleteReference = (refId: string): void => {
    confirmDestructiveAction({
      language,
      title: t(language, "generated.screens.CharactersScreen.delete.reference.image.18162c6a"),
      message: t(language, "generated.screens.CharactersScreen.delete.this.reference.image.this.cannot.09bdc09a"),
      onConfirm: () => deleteReferenceMutation.mutate(refId)
    });
  };

  const switchEntity = (entityId: string): void => {
    if (selection.entityId === entityId) {
      return;
    }
    void (async () => {
      if (!await saveDirtyEditors()) {
        return;
      }
      if (await updateSelection({ entityId }, { skipDirtyCheck: true })) {
        setEntityEditorMode('edit');
      }
    })();
  };

  const beginNewEntityDraft = (): void => {
    const reset = (): void => {
      setDraftResetVersion((version) => version + 1);
      setEntityEditorMode('create');
      setEntityType('character');
      setName('');
      setDescription('');
      setPromptSupplement('');
      setStructuredDraft(newStructuredDraft('character'));
      setStructuredExtras('');
      setCandidateToken('');
      setImportResult(null);
      setLastImportedCandidateToken(null);
      setLastImportedCandidateEntityId(null);
      setPendingImageImportTarget(null);
      setLocalJob(null);
    };
    void (async () => {
      if (!(await resolveDirtyEditors(language))) {
        return;
      }
      await updateSelection({ entityId: null }, { skipDirtyCheck: true });
      reset();
    })();
  };

  const selectEntityPickerOption = (entityId: string): void => {
    if (entityId === NEW_ENTITY_PICKER_ID) {
      beginNewEntityDraft();
      return;
    }
    switchEntity(entityId);
  };

  const reloadStaleEntity = async (): Promise<void> => {
    if (selectedEntity === null || activeWorkId === null) return;
    const applied = await reloadCharacterSnapshot({
      scope: entityReloadScope,
      getCurrentScope: () => entityReloadScopeRef.current,
      load: () => queryClient.fetchQuery({
        queryKey: entityDetailQueryKey(sessionKey, selectedEntity.id, organizationId),
        queryFn: () => api.getEntity(selectedEntity.id, organizationId),
        staleTime: 0
      }),
      apply: (fresh) => {
        applyEntitySnapshot(fresh);
        setStateEditorResetVersion((version) => version + 1);
        setDiscardedStateCandidate(initialStateCandidate);
        setEntityStale(false);
      }
    });
    if (applied) await queryClient.invalidateQueries({ queryKey: entitiesQueryKey(sessionKey, activeWorkId, organizationId) });
  };

  const beginNewEntityStateDraft = (): void => {
    setSelectedEntityStateId(null);
    setEntityStateDraft(emptyEntityStateDraft());
    lastSyncedEntityStateId.current = null;
  };

  const confirmGenerateReference = (): void => {
    if (selectedEntity === null || entityStale || generationBlockers.length > 0) return;
    const target: AssetQuoteTarget = { label: selectedEntity.name, revision: entityDraftRevision, request: {
      operation: 'entity_preview', target_id: selectedEntity.id,
      ...(lastImportedCandidateToken !== null && importedCandidateMatchesEntity ? { source_candidate_token: lastImportedCandidateToken } : {})
    } };
    confirmAction({ language, title: quoteCopy.reviewPreview,
      message: appendAiProviderDisclosure(pageWorkflowMessage(language, 'quoteSaving'), language, 'text'),
      confirmLabel: quoteCopy.title,
      onConfirm: () => { if (entityDraftRevisionRef.current === target.revision) void assetQuote.controller.open(target); }
    });
  };

  useResetOnScopeChange(JSON.stringify([entityReloadScope, selectedEntityStateId]), [
    createEntityMutation.reset,
    updateEntityMutation.reset,
    deleteEntityMutation.reset,
    generateReferenceMutation.reset,
    confirmReferenceMutation.reset,
    deleteReferenceMutation.reset,
    downloadReferenceMutation.reset,
    createEntityStateMutation.reset,
    updateEntityStateMutation.reset,
    () => setDirtySaveError(null),
    () => setReloadError(null)
  ]);
  useResetOnScopeChange(characterSuggestionScope, [
    characterSuggestionsMutation.reset,
    characterAutofillMutation.reset,
    appearanceReviewMutation.reset,
    () => setCharacterSuggestions([]),
    () => setSelectedCharacterSuggestion(null),
    () => setCharacterAutofillResult(null),
  ]);
  const entityStateDirty = JSON.stringify(entityStateDraft) !== JSON.stringify(entityStateDraftFromRecord(selectedEntityState));
  const characterErrors = collectOperationFailures([
    ...(entities.length === 0
      ? [{
          ...operationFailure('loadCharacters', entitiesQuery.error),
          context: { operation: 'loadCharacters' as const, essential: true },
        }]
      : []),
    operationFailure('loadCharacters', selectedEntityQuery.error),
    operationFailure('loadGenerationAvailability', generationAvailabilityQuery.error),
    operationFailure('loadReference', referenceQuery.error),
    operationFailure('loadCharacterStates', entityStatesQuery.error),
    operationFailure('loadScenes', scenesQuery.error),
    operationFailure('loadJob', jobQuery.error),
    operationFailure('createCharacter', createEntityMutation.error, entityDirty ? 'character' : undefined),
    operationFailure('saveCharacter', updateEntityMutation.error, entityDirty ? 'character' : undefined),
    operationFailure('deleteCharacter', deleteEntityMutation.error, entityDirty ? 'character' : undefined),
    operationFailure('prepareReference', generateReferenceMutation.error, entityDirty ? 'character' : undefined),
    operationFailure('confirmReference', confirmReferenceMutation.error),
    operationFailure('deleteReference', deleteReferenceMutation.error),
    operationFailure('downloadReference', downloadReferenceMutation.error),
    operationFailure('createCharacterState', createEntityStateMutation.error, entityStateDirty ? 'characterState' : undefined),
    operationFailure('saveCharacterState', updateEntityStateMutation.error, entityStateDirty ? 'characterState' : undefined),
    operationFailure('loadCharacters', reloadError, entityDirty ? 'character' : undefined),
    operationFailure('saveCharacter', dirtySaveError, entityDirty ? 'character' : undefined)
  ]);

  const typeOptions = entityTypes.map((option) => ({
    value: option.value,
    label: language === 'ja' ? option.labelJa : option.labelEn
  }));
  const refreshCharacters = (): void => {
    void invalidateEntities();
    if (selection.entityId !== null) void selectedEntityQuery.refetch();
    void invalidateReference();
    void invalidateEntityStates();
    void scenesQuery.refetch();
    void generationAvailabilityQuery.refetch();
    void jobQuery.refetch();
  };

  // Import analysis may finish after the editor changes. Only the unchanged
  // draft receives analyzed metadata; the exact uploaded token can still be
  // confirmed explicitly without replacing newer edits.
  const applyImportedEntity = async (
    result: ImportedEntityDetails,
    expectedRevision: string,
    mode: ImportedEntityApplyMode,
  ): Promise<ImportedEntityApplyOutcome> => {
    const entity = selectedEntity;
    const originWorkspaceScope = imageImportWorkspaceScope;
    if (entity === null || imageImportWorkspaceScopeRef.current !== originWorkspaceScope) {
      throw new Error('The imported image no longer belongs to the selected character.');
    }
    if (mode === 'apply-details' && entityDraftRevisionRef.current !== expectedRevision) {
      throw new Error('The character draft changed while the image was analyzed.');
    }

    const nextKeys = entityType === 'character' ? characterFieldKeys : genericFieldKeys;
    const importedStructuredDraft = structuredDraftFromRecord(result.suggested_fields, entityType);
    const importedStructuredExtras = extrasFromRecord(result.suggested_fields, nextKeys);
    const importKey = `${entity.id}:${result.tmp_image_token}`;
    if (mode === 'apply-details' && !savedImportedCandidateTokens.current.has(importKey)) {
      const importedDraft: EntityVisibleDraft = {
        ...visibleEntityDraft,
        promptSupplement: nullable(result.prompt_supplement),
        structuredFields: toStructuredFieldsPayload(entityType, importedStructuredDraft, importedStructuredExtras),
      };
      const updatePayload = buildUpdateEntityPayload(entity, importedDraft, { structuredFieldsChanged: true });
      if (hasEntityUpdateChanges(updatePayload)) await api.updateEntity(entity.id, updatePayload, organizationId);
      savedImportedCandidateTokens.current.add(importKey);
    }

    if (imageImportWorkspaceScopeRef.current !== originWorkspaceScope || selectedEntityIdRef.current !== entity.id) {
      throw new Error('The selected character changed before image confirmation.');
    }
    const confirmation = buildSingleCandidateConfirmation(result.tmp_image_token);
    if (confirmation === null) throw new Error('Imported image candidate is missing.');
    try {
      await api.confirmEntityReference(entity.id, {
        ...confirmation,
        prompt_supplement: nullable(result.prompt_supplement),
      }, organizationId);
    } catch {
      // The endpoint has no idempotency key. A transport/5xx failure may have
      // committed, so the same accepted import must never be submitted again.
      return 'confirmation-unknown';
    }

    if (imageImportWorkspaceScopeRef.current === originWorkspaceScope && selectedEntityIdRef.current === entity.id) {
      if (mode === 'apply-details' && entityDraftRevisionRef.current === expectedRevision) {
        setStructuredDraft(importedStructuredDraft);
        setStructuredExtras(importedStructuredExtras);
        setPromptSupplement(result.prompt_supplement);
        setImportResult(JSON.stringify(result.suggested_fields, null, 2));
      }
      setCandidateToken('');
      setLastImportedCandidateToken(null);
      setLastImportedCandidateEntityId(null);
      setLocalJob(null);
      await Promise.all([invalidateEntities(), invalidateReference()]);
    }
    return 'confirmed';
  };

  const refreshImportedConfirmation = async (): Promise<void> => {
    await Promise.all([invalidateEntities(), invalidateReference()]);
  };

  return (
    <Screen
      onRefresh={refreshCharacters}
      refreshing={entitiesQuery.isFetching || referenceQuery.isFetching}
      scrollViewRef={screenScrollRef}
      title={editorMessage(language, 'charactersTitle')}
    >
      <WorkspaceHierarchyNavigator context={workspaceContext} />
      {!canEdit ? (
        <Notice
          message={t(language, "generated.screens.CharactersScreen.you.can.view.characters.in.this.workspac.f7a74880")}
          tone="info"
        />
      ) : null}
      {activeWorkId === null ? <Notice message={t(language, 'selectWorkFirst')} tone="warning" /> : null}
      {characterErrors.map((failure, index) => (
        <ActionableErrorNotice
          key={`${failure.context.operation}-${index}`}
          actions={{
            characters: () => scrollToCharacterSection('editor'),
            credits: () => {
              void resolveDirtyEditors(language).then((canLeave) => {
                if (canLeave) {
                  navigation.navigate('Account');
                }
              });
            },
            jobs: () => {
              void resolveDirtyEditors(language).then((canLeave) => {
                if (canLeave) {
                  navigation.navigate('Account');
                }
              });
            },
            login: () => {
              void resolveDirtyEditors(language).then((canLeave) => {
                if (canLeave) {
                  void logout();
                }
              });
            },
            retry: refreshCharacters,
            workspace: () => {
              void resolveDirtyEditors(language).then((canLeave) => {
                if (canLeave) {
                  navigation.navigate('Account');
                }
              });
            }
          }}
          context={failure.context}
          error={failure.error}
          language={language}
          retryMode="refresh"
        />
      ))}
      {entityStale ? (
        <View style={styles.buttonRow}>
          <Notice
            message={t(language, "generated.screens.CharactersScreen.your.draft.is.preserved.reloading.the.la.613ed976")}
            tone="warning"
          />
          <PrimaryButton
            label={t(language, "generated.screens.CharactersScreen.reload.latest.state.327b1d0e")}
            onPress={() => {
              confirmStaleDraftReload({
                language, scope: 'character',
                onConfirm: () => {
                  setReloadError(null);
                  void reloadStaleEntity().catch((cause: unknown) => {
                    if (entityReloadScopeRef.current === entityReloadScope) setReloadError(cause instanceof Error ? cause : new Error('Character reload failed'));
                  });
                }
              });
            }}
            variant="secondary"
          />
        </View>
      ) : null}
      {characterAutofillCapabilitiesQuery.data?.enabled === true ? (
        <View style={styles.standaloneAction}>
          <PrimaryButton
            disabled={!canEdit || workspaceContext.selectedChapterId === null || workspaceContext.selectedEpisodeId === null}
            disabledReason={!canEdit ? t(language, 'screen.characters.suggestions.editPermissionRequired') : t(language, 'screen.characters.suggestions.selectEpisodeFirst')}
            label={refreshMessage(language, 'extractCharacters')}
            loading={characterAutofillMutation.isPending}
            onPress={() => characterAutofillMutation.mutate()}
            testID="character-autofill-save-all"
            variant="primary"
          />
          {characterAutofillMutation.error === null ? null : (
            <Notice message={t(language, 'screen.characters.autofill.failed')} tone="warning" />
          )}
          {/* Saved characters remain in the normal portrait grid; this collapsed area only retains reviewable evidence. */}
          {characterAutofillResult === null || (
            characterAutofillResult.skipped_names.length === 0 &&
            (characterAutofillResult.appearance_review?.suggestions.length ?? 0) === 0 &&
            (characterAutofillResult.appearance_review?.unresolved.length ?? 0) === 0
          ) ? null : (
            <Section
              collapsible
              defaultCollapsed
              title={t(language, 'screen.characters.autofill.reviewDetails')}
            >
              {characterAutofillResult.skipped_names.length === 0 ? null : (
                <Text style={styles.caption}>{t(language, 'screen.characters.autofill.skipped', {
                  names: characterAutofillResult.skipped_names.join(language === 'ja' ? '、' : ', '),
                })}</Text>
              )}
              {characterAutofillResult.appearance_review?.suggestions.map((suggestion, index) => (
                <View key={`${suggestion.entity_id}:${suggestion.field}:${suggestion.value}:${suggestion.quote}:${index}`} style={styles.suggestionCard} testID={`appearance-review-${suggestion.entity_id}-${suggestion.field}`}>
                  <Text style={styles.groupTitle}>{suggestion.name}</Text>
                  <Text style={styles.label}>{appearanceReviewFieldLabel(suggestion.field, language)}</Text>
                  <Text style={styles.caption}>{t(language, 'screen.characters.autofill.reviewProposed', {
                    value: appearanceReviewValueLabel(suggestion.field, suggestion.value, language),
                  })}</Text>
                  <Text style={styles.caption}>{t(language, 'screen.characters.autofill.reviewQuote', { quote: suggestion.quote })}</Text>
                  <PrimaryButton
                    disabled={!canEdit || appearanceReviewPendingForCurrentScope}
                    label={t(language, 'screen.characters.autofill.reviewApply')}
                    loading={appearanceReviewPendingForCurrentScope && appearanceReviewMutation.variables?.suggestion === suggestion}
                    onPress={() => appearanceReviewMutation.mutate({ suggestion, scope: characterSuggestionScope, organizationId })}
                    testID={`appearance-review-apply-${suggestion.entity_id}-${suggestion.field}`}
                    variant="secondary"
                  />
                </View>
              ))}
              {characterAutofillResult.appearance_review?.unresolved.map((issue, index) => (
                <View key={`${issue.reason}:${index}`} style={styles.suggestionCard} testID="appearance-review-unresolved">
                  <Text style={styles.label}>{t(language, `screen.characters.autofill.reviewReason.${issue.reason}`)}</Text>
                  <Text style={styles.caption}>{t(language, 'screen.characters.autofill.reviewQuote', { quote: issue.quote })}</Text>
                </View>
              ))}
              {appearanceReviewMutation.error === null || appearanceReviewMutation.variables?.scope !== characterSuggestionScope ? null : (
                <Notice message={t(language, isResourceStaleError(appearanceReviewMutation.error)
                  ? 'screen.characters.autofill.reviewConflict'
                  : 'screen.characters.autofill.reviewFailed')} tone="warning" />
              )}
            </Section>
          )}
        </View>
      ) : characterSuggestionCapabilitiesQuery.data?.enabled === true ? (
        <Section
          collapsible
          persistKey="characters:episode-suggestions"
          subtitle={t(language, 'screen.characters.suggestions.subtitle')}
          title={t(language, 'screen.characters.suggestions.title')}
        >
          <PrimaryButton
            disabled={!canEdit || workspaceContext.selectedChapterId === null || workspaceContext.selectedEpisodeId === null}
            disabledReason={!canEdit ? t(language, 'screen.characters.suggestions.editPermissionRequired') : t(language, 'screen.characters.suggestions.selectEpisodeFirst')}
            label={t(language, 'screen.characters.suggestions.request')}
            loading={characterSuggestionsMutation.isPending}
            onPress={() => characterSuggestionsMutation.mutate()}
            variant="secondary"
          />
          {characterSuggestionsMutation.error === null ? null : (
            <Notice
              message={t(language, 'screen.characters.suggestions.failed')}
              tone="warning"
            />
          )}
          {characterSuggestions.map((suggestion) => {
            const existingId = suggestion.status === 'existing' && suggestion.entity_ids.length === 1
              ? suggestion.entity_ids[0]
              : null;
            return (
              <Pressable
                accessibilityLabel={t(language, 'screen.characters.suggestions.select', { name: suggestion.name })}
                accessibilityRole="button"
                key={`${suggestion.name}:${suggestion.status}:${suggestion.entity_ids.join(',')}`}
                onPress={() => {
                  if (existingId !== null) {
                    void selectExistingSuggestedCharacter(existingId, suggestion);
                    return;
                  }
                  void applyCharacterSuggestionAsNewDraft(suggestion);
                }}
                style={styles.suggestionCard}
              >
                <Text style={styles.groupTitle}>{suggestion.name}</Text>
                <Text style={styles.caption}>{suggestion.name_quote}</Text>
                {suggestion.appearance.map((appearance) => (
                  <Text key={`${appearance.field}:${appearance.value}`} style={styles.caption}>
                    {appearance.value} — {appearance.quote}
                  </Text>
                ))}
              </Pressable>
            );
          })}
          {suggestedExistingCharacters.length === 0 ? null : (
            <CharacterThumbnailPicker
              characters={suggestedExistingCharacters}
              language={language}
              onPreview={(_entityId, sources) => openImagePreview(sources)}
              onSelect={(entityId) => {
                const suggestion = characterSuggestions.find((candidate) =>
                  candidate.status === 'existing' &&
                  candidate.entity_ids.length === 1 &&
                  candidate.entity_ids[0] === entityId,
                );
                if (suggestion !== undefined) void selectExistingSuggestedCharacter(entityId, suggestion);
              }}
              selectedId={selection.entityId}
            />
          )}
        </Section>
      ) : null}
      <Section collapsible persistKey="characters:list" title={editorMessage(language, 'characterList')}>
        <GenerationBatchControls
          api={api}
          beforeQuote={async () => {
            if (!await saveDirtyEditors()) return false;
            if (entityStateDirty) {
              if (selectedEntityStateId === null) await createEntityStateMutation.mutateAsync();
              else await updateEntityStateMutation.mutateAsync();
            }
            return true;
          }}
          canGenerate={canGenerate}
          kind="character_references"
          language={language}
          onCompleted={async () => {
            await Promise.all([invalidateEntities(), invalidateReference(), invalidateEntityStates()]);
          }}
          organizationId={organizationId}
          renderStyles={['color']}
          sessionKey={sessionKey}
          triggerRequest={characterGenerationTrigger}
          continuationPrompt={refreshMessage(language, 'extractImagesQuestion')}
          hideAction
          workId={activeWorkId}
        />
        <View style={styles.rightAlignedAction}>
          <PrimaryButton
            disabled={!canEdit || activeWorkId === null}
            disabledReason={!canEdit ? t(language, "generated.screens.CharactersScreen.editing.permission.is.required.6d3b86ee") : activeWorkId === null ? t(language, "generated.screens.CharactersScreen.select.a.work.first.1219842f") : undefined}
            label={refreshMessage(language, 'createCharacter')}
            onPress={beginNewEntityDraft}
            variant="primary"
          />
        </View>
        <CharacterThumbnailPicker
          characters={entities}
          hasNextPage={entitiesQuery.hasNextPage}
          isFetchingNextPage={entitiesQuery.isFetchingNextPage}
          language={language}
          onEndReached={async () => {
            if (entitiesQuery.hasNextPage && !entitiesQuery.isFetchingNextPage) {
              await entitiesQuery.fetchNextPage();
            }
          }}
          onPreview={(_entityId, sources) => openImagePreview(sources)}
          onSelect={switchEntity}
          selectedId={entityEditorMode === 'create' ? null : selection.entityId}
          key={`character-grid:${entityEditorMode}:${selection.entityId ?? 'new'}`}
        />
        <RecordPicker
          emptyLabel={t(language, 'emptyCharacters')}
          hasNextPage={entitiesQuery.hasNextPage}
          isFetchingNextPage={entitiesQuery.isFetchingNextPage}
          items={[
            {
              id: NEW_ENTITY_PICKER_ID,
              label: '-'
            },
            ...entities.map((entity) => ({
              id: entity.id,
              label: entity.name
            }))
          ]}
          language={language}
          labelForItem={(option) => option.label}
          onEndReached={() => {
            void entitiesQuery.fetchNextPage();
          }}
          onSelect={selectEntityPickerOption}
          selectedId={
            entityEditorMode === 'create'
              ? NEW_ENTITY_PICKER_ID
              : selection.entityId
          }
        />
      </Section>

      <View onLayout={recordSectionOffset('editor')}>
        <Section collapsible persistKey="characters:editor" title={entityEditorMode === 'create' ? editorMessage(language, 'createCharacter') : t(language, "generated.screens.CharactersScreen.character.editor.669746e4")}>
        {selection.entityId !== null && selectedEntity === null ? (
          <Notice
            announce
            message={editorMessage(language, selectedEntityQuery.error == null ? 'characterLoading' : 'characterLoadRequired')}
            tone={selectedEntityQuery.error == null ? 'info' : 'warning'}
          />
        ) : (
        <>
        <FormField label={t(language, 'name')} maxLength={100} onChangeText={setName} value={name} />
        <SegmentedControl onChange={changeEntityType} options={typeOptions} value={entityType} />
        <View
          onLayout={recordSectionOffset('import')}
          style={styles.inlineImport}
        >
          <QuotedEntityImport entityId={selectedEntity?.id ?? null} entityType={entityType} entityName={name} workId={activeWorkId}
            autoStart={pendingImageImportTarget?.workspaceScope === imageImportWorkspaceScope && pendingImageImportTarget.entityId === selectedEntity?.id}
            draftRevision={entityDraftRevision} onBusyChange={setImportBusy} parentBusy={previewBusy || hasActivePreviewJob}
            onAutoStartConsumed={() => setPendingImageImportTarget(null)}
            onRequireSavedEntity={requireSavedEntityForImageImport}
            onApply={applyImportedEntity}
            onRefreshConfirmation={refreshImportedConfirmation} />
          {importResult === null ? null : (
            <Notice message={t(language, "generated.screens.CharactersScreen.suggested.fields.were.applied.to.the.for.1570bad8")} tone="info" />
          )}
        </View>
        <FormField
          help={editorMessage(language, 'additionalHelp')}
          label={editorMessage(language, 'additionalDetails')}
          maxLength={2000}
          multiline
          onChangeText={setDescription}
          value={description}
        />
        {entityType === 'character' ? (
          <>
            <CollapsibleGroup title={refreshMessage(language, 'basicInfo')}>
              <Text style={styles.caption}>{editorMessage(language, 'optionalFields')}</Text>
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.gender.cbf7a6be")} language={language} onChange={(value) => setStructuredValue('gender_expression', value)} options={genderOptions} value={structuredDraft.gender_expression ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.age.range.3bfd3fb9")} language={language} onChange={(value) => setStructuredValue('age_range', value)} options={ageOptions} value={structuredDraft.age_range ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.skin.tone.a4e7759d")} language={language} onChange={(value) => setStructuredValue('skin_tone', value)} options={skinToneOptions} value={structuredDraft.skin_tone ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.first.impression.bb21e31e")} language={language} onChange={(value) => setStructuredValue('first_impression', value)} options={firstImpressionOptions} value={structuredDraft.first_impression ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.standing.style.1bdc1343")} language={language} onChange={(value) => setStructuredValue('standing_style', value)} options={standingStyleOptions} value={structuredDraft.standing_style ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.default.expression.bfd9df1b")} language={language} onChange={(value) => setStructuredValue('default_expression', value)} options={expressionOptions} value={structuredDraft.default_expression ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.height.236db459")} language={language} onChange={(value) => setStructuredValue('height', value)} options={heightOptions} value={structuredDraft.height ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.body.type.fc7291c4")} language={language} onChange={(value) => setStructuredValue('build', value)} options={bodyOptions} value={structuredDraft.build ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.art.style.3dbfd980")} language={language} onChange={(value) => setStructuredValue('art_style', value)} options={artStyleOptions} value={structuredDraft.art_style ?? ''} />
            </CollapsibleGroup>

            <CollapsibleGroup
              defaultCollapsed={!hasFaceDetails}
              key={`face:${selectedEntity?.id ?? 'new'}:${faceDetailsKey}`}
              title={t(language, "generated.screens.CharactersScreen.face.f4d8eb6a")}
            >
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.face.shape.129e8c22")} language={language} onChange={(value) => setStructuredValue('face_shape', value)} options={faceShapeOptions} value={structuredDraft.face_shape ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.eyebrow.shape.0e2aaabf")} language={language} onChange={(value) => setStructuredValue('eyebrow_shape', value)} options={eyebrowShapeOptions} value={structuredDraft.eyebrow_shape ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.nose.shape.aa0c3304")} language={language} onChange={(value) => setStructuredValue('nose_shape', value)} options={noseShapeOptions} value={structuredDraft.nose_shape ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.mouth.shape.5bb52b67")} language={language} onChange={(value) => setStructuredValue('mouth_shape', value)} options={mouthShapeOptions} value={structuredDraft.mouth_shape ?? ''} />
            </CollapsibleGroup>

            <CollapsibleGroup
              defaultCollapsed={!hasFaceDetails}
              key={`eyes:${selectedEntity?.id ?? 'new'}:${faceDetailsKey}`}
              title={refreshMessage(language, 'eyes')}
            >
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.eye.color.bb37815d")} language={language} onChange={(value) => setStructuredValue('eye_color', value)} options={eyeColorOptions} value={structuredDraft.eye_color ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.eye.shape.bed1cf59")} language={language} onChange={(value) => setStructuredValue('eye_shape', value)} options={eyeShapeOptions} value={structuredDraft.eye_shape ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.eyelid.type.e7c5af18")} language={language} onChange={(value) => setStructuredValue('eyelid_type', value)} options={eyelidTypeOptions} value={structuredDraft.eyelid_type ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.eye.size.4ef0e5dd")} language={language} onChange={(value) => setStructuredValue('eye_size', value)} options={eyeSizeOptions} value={structuredDraft.eye_size ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.eye.angle.8d8d89c0")} language={language} onChange={(value) => setStructuredValue('eye_angle', value)} options={eyeAngleOptions} value={structuredDraft.eye_angle ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.pupil.style.684fe07c")} language={language} onChange={(value) => setStructuredValue('pupil_style', value)} options={pupilStyleOptions} value={structuredDraft.pupil_style ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.under.eye.detail.a1b8a2dd")} language={language} onChange={(value) => setStructuredValue('under_eye_detail', value)} options={underEyeDetailOptions} value={structuredDraft.under_eye_detail ?? ''} />
            </CollapsibleGroup>

            <CollapsibleGroup
              defaultCollapsed={(structuredDraft.hair_color ?? '').trim().length === 0}
              key={`hair:${selectedEntity?.id ?? 'new'}:${structuredDraft.hair_color ?? ''}`}
              title={t(language, "generated.screens.CharactersScreen.hair.d1fbc0ef")}
            >
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.hair.color.71cf2ed1")} language={language} onChange={(value) => setStructuredValue('hair_color', value)} options={hairColorOptions} value={structuredDraft.hair_color ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.hair.length.210757f7")} language={language} onChange={(value) => setStructuredValue('hair_length', value)} options={hairLengthOptions} value={structuredDraft.hair_length ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.hair.style.746c37e2")} language={language} onChange={(value) => setStructuredValue('hair_style', value)} options={hairStyleOptions} value={structuredDraft.hair_style ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.hair.arrangement.89c8a64e")} language={language} onChange={(value) => setStructuredValue('hair_arrangement', value)} options={hairArrangementOptions} value={structuredDraft.hair_arrangement ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.bangs.3536fcad")} language={language} onChange={(value) => setStructuredValue('hair_bangs', value)} options={hairBangsOptions} value={structuredDraft.hair_bangs ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.front.shape.f367f4ed")} language={language} onChange={(value) => setStructuredValue('hair_front_shape', value)} options={hairFrontShapeOptions} value={structuredDraft.hair_front_shape ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.side.hair.8ce048dc")} language={language} onChange={(value) => setStructuredValue('hair_side_hair', value)} options={hairSideOptions} value={structuredDraft.hair_side_hair ?? ''} />
              <ChoiceField label={t(language, "generated.screens.CharactersScreen.back.shape.a85f5892")} language={language} onChange={(value) => setStructuredValue('hair_back_shape', value)} options={hairBackShapeOptions} value={structuredDraft.hair_back_shape ?? ''} />
            </CollapsibleGroup>

            <CollapsibleGroup
              defaultCollapsed={!hasOutfitDetails}
              key={`outfit:${selectedEntity?.id ?? 'new'}:${outfitDetailsKey}`}
              title={t(language, "generated.screens.CharactersScreen.outfit.c6a8820c")}
            >
              <CharacterOutfitField
                language={language}
                onChange={(value) =>
                  setStructuredValue('clothing_description', value)
                }
                value={structuredDraft.clothing_description ?? ''}
              />
            </CollapsibleGroup>
          </>
        ) : (
          <>
            <Text style={styles.groupTitle}>{editorMessage(language, 'genericTraits')}</Text>
            {activeFieldKeys.map((key) => (
              <FormField key={key} label={genericFieldLabels[key] === undefined ? key.replace(/_/g, ' ') : t(language, genericFieldLabels[key])} onChangeText={(value) => setStructuredValue(key, value)} value={structuredDraft[key] ?? ''} />
            ))}
          </>
        )}
        <View style={styles.buttonRow}>
          {entityEditorMode === 'create' ? (
            <View style={styles.rightAlignedAction}>
              <PrimaryButton disabled={!canEdit || activeWorkId === null || name.trim().length === 0} disabledReason={!canEdit ? t(language, "generated.screens.CharactersScreen.editing.permission.is.required.6d3b86ee") : activeWorkId === null ? t(language, "generated.screens.CharactersScreen.select.a.work.first.1219842f") : name.trim().length === 0 ? t(language, "generated.screens.CharactersScreen.name.is.required.a58dfb87") : undefined} label={t(language, 'create')} loading={createEntityMutation.isPending} onPress={() => createEntityMutation.mutate(undefined)} variant={secondaryActions ? 'secondary' : 'primary'} />
            </View>
          ) : (
            <>
              <View style={styles.rightAlignedAction}>
                <PrimaryButton disabled={!canEdit || entityStale || selectedEntity === null || name.trim().length === 0 || !entityDirty} disabledReason={!canEdit ? t(language, "generated.screens.CharactersScreen.editing.permission.is.required.6d3b86ee") : entityStale ? t(language, "generated.screens.CharactersScreen.reload.the.latest.state.8874ff96") : selectedEntity === null ? t(language, "generated.screens.CharactersScreen.select.a.character.first.7075de9f") : name.trim().length === 0 ? t(language, "generated.screens.CharactersScreen.name.is.required.a58dfb87") : undefined} label={t(language, 'save')} loading={updateEntityMutation.isPending} onPress={() => updateEntityMutation.mutate()} variant="secondary" />
              </View>
              <PrimaryButton disabled={!canEdit || selectedEntity === null} disabledReason={!canEdit ? t(language, "generated.screens.CharactersScreen.editing.permission.is.required.6d3b86ee") : selectedEntity === null ? t(language, "generated.screens.CharactersScreen.select.a.character.first.7075de9f") : undefined} label={t(language, "generated.screens.CharactersScreen.delete.8deafb71")} loading={deleteEntityMutation.isPending} onPress={confirmDeleteEntity} variant="danger" />
            </>
          )}
        </View>
        </>
        )}
        </Section>
      </View>


      <>
        <PrimaryButton
          disabled={entityStale || generationBlockers.length > 0 || previewBusy}
          disabledReason={paidGenerationBlockedReason ?? (entityStale ? t(language, "generated.screens.CharactersScreen.reload.the.latest.state.8874ff96") : undefined)}
          label={refreshMessage(language, 'inspectCharacter')}
          loading={previewBusy}
          onPress={confirmGenerateReference}
          variant="primary"
        />
        {activeReferenceCandidate === null && (referenceQuery.data?.reference_images.length ?? 0) === 0 ? null : (
          <>
            <ScrollView
              contentContainerStyle={styles.referenceHorizontal}
              horizontal
              showsHorizontalScrollIndicator={false}
            >
              {activeReferenceCandidate === null ? null : (
                <View style={styles.candidateCard}>
                  <ReferenceCandidatePreview
                    candidate={activeReferenceCandidate}
                    fallbackUri={candidateImageUri(selectedEntity?.id ?? null, activeReferenceCandidate.candidate_token, organizationId)}
                    headers={imageRequestHeaders}
                    language={language}
                    onOpen={openImagePreview}
                  />
                  <Text style={styles.caption}>
                    {activeReferenceCandidate.source === 'import'
                      ? t(language, "generated.screens.CharactersScreen.imported.candidate.69aa8c45")
                      : t(language, "generated.screens.CharactersScreen.generated.candidate.e8dea344")}
                  </Text>
                  <Text style={styles.referenceId}>{t(language, "generated.screens.CharactersScreen.pending.confirmation.dbf9672b")}</Text>
                </View>
              )}
          {(referenceQuery.data?.reference_images ?? []).filter(reference => reference.ref_id === referenceQuery.data?.primary_ref_id).map((reference) => {
            const sources =
              selectedEntity === null
                ? []
                : buildEntityReferenceImageSources({
                    apiBaseUrl: config.apiBaseUrl,
                    authorizationHeader:
                      imageRequestHeaders?.Authorization ?? null,
                    entityId: selectedEntity.id,
                    organizationId,
                    reference,
                    revision: referenceQuery.data?.updated_at ?? reference.created_at,
                    sessionKey
                  });
            if (!canDisplayMobileImage(reference)) return <Notice key={reference.ref_id} message={imageAccessNotice(language)} tone="warning" />;
            return (
            <View key={reference.ref_id} style={styles.referenceCard}>
              <ConfirmedReferencePreview
                language={language}
                onOpen={openImagePreview}
                sources={sources}
              />
              <Text style={styles.caption}>{reference.source}</Text>
              <Text style={styles.referenceId}>{t(language, "generated.screens.CharactersScreen.confirmed.reference.c533ad2d")}</Text>
              <Pressable accessibilityRole="button" disabled={!canExport} onPress={() => downloadReferenceMutation.mutate(reference.ref_id)} style={styles.smallLink}>
                <Text style={styles.smallLinkText}>{t(language, "generated.screens.CharactersScreen.save.80b89d5e")}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={!canEdit || deleteReferenceMutation.isPending} onPress={() => confirmDeleteReference(reference.ref_id)} style={styles.smallDangerLink}>
                <Text style={styles.smallDangerLinkText}>{t(language, "generated.screens.CharactersScreen.delete.8deafb71")}</Text>
              </Pressable>
            </View>
            );
          })}
            </ScrollView>
          </>
        )}
        {blockedPreviewCandidates ? <Notice message={imageAccessNotice(language)} tone="warning" /> : null}
        {assetQuote.state.phase === 'unknown' ? <Notice message={quoteCopy.unknown} actionLabel={quoteCopy.title} onAction={() => { if (assetQuote.state.target !== null) void assetQuote.controller.open(assetQuote.state.target); }} tone="warning" /> : null}
        <JobStatusCard
          api={api}
          jobId={displayedJobId}
          language={language}
          organizationId={organizationId}
          onCompleted={async () => {
            await Promise.all([invalidateEntities(), invalidateReference()]);
          }}
          onMissing={async () => {
            setLocalJob((current) => current?.id === displayedJobId ? null : current);
          }}
          sessionKey={sessionKey}
        />
        {candidateTokenIsImported && !importedCandidateMatchesEntity ? (
          <Notice
            message={t(language, "generated.screens.CharactersScreen.this.imported.candidate.is.not.bound.to.5df63d79")}
            tone="warning"
          />
        ) : null}
      </>
      {selectedEntity === null ? null : (
        <EntityStateEditor
          key={`${sessionKey}:${organizationId ?? 'personal'}:${selectedEntity.id}:${JSON.stringify(initialStateCandidate ?? null)}:${stateEditorResetVersion}`}
          entity={selectedEntity}
          parentDirty={entityDirty}
          parentBusy={previewBusy || importBusy || confirmReferenceMutation.isPending || hasActivePreviewJob}
          availableCredits={availableCredits}
          initialCandidate={
            initialStateCandidate === discardedStateCandidate
              ? suggestedStateCandidate
              : (initialStateCandidate ?? suggestedStateCandidate)
          }
          onReturnToPages={onReturnToPages}
        />
      )}
      {characterContinuityStateUiEnabled ? (
        <Section
          collapsible
          persistKey="characters:continuity-states"
          subtitle={t(language, "generated.screens.CharactersScreen.save.appearance.injury.hair.expression.a.c2141b7d")}
          title={t(language, "generated.screens.CharactersScreen.continuity.states.48740dcf")}
        >
        {selectedEntity === null ? (
          <Notice message={t(language, "generated.screens.CharactersScreen.select.a.character.to.view.continuity.st.daadb345")} tone="info" />
        ) : (
          <>
            <RecordPicker
              emptyLabel={t(language, "generated.screens.CharactersScreen.no.saved.continuity.states.04cab054")}
              helperText={t(language, "generated.screens.CharactersScreen.choose.a.saved.state.to.review.its.detai.cfa068cc")}
              items={entityStatesQuery.data?.entity_states ?? []}
              language={language}
              labelForItem={(entityState) => entityStateLabel(entityState, language)}
              onSelect={setSelectedEntityStateId}
              selectedId={selectedEntityStateId}
            />
            {!canEdit ? (
              <Notice
                message={t(language, "generated.screens.CharactersScreen.your.role.can.view.continuity.states.but.23a644a4")}
                tone="info"
              />
            ) : (
              <>
                <PrimaryButton
                  label={t(language, "generated.screens.CharactersScreen.new.continuity.state.b05dbb62")}
                  onPress={beginNewEntityStateDraft}
                  variant="secondary"
                />
                <Text style={styles.label}>{t(language, "generated.screens.CharactersScreen.linked.scene.fd25b85a")}</Text>
                <RecordPicker
                  emptyLabel={t(language, "generated.screens.CharactersScreen.select.a.scene.2d324a16")}
                  helperText={
                    workspaceContext.selectedEpisodeId === null
                      ? t(language, "generated.screens.CharactersScreen.select.an.episode.in.the.current.work.to.95fb116b")
                      : t(language, "generated.screens.CharactersScreen.only.scenes.in.the.current.work.and.epis.e19258a4")
                  }
                  items={entityStateSceneOptions}
                  language={language}
                  labelForItem={(option) => option.label}
                  onSelect={(optionId) => {
                    const option = entityStateSceneOptions.find((candidate) => candidate.id === optionId);
                    setEntityStateDraft((current) => ({ ...current, sceneId: option?.sceneId ?? null }));
                  }}
                  selectedId={entityStateDraft.sceneId ?? NO_SCENE_OPTION_ID}
                />
                <FormField
                  label={t(language, "generated.screens.CharactersScreen.costume.570639c7")}
                  maxLength={2000}
                  multiline
                  onChangeText={(value) => setEntityStateDraft((current) => ({ ...current, costumeNote: value }))}
                  value={entityStateDraft.costumeNote}
                />
                <FormField
                  label={t(language, "generated.screens.CharactersScreen.condition.or.injury.74dd8c28")}
                  maxLength={2000}
                  multiline
                  onChangeText={(value) => setEntityStateDraft((current) => ({ ...current, conditionNote: value }))}
                  value={entityStateDraft.conditionNote}
                />
                <FormField
                  label={t(language, "generated.screens.CharactersScreen.hair.state.ee902ab9")}
                  maxLength={2000}
                  multiline
                  onChangeText={(value) => setEntityStateDraft((current) => ({ ...current, hairNote: value }))}
                  value={entityStateDraft.hairNote}
                />
                <FormField
                  label={t(language, "generated.screens.CharactersScreen.default.expression.bfd9df1b")}
                  maxLength={100}
                  onChangeText={(value) => setEntityStateDraft((current) => ({ ...current, expressionDefault: value }))}
                  value={entityStateDraft.expressionDefault}
                />
                <FormField
                  label={t(language, "generated.screens.CharactersScreen.additional.notes.eaab6b21")}
                  maxLength={2000}
                  multiline
                  onChangeText={(value) => setEntityStateDraft((current) => ({ ...current, extraNote: value }))}
                  value={entityStateDraft.extraNote}
                />
                <PrimaryButton
                  disabled={entityStateDraft.expressionDefault.trim().length === 0}
                  disabledReason={t(language, "generated.screens.CharactersScreen.enter.a.default.expression.8c8a9f52")}
                  label={selectedEntityStateId === null ? t(language, "generated.screens.CharactersScreen.save.state.16ffde3c") : t(language, "generated.screens.CharactersScreen.update.state.dd1b42b7")}
                  loading={createEntityStateMutation.isPending || updateEntityStateMutation.isPending}
                  onPress={() => {
                    if (selectedEntityStateId === null) {
                      createEntityStateMutation.mutate();
                      return;
                    }
                    updateEntityStateMutation.mutate();
                  }}
                />
              </>
            )}
          </>
        )}
        </Section>
      ) : null}
      <AssetGenerationQuoteDialog state={assetQuote.state} language={language} canAccept={assetQuote.controller.canAccept()}
        onAccept={() => { void assetQuote.controller.accept(); }} onClose={() => assetQuote.controller.close()}
        onReconcile={() => { void assetQuote.controller.reconcile(); }}
        onRequote={confirmGenerateReference} onSelectRenderStyle={style => { const target = assetQuote.state.target; if (target !== null && target.request.operation !== 'entity_import_analysis') void assetQuote.controller.open({ ...target, request: { ...target.request, render_style: style } }); }} />
      <ImagePreviewModal contentId={selectedEntity?.id} language={language} onClose={closeImagePreview} sources={previewImageSources} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  caption: {
    ...textStyles.caption
  },
  standaloneAction: {
    marginBottom: spacing.md
  },
  candidateCard: {
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
    padding: spacing.sm,
    width: 160
  },
  candidateCardSelected: {
    borderColor: colors.primary,
    borderWidth: 2
  },
  candidateImage: {
    aspectRatio: 0.72,
    backgroundColor: colors.field,
    borderRadius: 6,
    width: '100%'
  },
  candidateImageError: {
    alignItems: 'center',
    aspectRatio: 0.72,
    backgroundColor: colors.field,
    borderRadius: 6,
    justifyContent: 'center',
    padding: spacing.sm,
    width: '100%'
  },
  suggestionCard: {
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
    padding: spacing.sm
  },
  group: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
    gap: spacing.sm,
    paddingTop: spacing.sm
  },
  groupBody: {
    gap: spacing.md
  },
  groupChevron: {
    color: colors.primary,
    fontSize: 16,
    fontWeight: '700',
    lineHeight: 21
  },
  groupHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.sm,
    justifyContent: 'space-between',
    minHeight: 44
  },
  groupTitle: {
    ...textStyles.body,
    flex: 1,
    minWidth: 0,
    color: colors.primary,
    fontWeight: '700'
  },
  inlineImport: {
    borderTopColor: colors.controlBorder,
    borderTopWidth: 1,
    gap: spacing.sm,
    paddingTop: spacing.md
  },
  label: {
    ...textStyles.caption,
    color: colors.ink,
    fontWeight: '700'
  },
  referenceCard: {
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
    padding: spacing.sm,
    width: 160
  },
  referenceHorizontal: {
    gap: spacing.sm
  },
  referenceId: {
    ...textStyles.caption,
    color: colors.ink
  },
  referenceImage: {
    aspectRatio: 0.72,
    backgroundColor: colors.field,
    borderRadius: 6,
    width: '100%'
  },
  rightAlignedAction: {
    alignItems: 'flex-end',
    width: '100%'
  },
  result: {
    backgroundColor: 'rgba(16, 16, 16, 0.82)',
    borderColor: colors.border,
    borderRadius: 8,
    borderWidth: 1,
    gap: spacing.sm,
    padding: spacing.md
  },
  smallLink: {
    borderColor: colors.border,
    borderRadius: 6,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs
  },
  smallLinkText: {
    ...textStyles.caption,
    color: colors.primary,
    fontWeight: '700',
    textAlign: 'center'
  },
  selectedCandidateText: {
    color: colors.ink
  },
  smallDangerLink: {
    borderColor: 'rgba(244, 67, 54, 0.38)',
    borderRadius: 6,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs
  },
  smallDangerLinkText: {
    ...textStyles.caption,
    color: colors.danger,
    fontWeight: '700',
    textAlign: 'center'
  }
});
