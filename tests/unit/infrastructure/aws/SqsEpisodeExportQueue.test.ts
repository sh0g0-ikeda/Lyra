import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { describe, expect, it } from 'vitest';
import {
  SqsEpisodeExportQueue,
  type EpisodeExportQueueClient,
} from '../../../../src/infrastructure/aws/SqsEpisodeExportQueue.js';
import type { GenerationWorkerWarmPort } from '../../../../src/services/generation/GenerationWorkerWarmService.js';

const queueUrl = 'https://sqs.ap-northeast-1.amazonaws.com/123/lyra-export';
const jobId = '44444444-4444-4444-8444-444444444444';

describe('SqsEpisodeExportQueue', () => {
  it('専用queueへversion付きjob IDだけを送る', async () => {
    const client = new FakeClient();
    const queue = new SqsEpisodeExportQueue(client, queueUrl);

    await expect(queue.enqueue(jobId)).resolves.toEqual({ messageId: 'message-1' });

    const command = client.commands[0];
    expect(command).toBeInstanceOf(SendMessageCommand);
    expect(command?.input).toEqual({
      QueueUrl: queueUrl,
      MessageBody: JSON.stringify({
        version: 1,
        export_job_id: jobId,
      }),
    });
  });

  it('shared dispatch keeps the deployed generation-queue envelope', async () => {
    const client = new FakeClient(); await new SqsEpisodeExportQueue(client, queueUrl, 'deployed').enqueue(jobId);
    expect(JSON.parse(client.commands[0]!.input.MessageBody!)).toEqual({ job_id: jobId, job_type: 'episode_export' });
  });

  it('共有生成キューで有効な送信を確認した後にワーカーをウォームアップする', async () => {
    const client = new FakeClient();
    const warm = new FakeWarm();
    const queue = new SqsEpisodeExportQueue(client, queueUrl, 'deployed', warm);

    await expect(queue.enqueue(jobId)).resolves.toEqual({ messageId: 'message-1' });

    expect(warm.requests).toBe(1);
  });

  it('共有生成キューのウォームアップ失敗は耐久キュー送信を失敗させない', async () => {
    const client = new FakeClient();
    const warm = new FakeWarm(new Error('capacity unavailable'));
    const queue = new SqsEpisodeExportQueue(client, queueUrl, 'deployed', warm);

    await expect(queue.enqueue(jobId)).resolves.toEqual({ messageId: 'message-1' });
    expect(warm.requests).toBe(1);
  });

  it('送信失敗時はワーカーをウォームアップしない', async () => {
    const client = new FakeClient();
    client.error = new Error('queue unavailable');
    const warm = new FakeWarm();
    const queue = new SqsEpisodeExportQueue(client, queueUrl, 'deployed', warm);

    await expect(queue.enqueue(jobId)).rejects.toThrow('Episode export queue is temporarily unavailable');
    expect(warm.requests).toBe(0);
  });

  it('専用エクスポートキューはウォームアップポートを受け取っても起動しない', async () => {
    const client = new FakeClient();
    const warm = new FakeWarm();
    const queue = new SqsEpisodeExportQueue(client, queueUrl, 'v1', warm);

    await queue.enqueue(jobId);
    expect(warm.requests).toBe(0);
  });
  it('message ID欠落とprovider詳細を安全な一時障害へする', async () => {
    const client = new FakeClient();
    client.response = {};
    const queue = new SqsEpisodeExportQueue(client, queueUrl);
    await expect(queue.enqueue(jobId)).rejects.toThrow(
      'Episode export queue is temporarily unavailable',
    );

    client.error = new Error('secret queue URL and credential detail');
    await expect(queue.enqueue(jobId)).rejects.toThrow(
      'Episode export queue is temporarily unavailable',
    );
  });
});

class FakeClient implements EpisodeExportQueueClient {
  public commands: SendMessageCommand[] = [];
  public response: { MessageId?: string } = { MessageId: 'message-1' };
  public error: Error | null = null;

  public async send(command: SendMessageCommand): Promise<{ MessageId?: string }> {
    this.commands.push(command);
    if (this.error !== null) {
      throw this.error;
    }
    return this.response;
  }
}

class FakeWarm implements GenerationWorkerWarmPort {
  public requests = 0;

  public constructor(private readonly error: Error | null = null) {}

  public async requestWarm(): Promise<void> {
    this.requests += 1;
    if (this.error !== null) throw this.error;
  }
}
