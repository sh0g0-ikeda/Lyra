import { randomUUID } from 'node:crypto';
import { ConfigurationError } from '../src/domain/errors/index.js';
import { closeDatabasePool, db } from '../src/lib/db.js';
import { env } from '../src/lib/env.js';
import { assertAttestedRuntimeCapabilities, assertProductionRuntimeConfig } from '../src/lib/runtimeGuards.js';
import { attestRuntimeSchema, startAttestedRuntime } from '../src/lib/runtimeSchemaAttestation.js';
import { createWorkChatAgentRuntime } from '../src/infrastructure/agent/WorkChatAgentRuntime.js';
import { createAgentNotificationRuntime } from '../src/infrastructure/push/PushNotificationRuntime.js';
import { AgentRunWorkerService } from '../src/services/agent/AgentRunWorkerService.js';
import { AgentWorkerLoop } from '../worker/agentRuntime.js';
import { createTaskScaleInProtectionFromEnvironment } from '../worker/ecsTaskScaleInProtection.js';

const CHAT_CONCURRENCY = 2;

async function main(): Promise<void> {
  assertProductionRuntimeConfig(env);
  if (!env.WORK_CHAT_AGENT_ENABLED && !env.WORK_CHAT_AGENT_DRAIN_ENABLED) throw new ConfigurationError('Work chat agent is disabled');
  await startAttestedRuntime({ attest: () => attestRuntimeSchema(db), start: async (attested) => {
    assertAttestedRuntimeCapabilities(attested, env);
    const runtime = createWorkChatAgentRuntime(env, db, attested.repositoryProfile,
      { budgetPolicyV2Available: attested.capabilities.orihimeBudgetPolicyV2 === true });
    if (runtime === undefined) throw new ConfigurationError('Work chat agent is disabled');
    const notifications = createAgentNotificationRuntime(env, db);
    const workerId = randomUUID();
    const workers = Array.from({ length: CHAT_CONCURRENCY }, (_, index) => new AgentRunWorkerService(
      runtime.repository, runtime.processor, notifications ?? runtime.notifications, { workerId: `${workerId}:${index}` },
      runtime.creativeDispatcher,
      runtime.pricingRecovery,
    ));
    const loop = new AgentWorkerLoop(workers, runtime.dispatcher, notifications,
      createTaskScaleInProtectionFromEnvironment(process.env));
    const stop = (): void => { void loop.stop().catch(() => { console.error('[agent-worker] SHUTDOWN_FAILED'); process.exitCode = 1; }); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      console.info('[agent-worker] started');
      await loop.run();
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      await loop.stop();
    }
  } });
}

try { await main(); }
catch { console.error('[agent-worker] RUNTIME_FAILED'); process.exitCode = 1; }
finally { await closeDatabasePool(); }
