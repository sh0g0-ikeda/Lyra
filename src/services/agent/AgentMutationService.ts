import type { DatabaseClient } from '../../lib/db.js';
import { ConfigurationError, ResourceStaleError, ValidationError } from '../../domain/errors/index.js';
import { canonicalHash } from '../../domain/agent/AgentPolicy.js';
import type { AgentCommand, AgentMutationCommand } from '../../domain/agent/AgentCommand.js';
import type { UpdateChapterInput, UpdateEpisodeInput, UpdateWorkInput } from '../../domain/types/story.js';
import type { UpdatePanelInput } from '../../domain/types/panel.js';
import type { UpsertPanelFrameInput } from '../../domain/types/panelFrame.js';
import type { UpdatePageSettingsInput } from '../../domain/types/page.js';
import { bindTransaction } from '../../repositories/TransactionBoundDatabase.js';
import { PostgresEntityRepository } from '../../repositories/EntityRepository.js';
import { PostgresWorkRepository } from '../../repositories/WorkRepository.js';
import { PostgresStoryRepository } from '../../repositories/StoryRepository.js';
import { PostgresPanelRepository } from '../../repositories/PanelRepository.js';
import { PostgresPanelFrameRepository } from '../../repositories/PanelFrameRepository.js';
import { PostgresPageRepository } from '../../repositories/PageRepository.js';
import { PostgresPagePanelStructureRepository } from '../../repositories/PagePanelStructureRepository.js';
import type { RepositorySchemaProfile } from '../../repositories/RepositorySchemaProfile.js';
import {
  PostgresAgentWorkRepository, snapshotFingerprint, snapshotRevision,
  type AgentResourceSnapshot, type AgentSnapshotKind, type AgentWorkScope,
} from '../../repositories/AgentWorkRepository.js';
import { EntityService } from '../entity/EntityService.js';
import { StoryService } from '../story/StoryService.js';
import { PanelService } from '../page/PanelService.js';
import { PanelFrameService } from '../page/PanelFrameService.js';
import { PageService } from '../page/PageService.js';
import { PagePanelStructureService } from '../page/PagePanelStructureService.js';
import type {
  CompiledStyleReference, CompileStyleReferenceInput, StyleReferenceCompilerPort,
} from '../style/StyleReferenceCompiler.js';

export type { AgentMutationCommand } from '../../domain/agent/AgentCommand.js';

export interface PreparedAgentMutation {
  commandDigest: string;
  styleCompilation: { input: CompileStyleReferenceInput; output: CompiledStyleReference } | null;
}

export interface AgentMutationReceipt {
  operation: AgentMutationCommand['operation'];
  targetId: string;
  approvedRevision: string;
  beforeRevision: string | null;
  afterRevision: string;
  beforeFingerprint: string | null;
  afterFingerprint: string;
  before: AgentResourceSnapshot | null;
  after: AgentResourceSnapshot;
  result: Record<string, unknown>;
}

interface MutationTarget { kind: AgentSnapshotKind; id: string }

/** Applies an approved edit through existing services in the caller's transaction. */
export class AgentMutationService {
  public constructor(
    private readonly styleReferenceCompiler?: StyleReferenceCompilerPort,
    private readonly repositoryProfile: RepositorySchemaProfile = 'canonical',
  ) {}

  /** External style compilation belongs before the transaction and content locks. */
  public async prepare(command: AgentCommand): Promise<PreparedAgentMutation> {
    const mutationCommand = requireMutationCommand(command);
    const styleInput = styleCompilationInput(mutationCommand);
    if (styleInput === null) return { commandDigest: canonicalHash(mutationCommand), styleCompilation: null };
    if (this.styleReferenceCompiler === undefined) throw new ConfigurationError('Style reference compiler is not configured');
    return {
      commandDigest: canonicalHash(mutationCommand),
      styleCompilation: {
        input: styleInput,
        output: await this.styleReferenceCompiler.compileStyleReference(styleInput),
      },
    };
  }

  public async snapshot(
    client: DatabaseClient, scope: AgentWorkScope, command: AgentCommand, lock = false,
  ): Promise<AgentResourceSnapshot> {
    const mutationCommand = requireMutationCommand(command);
    this.assertProfileSupports(mutationCommand);
    const repository = new PostgresAgentWorkRepository(client);
    const target = await this.resolveTarget(repository, scope, mutationCommand);
    return repository.snapshot(scope, target.kind, target.id, lock);
  }

