import {
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { ConfigurationError } from '../../domain/errors/index.js';
import type { GenerationWorkerWarmPort } from '../../services/generation/GenerationWorkerWarmService.js';
import type {
  EpisodeExportQueuePort,
} from '../../services/export/EpisodeExportDispatchService.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const MAX_MESSAGE_ID_LENGTH = 128;
const EPISODE_EXPORT_WARM_TIMEOUT_MS = 5_000;

export interface EpisodeExportQueueClient {
  send(command: SendMessageCommand): Promise<{ MessageId?: string }>;
}

export class SqsEpisodeExportQueue implements EpisodeExportQueuePort {
  public constructor(
    private readonly client: EpisodeExportQueueClient,
    private readonly queueUrl: string,
    private readonly envelope: 'v1' | 'deployed' = 'v1',
    private readonly warm: GenerationWorkerWarmPort | null = null,
  ) {
    assertHttpsUrl(queueUrl);
  }

  public async enqueue(jobId: string): Promise<{ messageId: string }> {
    if (!UUID_PATTERN.test(jobId)) {
      throw unavailable();
    }
    try {
      const response = await this.client.send(
        new SendMessageCommand({
          QueueUrl: this.queueUrl,
          MessageBody: JSON.stringify(this.envelope === 'deployed' ? { job_id: jobId, job_type: 'episode_export' } : { version: 1, export_job_id: jobId }),
        }),
      );
      const messageId = response.MessageId;
      if (
        messageId === undefined
        || messageId.length < 1
        || messageId.length > MAX_MESSAGE_ID_LENGTH
        || /[\u0000-\u001f\u007f]/u.test(messageId)
      ) {
        throw unavailable();
      }
      // Shared generation queues can request capacity only after SQS has durably
      // accepted the export. Capacity control is advisory; dedicated queues never wake it.
      if (this.envelope === 'deployed') {
        await this.wakeWorker();
      }
      return { messageId };
    } catch {
      throw unavailable();
    }
  }

  public async wakeWorker(): Promise<void> {
    if (this.warm === null) return;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        this.warm.requestWarm(),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('Episode export worker warm request timed out')), EPISODE_EXPORT_WARM_TIMEOUT_MS);
        }),
      ]);
    } catch {
      console.warn('[generation-worker-warm] export enqueue wake unavailable; durable queue fallback remains active');
    } finally {
      if (timeout !== null) clearTimeout(timeout);
    }
  }
}

export function createEpisodeExportQueueClient(region?: string): SQSClient {
  return new SQSClient(region === undefined ? {} : { region });
}

function assertHttpsUrl(value: string): void {
  try {
    if (new URL(value).protocol !== 'https:') {
      throw unavailable();
    }
  } catch {
    throw unavailable();
  }
}

function unavailable(): ConfigurationError {
  return new ConfigurationError(
    'Episode export queue is temporarily unavailable',
  );
}
