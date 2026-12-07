import { describe, expect, it, vi } from 'vitest';
import { SqsEpisodeExportQueue } from '../../../../src/infrastructure/aws/SqsEpisodeExportQueue.js';
import type {
  EpisodeExportJobOutboxRecord,
  EpisodeExportJobRepository,
} from '../../../../src/repositories/EpisodeExportJobRepository.js';
import {
  EpisodeExportDispatchService,
  type EpisodeExportQueuePort,
} from '../../../../src/services/export/EpisodeExportDispatchService.js';

const jobId = '44444444-4444-4444-8444-444444444444';

describe('EpisodeExportDispatchService', () => {
  it('起動失敗でも投入済みoutboxを維持し同じjobの再照会で二重投入しない', async () => {
    const repository = new FakeRepository();
    const send = vi.fn(async () => ({ MessageId: 'accepted' }));
    const requestWarm = vi.fn(async () => { throw new Error('capacity unavailable'); });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const queue = new SqsEpisodeExportQueue({ send }, 'https://sqs.example.test/generation', 'deployed',
      { requestWarm });
    const service = new EpisodeExportDispatchService(repository as unknown as EpisodeExportJobRepository, queue);
    try {
      await service.dispatchJob(jobId);
      await service.dispatchJob(jobId);
      expect(send).toHaveBeenCalledOnce();
      expect(requestWarm).toHaveBeenCalledOnce();
      expect(repository.dispatched).toEqual([{ jobId, messageId: 'accepted' }]);
      expect(repository.failures).toEqual([]);
    } finally { warning.mockRestore(); }
  });

  it('worker起動が応答しない場合も有限時間で投入済みoutboxを一度だけ保存する', async () => {
    vi.useFakeTimers();
    const repository = new FakeRepository();
    const send = vi.fn(async () => ({ MessageId: 'accepted' }));
    const requestWarm = vi.fn(() => new Promise<void>(() => undefined));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const queue = new SqsEpisodeExportQueue({ send }, 'https://sqs.example.test/generation', 'deployed',
      { requestWarm });
    const service = new EpisodeExportDispatchService(repository as unknown as EpisodeExportJobRepository, queue);
    const completed = vi.fn();
    const pending = service.dispatchJob(jobId).then(completed);
    try {
      // Flush the repository/SQS awaits before advancing Bun/Vitest's shared
      // synchronous fake-clock API; async timer helpers are Vitest-only.
      await flushMicrotasks();
      expect(requestWarm).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(4_999);
      await flushMicrotasks();
      expect(completed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      await pending;
      await service.dispatchJob(jobId);
      expect(completed).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledOnce();
      expect(requestWarm).toHaveBeenCalledOnce();
      expect(repository.dispatched).toEqual([{ jobId, messageId: 'accepted' }]);
      expect(repository.failures).toEqual([]);
    } finally {
      warning.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
  it('未送信outboxだけをqueue送信後にmessage ID付きで完了する', async () => {
    const repository = new FakeRepository();
    const queue = new FakeQueue();
    const service = new EpisodeExportDispatchService(
      repository as unknown as EpisodeExportJobRepository,
      queue,
    );

    await service.dispatchJob(jobId);

    expect(queue.calls).toEqual([jobId]);
    expect(repository.dispatched).toEqual([{ jobId, messageId: 'message-1' }]);
  });

  it('送信失敗を安全な固定文へ縮約してoutboxを再試行可能にする', async () => {
    const repository = new FakeRepository();
    const queue = new FakeQueue();
    queue.error = new Error('https://sqs.example/secret queue raw detail');
    const service = new EpisodeExportDispatchService(
      repository as unknown as EpisodeExportJobRepository,
      queue,
    );

    await expect(service.dispatchJob(jobId)).rejects.toThrow(
      'Episode export dispatch is temporarily unavailable',
    );

    expect(repository.failures).toEqual([{
      jobId,
      message: 'Episode export dispatch is temporarily unavailable',
    }]);
  });

  it('periodic recoveryをbounded batchで送り個別失敗後も次を処理する', async () => {
    const secondJobId = '55555555-5555-4555-8555-555555555555';
    const repository = new FakeRepository();
    repository.pending = [outbox(jobId), outbox(secondJobId)];
    const queue = new FakeQueue();
    queue.failJobId = jobId;
    const service = new EpisodeExportDispatchService(
      repository as unknown as EpisodeExportJobRepository,
      queue,
    );

    await expect(service.dispatchPending(10)).resolves.toEqual({
      attemptedCount: 2,
      dispatchedCount: 1,
      failedCount: 1,
    });
    expect(queue.calls).toEqual([jobId, secondJobId]);
  });
});

async function flushMicrotasks(): Promise<void> {
  for (let count = 0; count < 12; count++) await Promise.resolve();
}

class FakeRepository {
  public record: EpisodeExportJobOutboxRecord | null = outbox(jobId);
  public pending: EpisodeExportJobOutboxRecord[] = [];
  public dispatched: Array<{ jobId: string; messageId: string }> = [];
  public failures: Array<{ jobId: string; message: string }> = [];

  public async findUndispatchedForJob(
    requestedJobId: string,
  ): Promise<EpisodeExportJobOutboxRecord | null> {
    return this.pending.length > 0 ? outbox(requestedJobId) : this.record;
  }

  public async listUndispatched(): Promise<EpisodeExportJobOutboxRecord[]> {
    return this.pending;
  }

  public async markDispatched(id: string, messageId: string): Promise<boolean> {
    this.dispatched.push({ jobId: id, messageId });
    this.record = null;
    return true;
  }

  public async markDispatchFailure(id: string, message: string): Promise<boolean> {
    this.failures.push({ jobId: id, message });
    return true;
  }
}

class FakeQueue implements EpisodeExportQueuePort {
  public calls: string[] = [];
  public error: Error | null = null;
  public failJobId: string | null = null;

  public async enqueue(jobIdToQueue: string): Promise<{ messageId: string }> {
    this.calls.push(jobIdToQueue);
    if (this.error !== null || this.failJobId === jobIdToQueue) {
      throw this.error ?? new Error('temporary');
    }
    return { messageId: 'message-1' };
  }
}

function outbox(exportJobId: string): EpisodeExportJobOutboxRecord {
  return {
    exportJobId,
    createdAt: new Date('2026-07-31T00:00:00.000Z'),
    dispatchedAt: null,
    sqsMessageId: null,
    dispatchAttempts: 0,
    lastDispatchError: null,
  };
}
