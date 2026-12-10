import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { ConflictError, NotFoundError } from '../../../../src/domain/errors/index.js';
import type { AgentWorkActionCommand } from '../../../../src/domain/agent/AgentCommand.js';
import type { GenerationJob } from '../../../../src/domain/types/job.js';
import type { AgentActionExecutionContext } from '../../../../src/services/agent/AgentOperationService.js';
import {
  AgentExportJobToolService,
  type AgentExportJobToolDependencies,
} from '../../../../src/services/agent/AgentExportJobToolService.js';

const actorUserId = '11111111-1111-4111-8111-111111111111';
const organizationId = '22222222-2222-4222-8222-222222222222';
const workId = '33333333-3333-4333-8333-333333333333';
const chatId = '44444444-4444-4444-8444-444444444444';
const runId = '55555555-5555-4555-8555-555555555555';
const stepId = '66666666-6666-4666-8666-666666666666';
const episodeId = '77777777-7777-4777-8777-777777777777';
const pageId = '88888888-8888-4888-8888-888888888888';
const jobId = '99999999-9999-4999-8999-999999999999';
const artifactId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const retryJobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const now = new Date('2026-12-10T00:00:00.000Z');

describe('AgentExportJobToolService', () => {
  it('履歴非表示は作品scopeを検証して既存の非表示処理だけを呼ぶ', async () => {
    const deps = dependencies();
    await expect(new AgentExportJobToolService(deps).execute(context({ action: 'hide_job', job_id: jobId }, workId)))
      .resolves.toMatchObject({ kind: 'completed', result: { workflow: 'hide_job', job_id: jobId, hidden: true } });
    expect(deps.assertJobInWork).toHaveBeenCalledWith({ actorUserId, organizationId, workId }, jobId);
    expect(deps.jobs.hideJobFromHistory).toHaveBeenCalledWith(actorUserId, jobId, organizationId);
    expect(deps.jobs.cancelJob).not.toHaveBeenCalled();
  });
  it('別作品のジョブは履歴非表示にできない', async () => {
    const deps = dependencies();
    deps.assertJobInWork.mockRejectedValue(new NotFoundError('Work job not found'));
    await expect(new AgentExportJobToolService(deps).execute(context({ action: 'hide_job', job_id: jobId }, workId)))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(deps.jobs.hideJobFromHistory).not.toHaveBeenCalled();
  });
  it('同じ利用者の別作品ジョブでも作品scope確認が失敗すれば取消しない', async () => {
    const deps = { ...dependencies(), assertJobInWork: vi.fn(async () => { throw new NotFoundError('Work job not found'); }) };
    await expect(new AgentExportJobToolService(deps).execute(context({ action: 'cancel_job', job_id: jobId }, pageId))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(deps.jobs.cancelJob).not.toHaveBeenCalled();
  });
  it('担当する5 actionだけをsupportsする', () => {
    const service = new AgentExportJobToolService(dependencies());
    for (const action of ['export_episode', 'export_page', 'show_saved_image', 'cancel_job', 'retry_job'] as const) {
      expect(service.supports(action)).toBe(true);
    }
    expect(service.supports('create_chapter')).toBe(false);
  });

  it('episode exportをstep IDで一度だけ作成し永続job待ちを返す', async () => {
    const deps = dependencies();
    const service = new AgentExportJobToolService(deps);
    const input = context({ action: 'export_episode', input: { format: 'pdf', page_ids: [pageId], filename: 'story.pdf' } }, episodeId);
    await expect(service.execute(input)).resolves.toEqual({ kind: 'waiting_job', jobKind: 'episode_export', jobId,
      result: { workflow: 'export_episode', job_id: jobId, status: 'queued' } });
    expect(deps.episodeExports.createExport).toHaveBeenCalledWith(actorUserId, episodeId, {
      audience: 'mobile', format: 'pdf', pageIds: [pageId], filename: 'story.pdf', idempotencyKey: stepId,
    }, organizationId);
  });

  it('episode export再claimはlinked jobを観測するだけで再作成しない', async () => {
    const deps = dependencies();
    deps.episodeExports.getExport.mockResolvedValue(episodeStatus({ status: 'processing' }));
    const input = context({ action: 'export_episode', input: { format: 'pdf', page_ids: [pageId] } }, episodeId);
    input.jobs = [{ stepId, jobId, status: 'processing', attemptNumber: 0, purpose: 'initial' }];
    await expect(new AgentExportJobToolService(deps).execute(input)).resolves.toMatchObject({
      kind: 'waiting_job', jobId,
    });
    expect(deps.episodeExports.createExport).not.toHaveBeenCalled();
    expect(deps.episodeExports.getExport).toHaveBeenCalledWith(actorUserId, jobId, organizationId, 'mobile');
  });

  it('完了episode exportは認可済み短命download URLだけをreceiptへ返す', async () => {
    const deps = dependencies();
    deps.episodeExports.getExport.mockResolvedValue(episodeStatus({ status: 'completed', downloadReady: true }));
    deps.episodeExports.createDownload.mockResolvedValue({ url: 'https://downloads.lyra.test/signed',
      expiresAt: new Date('2026-12-10T00:05:00.000Z') });
    const input = context({ action: 'export_episode', input: { format: 'pdf', page_ids: [pageId] } }, episodeId);
    input.jobs = [{ stepId, jobId, status: 'completed', attemptNumber: 0, purpose: 'initial' }];
    const result = await new AgentExportJobToolService(deps).execute(input);
    expect(result).toEqual({ kind: 'completed', afterRevision: 'revision:before', result: {
      workflow: 'export_episode', job_id: jobId, status: 'completed', filename: 'story.pdf', format: 'pdf',
      download_url: 'https://downloads.lyra.test/signed', download_expires_at: '2026-12-10T00:05:00.000Z',
    } });
    expect(JSON.stringify(result)).not.toContain('s3');
  });

  it('page exportのraw bufferをresultへ出さずidempotent artifactとassistant添付にする', async () => {
    const deps = dependencies();
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    deps.pageExports.exportGeneratedImage.mockResolvedValue({ imageData: bytes, mimeType: 'image/png' });
    const result = await new AgentExportJobToolService(deps).execute(context({ action: 'export_page' }, pageId));
    expect(deps.artifacts.saveTrustedImage).toHaveBeenCalledWith({ actorUserId, organizationId, workId, chatId }, {
      clientRequestId: stepId, data: bytes, mimeType: 'image/png', purpose: 'composition',
    });
    expect(deps.messages.appendAttachment).toHaveBeenCalledWith(expect.objectContaining({
      scope: { actorUserId, organizationId, workId }, runId, stepId, attachmentId: artifactId,
      idempotencyKey: stepId,
    }));
    expect(result).toEqual({ kind: 'completed', afterRevision: 'revision:before',
      result: { workflow: 'export_page', page_id: pageId, artifact_id: artifactId } });
    expect(JSON.stringify(result)).not.toContain(bytes.toString('base64'));
  });

  it('保存済み画像はartifact scopeで認可してassistant添付を冪等保存する', async () => {
    const deps = dependencies();
    const result = await new AgentExportJobToolService(deps)
      .execute(context({ action: 'show_saved_image', artifact_id: artifactId }, pageId));
    expect(deps.artifacts.get).toHaveBeenCalledWith({ actorUserId, organizationId, workId, chatId }, artifactId);
    expect(deps.messages.appendAttachment).toHaveBeenCalledWith(expect.objectContaining({
      runId, leaseToken: expect.any(String), stepId, attachmentId: artifactId, idempotencyKey: stepId,
    }));
    expect(result).toEqual({ kind: 'completed', afterRevision: 'revision:before',
      result: { workflow: 'show_saved_image', artifact_id: artifactId } });
  });

  it('保存済みページ画像を生成せずそのまま会話へ添付する', async () => {
    const deps = dependencies();
    deps.pageExports.exportGeneratedImage.mockResolvedValue({ imageData: Buffer.from('image'), mimeType: 'image/png' });
    await expect(new AgentExportJobToolService(deps).execute(context({ action: 'show_page_image' }, pageId)))
      .resolves.toMatchObject({ kind: 'completed', result: { workflow: 'show_page_image', page_id: pageId, artifact_id: artifactId } });
    expect(deps.messages.appendAttachment).toHaveBeenCalledWith(expect.objectContaining({ text: '現在のページ画像です。' }));
    expect(deps.retries.retry).not.toHaveBeenCalled();
  });

  it('キャラの保存済み参考画像を再実行しても同じ添付IDで表示する', async () => {
    const deps = dependencies();
    deps.savedEntityImages = { read: vi.fn(async () => [{ id: 'ref-1', imageData: Buffer.from('reference'), mimeType: 'image/png' as const }]) };
    const service = new AgentExportJobToolService(deps);
    const input = context({ action: 'show_entity_images' }, pageId);
    await service.execute(input); await service.execute(input);
    const uploads = deps.artifacts.saveTrustedImage.mock.calls;
    expect(uploads[0]?.[1].clientRequestId).toBe(uploads[1]?.[1].clientRequestId);
    expect(deps.savedEntityImages.read).toHaveBeenCalledWith(input.scope, pageId);
    expect(deps.messages.appendAttachment).toHaveBeenCalledTimes(2);
  });

  it('別scopeの画像は404をそのまま返しassistant messageを作らない', async () => {
    const deps = dependencies();
    deps.artifacts.get.mockRejectedValue(new NotFoundError('Agent artifact not found'));
    await expect(new AgentExportJobToolService(deps)
      .execute(context({ action: 'show_saved_image', artifact_id: artifactId }, pageId))).rejects.toBeInstanceOf(NotFoundError);
    expect(deps.messages.appendAttachment).not.toHaveBeenCalled();
  });

  it('cancelは既存JobServiceのscope・終端冪等性を維持する', async () => {
    const deps = dependencies();
    deps.jobs.cancelJob.mockResolvedValue(job({ status: 'cancelled' }));
    await expect(new AgentExportJobToolService(deps).execute(context({ action: 'cancel_job', job_id: jobId }, pageId)))
      .resolves.toEqual({ kind: 'completed', afterRevision: 'revision:before',
        result: { workflow: 'cancel_job', job_id: jobId, status: 'cancelled' } });
    expect(deps.jobs.cancelJob).toHaveBeenCalledWith(actorUserId, jobId, organizationId);
  });

  it('有料retryは承認credit不足なら既存retryを呼ばない', async () => {
    const deps = dependencies();
    deps.jobs.getJob.mockResolvedValue(job({ status: 'failed', creditCost: 3 }));
    const input = context({ action: 'retry_job', job_id: jobId }, pageId);
    input.item.amountCredits = 2;
    await expect(new AgentExportJobToolService(deps).execute(input)).rejects.toBeInstanceOf(ConflictError);
    expect(deps.retries.retry).not.toHaveBeenCalled();
  });

  it('失敗jobを承認済みretryへ渡し、linked再claimでは観測だけ行う', async () => {
    const deps = dependencies();
    deps.jobs.getJob.mockResolvedValueOnce(job({ status: 'failed', creditCost: 2 }))
      .mockResolvedValueOnce(job({ id: retryJobId, status: 'processing', creditCost: 2 }));
    deps.retries.retry.mockResolvedValue({ jobId: retryJobId });
    const input = context({ action: 'retry_job', job_id: jobId }, pageId);
    input.item.amountCredits = 2;
    await expect(new AgentExportJobToolService(deps).execute(input)).resolves.toMatchObject({
      kind: 'waiting_job', jobId: retryJobId,
    });
    input.jobs = [{ stepId, jobId: retryJobId, status: 'processing', attemptNumber: 0, purpose: 'initial' }];
    await expect(new AgentExportJobToolService(deps).execute(input)).resolves.toMatchObject({
      kind: 'waiting_job', jobId: retryJobId,
    });
    expect(deps.retries.retry).toHaveBeenCalledOnce();
  });
});

function context(payload: AgentWorkActionCommand['payload'], targetId: string): AgentActionExecutionContext & { command: AgentWorkActionCommand } {
  const command: AgentWorkActionCommand = { operation: 'execute_work_action', target_id: targetId, payload };
  const leaseToken = randomUUID();
  return {
    scope: { actorUserId, organizationId, workId },
    chat: { id: chatId, workId, scope: { type: 'episode', id: episodeId }, maxSelfRegenerations: 2,
      settingsVersion: 1, createdAt: now, updatedAt: now },
    claim: { run: { id: runId, chatId, requestMessageId: randomUUID(), actorUserId, organizationId,
      status: 'running', waitReason: null, stateVersion: 1, processingToken: leaseToken,
      leaseExpiresAt: new Date(now.getTime() + 60_000), cancelRequestedAt: null, cancelRequestedBy: null,
      partialInfo: {}, errorCode: null, createdAt: now, updatedAt: now, completedAt: null },
      leaseToken, reclaimed: false },
    proposal: { id: randomUUID(), runId, version: 1, digest: 'a'.repeat(64), status: 'approved', summary: '',
      impact: '', outsideScope: false, amountCredits: 0, createdAt: now,
      expiresAt: new Date(now.getTime() + 60_000), items: [] },
    item: { id: stepId, proposalId: randomUUID(), ordinal: 0, operation: 'update_page', targetType: 'page',
      targetId, baseRevision: 'revision:before', label: 'tool', beforeSummary: '', afterSummary: '',
      amountCredits: 0, dependsOn: [], command },
    step: { id: stepId, runId, proposalItemId: stepId, ordinal: 0, label: 'tool', operation: 'update_page',
      targetType: 'page', targetId, idempotencyKey: stepId, status: 'pending', beforeRevision: null,
      afterRevision: null, result: null, errorCode: null },
    command, expectedRevision: 'revision:before', jobs: [],
  };
}

function dependencies() {
  return {
    episodeExports: {
      createExport: vi.fn(async () => ({ jobId, status: 'queued' as const })),
      getExport: vi.fn(async () => episodeStatus()),
      createDownload: vi.fn(),
    },
    pageExports: { exportGeneratedImage: vi.fn() },
    savedEntityImages: { read: vi.fn<AgentExportJobToolDependencies['savedEntityImages']['read']>(async () => []) },
    jobs: { getJob: vi.fn(async () => job()), cancelJob: vi.fn(async () => job({ status: 'cancelled' })), hideJobFromHistory: vi.fn(async () => undefined) },
    assertJobInWork: vi.fn(async () => {}),
    retries: { retry: vi.fn(async () => ({ jobId: retryJobId })) },
    artifacts: {
      get: vi.fn(async () => artifact()),
      saveTrustedImage: vi.fn<AgentExportJobToolDependencies['artifacts']['saveTrustedImage']>(async () => artifact()),
    },
    messages: { appendAttachment: vi.fn(async () => undefined) },
  } satisfies AgentExportJobToolDependencies;
}

function episodeStatus(overrides: Partial<{
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'canceled'; downloadReady: boolean;
}> = {}) {
  return {
    jobId, episodeId, format: 'pdf' as const, filename: 'story.pdf', status: overrides.status ?? 'queued',
    progressStage: 'queued', progressPercent: 0, error: null, createdAt: now, startedAt: null,
    completedAt: null, expiresAt: new Date('2026-12-11T00:00:00.000Z'),
    downloadReady: overrides.downloadReady ?? false,
  };
}

function job(overrides: Partial<GenerationJob> = {}): GenerationJob {
  return {
    id: jobId, userId: actorUserId, organizationId, jobType: 'page_generate', status: 'failed',
    generationMode: 'standard', creditCost: 0, params: { page_id: pageId }, result: null,
    sqsMessageId: null, openaiRequestId: null, errorMessage: null, retryCount: 0, createdAt: now,
    startedAt: null, completedAt: null, expiresAt: null, cancelRequestedAt: null,
    cancelRequestedBy: null, cancelledAt: null, commitStartedAt: null, ...overrides,
  };
}

function artifact() {
  return {
    id: artifactId, actorUserId, organizationId, workId, chatId, runId: null, stepId: null,
    generationJobId: null, kind: 'reference' as const, status: 'available' as const,
    purpose: 'composition' as const, revision: 1, targetType: 'page' as const, targetId: pageId,
    targetRevision: 'revision:before', generationInputRevision: null, sourceArtifactIds: [], regenerationCount: 0,
    provenance: { source: 'saved' }, review: null, s3Key: 'private/image.png', thumbnailS3Key: null,
    mimeType: 'image/png' as const, sizeBytes: 4, uploadState: 'ready' as const,
    clientRequestId: stepId, contentSha256: 'a'.repeat(64), adoptionKey: null, createdAt: now,
    retainedUntil: null, imageUrl: 'https://images.lyra.test/signed', thumbnailUrl: null,
  };
}
