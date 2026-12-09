import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseClient } from '../../../../src/lib/db.js';
import { parseAgentCommand, type AgentWorkActionCommand } from '../../../../src/domain/agent/AgentCommand.js';
import { agentCommandApproval } from '../../../../src/services/agent/AgentCreativeToolRegistry.js';
import type { AgentActionExecutionContext } from '../../../../src/services/agent/AgentOperationService.js';
import {
  AgentWorkManagementToolService,
  type AgentWorkManagementBoundServices,
} from '../../../../src/services/agent/AgentWorkManagementToolService.js';

const actorUserId = randomUUID();
const workId = randomUUID();
const batchId = randomUUID();
const deletionId = randomUUID();
const episodeId = randomUUID();
const client = { query: vi.fn() } as unknown as DatabaseClient;

function batch(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    batch_id: batchId,
    work_id: workId,
    kind: 'pages' as const,
    episode_id: episodeId,
    status: 'quoted' as const,
    selection: 'missing_only' as const,
    render_style: 'color' as const,
    image_model: 'gpt-image-2.5-sunburst',
    pricing_version: 'test-v1',
    maximum_credits: 3,
    auto_confirm: false,
    expires_at: new Date(now.getTime() + 60_000).toISOString(),
    accepted_at: null,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
    progress: { total: 2, completed: 0, skipped: 0, failed: 0, active: 0, pending: 2 },
    items: [
      { item_id: randomUUID(), kind: 'page' as const, label: '1', status: 'pending' as const,
        target_id: randomUUID(), entity_id: null, depends_on_item_id: null, job_id: null,
        input_revision: 'r1', operation: 'page_generate' as const, image_model: 'gpt-image-2.5-sunburst',
        provider_model_id: 'snapshot', render_style: 'color' as const, amount_credits: 1, pricing_version: 'test-v1' },
      { item_id: randomUUID(), kind: 'page' as const, label: '2', status: 'pending' as const,
        target_id: randomUUID(), entity_id: null, depends_on_item_id: null, job_id: null,
        input_revision: 'r2', operation: 'page_generate' as const, image_model: 'gpt-image-2.5-sunburst',
        provider_model_id: 'snapshot', render_style: 'color' as const, amount_credits: 2, pricing_version: 'test-v1' },
    ],
    blockers: [], active_job_ids: [],
    ...overrides,
  };
}

function context(command: AgentWorkActionCommand, amountCredits = 0) {
  return {
    command,
    expectedRevision: 'before',
    scope: { actorUserId, organizationId: null, workId },
    item: { amountCredits },
    step: { idempotencyKey: randomUUID() },
  } as unknown as AgentActionExecutionContext & { command: AgentWorkActionCommand };
}

function setup(batchValue = batch()) {
  const batches = {
    issue: vi.fn().mockResolvedValue(batchValue),
    accept: vi.fn().mockResolvedValue({ ...batchValue, status: 'running', accepted_at: new Date().toISOString() }),
    resume: vi.fn().mockResolvedValue({ ...batchValue, status: 'running' }),
    get: vi.fn().mockResolvedValue(batchValue),
    cancel: vi.fn().mockResolvedValue({ batch: { ...batchValue, status: 'cancelled' }, active_job_ids: [] }),
  };
  const deletions = {
    requestDeletion: vi.fn().mockResolvedValue({ deletion_id: deletionId, work_id: workId, status: 'pending', blocker_code: null }),
    getDeletion: vi.fn().mockResolvedValue({ deletion_id: deletionId, work_id: workId, status: 'pending', blocker_code: null }),
    listDeletions: vi.fn().mockResolvedValue({ deletions: [{ deletion_id: deletionId, work_id: workId, status: 'pending', blocker_code: null }] }),
  };
  const bound = {
    authorizeWrite: vi.fn().mockResolvedValue(undefined),
    authorizeGenerate: vi.fn().mockResolvedValue(undefined),
    batches,
    batchRequestKeys: { read: vi.fn().mockResolvedValue(batchId) },
    deletions,
    jobs: { cancelJob: vi.fn().mockResolvedValue({ status: 'cancelled' }) },
  } satisfies AgentWorkManagementBoundServices;
  const revisions = { read: vi.fn().mockResolvedValueOnce('before').mockResolvedValue('after') };
  return {
    bound,
    revisions,
    service: new AgentWorkManagementToolService({ bind: () => bound, pricingBatches: batches, revisions }),
  };
}

