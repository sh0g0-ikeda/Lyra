import { canResumeOrihimeStepPreparation, withOrihimeStepProviderReplay } from '../../infrastructure/openai/OrihimeStepOpenAIMeter.js';
import type { DatabaseClient } from '../../lib/db.js';
import type { CharacterAutofillService, PreparedCharacterAutofill } from '../story/CharacterAutofillService.js';
import type { PageService, PreparedPageAutofill } from '../page/PageService.js';
import { ConflictError, ValidationError } from '../../domain/errors/index.js';
import type { AgentActionCommand, AgentWorkActionCommand } from '../../domain/agent/AgentCommand.js';
import type { CharacterAutofillServicePort } from '../story/CharacterAutofillService.js';
import type { EpisodePageSkeletonServicePort } from '../story/EpisodePageSkeletonService.js';
import type { EpisodeStoryAutofillServicePort } from '../story/EpisodeStoryAutofillService.js';
import type { PageServicePort } from '../page/PageService.js';
import type {
  AgentActionExecutionContext, AgentActionExecutionPort, AgentActionExecutionResult,
} from './AgentOperationService.js';
import type { AgentRepositoryPort } from './AgentRepository.js';
import type { AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import { createTransactionBoundAgentRepository } from '../../repositories/AgentRepository.js';

export interface AgentCreativeRevisionPort {
  read(scope: AgentWorkScope, command: AgentActionCommand, client?: DatabaseClient): Promise<string>;
  readEpisodeVersion(scope: AgentWorkScope, episodeId: string): Promise<number>;
}

export interface AgentCreativeJobObservationPort {
  read(scope: AgentWorkScope, jobId: string): Promise<{
    status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
    errorCode: string | null;
    result: Record<string, unknown>;
  }>;
}

export interface AgentCreativeToolDependencies {
  characterAutofill: CharacterAutofillServicePort & Pick<CharacterAutofillService, 'prepareEpisodeCharacters' | 'applyPreparedEpisodeCharacters'>;
  pageSkeleton: EpisodePageSkeletonServicePort;
  storyAutofill: EpisodeStoryAutofillServicePort;
  page: Pick<PageServicePort, 'autofillFromScenes'> & Pick<PageService, 'prepareAutofillFromScenes' | 'applyPreparedAutofillFromScenes'>;
  revisions: AgentCreativeRevisionPort;
  jobs: AgentCreativeJobObservationPort;
  existingActions: AgentWorkActionHandlerPort;
  admission: AgentQueuedCreativeJobAdmissionPort;
  characterSetup?: AgentCharacterSetupVerificationPort;
}

export interface AgentCharacterSetupVerificationPort {
  verify(scope: AgentWorkScope, episodeId: string, setup: unknown): Promise<number>;
}

export interface AgentQueuedCreativeJobAdmissionPort {
  persist(context: AgentActionExecutionContext, jobId: string, result: Record<string, unknown>, client?: DatabaseClient): Promise<void>;
}

export interface AgentWorkActionHandlerPort {
  supports(action: AgentWorkActionCommand['payload']['action']): boolean;
  canResumePreparation?(context: AgentActionExecutionContext & { command: AgentWorkActionCommand }): Promise<boolean>;
  restorePrepared?(context: AgentActionExecutionContext & { command: AgentWorkActionCommand }, payload: unknown): Extract<AgentActionExecutionResult, { kind: 'prepared' }>;
  execute(context: AgentActionExecutionContext & { command: AgentWorkActionCommand }): Promise<AgentActionExecutionResult>;
}

/** Reuses the production autofill workflows. Long-running workflows are
 * observed through their persisted job before any enqueue is attempted, so a
 * reclaimed agent run never creates a second job for the same step. */
export class AgentCreativeToolService implements AgentActionExecutionPort {
  public constructor(private readonly dependencies: AgentCreativeToolDependencies) {}

  public canResumePreparation(context: AgentActionExecutionContext): Promise<boolean> {
    if (context.command.operation === 'execute_work_action') {
      return this.dependencies.existingActions.canResumePreparation?.({ ...context, command: context.command })
        ?? Promise.resolve(false);
    }
    return canResumeOrihimeStepPreparation(context.step.id, context.claim.leaseToken);
  }

  public async execute(context: AgentActionExecutionContext): Promise<AgentActionExecutionResult> {
    const { command, scope } = context;
    if (command.operation === 'execute_work_action') {
      if (!this.dependencies.existingActions.supports(command.payload.action)) {
        throw new ValidationError(`Agent work action is unavailable: ${command.payload.action}`);
      }
      return this.dependencies.existingActions.execute({ ...context, command });
    }
    const linkedJob = context.jobs.at(-1);
    if (linkedJob !== undefined) return this.observeLinkedJob(context, linkedJob.jobId);
    switch (command.operation) {
      case 'autofill_episode_characters': {
        if (this.dependencies.characterSetup === undefined) {
          throw new ValidationError('Orihime character setup verification is unavailable');
        }
        const version = await this.dependencies.characterSetup.verify(scope, command.target_id, command.payload.story_setup);
        const prepared = await withOrihimeStepProviderReplay(context.step.id, context.claim.leaseToken, () => this.dependencies.characterAutofill.prepareEpisodeCharacters(
          scope.actorUserId, command.target_id, version, scope.organizationId, command.payload.include_appearance_review,
        ));
        return this.restorePrepared(context, { operation: command.operation, prepared });
      }
      case 'generate_episode_page_skeleton': {
        const result = await this.dependencies.pageSkeleton.enqueueEpisodePageSkeleton(
          scope.actorUserId, command.target_id, {
            overwriteExisting: command.payload.overwrite_existing,
            preserveGeneratedImages: command.payload.preserve_generated_images,
            applyProductionNotes: command.payload.apply_production_notes,
            applyStoryPlan: false,
            language: command.payload.language,
          }, scope.organizationId, { reservedJobId: context.step.id,
            onJobPersisted: (jobId) => this.dependencies.admission.persist(context, jobId,
              { episode_id: command.target_id, job_id: jobId, workflow: command.operation }) },
        );
        return { kind: 'waiting_job', jobId: result.jobId,
          result: { episode_id: command.target_id, job_id: result.jobId, workflow: command.operation }, durablyLinked: true };
      }
      case 'autofill_episode_pages_from_story': {
        const payload = command.payload;
        const result = await this.dependencies.storyAutofill.enqueueEpisodeStoryAutofill(
          scope.actorUserId, command.target_id, payload.language, scope.organizationId, {
            productionNotesVersion: payload.production_notes_version,
            stateAutofillEnabled: payload.state_autofill_enabled,
            stateAutofillVersion: payload.state_autofill_version,
            stateAssignmentPolicy: payload.state_assignment_policy,
          }, { reservedJobId: context.step.id,
            onJobPersisted: (jobId) => this.dependencies.admission.persist(context, jobId,
              { episode_id: command.target_id, job_id: jobId, workflow: command.operation }) },
        );
        return { kind: 'waiting_job', jobId: result.jobId,
          result: { episode_id: command.target_id, job_id: result.jobId, workflow: command.operation }, durablyLinked: true };
      }
      case 'autofill_page_from_scenes': {
        const prepared = await withOrihimeStepProviderReplay(context.step.id, context.claim.leaseToken, () => this.dependencies.page.prepareAutofillFromScenes(
          scope.actorUserId, command.target_id, command.payload.language, scope.organizationId,
        ));
        return this.restorePrepared(context, { operation: command.operation, prepared });
      }
    }
  }

  public restorePrepared(context: AgentActionExecutionContext, payload: unknown): Extract<AgentActionExecutionResult, { kind: 'prepared' }> {
    if (context.command.operation === 'execute_work_action') {
      const restored = this.dependencies.existingActions.restorePrepared?.({ ...context, command: context.command }, payload);
      if (restored === undefined) throw new ValidationError('Prepared work action restoration is unavailable');
      return restored;
    }
    if (typeof payload !== 'object' || payload === null || !('operation' in payload) || !('prepared' in payload)
      || payload.operation !== context.command.operation || typeof payload.prepared !== 'object' || payload.prepared === null) {
      throw new ValidationError('Prepared autofill payload is invalid');
    }
    const prepared = payload.prepared;
    if (!('userId' in prepared) || prepared.userId !== context.scope.actorUserId
      || !('organizationId' in prepared) || prepared.organizationId !== context.scope.organizationId) throw new ValidationError('Prepared autofill scope is invalid');
    if (payload.operation === 'autofill_episode_characters') {
      if (!('episodeId' in prepared) || prepared.episodeId !== context.command.target_id || !('candidates' in prepared) || !Array.isArray(prepared.candidates)) throw new ValidationError('Prepared character autofill is invalid');
      return { kind: 'prepared', payload, apply: async (client) => {
        const result = await this.dependencies.characterAutofill.applyPreparedEpisodeCharacters(prepared as PreparedCharacterAutofill, client);
        return { kind: 'completed', afterRevision: await this.dependencies.revisions.read(context.scope, context.command, client),
          result: { episode_id: context.command.target_id, character_autofill: result } };
      } };
    }
    if (payload.operation !== 'autofill_page_from_scenes' || !('pageId' in prepared) || prepared.pageId !== context.command.target_id || !('fingerprint' in prepared) || typeof prepared.fingerprint !== 'string') throw new ValidationError('Prepared page autofill is invalid');
    return { kind: 'prepared', payload, apply: async (client) => {
      const result = await this.dependencies.page.applyPreparedAutofillFromScenes(prepared as PreparedPageAutofill, client);
      return { kind: 'completed', afterRevision: await this.dependencies.revisions.read(context.scope, context.command, client),
        result: { page_id: context.command.target_id, page_autofill: result } };
    } };
  }

  private async observeLinkedJob(
    context: AgentActionExecutionContext,
    jobId: string,
  ): Promise<AgentActionExecutionResult> {
    const job = await this.dependencies.jobs.read(context.scope, jobId);
    if (job.status === 'queued' || job.status === 'processing') {
      return { kind: 'waiting_job', jobId, result: { ...job.result, job_id: jobId, status: job.status } };
    }
    if (job.status === 'failed' || job.status === 'cancelled') {
      throw new ConflictError(job.errorCode === null
        ? 'Agent creative job did not complete'
        : `Agent creative job did not complete: ${job.errorCode}`);
    }
    if (job.status !== 'completed') throw new ValidationError('Agent creative job status is invalid');
    return { kind: 'completed', afterRevision: await this.dependencies.revisions.read(context.scope, context.command),
      result: { ...job.result, job_id: jobId, status: job.status } };
  }
}

export class AgentQueuedCreativeJobAdmissionService implements AgentQueuedCreativeJobAdmissionPort {
  public constructor(private readonly repository: AgentRepositoryPort) {}

  public async persist(
    context: AgentActionExecutionContext,
    jobId: string,
    result: Record<string, unknown>,
    client?: DatabaseClient,
  ): Promise<void> {
    const persist = async (transaction: ReturnType<typeof createTransactionBoundAgentRepository>): Promise<void> => {
      const locked = await transaction.lockRunForStep({ runId: context.claim.run.id, leaseToken: context.claim.leaseToken });
      if (locked === null || locked.cancelRequestedAt !== null) throw new ConflictError('Agent queued tool lease is stale');
      await transaction.linkGenerationJob({ stepId: context.step.id, jobId, attemptNumber: 0, purpose: 'initial' });
      if (await transaction.setStepState({ stepId: context.step.id, leaseToken: context.claim.leaseToken,
        status: 'waiting_job', result }) === null) throw new ConflictError('Agent queued tool step is stale');
      const afterStep = await transaction.lockRunForStep({ runId: context.claim.run.id, leaseToken: context.claim.leaseToken });
      if (afterStep === null || await transaction.transitionRun({ runId: context.claim.run.id,
        leaseToken: context.claim.leaseToken, expectedStateVersion: afterStep.stateVersion,
        status: 'waiting_job', waitReason: null, partialInfo: { ...afterStep.partialInfo,
          waiting_step_id: context.step.id, job_id: jobId } }) === null) {
        throw new ConflictError('Agent queued tool run is stale');
      }
    };
    if (client !== undefined) {
      await persist(createTransactionBoundAgentRepository(client));
      return;
    }
    await this.repository.transaction(async (transaction) => persist(transaction));
  }
}
