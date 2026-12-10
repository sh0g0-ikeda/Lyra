import type { DatabaseClient } from '../../lib/db.js';
import type { AgentWorkActionCommand } from '../../domain/agent/AgentCommand.js';
import { ResourceStaleError, ValidationError } from '../../domain/errors/index.js';
import type { PanelEntityAssignment } from '../../domain/types/panelEntityAssignment.js';
import type { StoryServicePort } from '../story/StoryService.js';
import type { EntityServicePort } from '../entity/EntityService.js';
import type { SceneServicePort } from '../scene/SceneService.js';
import type { PanelEntityAssignmentServicePort } from '../page/PanelEntityAssignmentService.js';
import type { PageLayoutServicePort } from '../page/PageLayoutService.js';
import type { BalloonServicePort } from '../page/BalloonService.js';
import type {
  AgentActionExecutionContext,
  AgentActionExecutionResult,
  AgentCompletedAction,
} from './AgentOperationService.js';
import type { AgentWorkActionHandlerPort } from './AgentCreativeToolService.js';
import type { AgentCreativeRevisionPort } from './AgentCreativeToolService.js';
import type { AgentWorkScope } from '../../repositories/AgentWorkRepository.js';
import { canonicalHash } from '../../domain/agent/AgentPolicy.js';

export type AgentCrudAction = Exclude<AgentWorkActionCommand['payload']['action'],
  'cancel_job' | 'retry_job' | 'export_episode' | 'export_page' | 'show_saved_image'>;

export type PreparedAgentPageConfirmation = unknown;

export interface AgentCrudPageFinalizePreparationPort {
  prepareConfirmPage(
    userId: string,
    pageId: string,
    organizationId?: string | null,
  ): Promise<PreparedAgentPageConfirmation>;
}

export interface AgentCrudPageFinalizeBoundPort {
  applyPreparedConfirmPage(prepared: PreparedAgentPageConfirmation, client: DatabaseClient): Promise<void>;
  reopenPage(userId: string, pageId: string, organizationId?: string | null): Promise<void>;
}

export interface AgentCrudBoundServices {
  authorizeWrite(scope: AgentWorkScope): Promise<void>;
  story: Pick<StoryServicePort,
    'createChapter' | 'deleteChapter' | 'moveChapter' | 'createEpisode' | 'deleteEpisode' | 'moveEpisode'>;
  entities: Pick<EntityServicePort, 'deleteEntity'>;
  scenes: Pick<SceneServicePort,
    'createEntityState' | 'updateEntityState' | 'createScene' | 'updateScene' | 'deleteScene'>;
  assignments: Pick<PanelEntityAssignmentServicePort, 'replacePanelEntityAssignments'>;
  layout: Pick<PageLayoutServicePort, 'applyTemplate'>;
  balloons: Pick<BalloonServicePort,
    'createBalloon' | 'updateBalloon' | 'deleteBalloon' | 'autoGenerateBalloons'>;
  finalize: AgentCrudPageFinalizeBoundPort;
}

export interface AgentCrudServiceFactoryPort {
  bind(client: DatabaseClient): AgentCrudBoundServices;
}

export interface AgentCrudToolDependencies {
  bind: AgentCrudServiceFactoryPort['bind'];
  revisions: Pick<AgentCreativeRevisionPort, 'read'>;
  pageFinalize: AgentCrudPageFinalizePreparationPort;
}

const SUPPORTED_ACTIONS = new Set<AgentCrudAction>([
  'create_chapter', 'delete_chapter', 'move_chapter',
  'create_episode', 'delete_episode', 'move_episode',
  'delete_entity', 'create_entity_state', 'update_entity_state',
  'create_scene', 'update_scene', 'delete_scene',
  'replace_panel_entities', 'apply_page_layout_template',
  'create_balloon', 'update_balloon', 'delete_balloon', 'auto_balloons',
  'confirm_page', 'reopen_page',
]);

/**
 * Executes the existing editor services inside the agent receipt transaction.
 * The approved exact command is closed over by the prepared action; model output
 * is never reparsed or used to select a different operation during apply.
 */
export class AgentCrudToolService implements AgentWorkActionHandlerPort {
  public constructor(private readonly dependencies: AgentCrudToolDependencies) {}

  public supports(action: AgentWorkActionCommand['payload']['action']): boolean {
    return SUPPORTED_ACTIONS.has(action as AgentCrudAction);
  }

  public async execute(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
  ): Promise<AgentActionExecutionResult> {
    if (!this.supports(context.command.payload.action)) {
      throw new ValidationError(`Agent CRUD action is unavailable: ${context.command.payload.action}`);
    }
    const confirmPreparation = context.command.payload.action === 'confirm_page'
      ? await this.dependencies.pageFinalize.prepareConfirmPage(
          context.scope.actorUserId,
          context.command.target_id,
          context.scope.organizationId,
        )
      : null;
    const payload = confirmPreparation === null
      ? null
      : { action: 'confirm_page' as const, prepared: confirmPreparation };
    return {
      kind: 'prepared',
      payload,
      apply: (client) => this.apply(client, context, confirmPreparation),
    };
  }

