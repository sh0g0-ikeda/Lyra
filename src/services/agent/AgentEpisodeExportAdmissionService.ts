import { ConflictError, ValidationError } from '../../domain/errors/index.js';
import type { DatabaseClient } from '../../lib/db.js';
import type { CreateEpisodeExportRequest, EpisodeExportAccepted, EpisodeExportServicePort } from '../export/EpisodeExportService.js';
import type { AgentActionExecutionContext } from './AgentOperationService.js';
import type { AgentRepositoryPort } from './AgentRepository.js';

/** Export job, outbox and agent wait are committed under the same run lock.
 * The bound service must defer queue dispatch until after this transaction. */
export class AgentEpisodeExportAdmissionService {
  public constructor(
    private readonly repository: AgentRepositoryPort,
    private readonly bind: (client: DatabaseClient, transactionTime: Date) => Pick<EpisodeExportServicePort, 'createExport'>,
  ) {}

  public async create(context: AgentActionExecutionContext, input: CreateEpisodeExportRequest): Promise<EpisodeExportAccepted> {
    return this.repository.transaction(async (transaction, client) => {
      const run = await transaction.lockRunForStep({ runId: context.claim.run.id, leaseToken: context.claim.leaseToken });
      if (run === null || run.cancelRequestedAt !== null || !['running', 'waiting_job'].includes(run.status)) {
        throw new ConflictError('Agent export admission is no longer active');
      }
      if (context.command.operation !== 'execute_work_action' || context.command.payload.action !== 'export_episode'
        || input.idempotencyKey !== context.step.id) throw new ValidationError('Export does not match its agent step');
      const step = await transaction.findStepForUpdate(context.step.id);
      if (step === null || step.runId !== run.id || !['pending', 'running', 'waiting_job'].includes(step.status)
        || step.proposalItemId !== context.item.id || step.targetId !== context.command.target_id
        || step.targetType !== 'episode') throw new ConflictError('Agent export step is stale');
      const clock = await client.query<{ transaction_time: Date }>('SELECT NOW() AS transaction_time');
      const transactionTime = clock.rows[0]?.transaction_time;
      if (!(transactionTime instanceof Date) || !Number.isFinite(transactionTime.getTime())) throw new ConflictError('Export transaction clock is unavailable');
      const accepted = await this.bind(client, transactionTime).createExport(context.scope.actorUserId, context.command.target_id, input, context.scope.organizationId);
      if (accepted.status !== 'queued' && accepted.status !== 'processing') return accepted;
      if (await transaction.setStepState({ stepId: step.id, leaseToken: context.claim.leaseToken, status: 'waiting_job',
        result: { workflow: 'export_episode', job_id: accepted.jobId, status: accepted.status } }) === null) {
        throw new ConflictError('Agent export step lease is stale');
      }
      if (await transaction.transitionRun({ runId: run.id, leaseToken: context.claim.leaseToken,
        expectedStateVersion: run.stateVersion, status: 'waiting_job', waitReason: null,
        partialInfo: { waiting_step_id: step.id, job_id: accepted.jobId } }) === null) {
        throw new ConflictError('Agent export run lease is stale');
      }
      return accepted;
    });
  }
}
