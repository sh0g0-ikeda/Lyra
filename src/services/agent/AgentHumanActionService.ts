import type { AgentAdoptCandidate, AgentUndoConfirm, AgentUndoPreview } from '../../../packages/api-contract/src/workAgent.js';
import { ValidationError } from '../../domain/errors/index.js';
import type { PostgresAgentArtifactRepository } from '../../repositories/AgentArtifactRepository.js';
import type { PostgresAgentHumanActionRepository } from '../../repositories/AgentHumanActionRepository.js';
import type { TransactionalEntityReferenceServicePort } from '../entity/EntityReferenceService.js';
import type { AgentArtifactService, AgentArtifactView } from './AgentArtifactService.js';
import type { AgentHumanActionPort } from './AgentApplicationService.js';
import type { AgentActorScope } from './AgentRepository.js';
import type { AgentUndoService } from './AgentUndoService.js';

export interface AgentHumanActionServiceDependencies {
  repository: PostgresAgentHumanActionRepository;
  artifacts: AgentArtifactService;
  artifactRepository: Pick<PostgresAgentArtifactRepository, 'findForActor'>;
  references: TransactionalEntityReferenceServicePort;
  undo: AgentUndoService;
}

/** Explicit human boundary for candidate adoption and durable request undo. */
export class AgentHumanActionService implements AgentHumanActionPort {
  public constructor(private readonly dependencies: AgentHumanActionServiceDependencies) {}

  public async adopt(
    scope: AgentActorScope,
    artifactId: string,
    input: AgentAdoptCandidate,
  ): Promise<AgentArtifactView> {
    const artifact = await this.dependencies.artifactRepository.findForActor(scope, artifactId);
    const artifactScope = { ...scope, chatId: artifact.chatId, workId: artifact.workId };
    const adoption = {
      artifactId,
      expectedCandidateRevision: input.expected_candidate_revision,
      expectedTargetRevision: input.expected_target_revision,
      idempotencyKey: input.idempotency_key,
    };
    if (artifact.targetType === 'page') {
      const result = await this.dependencies.artifacts.adoptPage(artifactScope, adoption, {
        journal: (client, journal) => this.dependencies.repository.recordPageAdoption(client, scope, journal),
      });
      return result.artifact;
    }
    if (artifact.targetType === 'entity') {
      const result = await this.dependencies.artifacts.adoptReference(artifactScope, adoption, this.dependencies.references, {
        journal: (client, journal) => this.dependencies.repository.recordReferenceAdoption(client, scope, journal),
      });
      return result.artifact;
    }
    throw new ValidationError('Image candidate has no adoptable target');
  }

  public async previewUndo(scope: AgentActorScope, runId: string): Promise<AgentUndoPreview> {
    return this.dependencies.undo.preview(scope, runId);
  }

  public async confirmUndo(
    scope: AgentActorScope,
    undoId: string,
    input: AgentUndoConfirm,
  ): Promise<{ runId: string }> {
    return this.dependencies.undo.confirm(scope, undoId, input);
  }
}