  private async apply(
    client: DatabaseClient,
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
    confirmPreparation: PreparedAgentPageConfirmation | null,
  ): Promise<AgentCompletedAction> {
    const services = this.dependencies.bind(client);
    await services.authorizeWrite(context.scope);
    const currentRevision = await this.dependencies.revisions.read(context.scope, context.command, client);
    if (currentRevision !== context.expectedRevision) throw new ResourceStaleError();
    const result = await dispatchCrudAction(services, context, confirmPreparation, client);
    const afterRevision = deletesRevisionTarget(context.command.payload.action)
      ? `deleted:${canonicalHash({ command: context.command, approvedRevision: context.expectedRevision })}`
      : await this.dependencies.revisions.read(context.scope, context.command, client);
    return { kind: 'completed', afterRevision, result };
  }
}

function deletesRevisionTarget(action: AgentWorkActionCommand['payload']['action']): boolean {
  return action === 'delete_chapter' || action === 'delete_episode' || action === 'delete_entity';
}

async function dispatchCrudAction(
  services: AgentCrudBoundServices,
  context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
  confirmPreparation: PreparedAgentPageConfirmation | null,
  client: DatabaseClient,
): Promise<Record<string, unknown>> {
  const { actorUserId, organizationId } = context.scope;
  const { command } = context;
  const targetId = command.target_id;
  const payload = command.payload;
  switch (payload.action) {
    case 'create_chapter': {
      const input = payload.input;
      const chapter = await services.story.createChapter(actorUserId, targetId, {
        order: input.order,
        title: input.title ?? null,
        purpose: input.purpose ?? null,
        startingState: input.starting_state ?? null,
        endingState: input.ending_state ?? null,
        emotionCurve: input.emotion_curve ?? null,
        entitiesInvolved: input.entities_involved ?? [],
        keyBeats: input.key_beats ?? [],
      }, organizationId);
      return { action: payload.action, chapter_id: chapter.id, work_id: chapter.workId };
    }
    case 'delete_chapter':
      await services.story.deleteChapter(actorUserId, targetId, organizationId);
      return { action: payload.action, chapter_id: targetId, deleted: true };
    case 'move_chapter': {
      const chapter = await services.story.moveChapter(actorUserId, targetId, payload.input.direction, organizationId);
      return { action: payload.action, chapter_id: chapter.id, work_id: chapter.workId, order: chapter.order };
    }
    case 'create_episode': {
      const input = payload.input;
      const episode = await services.story.createEpisode(actorUserId, targetId, {
        order: input.order,
        title: input.title ?? null,
        purpose: input.purpose ?? null,
        storyInputMode: input.story_input_mode,
        storyFullDraft: input.story_full_draft ?? null,
        introduction: input.introduction ?? null,
        middle: input.middle ?? null,
        climax: input.climax ?? null,
        endingHook: input.ending_hook ?? null,
        estimatedPages: input.estimated_pages,
        entitiesInvolved: input.entities_involved ?? [],
      }, organizationId);
      return { action: payload.action, episode_id: episode.id, chapter_id: episode.chapterId };
    }
    case 'delete_episode':
      await services.story.deleteEpisode(actorUserId, targetId, organizationId);
      return { action: payload.action, episode_id: targetId, deleted: true };
    case 'move_episode': {
      const episode = await services.story.moveEpisode(
        actorUserId, targetId, payload.input.direction, organizationId, payload.input.cross_chapter,
      );
      return { action: payload.action, episode_id: episode.id, chapter_id: episode.chapterId, order: episode.order };
    }
    case 'delete_entity':
      await services.entities.deleteEntity(actorUserId, targetId, organizationId);
      return { action: payload.action, entity_id: targetId, deleted: true };
    case 'create_entity_state': {
      const input = payload.input;
      const state = await services.scenes.createEntityState(actorUserId, targetId, {
        name: input.name,
        description: input.description,
        sceneId: input.scene_id ?? null,
        costumeNote: input.costume_note ?? null,
        costumeRefId: input.costume_ref_id ?? null,
        conditionNote: input.condition_note ?? null,
        hairNote: input.hair_note ?? null,
        expressionDefault: input.expression_default,
        extraNote: input.extra_note ?? null,
      }, organizationId);
      return { action: payload.action, entity_id: targetId, state_id: state.id };
    }
    case 'update_entity_state': {
      const input = payload.input;
      const state = await services.scenes.updateEntityState(actorUserId, targetId, payload.state_id, {
        name: input.name,
        description: input.description,
        sceneId: input.scene_id,
        costumeNote: input.costume_note,
        costumeRefId: input.costume_ref_id,
        conditionNote: input.condition_note,
        hairNote: input.hair_note,
        expressionDefault: input.expression_default,
        extraNote: input.extra_note,
      }, organizationId);
      return { action: payload.action, entity_id: targetId, state_id: state.id };
    }
    case 'create_scene': {
      const input = payload.input;
      const scene = await services.scenes.createScene(actorUserId, targetId, {
        order: input.order,
        location: input.location ?? null,
        time: input.time ?? null,
        atmosphere: input.atmosphere ?? null,
        involvedEntityIds: input.involved_entity_ids ?? [],
      }, organizationId);
      return { action: payload.action, episode_id: targetId, scene_id: scene.id };
    }
    case 'update_scene': {
      const input = payload.input;
      const scene = await services.scenes.updateScene(actorUserId, payload.scene_id, {
        order: input.order,
        location: input.location,
        time: input.time,
        atmosphere: input.atmosphere,
        involvedEntityIds: input.involved_entity_ids,
        status: input.status,
      }, organizationId);
      return { action: payload.action, episode_id: targetId, scene_id: scene.id };
    }
    case 'delete_scene':
      await services.scenes.deleteScene(actorUserId, payload.scene_id, organizationId);
      return { action: payload.action, episode_id: targetId, scene_id: payload.scene_id, deleted: true };
    case 'replace_panel_entities': {
      const assignments = await services.assignments.replacePanelEntityAssignments(
        actorUserId,
        payload.panel_id,
        payload.input.entities.map(toAssignment),
        organizationId,
        payload.input.expected_entities?.map(toAssignment),
      );
      return { action: payload.action, page_id: targetId, panel_id: payload.panel_id,
        entity_ids: assignments.map((assignment) => assignment.entityId) };
    }
    case 'apply_page_layout_template': {
      const application = await services.layout.applyTemplate(actorUserId, targetId, {
        templateId: payload.input.template_id,
        allowPanelTruncation: payload.input.allow_panel_truncation,
      }, organizationId);
      return { action: payload.action, page_id: targetId, template_id: application.templateId,
        panel_count: application.panelCount, created_panel_count: application.createdPanelCount,
        deleted_panel_count: application.deletedPanelCount };
    }
    case 'create_balloon': {
      const input = payload.input;
      const balloon = await services.balloons.createBalloon(actorUserId, targetId, {
        speakerEntityId: input.speaker_entity_id ?? null,
        balloonType: input.balloon_type,
        writingMode: input.writing_mode,
        text: input.text,
        position: input.position,
        tail: toBalloonTail(input.tail, null),
        fontSize: input.font_size,
        fontFamily: input.font_family,
        panelOrderReference: input.panel_order_reference ?? null,
        zIndex: input.z_index,
      }, organizationId);
      return { action: payload.action, page_id: targetId, balloon_id: balloon.id };
    }
    case 'update_balloon': {
      const input = payload.input;
      const balloon = await services.balloons.updateBalloon(actorUserId, payload.balloon_id, {
        speakerEntityId: input.speaker_entity_id,
        balloonType: input.balloon_type,
        writingMode: input.writing_mode,
        text: input.text,
        position: input.position,
        tail: toBalloonTail(input.tail, undefined),
        fontSize: input.font_size,
        fontFamily: input.font_family,
        panelOrderReference: input.panel_order_reference,
        zIndex: input.z_index,
      }, organizationId);
      return { action: payload.action, page_id: targetId, balloon_id: balloon.id };
    }
    case 'delete_balloon':
      await services.balloons.deleteBalloon(actorUserId, payload.balloon_id, organizationId);
      return { action: payload.action, page_id: targetId, balloon_id: payload.balloon_id, deleted: true };
    case 'auto_balloons': {
      const balloons = await services.balloons.autoGenerateBalloons(actorUserId, targetId, organizationId);
      return { action: payload.action, page_id: targetId, balloon_ids: balloons.map((balloon) => balloon.id) };
    }
    case 'confirm_page':
      if (confirmPreparation === null) throw new ValidationError('Page confirmation preparation is missing');
      await services.finalize.applyPreparedConfirmPage(confirmPreparation, client);
      return { action: payload.action, page_id: targetId, status: 'confirmed' };
    case 'reopen_page':
      await services.finalize.reopenPage(actorUserId, targetId, organizationId);
      return { action: payload.action, page_id: targetId, status: 'editing' };
    default:
      throw new ValidationError(`Agent CRUD action is unavailable: ${payload.action}`);
  }
}

function toAssignment(
  input: Extract<AgentWorkActionCommand['payload'], { action: 'replace_panel_entities' }>['input']['entities'][number],
): PanelEntityAssignment {
  return {
    entityId: input.entity_id,
    role: input.role,
    expression: input.expression,
    customExpression: input.expression === 'custom' ? input.custom_expression : null,
    action: input.action,
    customAction: input.action === 'custom' ? input.custom_action : null,
    position: input.position,
    facingDirection: input.facing_direction,
    effectNote: input.effect_note,
    stateId: input.state_id,
  };
}

function toBalloonTail<T extends null | undefined>(
  tail: { base_x: number; base_y: number; tip_x: number; tip_y: number } | null | undefined,
  missing: T,
): { baseX: number; baseY: number; tipX: number; tipY: number } | null | T {
  if (tail === undefined) return missing;
  if (tail === null) return null;
  return { baseX: tail.base_x, baseY: tail.base_y, tipX: tail.tip_x, tipY: tail.tip_y };
}
