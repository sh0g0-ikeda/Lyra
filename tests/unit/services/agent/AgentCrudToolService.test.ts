import { describe, expect, it, vi } from 'vitest';
import type { DatabaseClient } from '../../../../src/lib/db.js';
import type { AgentWorkActionCommand } from '../../../../src/domain/agent/AgentCommand.js';
import type { AgentActionExecutionContext } from '../../../../src/services/agent/AgentOperationService.js';
import {
  AgentCrudToolService,
  type AgentCrudBoundServices,
} from '../../../../src/services/agent/AgentCrudToolService.js';

const actorUserId = '11111111-1111-4111-8111-111111111111';
const workId = '22222222-2222-4222-8222-222222222222';
const targetId = '33333333-3333-4333-8333-333333333333';
const stateId = '44444444-4444-4444-8444-444444444444';
const client = { query: vi.fn() } as unknown as DatabaseClient;

function context(command: AgentWorkActionCommand): AgentActionExecutionContext & { command: AgentWorkActionCommand } {
  return {
    command,
    expectedRevision: 'before',
    scope: { actorUserId, organizationId: null, workId },
  } as unknown as AgentActionExecutionContext & { command: AgentWorkActionCommand };
}

function dependencies(overrides: Partial<AgentCrudBoundServices> = {}) {
  const bound: AgentCrudBoundServices = {
    authorizeWrite: vi.fn().mockResolvedValue(undefined),
    story: {
      createChapter: vi.fn().mockResolvedValue({ id: stateId, workId, order: 1 }),
      deleteChapter: vi.fn().mockResolvedValue(undefined),
      moveChapter: vi.fn().mockResolvedValue({ id: targetId, workId, order: 2 }),
      createEpisode: vi.fn().mockResolvedValue({ id: stateId, chapterId: targetId, order: 1 }),
      deleteEpisode: vi.fn().mockResolvedValue(undefined),
      moveEpisode: vi.fn().mockResolvedValue({ id: targetId, chapterId: stateId, order: 2 }),
    },
    entities: { deleteEntity: vi.fn().mockResolvedValue(undefined) },
    scenes: {
      createEntityState: vi.fn().mockResolvedValue({ id: stateId, entityId: targetId }),
      updateEntityState: vi.fn().mockResolvedValue({ id: stateId, entityId: targetId }),
      createScene: vi.fn().mockResolvedValue({ id: stateId, episodeId: targetId }),
      updateScene: vi.fn().mockResolvedValue({ id: stateId, episodeId: targetId }),
      deleteScene: vi.fn().mockResolvedValue(undefined),
    },
    assignments: { replacePanelEntityAssignments: vi.fn().mockResolvedValue([]) },
    layout: { applyTemplate: vi.fn().mockResolvedValue({
      templateId: 'standard_1', panelCount: 1, createdPanelCount: 0, deletedPanelCount: 0, frames: [],
    }) },
    balloons: {
      createBalloon: vi.fn().mockResolvedValue({ id: stateId, pageId: targetId }),
      updateBalloon: vi.fn().mockResolvedValue({ id: stateId, pageId: targetId }),
      deleteBalloon: vi.fn().mockResolvedValue(undefined),
      autoGenerateBalloons: vi.fn().mockResolvedValue([]),
    },
    finalize: {
      applyPreparedConfirmPage: vi.fn().mockResolvedValue(undefined),
      reopenPage: vi.fn().mockResolvedValue(undefined),
    },
    ...overrides,
  };
  return {
    bound,
    service: new AgentCrudToolService({
      bind: vi.fn().mockReturnValue(bound),
      revisions: {
        read: vi.fn().mockResolvedValueOnce('before').mockResolvedValue('after'),
      },
      pageFinalize: {
        prepareConfirmPage: vi.fn().mockResolvedValue({ pageId: targetId, fingerprint: 'image' }),
      },
    }),
  };
}

describe('AgentCrudToolService', () => {
  it('章作成をトランザクションへ束縛した既存サービスで実行する', async () => {
    const { service, bound } = dependencies();
    const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: workId,
      payload: { action: 'create_chapter', input: { order: 1 } } };

    const prepared = await service.execute(context(command));
    expect(prepared.kind).toBe('prepared');
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    const completed = await prepared.apply(client);

    expect(bound.authorizeWrite).toHaveBeenCalledWith(context(command).scope);
    expect(bound.story.createChapter).toHaveBeenCalledWith(actorUserId, workId, expect.objectContaining({
      order: 1, entitiesInvolved: [], keyBeats: [],
    }), null);
    expect(completed).toMatchObject({ kind: 'completed', afterRevision: 'after', result: { action: 'create_chapter' } });
  });

  it('承認時revisionが変わっていればmutationを実行しない', async () => {
    const { bound } = dependencies();
    const service = new AgentCrudToolService({
      bind: () => bound,
      revisions: { read: vi.fn().mockResolvedValue('changed') },
      pageFinalize: { prepareConfirmPage: vi.fn() },
    });
    const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: targetId,
      payload: { action: 'delete_episode' } };
    const prepared = await service.execute(context(command));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');

    await expect(prepared.apply(client)).rejects.toMatchObject({ code: 'RESOURCE_STALE' });
    expect(bound.story.deleteEpisode).not.toHaveBeenCalled();
  });

  it('削除後は消えたtargetを再読込せずsynthetic revisionで完了する', async () => {
    const { bound } = dependencies();
    const read = vi.fn().mockResolvedValueOnce('before').mockRejectedValue(new Error('deleted target'));
    const service = new AgentCrudToolService({ bind: () => bound, revisions: { read },
      pageFinalize: { prepareConfirmPage: vi.fn() } });
    const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: targetId,
      payload: { action: 'delete_episode' } };
    const prepared = await service.execute(context(command));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');

    const completed = await prepared.apply(client);
    expect(completed.afterRevision).toMatch(/^deleted:/u);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('page confirmは外部画像処理をprepareしDB更新だけをapplyする', async () => {
    const { service, bound } = dependencies();
    const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: targetId,
      payload: { action: 'confirm_page' } };

    const prepared = await service.execute(context(command));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    expect(prepared.payload).toEqual({ action: 'confirm_page', prepared: { pageId: targetId, fingerprint: 'image' } });
    await prepared.apply(client);

    expect(bound.finalize.applyPreparedConfirmPage).toHaveBeenCalledWith(
      { pageId: targetId, fingerprint: 'image' }, client,
    );
  });

  it('export/job actionは別handlerへ委譲するためsupportsしない', () => {
    const { service } = dependencies();
    for (const action of [
      'create_chapter', 'delete_chapter', 'move_chapter',
      'create_episode', 'delete_episode', 'move_episode',
      'delete_entity', 'create_entity_state', 'update_entity_state',
      'create_scene', 'update_scene', 'delete_scene',
      'replace_panel_entities', 'apply_page_layout_template',
      'create_balloon', 'update_balloon', 'delete_balloon', 'auto_balloons',
      'confirm_page', 'reopen_page',
    ] as const) expect(service.supports(action)).toBe(true);
    expect(service.supports('export_episode')).toBe(false);
    expect(service.supports('retry_job')).toBe(false);
    expect(service.supports('show_saved_image')).toBe(false);
  });
});
