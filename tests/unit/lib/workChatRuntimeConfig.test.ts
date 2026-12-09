import { describe, expect, it } from 'vitest';
import { assertProductionRuntimeConfig } from '../../../src/lib/runtimeGuards.js';

const enabled = {
  APP_ENV:'test' as const, DEV_AUTH_BYPASS:false, WORK_CHAT_AGENT_ENABLED:true,
  GENERATION_ENABLED:true,PAGE_GENERATION_ENABLED:true,ENTITY_GENERATION_ENABLED:true,
  GENERATION_QUOTES_ENABLED:true,GENERATION_JOB_CANCELLATION_ENABLED:true,OPENAI_IMAGE_SUNBURST_ENABLED:true,
  OPENAI_API_KEY:'local-unit-placeholder',S3_BUCKET_IMAGES:'test-private',LOCAL_IMAGE_FALLBACK_ENABLED:false,
  SQS_QUEUE_URL_GENERATION:'https://sqs.ap-northeast-1.amazonaws.com/123/legacy-generation',
  WORK_CHAT_AGENT_QUEUE_URL:'https://sqs.ap-northeast-1.amazonaws.com/123/agent-generation',
};
const orihimeEnabled = {
  ...enabled,
  ORIHIME_ENABLED: true,
  ENTITY_IMPORT_ANALYSIS_ENABLED: true,
  ENTITY_STATE_REFERENCE_GENERATION_ENABLED: true,
};
describe('作品chat agentの起動互換性', () => {
  it('新規受付OFFでもdrain中は独立queueと生成精算設定を必要とする', () => {
    const draining = {...enabled, WORK_CHAT_AGENT_ENABLED:false, WORK_CHAT_AGENT_DRAIN_ENABLED:true};
    expect(() => assertProductionRuntimeConfig(draining, 'test')).not.toThrow();
    expect(() => assertProductionRuntimeConfig({...draining, WORK_CHAT_AGENT_QUEUE_URL:undefined}, 'test')).toThrow(/Work chat/iu);
  });
  it('機能OFFの場合に追加queueや生成設定がなくても既存起動を妨げない', () => {
    expect(() => assertProductionRuntimeConfig({APP_ENV:'test',DEV_AUTH_BYPASS:false,WORK_CHAT_AGENT_ENABLED:false},'test')).not.toThrow();
  });
  it('旧workerと同じqueueを指定した場合に起動を拒否する', () => {
    expect(() => assertProductionRuntimeConfig({...enabled,WORK_CHAT_AGENT_QUEUE_URL:enabled.SQS_QUEUE_URL_GENERATION+'/'},'test')).toThrow(/dedicated/iu);
  });
  it.each(['WORK_CHAT_AGENT_QUEUE_URL','S3_BUCKET_IMAGES','OPENAI_API_KEY'] as const)('%sがない場合に有効化を拒否する', (key) => {
    expect(() => assertProductionRuntimeConfig({...enabled,[key]:undefined},'test')).toThrow(/Work chat/iu);
  });
  it.each(['GENERATION_QUOTES_ENABLED','GENERATION_JOB_CANCELLATION_ENABLED','GENERATION_ENABLED','PAGE_GENERATION_ENABLED','ENTITY_GENERATION_ENABLED','OPENAI_IMAGE_SUNBURST_ENABLED'] as const)('%sが無効な場合に実行を受け付けない', (key) => {
    expect(() => assertProductionRuntimeConfig({...enabled,[key]:false},'test')).toThrow(/Work chat/iu);
  });
  it('独立したdurable queueと既存の生成精算機能が揃った場合に起動する', () => {
    expect(() => assertProductionRuntimeConfig(enabled,'test')).not.toThrow();
  });
  it.each(['ENTITY_IMPORT_ANALYSIS_ENABLED','ENTITY_STATE_REFERENCE_GENERATION_ENABLED'] as const)(
    'Orihime有効時は%sが無効なら料金承認前に起動を拒否する', (key) => {
      expect(() => assertProductionRuntimeConfig({...orihimeEnabled,[key]:false},'test')).toThrow(/Orihime.*reference/iu);
    });
  it('旧agentだけの場合はreference能力flagを必須にしない', () => {
    expect(() => assertProductionRuntimeConfig({...enabled,ORIHIME_ENABLED:false,
      ENTITY_IMPORT_ANALYSIS_ENABLED:false,ENTITY_STATE_REFERENCE_GENERATION_ENABLED:false},'test')).not.toThrow();
  });
});