  public async execute(
    client: DatabaseClient,
    scope: AgentWorkScope,
    command: AgentCommand,
    expectedRevision: string,
    prepared?: PreparedAgentMutation,
  ): Promise<AgentMutationReceipt> {
    const mutationCommand = requireMutationCommand(command);
    this.assertProfileSupports(mutationCommand);
    if (prepared !== undefined && prepared.commandDigest !== canonicalHash(mutationCommand)) {
      throw new ResourceStaleError();
    }
    if (prepared === undefined && styleCompilationInput(mutationCommand) !== null) {
      throw new ConfigurationError('Style reference edits must be prepared before opening the mutation transaction');
    }
    const database = bindTransaction(client);
    const workRepository = new PostgresAgentWorkRepository(database);
    const target = await this.resolveTarget(workRepository, scope, mutationCommand);
    const approvedSnapshot = await workRepository.snapshot(scope, target.kind, target.id, true);
    if (snapshotRevision(approvedSnapshot) !== expectedRevision) throw new ResourceStaleError();
    await workRepository.requirePagesIdle(approvedSnapshot);
    const compiler = replayStyleCompiler(prepared?.styleCompilation ?? null);

    if (mutationCommand.operation === 'create_entity') {
      const entity = await this.entityService(database, compiler).createEntity(
        scope.actorUserId, scope.workId, {
          entityType: mutationCommand.payload.entity_type,
          name: mutationCommand.payload.name,
          freeDescription: mutationCommand.payload.free_description ?? null,
          promptSupplement: mutationCommand.payload.prompt_supplement ?? null,
          structuredFields: mutationCommand.payload.structured_fields ?? {},
          speechProfile: mutationCommand.payload.speech_profile ?? {},
        }, scope.organizationId,
      );
      const after = await workRepository.snapshot(scope, 'entity', entity.id);
      return receipt(mutationCommand, expectedRevision, null, after, { entity_id: entity.id });
    }

    const result = await this.apply(database, workRepository, scope, mutationCommand, approvedSnapshot, compiler);
    const after = await workRepository.snapshot(scope, target.kind, target.id);
    return receipt(mutationCommand, expectedRevision, approvedSnapshot, after, result);
  }

  public async undo(client: DatabaseClient, scope: AgentWorkScope, mutation: AgentMutationReceipt): Promise<void> {
    await new PostgresAgentWorkRepository(bindTransaction(client)).restore(scope, mutation.before, mutation.after);
  }

  private async resolveTarget(
    repository: PostgresAgentWorkRepository, scope: AgentWorkScope, command: AgentMutationCommand,
  ): Promise<MutationTarget> {
    switch (command.operation) {
      case 'create_entity': return { kind: 'work', id: command.target_id };
      case 'update_entity': return { kind: 'entity', id: command.target_id };
      case 'update_story': return { kind: command.payload.layer, id: command.target_id };
      case 'update_panel': return { kind: 'page', id: await repository.panelPageId(scope, command.target_id) };
      case 'update_page':
      case 'update_layout':
      case 'panel_structure': return { kind: 'page', id: command.target_id };
      case 'page_structure': return { kind: 'episode_pages', id: command.target_id };
    }
  }

  private async apply(
    database: ReturnType<typeof bindTransaction>, workRepository: PostgresAgentWorkRepository,
    scope: AgentWorkScope, command: Exclude<AgentMutationCommand, { operation: 'create_entity' }>,
    before: AgentResourceSnapshot, compiler: StyleReferenceCompilerPort | undefined,
  ): Promise<Record<string, unknown>> {
    switch (command.operation) {
      case 'update_entity': {
        const entity = await this.updateEntity(database, scope, command, before, compiler);
        return { entity_id: entity.id };
      }
      case 'update_story':
        await this.updateStory(database, scope, command);
        return { resource_id: command.target_id, layer: command.payload.layer };
      case 'update_panel': {
        const panel = await this.panelService(database).updatePanel(scope.actorUserId, command.target_id, toPanelUpdate(command.payload), scope.organizationId);
        return { panel_id: panel.id };
      }
      case 'update_page': {
        const page = await this.pageService(database, compiler).updatePageSettings(scope.actorUserId, command.target_id, toPageUpdate(command.payload), scope.organizationId);
        return { page_id: page.id };
      }
      case 'update_layout': {
        const frames = await this.panelFrameService(database).replacePageFrames(scope.actorUserId, command.target_id, command.payload.frames.map(toPanelFrame), scope.organizationId);
        return { page_id: command.target_id, frame_count: frames.length };
      }
      case 'page_structure': {
        const changed = await workRepository.applyPageStructure(scope, command.target_id, command.payload);
        return { episode_id: command.target_id, created_page_id: changed.createdPageId };
      }
      case 'panel_structure': {
        const expectedPanelIds = [...(before.tables.panels ?? [])]
          .sort((left, right) => Number(left.order) - Number(right.order)).map(requireRowId);
        const changed = await this.panelStructureService(database).apply(scope.actorUserId, command.target_id, {
          expectedPanelIds, operation: toPanelStructureOperation(command.payload),
        }, scope.organizationId);
        return { page_id: command.target_id, created_panel_id: changed.createdPanelId, panel_ids: changed.panelIds };
      }
    }
  }

