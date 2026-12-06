import { CREDIT_COSTS } from './credits.js';

export const THINKING_MODE_THRESHOLDS = {
  MAX_ENTITIES_FOR_STANDARD: 4,
  MAX_PANELS_FOR_STANDARD: 8,
} as const;

export const PAGE_GENERATION_QUALITY = {
  INITIAL: 'medium',
  REGENERATE: 'medium',
} as const;

export const PAGE_GENERATION_CREDIT_COSTS = {
  standard: CREDIT_COSTS.PAGE_GENERATION_STANDARD,
  thinking: CREDIT_COSTS.PAGE_GENERATION_THINKING,
  regenerate: CREDIT_COSTS.PAGE_REGENERATION,
} as const;

// Pricing is based on the page image request, with extra margin protection for
// reference-heavy pages because each attached entity reference adds image input cost.
export const PAGE_GENERATION_REFERENCE_BILLING = {
  INCLUDED_REFERENCE_COUNT: 3,
  EXTRA_CREDIT_PER_REFERENCE: 1,
} as const;

export function calculatePageGenerationCreditCost(referenceCount: number): number {
  const extraReferenceCount = Math.max(
    0,
    referenceCount - PAGE_GENERATION_REFERENCE_BILLING.INCLUDED_REFERENCE_COUNT,
  );

  return PAGE_GENERATION_CREDIT_COSTS.standard +
    extraReferenceCount * PAGE_GENERATION_REFERENCE_BILLING.EXTRA_CREDIT_PER_REFERENCE;
}

export const PAGE_GENERATION_STALE_AFTER_MS = 20 * 60 * 1000;
export const ENTITY_GENERATION_STALE_AFTER_MS = 20 * 60 * 1000;
export const EPISODE_LONG_JOB_STALE_AFTER_MS = 45 * 60 * 1000;
export const GENERATION_RECOVERY_BATCH_LIMIT = 100;
export const IMAGE_GENERATION_OPENAI_MAX_RETRIES = 1;

export const PAGE_GENERATION_INPUT_IMAGE_LIMITS = {
  MAX_ENTITY_REFERENCE_IMAGES: 12,
} as const;

export const PAGE_GENERATION_MONOCHROME_MAX_INPUT_PIXELS = 50_000_000;

export const DEFAULT_GENERATION_ACTIVE_JOB_LIMITS = {
  PER_USER: 2,
  GLOBAL: 10,
} as const;

export const MAX_PRODUCTION_GENERATION_ACTIVE_JOB_LIMITS = {
  PER_USER: 5,
  GLOBAL: 50,
} as const;

export const EPISODE_LONG_JOB_ACTIVE_JOB_TYPES = [
  'episode_story_autofill',
  'episode_page_skeleton',
] as const;

export const DEFAULT_EPISODE_LONG_JOB_ACTIVE_JOB_LIMITS = {
  PER_USER: 1,
  GLOBAL: 5,
} as const;

export const MAX_PRODUCTION_EPISODE_LONG_JOB_ACTIVE_JOB_LIMITS = {
  PER_USER: 2,
  GLOBAL: 20,
} as const;

export const PAGE_PROMPT_COMPILER_OPENAI_MODEL = 'gpt-5.4-mini';
export const PAGE_PROMPT_COMPILER_MAX_TOKENS = 900;
export const PAGE_PROMPT_COMPILER_VERSION = 'page_prompt_v6';
// Includes the final layout/style constraints and optional internal plan.
export const PAGE_IMAGE_PROMPT_MAX_CHARACTERS = 32_000;

export const PAGE_SCENE_AUDIT_MODEL = 'gpt-5.4-mini';
export const PAGE_SCENE_AUDIT_MAX_TOKENS = 1600;
export const PAGE_SCENE_AUDIT_VERSION = 'pre_render_scene_v2';
export const PAGE_SCENE_AUDIT_MAX_DIRECTIVES = 12;
export const PAGE_SCENE_AUDIT_MAX_BRIEF_CHARACTERS = 64_000;
export const PAGE_SCENE_AUDIT_MAX_INPUT_IMAGES = 13;
export const PAGE_SCENE_AUDIT_TIMEOUT_MS = 90_000;
// The page worker owns the shared two-attempt audit/render budget.
export const PAGE_SCENE_AUDIT_MAX_RETRIES = 1;

export const STYLE_REFERENCE_COMPILER_OPENAI_MODEL = 'gpt-5.4-mini';
export const STYLE_REFERENCE_COMPILER_MAX_TOKENS = 500;
export const STYLE_REFERENCE_COMPILER_VERSION = 'style_ref_v3';

