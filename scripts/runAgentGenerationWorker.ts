import { SQSClient } from '@aws-sdk/client-sqs';
import { ConfigurationError } from '../src/domain/errors/index.js';
import { AGENT_PRECLAIM_RETRY_VISIBILITY_TIMEOUT_SECONDS } from '../src/domain/generation/GenerationJobClaimRetry.js';
import { closeDatabasePool, db } from '../src/lib/db.js';
import { env } from '../src/lib/env.js';
import { assertAttestedRuntimeCapabilities, assertProductionRuntimeConfig } from '../src/lib/runtimeGuards.js';
import { attestRuntimeSchema, startAttestedRuntime } from '../src/lib/runtimeSchemaAttestation.js';
import { createWorkChatAgentRuntime } from '../src/infrastructure/agent/WorkChatAgentRuntime.js';
import { resolveWorkerDependencies } from '../worker/dependencies.js';
import { GenerationQueuePoller } from '../worker/sqsPoller.js';

async function main(): Promise<void> {
  assertProductionRuntimeConfig(env);
  if ((!env.WORK_CHAT_AGENT_ENABLED && !env.WORK_CHAT_AGENT_DRAIN_ENABLED) || env.WORK_CHAT_AGENT_QUEUE_URL === undefined) {
    throw new ConfigurationError('Dedicated work chat generation queue is unavailable');
  }
  const queueUrl = env.WORK_CHAT_AGENT_QUEUE_URL;
  await startAttestedRuntime({ attest: () => attestRuntimeSchema(db), start: async (attested) => {
    assertAttestedRuntimeCapabilities(attested, env);
    const runtime = createWorkChatAgentRuntime(env, db, attested.repositoryProfile,
      { budgetPolicyV2Available: attested.capabilities.orihimeBudgetPolicyV2 === true });
    if (runtime === undefined) throw new ConfigurationError('Work chat agent is disabled');
    const dependencies = resolveWorkerDependencies({ agentGeneration: {
      storage: runtime.images, imageLoader: runtime.imageLoader,
    } }, attested);
    const poller = new GenerationQueuePoller(new SQSClient({ region: env.AWS_REGION }), dependencies, {
      queueUrl, maxNumberOfMessages: env.SQS_GENERATION_MAX_NUMBER_OF_MESSAGES,
      visibilityTimeoutSeconds: env.SQS_GENERATION_VISIBILITY_TIMEOUT_SECONDS,
      preclaimRetryVisibilityTimeoutSeconds: AGENT_PRECLAIM_RETRY_VISIBILITY_TIMEOUT_SECONDS,
    });
    const stop = (): void => poller.stop();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      console.info('[agent-generation-worker] started');
      await poller.run();
    } finally {
      poller.stop();
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  } });
}

try { await main(); }
catch { console.error('[agent-generation-worker] RUNTIME_FAILED'); process.exitCode = 1; }
finally { await closeDatabasePool(); }
