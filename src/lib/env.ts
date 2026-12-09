import 'dotenv/config';
import { z } from 'zod';
import {
  DEFAULT_EPISODE_LONG_JOB_ACTIVE_JOB_LIMITS,
  DEFAULT_GENERATION_ACTIVE_JOB_LIMITS,
} from '../domain/constants/generation.js';

const envSchema = z.object({
  APP_ENV: z.enum(['development', 'test', 'staging', 'production']).optional(),
  LYRA_PERSISTENCE_PROFILE: z.enum(['canonical', 'legacy_2debe_v1']).default('canonical'),
  STAGING_RESOURCE_ISOLATION_ATTESTED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  STAGING_PRODUCTION_RESOURCE_DENYLIST: z.string().min(1).optional(),
  STAGING_SECRET_SOURCE_ID: z.string().min(1).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1).default('postgres://postgres:postgres@localhost:5432/lyra'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  DATABASE_SSL_MODE: z.enum(['disable', 'require']).default(process.env.NODE_ENV === 'production' ? 'require' : 'disable'),
  DATABASE_SSL_CA_FILE: z.string().min(1).optional(),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).max(600_000).default(30_000),
  DATABASE_QUERY_TIMEOUT_MS: z.coerce.number().int().min(0).max(600_000).default(30_000),
  CORS_ALLOWED_ORIGINS: z.string().min(1).optional(),
  WEB_STATIC_DIR: z.string().min(1).optional(),
  AUTO_RUN_MIGRATIONS: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? process.env.NODE_ENV !== 'production' : value === 'true')),
  APP_PUBLIC_URL: z.string().url().default('http://localhost:5173'),
  EMAIL_PROVIDER: z.enum(['disabled', 'ses']).default('disabled'),
  INVITATION_EMAIL_ENABLED: z.string().optional().transform((value) => value === 'true'),
  SES_FROM_EMAIL: z.string().email().optional(),
  SES_CONFIGURATION_SET: z.string().min(1).optional(),
  AWS_REGION: z.string().min(1).optional(),
  SQS_QUEUE_URL_GENERATION: z.string().url().optional(),
  GENERATION_WORKER_WARM_ENABLED: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  GENERATION_WORKER_SCALABLE_RESOURCE_ID: z.string().max(200).regex(/^service\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/).optional(),
  SQS_GENERATION_VISIBILITY_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(43_200).optional(),
  SQS_GENERATION_MAX_NUMBER_OF_MESSAGES: z.coerce.number().int().min(1).max(10).default(1),
  EPISODE_EXPORT_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  SQS_QUEUE_URL_EXPORT: z.string().url().optional(),
  SQS_EXPORT_VISIBILITY_TIMEOUT_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(43_200)
    .optional(),
  SQS_EXPORT_MAX_NUMBER_OF_MESSAGES: z.coerce
    .number()
    .int()
    .min(1)
    .max(10)
    .default(1),
  WORK_DELETION_ENABLED: z.string().optional().transform(value => value === 'true'),
  WORK_DELETION_RECOVERY_INTERVAL_MS: z.coerce.number().int().min(5000).max(3600000).default(15000),
  WORK_DELETION_RECOVERY_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(2),
  S3_BUCKET_IMAGES: z.string().min(1).optional(),
  IMAGE_DELIVERY_MODE: z.enum(['cloudfront_signed', 's3_presigned']).default('cloudfront_signed'),
  IMAGES_CDN_BASE_URL: z.string().optional(),
  IMAGE_CDN_SIGNING_ENABLED: z.string().optional().transform((value) => value === 'true'),
  CLOUDFRONT_KEY_PAIR_ID: z.string().min(1).optional(),
  CLOUDFRONT_PRIVATE_KEY: z.string().min(1).optional(),
  CLOUDFRONT_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(300),
  ORIGIN_GUARD_HEADER_NAME: z.string().min(1).optional(),
  ORIGIN_GUARD_HEADER_VALUE: z.string().min(1).optional(),
  S3_PRESIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(3_600).default(300),
  REFERENCE_CANDIDATE_TOKEN_SECRET: z.string().min(32).optional(),
  LOCAL_FILE_STORAGE_DIR: z.string().min(1).optional(),
  LOCAL_ASSET_BASE_URL: z.string().url().optional(),
  OPENAI_EPISODE_TEXT_PROFILE: z.enum(['legacy', 'balanced_v1', 'balanced_v2']).default('legacy'),
  OPENAI_API_KEY: z.string().min(1).optional(),
  OPENAI_IMAGE_MODEL: z.string().min(1).default('gpt-image-2'),
  OPENAI_IMAGE_SUNBURST_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  GENERATION_QUOTES_ENABLED: z.string().optional().transform((value) => value === 'true'),
  GENERATION_BATCHES_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  // Additive admission only. Runtime guards require attested 059/060 and a
  // dedicated queue before this can enable any route or worker.
  WORK_CHAT_AGENT_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  WORK_CHAT_AGENT_DRAIN_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  WORK_CHAT_AGENT_QUEUE_URL: z.string().url().optional(),
  ORIHIME_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  ORIHIME_DRAIN_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  ORIHIME_CREDIT_REVENUE_FLOOR_MICRO_JPY: z.string().regex(/^[1-9][0-9]{0,14}$/u).optional(),
  ORIHIME_PROVIDER_FX_MICRO_JPY_PER_USD: z.string().regex(/^[1-9][0-9]{0,14}$/u).optional(),
  ORIHIME_PROVIDER_SURCHARGE_BPS: z.coerce.number().int().min(0).max(10_000).default(0),
  ORIHIME_PRICING_VERSION: z.string().min(1).max(100).optional(),
  ORIHIME_PRICING_VERIFIED_AT: z.string().datetime({ offset: true }).optional(),
  ORIHIME_PRICING_VALID_UNTIL: z.string().datetime({ offset: true }).optional(),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  OPENAI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600000).default(300000),
  LOCAL_IMAGE_FALLBACK_ENABLED: z.string().optional().transform((value) => value === 'true'),
  LLM_PAGE_PROMPT_COMPILER_ENABLED: z.string().optional().transform((value) => value === 'true'),
  LLM_ENTITY_REFERENCE_PROMPT_COMPILER_ENABLED: z.string().optional().transform((value) => value === 'true'),
  LLM_PAGE_GENERATION_PLANNER_ENABLED: z.string().optional().transform((value) => value === 'true'),
  LLM_PAGE_SCENE_AUDIT_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  EPISODE_PAGE_PLAN_CONTINUITY_V3_ENABLED: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? true : value === 'true')),
  EPISODE_PAGE_PLAN_ADAPTIVE_PACKING_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  EPISODE_PLAN_INLINE_REPAIR_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  EPISODE_STORY_AUTOFILL_CANCELLATION_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  EPISODE_STATE_AUTOFILL_V1_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  EPISODE_STATE_AUTOFILL_DEFAULT_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  GENERATION_JOB_CANCELLATION_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  GENERATION_USER_ACTIVE_JOB_LIMIT: z.coerce
    .number()
    .int()
    .min(1)
    .default(DEFAULT_GENERATION_ACTIVE_JOB_LIMITS.PER_USER),
  GENERATION_GLOBAL_ACTIVE_JOB_LIMIT: z.coerce
    .number()
    .int()
    .min(1)
    .default(DEFAULT_GENERATION_ACTIVE_JOB_LIMITS.GLOBAL),
  EPISODE_LONG_JOB_USER_ACTIVE_JOB_LIMIT: z.coerce
    .number()
    .int()
    .min(1)
    .default(DEFAULT_EPISODE_LONG_JOB_ACTIVE_JOB_LIMITS.PER_USER),
  EPISODE_LONG_JOB_GLOBAL_ACTIVE_JOB_LIMIT: z.coerce
    .number()
    .int()
    .min(1)
    .default(DEFAULT_EPISODE_LONG_JOB_ACTIVE_JOB_LIMITS.GLOBAL),
  GENERATION_ENABLED: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? process.env.NODE_ENV !== 'production' : value === 'true')),
  PAGE_GENERATION_ENABLED: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? true : value === 'true')),
  ENTITY_GENERATION_ENABLED: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? true : value === 'true')),
  ENTITY_STATE_REFERENCE_GENERATION_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  STATE_REFERENCE_COPY_V2_ADMISSION_ENABLED: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
  STATE_REFERENCE_COPY_V2_STORAGE_CONTRACT_ATTESTED: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
  STATE_REFERENCE_COPY_V2_IMAGE_ROLE_ARN: z.string().min(1).optional(),
  STATE_REFERENCE_COPY_V2_RECOVERY_ROLE_ARN: z.string().min(1).optional(),
  STATE_REFERENCE_COPY_V2_EXPECTED_BUCKET_OWNER: z.string().regex(/^\d{12}$/u).optional(),
  STATE_REFERENCE_COPY_V2_VERSIONING_HISTORY: z.enum(['never-versioned', 'versioned', 'suspended']).optional(),
  ENTITY_IMPORT_ANALYSIS_ENABLED: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? true : value === 'true')),
  ENTITY_REFERENCE_DIRECT_UPLOAD_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  STRIPE_PRICE_STANDARD_MONTHLY: z.string().min(1).optional(),
  STRIPE_PRICE_PREMIUM_MONTHLY: z.string().min(1).optional(),
  STRIPE_PRICE_ENTERPRISE_A_MONTHLY: z.string().min(1).optional(),
  STRIPE_PRICE_ENTERPRISE_B_MONTHLY: z.string().min(1).optional(),
  STRIPE_PRICE_ENTERPRISE_C_MONTHLY: z.string().min(1).optional(),
  STRIPE_ENTERPRISE_A_PRICE_ID: z.string().min(1).optional(),
  STRIPE_ENTERPRISE_B_PRICE_ID: z.string().min(1).optional(),
  STRIPE_ENTERPRISE_C_PRICE_ID: z.string().min(1).optional(),
  STRIPE_PRICE_CREDITS_200: z.string().min(1).optional(),
  STRIPE_PRICE_CREDITS_1000: z.string().min(1).optional(),
  STRIPE_PRICE_CREDITS_3000: z.string().min(1).optional(),
  STRIPE_CHECKOUT_SUCCESS_URL: z.string().url().optional(),
  STRIPE_CHECKOUT_CANCEL_URL: z.string().url().optional(),
  STRIPE_PORTAL_RETURN_URL: z.string().url().optional(),
  MOBILE_STORE_BILLING_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  ACCOUNT_DELETION_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  ACCOUNT_DELETION_IDENTITY_HASH_SECRET: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().min(32).optional(),
  ),
  ACCOUNT_DELETION_RECOVERY_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(5_000)
    .max(3_600_000)
    .default(30_000),
  ACCOUNT_DELETION_RECOVERY_BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(10),
  MOBILE_STORE_IDENTIFIER_HASH_SECRET: z.string().min(1).optional(),
  MOBILE_STORE_PROVIDER_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(60_000)
    .default(15_000),
  APPLE_STORE_BUNDLE_ID: z.string().min(1).optional(),
  APPLE_STORE_APP_APPLE_ID: z.coerce.number().int().positive().optional(),
  APPLE_STORE_ROOT_CERTIFICATES_BASE64_JSON: z.string().min(1).optional(),
  APPLE_STORE_ALLOW_SANDBOX: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  APPLE_STORE_PRODUCT_STANDARD_MONTHLY: z.string().min(1).max(255).optional(),
  APPLE_STORE_PRODUCT_PREMIUM_MONTHLY: z.string().min(1).max(255).optional(),
  APPLE_STORE_PRODUCT_CREDITS_200: z.string().min(1).max(255).optional(),
  APPLE_STORE_PRODUCT_CREDITS_1000: z.string().min(1).max(255).optional(),
  APPLE_STORE_PRODUCT_CREDITS_3000: z.string().min(1).max(255).optional(),
  GOOGLE_PLAY_PACKAGE_NAME: z.string().min(1).max(255).optional(),
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_BASE64: z.string().min(1).optional(),
  GOOGLE_PLAY_PUBSUB_AUDIENCE: z.string().url().optional(),
  GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL: z.string().email().optional(),
  GOOGLE_PLAY_ALLOW_TEST_PURCHASES: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  GOOGLE_PLAY_TEST_PURCHASE_USER_IDS: z.string().optional(),
  GOOGLE_PLAY_TEST_PURCHASES_EXPIRE_AT: z.string().optional(),
  GOOGLE_PLAY_PRODUCT_STANDARD_MONTHLY: z.string().min(1).max(255).optional(),
  GOOGLE_PLAY_PRODUCT_PREMIUM_MONTHLY: z.string().min(1).max(255).optional(),
  GOOGLE_PLAY_PRODUCT_CREDITS_200: z.string().min(1).max(255).optional(),
  GOOGLE_PLAY_PRODUCT_CREDITS_1000: z.string().min(1).max(255).optional(),
  GOOGLE_PLAY_PRODUCT_CREDITS_3000: z.string().min(1).max(255).optional(),
  PUSH_NOTIFICATIONS_ENABLED: z.string().optional().transform((value) => value === 'true'),
  PUSH_TERMINAL_RECOVERY_CUTOVER: z.string().optional(),
  PUSH_TOKEN_ENCRYPTION_KEY_BASE64: z.string().min(1).optional(),
  PUSH_TOKEN_HASH_KEY_BASE64: z.string().min(1).optional(),
  PUSH_TOKEN_ENCRYPTION_KEY_ID: z.string().min(1).max(64).optional(),
  PUSH_APNS_TEAM_ID: z.string().min(1).max(64).optional(),
  PUSH_APNS_KEY_ID: z.string().min(1).max(64).optional(),
  PUSH_APNS_PRIVATE_KEY_BASE64: z.string().min(1).optional(),
  PUSH_APNS_BUNDLE_ID: z.string().min(1).max(255).optional(),
  PUSH_APNS_ENVIRONMENT: z.enum(['sandbox', 'production']).default(process.env.NODE_ENV === 'production' ? 'production' : 'sandbox'),
  PUSH_FCM_SERVICE_ACCOUNT_JSON_BASE64: z.string().min(1).optional(),
  PUSH_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(30_000).default(10_000),
  PUSH_DELIVERY_INTERVAL_MS: z.coerce.number().int().min(5_000).max(300_000).default(30_000),
  AUTH_PROVIDER: z.enum(['supabase', 'cognito']).default('supabase'),
  SUPABASE_JWT_SECRET: z.string().min(1).optional(),
  GOOGLE_SIGN_IN_ENABLED: z.string().optional().transform((value) => value === 'true'),
  GOOGLE_IDENTITY_LINK_ENABLED: z.string().optional().transform((value) => value === 'true'),
  GOOGLE_LINK_SOURCE_RECOVERY_ENABLED: z.string().optional().transform((value) => value === 'true'),
  GOOGLE_IOS_ENABLED: z.string().optional().transform((value) => value === 'true'),
  GOOGLE_IOS_POLICY_REVIEWED: z.string().optional().transform((value) => value === 'true'),
  GOOGLE_IOS_COGNITO_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_COGNITO_IDP_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_LINK_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_LINK_CLIENT_SECRET: z.string().min(1).optional(),
  GOOGLE_LINK_REDIRECT_URI: z.string().url().optional(),
  GOOGLE_LINK_WEB_RETURN_URI: z.string().url().optional(),
  GOOGLE_LINK_MOBILE_RETURN_URI: z.string().url().optional(),
  GOOGLE_LINK_ENCRYPTION_SECRET: z.string().min(32).optional(),
  COGNITO_USER_POOL_ID: z.string().min(1).optional(),
  COGNITO_CLIENT_ID: z.string().min(1).optional(),
  WEB_IMAGE_DELIVERY_COGNITO_CLIENT_IDS: z.string().default(''),
  COGNITO_ALLOWED_CLIENT_IDS: z.string().min(1).optional(),
  COGNITO_ISSUER: z.string().url().optional(),
  COGNITO_JWKS_URI: z.string().url().optional(),
  COGNITO_TOKEN_USE: z.enum(['access', 'id']).default('id'),
  COGNITO_REQUIRED_SCOPES: z.string().min(1).optional(),
  COGNITO_REQUIRED_GROUPS: z.string().min(1).optional(),
  ENTERPRISE_STYLE_REFERENCES_ENABLED: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? true : value === 'true')),
  ENTERPRISE_FEATURES_ENABLED: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? true : value === 'true')),
  ADMIN_USER_EMAILS: z.string().optional().default(''),
  DEV_AUTH_BYPASS: z.string().optional().transform((value) => value === 'true'),
  DEV_AUTH_BYPASS_SUPABASE_ID: z.string().min(1).optional(),
  DEV_AUTH_BYPASS_EMAIL: z.string().email().optional(),
});

export type Env = z.infer<typeof envSchema> & {
  readonly STAGING_GENERATION_FLAGS_EXPLICITLY_DISABLED: boolean;
};

export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.parse(source);
  const stagingGenerationFlagsExplicitlyDisabled =
    source.APP_ENV === 'staging' &&
    source.GENERATION_ENABLED === 'false' &&
    source.PAGE_GENERATION_ENABLED === 'false' &&
    source.ENTITY_GENERATION_ENABLED === 'false' &&
    source.ENTITY_IMPORT_ANALYSIS_ENABLED === 'false' &&
    source.ENTITY_STATE_REFERENCE_GENERATION_ENABLED === 'false';

  return {
    ...parsed,
    STAGING_GENERATION_FLAGS_EXPLICITLY_DISABLED: stagingGenerationFlagsExplicitlyDisabled,
  };
}

export const env = parseEnv(process.env);