// Generated story text has a tighter reading-load limit than manual dialogue editing (20).
export const EPISODE_PAGE_PLAN_MAX_DIALOGUE_LINES_PER_PANEL = 4;

export const PAGE_AUTOFILL_COMPILER_OPENAI_MODEL = 'gpt-4o-2024-08-06';
export const PAGE_AUTOFILL_COMPILER_MAX_TOKENS = 1200;
export const PAGE_AUTOFILL_COMPILER_VERSION = 'page_autofill_v14';

export const EPISODE_PAGE_PLAN_COMPILER_OPENAI_MODEL = 'gpt-5';
export const EPISODE_PAGE_PLAN_COMPILER_MAX_TOKENS = 24000;
export const EPISODE_PAGE_PLAN_COMPILER_VERSION = 'episode_page_plan_v25';
// Two capped panel-order arrays, fixed IDs and relation metadata; no response prose.
export const EPISODE_PAGE_PLAN_MAX_PLACEMENT_CORRECTION_BYTES = 1_024;
// Matches the persisted story_full_draft API character limit.
export const EPISODE_FULL_STORY_DRAFT_MAX_CHARS = 8_000;
export const EPISODE_PLAN_SOURCE_REVIEW_MAX_UNITS = 256;
export const EPISODE_PLAN_SOURCE_REVIEW_MAX_DISPLAY_CHARS = 8_000;
export const EPISODE_PLAN_SOURCE_REVIEW_MAX_FIELDS = 1_024;
export const EPISODE_PLAN_SOURCE_REVIEW_FIELD_DISPLAY_MAX_CHARS = 40_000;
export const EPISODE_PLAN_SOURCE_REVIEW_MAX_EVIDENCE = 4;
export const EPISODE_PLAN_SOURCE_REVIEW_MAX_COUNTER_EVIDENCE = 2;
// Bounds the comparison sidecar; the complete audit still shares the existing
// output/reasoning budget and must complete in actual provider verification.
export const EPISODE_PLAN_SOURCE_REVIEW_RESPONSE_MAX_CHARS = 16_000;

export const EPISODE_BEAT_PLAN_COMPILER_OPENAI_MODEL = 'gpt-5';
export const EPISODE_BEAT_PLAN_COMPILER_MAX_TOKENS = 32_000;
export const EPISODE_BEAT_PLAN_COVERAGE_MAX_ATTEMPTS = 2;
export const EPISODE_BEAT_PLAN_COMPILER_VERSION = 'episode_beat_plan_v11';
export const EPISODE_BEAT_PLAN_OUTLINE_COMPILER_VERSION = 'episode_beat_outline_v6';
// Source extraction is partitioned before a paid call. A multi-page request must
// stay within four pages and forty nonblank units. A single page is indivisible
// and retains the prior input and canonical-output ceilings even when it contains
// over forty units. The strict provider wire has its own separately bounded ceiling.
export const EPISODE_SOURCE_REQUIREMENT_COMPILER_MAX_PAGES_PER_PACK = 4;
export const EPISODE_SOURCE_REQUIREMENT_COMPILER_MAX_NONBLANK_UNITS_PER_MULTI_PAGE_PACK = 40;
// v11 invalidates source-extraction cache identity because each provider obligation
// is now one strict object before lossless conversion to the canonical arrays.
export const EPISODE_SOURCE_REQUIREMENT_COMPILER_VERSION = 'episode_source_requirements_v11';
export const EPISODE_SOURCE_REQUIREMENT_COMPILER_DEFAULT_REASONING_EFFORT: 'low' = 'low';
export const EPISODE_SOURCE_REQUIREMENT_COMPILER_MAX_INPUT_BYTES = 32_768;
export const EPISODE_SOURCE_REQUIREMENT_COMPILER_MAX_RECORD_BYTES = 315;
export const EPISODE_SOURCE_REQUIREMENT_COMPILER_MAX_WIRE_OUTPUT_BYTES = 32_768;

export const EPISODE_PLAN_AUDIT_COMPILER_OPENAI_MODEL = 'gpt-5';
export const EPISODE_PLAN_AUDIT_COMPILER_MAX_TOKENS = 20_000;
export const EPISODE_PLAN_AUDIT_COMPILER_MAX_ATTEMPTS = 2;
export const EPISODE_PLAN_AUDIT_COMPILER_VERSION = 'episode_plan_audit_v32';

export const PAGE_GENERATION_PLANNER_MAX_TOKENS = 700;
export const PAGE_GENERATION_INTERNAL_PLAN_MAX_CHARS = 1200;
