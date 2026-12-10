import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import { AgentGenerationAdmissionRepository } from '../../repositories/AgentGenerationAdmissionRepository.js';
import type { QuotedJobQueuePort } from '../generation/GenerationQuoteDispatcher.js';

/** This queue must be separate from all released workers' queues. The legacy
 * quote outbox is already discharged when this dedicated durable intent exists. */
export class AgentGenerationDispatcher {
  private readonly repository: AgentGenerationAdmissionRepository;
  public constructor(database: DatabaseClient & TransactionRunner, private readonly queue: QuotedJobQueuePort) {
    this.repository = new AgentGenerationAdmissionRepository(database);
  }
  public async dispatchQuote(quoteId: string): Promise<void> { await this.dispatchOne(quoteId); }
  public async dispatchPending(limit = 20): Promise<number> {
    let count = 0;
    for (let index = 0; index < Math.min(100, Math.max(0, limit)); index += 1) {
      if (!await this.dispatchOne(null)) break;
      count += 1;
    }
    return count;
  }
  private async dispatchOne(quoteId: string | null): Promise<boolean> {
    const lease = await this.repository.claimDispatch(quoteId);
    if (lease === null) return false;
    try {
      const sent = await this.repository.dispatchWithFence(lease,
        (jobType) => this.queue.enqueueJob({ jobId: lease.job_id, jobType }, { deferWake: true }));
      if (sent === null) { await this.repository.finishDispatch(lease, 'cancelled'); return true; }
      if (sent.messageId === null) throw new Error('Queue receipt is not confirmed');
      await this.repository.finishDispatch(lease, 'sent', sent.messageId);
      try { await this.queue.wakeWorker?.(); } catch { console.warn('[agent-dispatch] WORKER_WAKE_FAILED'); }
    } catch {
      // Unknown send outcomes retry the same job ID; provider bodies and tokens
      // must never enter logs. Worker claims fence duplicate queue deliveries.
      console.warn('[agent-dispatch] DISPATCH_RETRY');
      await this.repository.finishDispatch(lease, 'retry');
    }
    return true;
  }
}
