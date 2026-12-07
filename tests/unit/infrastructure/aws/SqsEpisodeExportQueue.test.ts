import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { describe, expect, it, vi } from 'vitest';
import {
  SqsEpisodeExportQueue,
  type EpisodeExportQueueClient,
} from '../../../../src/infrastructure/aws/SqsEpisodeExportQueue.js';

const queueUrl = 'https://sqs.ap-northeast-1.amazonaws.com/123/lyra-export';
const jobId = '44444444-4444-4444-8444-444444444444';

describe('SqsEpisodeExportQueue', () => {
  it('共有queueの受付確認後にだけworkerを起動する', async () => {
    const order: string[] = [];
    const queue = new SqsEpisodeExportQueue({ send: async () => { order.push('accepted'); return { MessageId: 'message-1' }; } }, queueUrl, 'deployed',
      { requestWarm: async () => { order.push('warm'); } });
    await expect(queue.enqueue(jobId)).resolves.toEqual({ messageId: 'message-1' });
    expect(order).toEqual(['accepted', 'warm']);
  });

  it('worker起動失敗の場合も受付済みmessage IDを維持する', async () => {
    const client = new FakeClient();
    const requestWarm = vi.fn(async () => { throw new Error('private capacity error'); });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(new SqsEpisodeExportQueue(client, queueUrl, 'deployed', { requestWarm }).enqueue(jobId)).resolves.toEqual({ messageId: 'message-1' });
      expect(requestWarm).toHaveBeenCalledOnce();
      expect(client.commands).toHaveLength(1);
      expect(warning.mock.calls.flat().join(' ')).not.toContain('private capacity error');
    } finally { warning.mockRestore(); }
  });

  it('queue受付失敗の場合はworkerを起動しない', async () => {
    const client = new FakeClient(); client.response = {};
    const requestWarm = vi.fn(async () => undefined);
    await expect(new SqsEpisodeExportQueue(client, queueUrl, 'deployed', { requestWarm }).enqueue(jobId)).rejects.toThrow();
    expect(requestWarm).not.toHaveBeenCalled();
  });

  it('専用queueの場合は共有workerを起動しない', async () => {
    const requestWarm = vi.fn(async () => undefined);
    await new SqsEpisodeExportQueue(new FakeClient(), queueUrl, 'v1', { requestWarm }).enqueue(jobId);
    expect(requestWarm).not.toHaveBeenCalled();
  });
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
