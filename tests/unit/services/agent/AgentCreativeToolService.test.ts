import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AgentCreativeToolService, type AgentCreativeToolDependencies } from '../../../../src/services/agent/AgentCreativeToolService.js';
import type { AgentActionExecutionContext } from '../../../../src/services/agent/AgentOperationService.js';
import type { AgentAutofillCommand } from '../../../../src/domain/agent/AgentCommand.js';

describe('AgentCreativeToolService', () => {
  // Preparation has no writes; apply and its receipt share the caller's client.
  it('単一ページの準備後は同じtransaction clientでだけ保存する', async () => {
    const dependencies = mocks();
    const prepared: Record<string, unknown> = {};
    const prepare = vi.fn(async () => prepared);
    const apply = vi.fn(async () => ({ updatedPanelCount: 1 }));
    Object.assign(dependencies.page, { prepareAutofillFromScenes: prepare, applyPreparedAutofillFromScenes: apply });
    const command: AgentAutofillCommand = { operation: 'autofill_page_from_scenes', target_id: randomUUID(), payload: { language: 'ja' } };
    const input = context(command);
    Object.assign(prepared, { pageId: command.target_id, userId: input.scope.actorUserId, organizationId: null, fingerprint: 'fingerprint' });
    const outcome = await new AgentCreativeToolService(dependencies).execute(input);
    expect(outcome.kind).toBe('prepared');
    expect(apply).not.toHaveBeenCalled();
    if (outcome.kind !== 'prepared') throw new Error('prepared action expected');
    const client = { query: vi.fn() };
    await outcome.apply(client);
    expect(apply).toHaveBeenCalledWith(prepared, client);
    expect(dependencies.revisions.read).toHaveBeenLastCalledWith(expect.anything(), command, client);
  });

  it('既存story autofillを起動して永続jobをstepへ返す', async () => {
    const dependencies = mocks();
    const jobId = randomUUID();
    dependencies.storyAutofill.enqueueEpisodeStoryAutofill.mockResolvedValue({ jobId });
    const service = new AgentCreativeToolService(dependencies);
    const command: AgentAutofillCommand = { operation: 'autofill_episode_pages_from_story', target_id: randomUUID(),
      payload: { language: 'ja', state_autofill_enabled: true } };
    await expect(service.execute(context(command))).resolves.toEqual({ kind: 'waiting_job', jobId, durablyLinked: true,
      result: { episode_id: command.target_id, job_id: jobId, workflow: command.operation } });
    expect(dependencies.storyAutofill.enqueueEpisodeStoryAutofill).toHaveBeenCalledOnce();
  });

  it('link済みjobの完了結果を観測し、再enqueueせず次のmodel判断へ返す', async () => {
    const dependencies = mocks();
    const jobId = randomUUID();
    dependencies.jobs.read.mockResolvedValue({ status: 'completed', errorCode: null,
      result: { created_page_ids: [randomUUID()] } });
    const service = new AgentCreativeToolService(dependencies);
    const command: AgentAutofillCommand = { operation: 'generate_episode_page_skeleton', target_id: randomUUID(),
      payload: { overwrite_existing: false, preserve_generated_images: true, apply_production_notes: false, language: 'ja' } };
    const input = context(command);
    input.jobs = [{ stepId: input.step.id, jobId, status: 'completed', attemptNumber: 0, purpose: 'initial' }];
    await expect(service.execute(input)).resolves.toMatchObject({ kind: 'completed', afterRevision: 'revision:after',
      result: { job_id: jobId, status: 'completed' } });
    expect(dependencies.pageSkeleton.enqueueEpisodePageSkeleton).not.toHaveBeenCalled();
  });

  it('原稿根拠の検証に失敗した場合はprovider準備を呼ばない', async () => {
    const dependencies = mocks();
    dependencies.characterSetup.verify.mockRejectedValue(new Error('saved evidence is missing'));
    const command: AgentAutofillCommand = { operation: 'autofill_episode_characters', target_id: randomUUID(),
      payload: { include_appearance_review: true } };
    await expect(new AgentCreativeToolService(dependencies).execute(context(command))).rejects.toThrow('saved evidence is missing');
    expect(dependencies.characterAutofill.prepareEpisodeCharacters).not.toHaveBeenCalled();
  });

  it('検証済み原稿versionをprovider準備へ渡す', async () => {
    const dependencies = mocks();
    dependencies.characterSetup.verify.mockResolvedValue(7);
    const command: AgentAutofillCommand = { operation: 'autofill_episode_characters', target_id: randomUUID(),
      payload: { include_appearance_review: false, story_setup: { characters: [{ name: '愛', name_quote: '愛は黒髪だ。', entity_type: 'character',
        appearance: [{ field: 'hair.color', value: '黒髪', quote: '愛は黒髪だ。' }] }] } } };
    const input = context(command);
    dependencies.characterAutofill.prepareEpisodeCharacters.mockResolvedValue({ userId: input.scope.actorUserId, episodeId: command.target_id,
      version: 7, organizationId: null, includeAppearanceReview: false, candidates: [], unresolved: [] });
    await new AgentCreativeToolService(dependencies).execute(input);
    expect(dependencies.characterSetup.verify).toHaveBeenCalledWith(input.scope, command.target_id, command.payload.story_setup);
    expect(dependencies.characterAutofill.prepareEpisodeCharacters).toHaveBeenCalledWith(input.scope.actorUserId, command.target_id, 7, null, false);
  });
});

