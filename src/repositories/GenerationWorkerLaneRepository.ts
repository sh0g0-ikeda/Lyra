import type { DatabaseClient } from '../lib/db.js';
import { ConfigurationError } from '../domain/errors/index.js';

/** Server-only consumer fence. This reads the existing job table so a standard
 * worker also works before the additive agent migrations have been installed. */
export class GenerationWorkerLaneRepository {
  public constructor(private readonly database: DatabaseClient) {}

  public async assertLane(jobId: string, jobType: string, lane: 'standard' | 'agent'): Promise<void> {
    const imageJob = jobType === 'page_generate' || jobType === 'entity_generate';
    if (!imageJob) {
      if (lane === 'agent') throw new ConfigurationError('Generation worker lane mismatch');
      return;
    }
    const result = await this.database.query<{ params: unknown }>(
      'SELECT params FROM generation_jobs WHERE id = $1 AND job_type = $2', [jobId, jobType],
    );
    // A pruned job is handled by the existing worker's not-found path.
    if (result.rows.length === 0) return;
    const params = result.rows[0]?.params;
    const object = typeof params === 'object' && params !== null && !Array.isArray(params) ? params : {};
    const hasCandidate = Object.hasOwn(object, 'agent_candidate');
    const hasAgentInput = Object.hasOwn(object, 'agent_generation_input');
    if (lane === 'agent' ? !hasCandidate : hasCandidate || hasAgentInput) {
      throw new ConfigurationError('Generation worker lane mismatch');
    }
    // The generation service validates the full marker and its durable receipt.
  }
}
