import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import { PostgresPageImageSourceAccess } from '../../services/storage/PageImageSourceAccess.js';
import { PostgresAgentPageImageSourceRepository } from '../../repositories/AgentPageImageSourceRepository.js';
import {
  CANONICAL_REPOSITORY_SCHEMA_PROFILE,
  type RepositorySchemaProfile,
} from '../../repositories/RepositorySchemaProfile.js';
import { PostgresStoryRepository } from '../../repositories/StoryRepository.js';
import { PostgresEntityRepository } from '../../repositories/EntityRepository.js';
import { PostgresWorkRepository } from '../../repositories/WorkRepository.js';
import { PostgresSceneRepository } from '../../repositories/SceneRepository.js';
import { PostgresPanelRepository } from '../../repositories/PanelRepository.js';
import { PostgresPanelFrameRepository } from '../../repositories/PanelFrameRepository.js';
import { PostgresPanelEntityAssignmentRepository } from '../../repositories/PanelEntityAssignmentRepository.js';
import { PostgresPageLayoutRepository } from '../../repositories/PageLayoutRepository.js';
import { PostgresPageRepository } from '../../repositories/PageRepository.js';
import { PostgresBalloonRepository } from '../../repositories/BalloonRepository.js';
import { PostgresAgentWorkRepository } from '../../repositories/AgentWorkRepository.js';
import { StoryService } from '../../services/story/StoryService.js';
import { EntityService } from '../../services/entity/EntityService.js';
import { SceneService } from '../../services/scene/SceneService.js';
import { PanelEntityAssignmentService } from '../../services/page/PanelEntityAssignmentService.js';
import { PageLayoutService } from '../../services/page/PageLayoutService.js';
import { BalloonService } from '../../services/page/BalloonService.js';
import {
  PageFinalizeService,
} from '../../services/page/PageFinalizeService.js';
import type { StoredImageLoaderPort } from '../aws/S3StoredImageLoader.js';
import type { FinalPageImageStoragePort } from '../aws/S3FinalPageImageStorage.js';
import type { PageBalloonComposerPort } from '../../services/page/PageBalloonComposer.js';
import {
  AgentCrudToolService,
  type AgentCrudBoundServices,
  type AgentCrudServiceFactoryPort,
} from '../../services/agent/AgentCrudToolService.js';
import type { AgentCreativeRevisionPort } from '../../services/agent/AgentCreativeToolService.js';

export interface AgentCreativeRuntimeDependencies {
  database: DatabaseClient & TransactionRunner;
  revisions: AgentCreativeRevisionPort;
  storedImageLoader: StoredImageLoaderPort;
  pageBalloonComposer: PageBalloonComposerPort;
  finalPageImageStorage: FinalPageImageStoragePort;
  schemaProfile?: RepositorySchemaProfile;
}

/**
 * Produces the same service graph as the ordinary editor, with every repository
 * rebound to the receipt transaction supplied by AgentOperationService.
 */
export class AgentCreativeCrudRuntimeFactory implements AgentCrudServiceFactoryPort {
  private readonly schemaProfile: RepositorySchemaProfile;

  public constructor(private readonly dependencies: Omit<AgentCreativeRuntimeDependencies, 'revisions'>) {
    this.schemaProfile = dependencies.schemaProfile ?? CANONICAL_REPOSITORY_SCHEMA_PROFILE;
  }

  public bind(client: DatabaseClient): AgentCrudBoundServices {
    const transactionClient = asTransactionClient(client);
    const storyRepository = new PostgresStoryRepository(client, transactionClient, this.schemaProfile);
    const entityRepository = new PostgresEntityRepository(client, this.schemaProfile, transactionClient);
    const sceneRepository = new PostgresSceneRepository(client, this.schemaProfile, transactionClient);
    const panelRepository = new PostgresPanelRepository(transactionClient, this.schemaProfile);
    const panelFrameRepository = new PostgresPanelFrameRepository(transactionClient, this.schemaProfile);
    const balloonRepository = new PostgresBalloonRepository(transactionClient);
    const pageRepository = new PostgresPageRepository(client, this.schemaProfile, transactionClient);
    const pageFinalize = new PageFinalizeService(
      pageRepository,
      balloonRepository,
      this.dependencies.storedImageLoader,
      this.dependencies.pageBalloonComposer,
      this.dependencies.finalPageImageStorage,
      new PostgresPageImageSourceAccess(new PostgresAgentPageImageSourceRepository(client), true),
    );
    return {
      authorizeWrite: async (scope) => {
        await new PostgresAgentWorkRepository(client).requireWork(scope, true);
      },
      story: new StoryService(storyRepository, entityRepository),
      entities: new EntityService(entityRepository, new PostgresWorkRepository(client)),
      scenes: new SceneService(sceneRepository, entityRepository),
      assignments: new PanelEntityAssignmentService(
        new PostgresPanelEntityAssignmentRepository(transactionClient, this.schemaProfile),
      ),
      layout: new PageLayoutService(new PostgresPageLayoutRepository(transactionClient, this.schemaProfile)),
      balloons: new BalloonService(balloonRepository, entityRepository, panelRepository, panelFrameRepository),
      finalize: {
        applyPreparedConfirmPage: (prepared) => pageFinalize.applyPreparedConfirmPage(prepared),
        reopenPage: (userId, pageId, organizationId) => pageFinalize.reopenPage(userId, pageId, organizationId),
      },
    };
  }
}

export function createAgentCrudToolService(dependencies: AgentCreativeRuntimeDependencies): AgentCrudToolService {
  const schemaProfile = dependencies.schemaProfile ?? CANONICAL_REPOSITORY_SCHEMA_PROFILE;
  const factory = new AgentCreativeCrudRuntimeFactory({
    database: dependencies.database,
    storedImageLoader: dependencies.storedImageLoader,
    pageBalloonComposer: dependencies.pageBalloonComposer,
    finalPageImageStorage: dependencies.finalPageImageStorage,
    schemaProfile,
  });
  const pageFinalize = new PageFinalizeService(
    new PostgresPageRepository(dependencies.database, schemaProfile, dependencies.database),
    new PostgresBalloonRepository(dependencies.database),
    dependencies.storedImageLoader,
    dependencies.pageBalloonComposer,
    dependencies.finalPageImageStorage,
    new PostgresPageImageSourceAccess(new PostgresAgentPageImageSourceRepository(dependencies.database), true),
  );
  return new AgentCrudToolService({
    bind: (client) => factory.bind(client),
    revisions: dependencies.revisions,
    pageFinalize,
  });
}

function asTransactionClient(client: DatabaseClient): DatabaseClient & TransactionRunner {
  return {
    query: client.query.bind(client),
    transaction: async (work) => work(client),
  };
}