  private async updateEntity(
    database: ReturnType<typeof bindTransaction>, scope: AgentWorkScope,
    command: Extract<AgentMutationCommand, { operation: 'update_entity' }>, before: AgentResourceSnapshot,
    compiler: StyleReferenceCompilerPort | undefined,
  ) {
    const current = before.tables.entities?.[0];
    const entityTypeChanged = command.payload.entity_type !== undefined && command.payload.entity_type !== current?.entity_type;
    const structuredFields = command.payload.structured_fields === undefined ? undefined
      : entityTypeChanged ? command.payload.structured_fields : mergeJsonPatch(toRecord(current?.structured_fields), command.payload.structured_fields);
    const speechProfile = command.payload.speech_profile === undefined ? undefined
      : entityTypeChanged ? command.payload.speech_profile : mergeJsonPatch(toRecord(current?.speech_profile), command.payload.speech_profile);
    return this.entityService(database, compiler).updateEntity(scope.actorUserId, command.target_id, {
      entityType: command.payload.entity_type, name: command.payload.name,
      freeDescription: command.payload.free_description, promptSupplement: command.payload.prompt_supplement,
      structuredFields, speechProfile,
    }, scope.organizationId);
  }

  private async updateStory(
    database: ReturnType<typeof bindTransaction>, scope: AgentWorkScope,
    command: Extract<AgentMutationCommand, { operation: 'update_story' }>,
  ): Promise<void> {
    const service = this.storyService(database);
    if (command.payload.layer === 'work') {
      await service.updateWork(scope.actorUserId, command.target_id, toWorkUpdate(command.payload.fields), scope.organizationId);
    } else if (command.payload.layer === 'chapter') {
      await service.updateChapter(scope.actorUserId, command.target_id, toChapterUpdate(command.payload.fields), scope.organizationId);
    } else {
      await service.updateEpisode(scope.actorUserId, command.target_id, toEpisodeUpdate(command.payload.fields), scope.organizationId);
    }
  }

  private entityService(database: ReturnType<typeof bindTransaction>, compiler?: StyleReferenceCompilerPort): EntityService {
    return new EntityService(new PostgresEntityRepository(database, this.repositoryProfile), new PostgresWorkRepository(database), compiler);
  }
  private storyService(database: ReturnType<typeof bindTransaction>): StoryService {
    return new StoryService(
      new PostgresStoryRepository(database, database, this.repositoryProfile),
      new PostgresEntityRepository(database, this.repositoryProfile),
    );
  }
  private panelService(database: ReturnType<typeof bindTransaction>): PanelService {
    return new PanelService(
      new PostgresPanelRepository(database, this.repositoryProfile),
      new PostgresEntityRepository(database, this.repositoryProfile),
      new PostgresPanelFrameRepository(database, this.repositoryProfile),
    );
  }
  private panelFrameService(database: ReturnType<typeof bindTransaction>): PanelFrameService {
    return new PanelFrameService(new PostgresPanelFrameRepository(database, this.repositoryProfile));
  }
  private pageService(database: ReturnType<typeof bindTransaction>, compiler?: StyleReferenceCompilerPort): PageService {
    return new PageService(new PostgresPageRepository(database, this.repositoryProfile), undefined, undefined, undefined, undefined, compiler);
  }
  private panelStructureService(database: ReturnType<typeof bindTransaction>): PagePanelStructureService {
    return new PagePanelStructureService(new PostgresPagePanelStructureRepository(database));
  }

