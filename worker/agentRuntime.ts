import type { TaskScaleInProtection } from './ecsTaskScaleInProtection.js';

const POLL_INTERVAL_MS = 1_000;
const TASK_PROTECTION_MINUTES = 120;
const DISPATCH_BATCH_SIZE = 20;

interface ChatWorker { runOnce(): Promise<unknown>; stop(): Promise<void> }
interface PendingDispatcher { dispatchPending(limit: number): Promise<unknown> }
export interface AgentWorkerTick { failedTasks: string[] }

/** Scheduling only: leases, authorization, billing and idempotency remain in
 * the existing durable services. Multiple workers permit independent chats. */
export class AgentWorkerLoop {
  private stopped = false;
  private inFlight: Promise<AgentWorkerTick> | null = null;
  private wake: (() => void) | null = null;

  public constructor(
    private readonly workers: readonly ChatWorker[],
    private readonly dispatcher: PendingDispatcher,
    private readonly notifications: PendingDispatcher | null,
    private readonly protection: TaskScaleInProtection,
  ) {
    if (workers.length < 1 || workers.length > 8) throw new Error('Invalid agent worker concurrency');
  }

  public runOnce(): Promise<AgentWorkerTick> {
    if (this.stopped) return Promise.resolve({ failedTasks: [] });
    if (this.inFlight !== null) return this.inFlight;
    const work = this.tick();
    this.inFlight = work;
    void work.finally(() => { if (this.inFlight === work) this.inFlight = null; }).catch(() => undefined);
    return work;
  }

  public async run(): Promise<void> {
    while (!this.stopped) {
      await this.runOnce();
      if (this.stopped) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { this.wake = null; resolve(); }, POLL_INTERVAL_MS);
        this.wake = () => { clearTimeout(timer); this.wake = null; resolve(); };
      });
    }
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    const results = await Promise.allSettled([...this.workers.map((worker) => worker.stop()), this.inFlight]);
    if (results.some((result) => result.status === 'rejected')) throw new Error('Agent worker shutdown failed');
  }

  private async tick(): Promise<AgentWorkerTick> {
    await this.protection.protect(TASK_PROTECTION_MINUTES);
    try {
      if (this.stopped) return { failedTasks: [] };
      const tasks: Array<{ name: string; execute: () => Promise<unknown> }> = [
        { name: 'generation_dispatch', execute: () => this.dispatcher.dispatchPending(DISPATCH_BATCH_SIZE) },
        ...this.workers.map((worker, index) => ({ name: `chat_${index}`, execute: () => worker.runOnce() })),
      ];
      if (this.notifications !== null) tasks.push({ name: 'notifications', execute: () => this.notifications!.dispatchPending(DISPATCH_BATCH_SIZE) });
      const results = await Promise.allSettled(tasks.map((task) => Promise.resolve().then(task.execute)));
      const failedTasks = results.flatMap((result, index) => result.status === 'rejected' ? [tasks[index]!.name] : []);
      for (const name of failedTasks) console.warn('[agent-worker] TASK_RETRY', name);
      return { failedTasks };
    } finally {
      await this.protection.unprotect();
    }
  }
}
