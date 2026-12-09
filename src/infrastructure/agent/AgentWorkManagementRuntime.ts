import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import type { Env } from '../../lib/env.js';
import { ConfigurationError, ConflictError } from '../../domain/errors/index.js';
import {
  CANONICAL_REPOSITORY_SCHEMA_PROFILE,
  type RepositorySchemaProfile,
} from '../../repositories/RepositorySchemaProfile.js';
import { PostgresAgentWorkRepository } from '../../repositories/AgentWorkRepository.js';
import { PostgresGenerationBatchRepository } from '../../repositories/GenerationBatchRepository.js';
import { PostgresGenerationJobRepository } from '../../repositories/GenerationJobRepository.js';
import { PostgresOrganizationRepository } from '../../repositories/OrganizationRepository.js';
import { bindTransaction } from '../../repositories/TransactionBoundDatabase.js';
import { JobService } from '../../services/job/JobService.js';
import { OrganizationService } from '../../services/organization/OrganizationService.js';
import {
  AgentWorkManagementToolService,
  type AgentGenerationBatchManagementPort,
  type AgentWorkManagementBoundServices,
  type AgentWorkManagementServiceFactoryPort,
} from '../../services/agent/AgentWorkManagementToolService.js';
import type { AgentCreativeRevisionPort } from '../../services/agent/AgentCreativeToolService.js';
import { createGenerationBatchRuntime } from '../generation/GenerationBatchRuntime.js';
import type { GenerationWorkerWarmService } from '../../services/generation/GenerationWorkerWarmService.js';
import type { FencedStateReferenceRuntime } from '../state/FencedStateReferenceRuntime.js';
import { createWorkDeletionRuntime } from '../work/WorkDeletionRuntime.js';

export interface AgentWorkManagementRuntimeDependencies {
  database: DatabaseClient & TransactionRunner;
  environment: Env;
  revisions: Pick<AgentCreativeRevisionPort, 'read'>;
  schemaProfile?: RepositorySchemaProfile;
  stateReferences?: FencedStateReferenceRuntime;
  agentImageStorageSchemaAvailable?: boolean;
  generationWarm?: Pick<GenerationWorkerWarmService, 'requestWarm'> | null;
}

/** Recreates the ordinary production service graph on the exact receipt
 * transaction supplied by AgentOperationService. No route-only authorization
 * or caller-provided request key is bypassed. */
export class AgentWorkManagementRuntimeFactory implements AgentWorkManagementServiceFactoryPort {
  private readonly schemaProfile: RepositorySchemaProfile;

  public constructor(private readonly dependencies: Omit<AgentWorkManagementRuntimeDependencies, 'revisions'>) {
    this.schemaProfile = dependencies.schemaProfile ?? CANONICAL_REPOSITORY_SCHEMA_PROFILE;
  }

  public bind(client: DatabaseClient): AgentWorkManagementBoundServices {
    const database = bindTransaction(client);
    const batches = generationBatchesOrUnavailable(
      createGenerationBatchRuntime(this.dependencies.environment, database, this.schemaProfile,
        { warm: this.dependencies.generationWarm ?? null }),
    );
    const organizations = new OrganizationService(new PostgresOrganizationRepository(database, database));
    const works = new PostgresAgentWorkRepository(client);
    const batchRepository = new PostgresGenerationBatchRepository();
    return {
      authorizeWrite: async (scope) => { await works.requireWork(scope, true); },
      authorizeGenerate: async (scope) => {
        await works.requireWork(scope, true);
        if (scope.organizationId !== null) {
          await organizations.requireMembership(scope.organizationId, scope.actorUserId, 'generate', client);
        }
      },
      batches,
      batchRequestKeys: {
        read: async (userId, batchId, organizationId = null) => {
          const found = await batchRepository.find(client, userId, organizationId, batchId, true);
          if (found.batch.requestKey === null) throw new ConflictError('Generation batch has no accepted request key');
          return found.batch.requestKey;
        },
      },
      deletions: createWorkDeletionRuntime(
        this.dependencies.environment,
        database,
        this.dependencies.stateReferences,
        workDeletionProfile(this.schemaProfile),
        this.dependencies.agentImageStorageSchemaAvailable === true,
      ).service,
      jobs: new JobService(
        new PostgresGenerationJobRepository(database, this.schemaProfile),
        undefined, undefined, undefined, undefined, true, true,
      ),
    };
  }
}

function workDeletionProfile(
  profile: RepositorySchemaProfile,
): 'canonical' | 'legacy_2debe_v1' | 'production44_expanded_pg18_v1' {
  if (profile === 'canonical' || profile === 'legacy_2debe_v1' || profile === 'production44_expanded_pg18_v1') {
    return profile;
  }
  throw new ConfigurationError('Work management requires the expanded work-deletion schema profile');
}

export function createAgentWorkManagementToolService(
  dependencies: AgentWorkManagementRuntimeDependencies,
): AgentWorkManagementToolService {
  const schemaProfile = dependencies.schemaProfile ?? CANONICAL_REPOSITORY_SCHEMA_PROFILE;
  const pricingBatches = generationBatchesOrUnavailable(
    createGenerationBatchRuntime(dependencies.environment, dependencies.database, schemaProfile,
      { warm: dependencies.generationWarm ?? null }),
  );
  const factory = new AgentWorkManagementRuntimeFactory({
    database: dependencies.database,
    environment: dependencies.environment,
    schemaProfile,
    stateReferences: dependencies.stateReferences,
    agentImageStorageSchemaAvailable: dependencies.agentImageStorageSchemaAvailable,
    generationWarm: dependencies.generationWarm,
  });
  return new AgentWorkManagementToolService({
    bind: (client) => factory.bind(client),
    pricingBatches,
    revisions: dependencies.revisions,
  });
}

function generationBatchesOrUnavailable(
  service: AgentGenerationBatchManagementPort | undefined,
): AgentGenerationBatchManagementPort {
  if (service !== undefined) return service;
  const unavailable = async (): Promise<never> => {
    throw new ConflictError('Generation batches are temporarily disabled');
  };
  return {
    issue: unavailable,
    accept: unavailable,
    resume: unavailable,
    get: unavailable,
    cancel: unavailable,
  };
}