  private assertProfileSupports(command: AgentMutationCommand): void {
    if (
      this.repositoryProfile !== 'canonical'
      && command.operation === 'update_story'
      && command.payload.layer === 'episode'
      && ('production_notes_enabled' in command.payload.fields || 'production_notes' in command.payload.fields)
    ) {
      throw new ValidationError('Episode production notes are unavailable for this persistence profile');
    }
  }
}

function requireMutationCommand(command: AgentCommand): AgentMutationCommand {
  if (
    command.operation === 'generate_page'
    || command.operation === 'generate_reference'
    || command.operation === 'update_settings'
    || command.operation === 'autofill_episode_characters'
    || command.operation === 'generate_episode_page_skeleton'
    || command.operation === 'autofill_episode_pages_from_story'
    || command.operation === 'autofill_page_from_scenes'
    || command.operation === 'execute_work_action'
  ) {
    throw new ValidationError('Generation, autofill and chat settings require their dedicated executor');
  }
  return command;
}

function receipt(
  command: AgentMutationCommand, approvedRevision: string,
  before: AgentResourceSnapshot | null, after: AgentResourceSnapshot,
  result: Record<string, unknown>,
): AgentMutationReceipt {
  return {
    operation: command.operation,
    targetId: command.target_id,
    approvedRevision,
    beforeRevision: before === null ? null : snapshotRevision(before),
    afterRevision: snapshotRevision(after),
    beforeFingerprint: before === null ? null : snapshotFingerprint(before),
    afterFingerprint: snapshotFingerprint(after),
    before, after, result,
  };
}

function replayStyleCompiler(
  compilation: PreparedAgentMutation['styleCompilation'],
): StyleReferenceCompilerPort | undefined {
  if (compilation === null) return undefined;
  return {
    compileStyleReference: async (input): Promise<CompiledStyleReference> => {
      if (canonicalHash(input) !== canonicalHash(compilation.input)) throw new ResourceStaleError();
      return compilation.output;
    },
  };
}

function styleCompilationInput(command: AgentMutationCommand): CompileStyleReferenceInput | null {
  let value: unknown;
  let target: CompileStyleReferenceInput['target'];
  if (command.operation === 'create_entity' || command.operation === 'update_entity') {
    value = command.payload.structured_fields?.style_reference;
    target = 'character_reference';
  } else if (command.operation === 'update_page') {
    value = command.payload.style_reference;
    target = 'manga_page';
  } else return null;
  const record = toRecord(value);
  if (typeof record.title !== 'string' || record.title.trim().length === 0) return null;
  return {
    title: record.title.trim(),
    notes: typeof record.notes === 'string' && record.notes.trim().length > 0 ? record.notes.trim() : null,
    target,
  };
}

function toRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function mergeJsonPatch(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = merged[key];
    merged[key] = isRecord(current) && isRecord(value) ? mergeJsonPatch(current, value) : value;
  }
  return merged;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRowId(row: Record<string, unknown>): string {
  if (typeof row.id !== 'string') throw new ResourceStaleError();
  return row.id;
}

type StoryPayload = Extract<AgentMutationCommand, { operation: 'update_story' }>['payload'];
type WorkFields = Extract<StoryPayload, { layer: 'work' }>['fields'];
type ChapterFields = Extract<StoryPayload, { layer: 'chapter' }>['fields'];
type EpisodeFields = Extract<StoryPayload, { layer: 'episode' }>['fields'];

function toWorkUpdate(fields: WorkFields): UpdateWorkInput {
  return {
    title: 'title' in fields ? fields.title : undefined,
    genre: 'genre' in fields ? fields.genre : undefined,
    worldSetting: 'world_setting' in fields ? fields.world_setting : undefined,
    theme: 'theme' in fields ? fields.theme : undefined,
    mainEntityIds: 'main_entity_ids' in fields ? fields.main_entity_ids : undefined,
    startingPoint: 'starting_point' in fields ? fields.starting_point : undefined,
    endingPoint: 'ending_point' in fields ? fields.ending_point : undefined,
    overallFlow: 'overall_flow' in fields ? fields.overall_flow : undefined,
    status: 'status' in fields ? fields.status : undefined,
  };
}