describe('AgentWorkManagementToolService', () => {
  it('管理actionをclosed schemaで検証し個別承認へ分類する', () => {
    const commands = [
      { action: 'quote_generation_batch', input: { kind: 'pages', episode_id: episodeId, selection: 'missing_only', render_style: 'color' } },
      { action: 'accept_generation_batch', batch_id: batchId },
      { action: 'resume_generation_batch', batch_id: batchId },
      { action: 'cancel_generation_batch', batch_id: batchId },
      { action: 'get_generation_batch_status', batch_id: batchId },
      { action: 'delete_work' },
      { action: 'list_work_deletions' },
      { action: 'get_work_deletion_status', deletion_id: deletionId },
    ];
    expect(commands.map((payload) => parseAgentCommand({ operation: 'execute_work_action', target_id: workId, payload })))
      .toHaveLength(8);
    expect(agentCommandApproval(parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: commands[0] }))).toBe('automatic');
    expect(agentCommandApproval(parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: commands[1] }))).toBe('paid');
    expect(agentCommandApproval(parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: commands[2] }))).toBe('paid');
    expect(agentCommandApproval(parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: commands[5] }))).toBe('destructive');
  });

  it('既存のpage/entity画像表示は自動read actionとして検証する', () => {
    for (const payload of [{ action: 'show_page_image' }, { action: 'show_entity_images' }] as const) {
      const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId, payload });
      expect(agentCommandApproval(command)).toBe('automatic');
    }
  });

  it('batch見積をreceiptと同じtransactionで作れるprepared actionにする', async () => {
    const { service, bound } = setup();
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId, payload: {
      action: 'quote_generation_batch', input: { kind: 'pages', episode_id: episodeId,
        selection: 'missing_only', render_style: 'color' },
    } }) as AgentWorkActionCommand;
    const prepared = await service.execute(context(command));
    expect(bound.batches.issue).not.toHaveBeenCalled();
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    const completed = await prepared.apply(client);
    expect(bound.batches.issue).toHaveBeenCalledWith(actorUserId, {
      work_id: workId, kind: 'pages', episode_id: episodeId, selection: 'missing_only', render_style: 'color',
    }, null);
    expect(bound.authorizeGenerate).toHaveBeenCalledWith(context(command).scope);
    expect(completed.result).toMatchObject({ action: 'quote_generation_batch', batch_id: batchId, maximum_credits: 3 });
  });

  it('acceptはstepの課金idempotency keyを固定し承認額を再検証する', async () => {
    const { service, bound, revisions } = setup();
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: { action: 'accept_generation_batch', batch_id: batchId } }) as AgentWorkActionCommand;
    const prepared = await service.execute(context(command, 3));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    await prepared.apply(client);
    expect(bound.batches.accept).toHaveBeenCalledWith(actorUserId, batchId,
      { request_key: expect.any(String), auto_confirm: true }, null);

    revisions.read.mockResolvedValueOnce('before');
    const mismatch = await service.execute(context(command, 2));
    if (mismatch.kind !== 'prepared') throw new Error('expected prepared action');
    await expect(mismatch.apply(client)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(bound.batches.accept).toHaveBeenCalledTimes(1);
  });

  it('resumeの承認額は未課金pending itemだけを合計する', async () => {
    const value = batch({ status: 'paused', items: [
      { ...batch().items[0]!, status: 'active', amount_credits: 1 },
      { ...batch().items[1]!, status: 'pending', amount_credits: 2 },
    ] });
    const { service } = setup(value);
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: { action: 'resume_generation_batch', batch_id: batchId } }) as AgentWorkActionCommand;
    await expect(service.quoteForApproval({ actorUserId, organizationId: null, workId }, command))
      .resolves.toEqual({ amountCredits: 2 });
  });

  it('resumeは既存Mobile batchの保存済みrequest keyをserver側で再利用する', async () => {
    const storedRequestKey = randomUUID();
    const value = batch({ status: 'paused' });
    const { service, bound } = setup(value);
    bound.batchRequestKeys.read.mockResolvedValue(storedRequestKey);
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: { action: 'resume_generation_batch', batch_id: batchId } }) as AgentWorkActionCommand;
    const prepared = await service.execute(context(command, 3));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    await prepared.apply(client);
    expect(bound.batches.resume).toHaveBeenCalledWith(actorUserId, batchId,
      { request_key: storedRequestKey }, null);
  });

  it('batch cancelはactive childを既存job serviceで止めて再照合する', async () => {
    const activeJobId = randomUUID();
    const { service, bound } = setup();
    bound.batches.cancel
      .mockResolvedValueOnce({ batch: { ...batch(), status: 'cancelled' }, active_job_ids: [activeJobId] })
      .mockResolvedValueOnce({ batch: { ...batch(), status: 'cancelled' }, active_job_ids: [] });
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: { action: 'cancel_generation_batch', batch_id: batchId } }) as AgentWorkActionCommand;
    const prepared = await service.execute(context(command));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    await prepared.apply(client);
    expect(bound.jobs.cancelJob).toHaveBeenCalledWith(actorUserId, activeJobId, null);
    expect(bound.batches.cancel).toHaveBeenCalledTimes(2);
  });

  it('work削除は実行前revisionを検証し、非同期削除受付後もreceiptを返す', async () => {
    const { service, bound, revisions } = setup();
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: { action: 'delete_work' } }) as AgentWorkActionCommand;
    const prepared = await service.execute(context(command));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    const completed = await prepared.apply(client);
    expect(bound.deletions.requestDeletion).toHaveBeenCalledWith(actorUserId, workId, null);
    expect(bound.authorizeWrite).toHaveBeenCalledWith(context(command).scope);
    expect(revisions.read).toHaveBeenCalledTimes(1);
    expect(completed).toMatchObject({ afterRevision: 'before', result: {
      action: 'delete_work', deletion_id: deletionId, status: 'pending',
    } });
  });

  it('別作品のbatchをstatus/accept対象にできない', async () => {
    const foreign = batch({ work_id: randomUUID() });
    const { service } = setup(foreign);
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: { action: 'accept_generation_batch', batch_id: batchId } }) as AgentWorkActionCommand;
    const prepared = await service.execute(context(command, 3));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    await expect(prepared.apply(client)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('削除開始後のstatusは作品再認可やsnapshot再読込なしで既存journalから読む', async () => {
    const { service, bound, revisions } = setup();
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: { action: 'get_work_deletion_status', deletion_id: deletionId } }) as AgentWorkActionCommand;
    const prepared = await service.execute(context(command));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    const completed = await prepared.apply(client);
    expect(bound.authorizeWrite).not.toHaveBeenCalled();
    expect(bound.authorizeGenerate).not.toHaveBeenCalled();
    expect(revisions.read).not.toHaveBeenCalled();
    expect(completed.result).toMatchObject({ deletion_id: deletionId, work_id: workId, status: 'pending' });
  });
});
