import { describe, expect, it, vi } from 'vitest';
import { env } from '../../../../src/lib/env.js';
import type { DatabaseClient, TransactionRunner } from '../../../../src/lib/db.js';
import { createWorkChatAgentRuntime } from '../../../../src/infrastructure/agent/WorkChatAgentRuntime.js';

describe('制作chat runtimeの構築', () => {
  it('drain中は新規受付を無効のまま既存処理のruntimeを構築する', () => {
    const database={query:vi.fn(),transaction:vi.fn()} as DatabaseClient & TransactionRunner;
    const runtime=createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:false,WORK_CHAT_AGENT_DRAIN_ENABLED:true,
      GENERATION_ENABLED:true,PAGE_GENERATION_ENABLED:true,ENTITY_GENERATION_ENABLED:true,
      GENERATION_QUOTES_ENABLED:true,GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
      OPENAI_API_KEY:'local-test-only',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,
      IMAGE_DELIVERY_MODE:'s3_presigned',SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/old',
      WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent'},database,'canonical');
    expect(runtime).toBeDefined();
    expect(runtime?.application.capabilities()).toMatchObject({enabled:false,drain_enabled:true});
    expect(runtime?.pricingRecovery).toBeUndefined();
    expect(database.query).not.toHaveBeenCalled();
  });
  it('機能OFFなら旧schemaに問い合わせずproviderやworkerも作らない', () => {
    const query=vi.fn(); const transaction=vi.fn();
    const database={query,transaction} as DatabaseClient & TransactionRunner;
    expect(createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:false},database,'canonical')).toBeUndefined();
    expect(query).not.toHaveBeenCalled(); expect(transaction).not.toHaveBeenCalled();
  });
  it('新しい料金設定がある場合にv2のみを独立して有効化する', () => {
    const database = { query: vi.fn(), transaction: vi.fn() } as DatabaseClient & TransactionRunner;
    const configuration = { ...env, WORK_CHAT_AGENT_ENABLED: true, WORK_CHAT_AGENT_DRAIN_ENABLED: true,
      GENERATION_ENABLED: true, PAGE_GENERATION_ENABLED: true, ENTITY_GENERATION_ENABLED: true,
      GENERATION_QUOTES_ENABLED: true, GENERATION_JOB_CANCELLATION_ENABLED: true, OPENAI_IMAGE_SUNBURST_ENABLED: true,
      OPENAI_API_KEY: 'local-test-only', S3_BUCKET_IMAGES: 'test-private', LOCAL_IMAGE_FALLBACK_ENABLED: false,
      IMAGE_DELIVERY_MODE: 's3_presigned' as const, SQS_QUEUE_URL_GENERATION: 'https://sqs.ap-northeast-1.amazonaws.com/123/old',
      WORK_CHAT_AGENT_QUEUE_URL: 'https://sqs.ap-northeast-1.amazonaws.com/123/agent', ORIHIME_ENABLED: true,
      ENTITY_IMPORT_ANALYSIS_ENABLED: true, ENTITY_STATE_REFERENCE_GENERATION_ENABLED: true,
      ORIHIME_CREDIT_REVENUE_FLOOR_MICRO_JPY: '10000000', ORIHIME_PROVIDER_FX_MICRO_JPY_PER_USD: '150000000',
      ORIHIME_PRICING_VERSION: 'test', ORIHIME_PRICING_VERIFIED_AT: '2026-12-10T00:00:00Z', ORIHIME_PRICING_VALID_UNTIL: '2026-12-11T00:00:00Z' };
    const runtime = createWorkChatAgentRuntime(configuration, database, 'canonical');
    expect(runtime?.orihime?.capabilities()).toMatchObject({ enabled: true, contract_version: 2, max_self_regenerations: 2 });
    expect(runtime?.creativeDispatcher).toBeDefined();
    expect(runtime?.pricingRecovery).toBeDefined();
    expect(runtime?.application.capabilities()).toMatchObject({ enabled: true, contract_version: 1 });
    expect(database.query).not.toHaveBeenCalled();
  });
});