function toChapterUpdate(fields: ChapterFields): UpdateChapterInput {
  return {
    title: 'title' in fields ? fields.title : undefined,
    purpose: 'purpose' in fields ? fields.purpose : undefined,
    startingState: 'starting_state' in fields ? fields.starting_state : undefined,
    endingState: 'ending_state' in fields ? fields.ending_state : undefined,
    emotionCurve: 'emotion_curve' in fields ? fields.emotion_curve : undefined,
    entitiesInvolved: 'entities_involved' in fields ? fields.entities_involved : undefined,
    keyBeats: 'key_beats' in fields ? fields.key_beats : undefined,
    status: 'status' in fields ? fields.status : undefined,
  };
}

function toEpisodeUpdate(fields: EpisodeFields): UpdateEpisodeInput {
  return {
    productionNotesEnabled: 'production_notes_enabled' in fields ? fields.production_notes_enabled : undefined,
    productionNotes: 'production_notes' in fields ? fields.production_notes : undefined,
    title: 'title' in fields ? fields.title : undefined,
    purpose: 'purpose' in fields ? fields.purpose : undefined,
    storyInputMode: 'story_input_mode' in fields ? fields.story_input_mode : undefined,
    storyFullDraft: 'story_full_draft' in fields ? fields.story_full_draft : undefined,
    introduction: 'introduction' in fields ? fields.introduction : undefined,
    middle: 'middle' in fields ? fields.middle : undefined,
    climax: 'climax' in fields ? fields.climax : undefined,
    endingHook: 'ending_hook' in fields ? fields.ending_hook : undefined,
    estimatedPages: 'estimated_pages' in fields ? fields.estimated_pages : undefined,
    entitiesInvolved: 'entities_involved' in fields ? fields.entities_involved : undefined,
    startingEntityStates: 'starting_entity_states' in fields
      ? fields.starting_entity_states?.map((state) => ({ entityId: state.entity_id, stateId: state.state_id })) : undefined,
    status: 'status' in fields ? fields.status : undefined,
  };
}

function toPanelUpdate(payload: Extract<AgentMutationCommand, { operation: 'update_panel' }>['payload']): UpdatePanelInput {
  return {
    order: payload.order, panelRole: payload.panel_role, panelSize: payload.panel_size,
    situationText: payload.situation_text,
    composition: payload.composition === undefined ? undefined : {
      source: payload.composition.source,
      galleryItemId: payload.composition.gallery_item_id,
      compositionPrompt: payload.composition.composition_prompt,
      shotType: payload.composition.shot_type,
      angle: payload.composition.angle,
      customNote: payload.composition.custom_note,
    },
    dialogueInPanel: payload.dialogue_in_panel,
    dialogue: payload.dialogue?.map((line) => ({
      entityId: line.entity_id, text: line.text, type: line.type, position: line.position,
    })),
    sfxText: payload.sfx_text, backgroundNote: payload.background_note, panelNotes: payload.panel_notes,
  };
}

function toPageUpdate(payload: Extract<AgentMutationCommand, { operation: 'update_page' }>['payload']): UpdatePageSettingsInput {
  return {
    dialogueMode: payload.dialogue_mode,
    pageDialogueToggle: payload.page_dialogue_toggle,
    styleReference: payload.style_reference,
    storySourceSceneIds: payload.story_source_scene_ids,
    storyPagePurpose: payload.story_page_purpose,
    storyContinuityNote: payload.story_continuity_note,
  };
}

function toPanelFrame(
  frame: Extract<AgentMutationCommand, { operation: 'update_layout' }>['payload']['frames'][number],
): UpsertPanelFrameInput {
  return {
    id: frame.id, panelId: frame.panel_id ?? null, vertices: frame.vertices,
    borderStyle: frame.border_style, borderWidth: frame.border_width,
    borderColor: frame.border_color, zIndex: frame.z_index, readingOrder: frame.reading_order,
  };
}

function toPanelStructureOperation(
  payload: Extract<AgentMutationCommand, { operation: 'panel_structure' }>['payload'],
): { type: 'append' } | { type: 'insert_after'; panelId: string } | { type: 'delete'; panelId: string } | { type: 'reorder'; panelIds: string[] } {
  switch (payload.type) {
    case 'append': return { type: 'append' };
    case 'insert_after': return { type: 'insert_after', panelId: payload.panel_id };
    case 'delete': return { type: 'delete', panelId: payload.panel_id };
    case 'reorder': return { type: 'reorder', panelIds: payload.panel_ids };
  }
}
