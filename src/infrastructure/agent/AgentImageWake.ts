import type { GenerationWorkerWarmPort } from '../../services/generation/GenerationWorkerWarmService.js';

const DEDICATED_QUEUE = 'https://sqs.ap-northeast-1.amazonaws.com/452284481392/lyra-prod-agent-generation';

/** AWS logs extract this single, dimensionless metric. No role can update ECS
 * directly. A separate queue alarm works even if the prewarm hint is lost. */
export function createAgentImageWake(queueUrl: string): GenerationWorkerWarmPort | null {
  if (queueUrl !== DEDICATED_QUEUE) return null;
  return {
    async requestWarm(): Promise<void> {
      console.info(JSON.stringify({
        _aws: { Timestamp: Date.now(), CloudWatchMetrics: [{
          Namespace: 'Lyra/Prod/AgentGeneration', Dimensions: [[]],
          Metrics: [{ Name: 'Warm', Unit: 'Count', StorageResolution: 1 }],
        }] },
        Warm: 1,
      }));
    },
  };
}