function mocks() {
  return {
    characterAutofill: { autofillEpisodeCharacters: vi.fn(), prepareEpisodeCharacters: vi.fn(), applyPreparedEpisodeCharacters: vi.fn() },
    pageSkeleton: { enqueueEpisodePageSkeleton: vi.fn() },
    storyAutofill: { enqueueEpisodeStoryAutofill: vi.fn(), retryEpisodeStoryAutofill: vi.fn() },
    page: { autofillFromScenes: vi.fn(), prepareAutofillFromScenes: vi.fn(), applyPreparedAutofillFromScenes: vi.fn() },
    revisions: { read: vi.fn(async () => 'revision:after'), readEpisodeVersion: vi.fn(async () => 1) },
    jobs: { read: vi.fn() },
    existingActions: { supports: vi.fn(() => true), execute: vi.fn() },
    admission: { persist: vi.fn() },
    characterSetup: { verify: vi.fn(async () => 1) },
  } satisfies AgentCreativeToolDependencies;
}

function context(command: AgentAutofillCommand): AgentActionExecutionContext {
  const runId = randomUUID(); const stepId = randomUUID(); const proposalId = randomUUID();
  return {
    scope: { actorUserId: randomUUID(), organizationId: null, workId: randomUUID() },
    chat: { id: randomUUID(), workId: randomUUID(), scope: { type: 'episode', id: command.target_id },
      maxSelfRegenerations: 2, settingsVersion: 1, createdAt: new Date(), updatedAt: new Date() },
    claim: { run: { id: runId, chatId: randomUUID(), requestMessageId: randomUUID(), actorUserId: randomUUID(),
      organizationId: null, status: 'running', waitReason: null, stateVersion: 1, processingToken: randomUUID(),
      leaseExpiresAt: new Date(Date.now() + 60_000), cancelRequestedAt: null, cancelRequestedBy: null,
      partialInfo: {}, errorCode: null, createdAt: new Date(), updatedAt: new Date(), completedAt: null },
      leaseToken: randomUUID(), reclaimed: false },
    proposal: { id: proposalId, runId, version: 1, digest: 'a'.repeat(64), status: 'approved', summary: '', impact: '',
      outsideScope: false, amountCredits: 0, createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000), items: [] },
    item: { id: stepId, proposalId, ordinal: 0, operation: 'update_panel', targetType: 'episode', targetId: command.target_id,
      baseRevision: 'revision:before', label: 'tool', beforeSummary: '', afterSummary: '', amountCredits: 0,
      dependsOn: [], command },
    step: { id: stepId, runId, proposalItemId: stepId, ordinal: 0, label: 'tool', operation: 'update_panel',
      targetType: 'episode', targetId: command.target_id, idempotencyKey: stepId, status: 'pending', beforeRevision: null,
      afterRevision: null, result: null, errorCode: null },
    command, expectedRevision: 'revision:before', jobs: [],
  };
}
