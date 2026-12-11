import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AgentWorkActionCommand } from '../../../../src/domain/agent/AgentCommand.js';
import type { Episode } from '../../../../src/domain/types/story.js';
import type { GenerationJob } from '../../../../src/domain/types/job.js';
import type { AgentActionExecutionContext } from '../../../../src/services/agent/AgentOperationService.js';
import { AgentReferenceToolPricing, AgentReferenceToolService } from '../../../../src/services/agent/AgentReferenceToolService.js';
import { AgentStoryToolService } from '../../../../src/services/agent/AgentStoryToolService.js';

const actorUserId = '11111111-1111-4111-8111-111111111111';
const organizationId = '22222222-2222-4222-8222-222222222222';
const workId = '33333333-3333-4333-8333-333333333333';
const chatId = '44444444-4444-4444-8444-444444444444';
const runId = '55555555-5555-4555-8555-555555555555';
const stepId = '66666666-6666-4666-8666-666666666666';
const episodeId = '77777777-7777-4777-8777-777777777777';
const entityId = '88888888-8888-4888-8888-888888888888';
const stateId = '99999999-9999-4999-8999-999999999999';
const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const artifactId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const now = new Date('2026-12-10T00:00:00.000Z');

describe('AgentReferenceToolService', () => {
  it('state画像生成価格を既存serviceからscope付きで固定する', async () => {
    const quoteReferenceGeneration = vi.fn(async () => ({ amountCredits: 1, stateRevision: 'state:1' }));
    const pricing = new AgentReferenceToolPricing({ quoteReferenceGeneration });
    const command = workCommand(entityId, { action: 'generate_entity_state_reference', state_id: stateId });
    await expect(pricing.quote({ scope: { actorUserId, organizationId, workId }, command, baseRevision: 'entity:1' }))
      .resolves.toEqual({ amountCredits: 1 });
    expect(quoteReferenceGeneration).toHaveBeenCalledWith(actorUserId, entityId, stateId, organizationId);
  });

  it('完了candidateはserver jobから検証しartifact添付と必須確認操作をreceiptへ返す', async () => {
    const job = stateJob();
    const exportCandidateImage = vi.fn(async () => ({ imageData: Buffer.from([0x89, 0x50, 0x4e, 0x47]), mimeType: 'image/png' as const }));
    const appendAttachment = vi.fn(async () => undefined);
    const saveTrustedImage = vi.fn(async () => ({ id: artifactId }));
    const service = new AgentReferenceToolService({
      references: { deleteReference: vi.fn(),getReferenceSet:vi.fn(),readAdoptionTargetRevision:vi.fn(),
        prepareReferences:vi.fn(),commitPreparedReferences:vi.fn() },
      stateReferences: { quoteReferenceGeneration: vi.fn(), enqueueReferenceGeneration: vi.fn(), confirmReference: vi.fn(), exportCandidateImage },
      jobs: { getJob: vi.fn(async () => job) },
      artifacts: { saveTrustedImage } as never,
      messages: { appendAttachment }, admission: { persist: vi.fn() },
      imports: { start: vi.fn() }, appearances: { read: vi.fn(), apply: vi.fn() },
      revisions: { read: vi.fn(async () => 'entity:2'), readEpisodeVersion: vi.fn() },
    });
    const input = context({ action: 'generate_entity_state_reference', state_id: stateId }, entityId);
    input.jobs = [{ stepId, jobId, status: 'completed', attemptNumber: 0, purpose: 'initial' }];
    input.item.amountCredits = 1;
    const result = await service.execute(input);
    expect(exportCandidateImage).toHaveBeenCalledWith(actorUserId, entityId, stateId, {
      jobId, candidateS3Key: 'session/private-candidate.png', expectedStateRevision: 'state:1',
    }, organizationId, 'mobile');
    expect(saveTrustedImage).toHaveBeenCalledWith(expect.objectContaining({ chatId }), expect.objectContaining({
      clientRequestId: stepId, purpose: 'character', mimeType: 'image/png',
    }));
    expect(appendAttachment).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: artifactId, runId, stepId }));
    expect(result).toMatchObject({ kind: 'completed', result: {
      artifact_id: artifactId, job_id: jobId, state_id: stateId,
      required_followup: {
        operation: {
          id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu),
          label: 'この状態参考画像を採用',
          command: { operation: 'execute_work_action', target_id: entityId,
            payload: { action: 'confirm_entity_state_reference', state_id: stateId, job_id: jobId } },
        },
      },
    } });
    expect(JSON.stringify(result)).not.toContain('private-candidate');
  });

  it('添付採用確認はUUID操作IDと外れる既存画像数を正確に示す', async () => {
    const references = [{ refId: 'ref-1' }, { refId: 'ref-2' }, { refId: 'ref-3' }];
    const service = new AgentReferenceToolService({
      references: { deleteReference: vi.fn(), getReferenceSet: vi.fn(async () => ({ images: references } as never)),
        readAdoptionTargetRevision: vi.fn(async () => 'entity:1'), prepareReferences: vi.fn(), commitPreparedReferences: vi.fn() },
      stateReferences: {} as never,
      jobs: { getJob: vi.fn(async ():Promise<GenerationJob> => ({ ...stateJob(), jobType: 'entity_import_analysis',
        result: { suggestedFields: { 'hair.color': 'dark auburn streaks' }, promptSupplement: 'Dark auburn streaks' } })) },
      artifacts: { get: vi.fn(async () => ({ revision: 3 })) } as never,
      messages: { appendAttachment: vi.fn() }, admission: { persist: vi.fn() }, imports: { start: vi.fn() },
      appearances: { read: vi.fn(), apply: vi.fn() },
      revisions: { read: vi.fn(async () => 'entity:1'), readEpisodeVersion: vi.fn() },
    });
    const input = context({ action: 'analyze_reference_attachment', artifact_id: artifactId }, entityId);
    input.jobs = [{ stepId, jobId, status: 'completed', attemptNumber: 0, purpose: 'initial' }];
    const result = await service.execute(input);
    expect(result).toMatchObject({ kind: 'completed', result: { required_followup: {
      impact: expect.stringContaining('現在の一覧で3枚目以降の1枚を外し'),
      operation: { id: expect.stringMatching(/^[0-9a-f-]{36}$/iu), command: { payload: {
        action: 'confirm_reference_attachment', keep_ref_ids: ['ref-1', 'ref-2'],
      } } },
    } } });
  });

  it('添付reference採用はserver revisionでprepareしreceiptと同じclientでcommitする',async()=>{
    const prepared={artifact:{id:artifactId},references:{},expectedTargetRevision:'target:1'};
    const prepareUploadedReference=vi.fn(async()=>prepared);
    const commitUploadedReference=vi.fn(async()=>({artifact:{id:artifactId},target:{primaryRefId:artifactId,images:[{refId:artifactId}]}}));
    const references={deleteReference:vi.fn(),getReferenceSet:vi.fn(),readAdoptionTargetRevision:vi.fn(async()=> 'target:1'),
      prepareAgentArtifactReferences:vi.fn(),prepareAgentArtifactSelection:vi.fn(),prepareReferences:vi.fn(),commitPreparedReferences:vi.fn()} as never;
    const service=new AgentReferenceToolService({references,stateReferences:{} as never,jobs:{getJob:vi.fn()},
      artifacts:{prepareUploadedReference,commitUploadedReference,get:vi.fn(),upload:vi.fn()} as never,
      messages:{appendAttachment:vi.fn()},admission:{persist:vi.fn()},imports:{start:vi.fn()},appearances:{read:vi.fn(),apply:vi.fn()},
      revisions:{read:vi.fn(async()=> 'entity:2'),readEpisodeVersion:vi.fn()}});
    const input=context({action:'confirm_reference_attachment',artifact_id:artifactId,artifact_revision:1,
      keep_ref_ids:['existing-ref'],primary:{source:'attachment'}},entityId);
    const result=await service.execute(input);
    expect(result.kind).toBe('prepared');
    if(result.kind!=='prepared')throw new Error('expected prepared');
    const client={query:vi.fn()};
    await result.apply(client);
    expect(prepareUploadedReference).toHaveBeenCalledWith(expect.objectContaining({chatId}),expect.objectContaining({
      artifactId,entityId,expectedArtifactRevision:1,expectedTargetRevision:'target:1',keepRefIds:['existing-ref'],
    }),references);
    expect(commitUploadedReference).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({prepared}),references,client);
  });

  it('外見解析の自由記述を置換せずrevision fenced applyへ渡す', async () => {
    const apply = vi.fn(async () => undefined);
    const service = new AgentReferenceToolService({
      references: {} as never, stateReferences: {} as never, jobs: { getJob: vi.fn() }, artifacts: {} as never,
      messages: { appendAttachment: vi.fn() }, admission: { persist: vi.fn() }, imports: { start: vi.fn() },
      appearances: { read: vi.fn(async () => ({ updatedAt: now.toISOString() })), apply },
      revisions: { read: vi.fn(async () => 'entity:2'), readEpisodeVersion: vi.fn() },
    });
    const input = context({ action: 'apply_entity_appearance_review', field: 'hair.color',
      value: 'dark auburn streaks' }, entityId);
    const prepared = await service.execute(input);
    expect(prepared.kind).toBe('prepared');
    if (prepared.kind !== 'prepared') throw new Error('expected prepared');
    const client = { query: vi.fn() };
    await prepared.apply(client);
    expect(apply).toHaveBeenCalledWith(client, input.scope, entityId, {
      field: 'hair.color', value: 'dark auburn streaks', expectedUpdatedAt: now.toISOString(),
    });
  });
});

describe('AgentStoryToolService', () => {
  it('保存済み本文を既存estimatorで見積もり、prepared applyで結果だけをrevision fenced保存する', async () => {
    const estimateEpisodePages = vi.fn(async () => ({ panel_count: 12, calculated_pages: 6, estimated_pages: 6, explicit_page_count: 7 }));
    const apply = vi.fn(async () => ({ afterRevision: 'episode:4', result: { estimated_pages: 7 } }));
    const service = new AgentStoryToolService({
      story: { collaborate: vi.fn(), improveEpisodeDraft: vi.fn(), estimateEpisodePages, suggestEpisodeCharacters: vi.fn() },
      repository: { findEpisodeByIdAndUserId: vi.fn(async () => episode()) },
      revisions: { read: vi.fn(async () => 'episode:3'), readEpisodeVersion: vi.fn() },
      pageCountApply: { readRevision: vi.fn(async () => 'episode:3'), apply },
    });
    const input = context({ action: 'estimate_episode_pages', language: 'ja' }, episodeId);
    const prepared = await service.execute(input);
    expect(prepared.kind).toBe('prepared');
    if (prepared.kind !== 'prepared') throw new Error('expected prepared');
    const completed = await prepared.apply({ query: vi.fn() });
    expect(estimateEpisodePages).toHaveBeenCalledWith(actorUserId, expect.objectContaining({ episodeId, baseDraft: episodeDraft() }), organizationId);
    expect(apply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      scope: input.scope, episodeId, estimatedPages: 7, expectedRevision: 'episode:3',
    }));
    expect(completed).toMatchObject({ afterRevision: 'episode:4', result: { explicit_page_count: 7, applied: { estimated_pages: 7 } } });
    const restored = service.restorePrepared(input, prepared.payload);
    await restored.apply({ query: vi.fn() });
    expect(estimateEpisodePages).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('不正なestimator結果では保存せず失敗する', async () => {
    const apply = vi.fn();
    const service = new AgentStoryToolService({
      story: { collaborate: vi.fn(), improveEpisodeDraft: vi.fn(), estimateEpisodePages: vi.fn(async () => ({ panel_count: 0, calculated_pages: 0, estimated_pages: 0, explicit_page_count: null })), suggestEpisodeCharacters: vi.fn() },
      repository: { findEpisodeByIdAndUserId: vi.fn(async () => episode()) },
      revisions: { read: vi.fn(), readEpisodeVersion: vi.fn() }, pageCountApply: { readRevision: vi.fn(), apply },
    });
    await expect(service.execute(context({ action: 'estimate_episode_pages', language: 'ja' }, episodeId))).rejects.toThrow('Episode page estimate is invalid');
    expect(apply).not.toHaveBeenCalled();
  });

  it('保存済みepisode draftで改善しprepared payloadを復元してproviderを再呼出ししない', async () => {
    const improveEpisodeDraft = vi.fn(async () => ({
      draft: episodeDraft(), compilerProvider: 'openai' as const, compilerModel: 'model',
      compilerPromptVersion: 'v1', compilerError: null,
    }));
    const dependencies = {
      story: { collaborate: vi.fn(), improveEpisodeDraft, estimateEpisodePages: vi.fn(), suggestEpisodeCharacters: vi.fn() },
      repository: { findEpisodeByIdAndUserId: vi.fn(async () => episode()) },
      revisions: { read: vi.fn(async () => 'episode:1'), readEpisodeVersion: vi.fn() },
    };
    const service = new AgentStoryToolService(dependencies);
    const input = context({ action: 'improve_episode_draft', instruction: 'テンポを改善', language: 'ja', include_production_notes: false }, episodeId);
    const prepared = await service.execute(input);
    expect(prepared.kind).toBe('prepared');
    if (prepared.kind !== 'prepared') throw new Error('expected prepared');
    const restored = service.restorePrepared(input, prepared.payload);
    await restored.apply({ query: vi.fn() });
    expect(improveEpisodeDraft).toHaveBeenCalledTimes(1);
    expect(improveEpisodeDraft).toHaveBeenCalledWith(actorUserId, expect.objectContaining({
      episodeId, instruction: 'テンポを改善', baseDraft: episodeDraft(),
    }), organizationId);
  });

  it('consultation streamを内部情報なしのbounded resultへまとめる', async () => {
    async function* stream(): AsyncGenerator<string> { yield '前半'; yield 'を短く'; }
    const service = new AgentStoryToolService({
      story: { collaborate: vi.fn(async () => stream()), improveEpisodeDraft: vi.fn() },
      repository: { findEpisodeByIdAndUserId: vi.fn() },
      revisions: { read: vi.fn(async () => 'work:1'), readEpisodeVersion: vi.fn() },
    });
    const input = context({ action: 'consult_story', layer: 'work', instruction: '構成を相談', language: 'ja' }, workId);
    const prepared = await service.execute(input);
    expect(prepared).toMatchObject({ kind: 'prepared', payload: { result: { consultation: '前半を短く' } } });
  });
});

function context(payload: AgentWorkActionCommand['payload'], targetId: string): AgentActionExecutionContext & { command: AgentWorkActionCommand } {
  const command = workCommand(targetId, payload);
  const leaseToken = randomUUID();
  return {
    scope: { actorUserId, organizationId, workId },
    chat: { id: chatId, workId, scope: { type: 'episode', id: episodeId }, maxSelfRegenerations: 2,
      settingsVersion: 1, createdAt: now, updatedAt: now },
    claim: { run: { id: runId, chatId, requestMessageId: randomUUID(), actorUserId, organizationId,
      status: 'running', waitReason: null, stateVersion: 1, processingToken: leaseToken,
      leaseExpiresAt: new Date(now.getTime() + 60_000), cancelRequestedAt: null, cancelRequestedBy: null,
      partialInfo: {}, errorCode: null, createdAt: now, updatedAt: now, completedAt: null }, leaseToken, reclaimed: false },
    proposal: { id: randomUUID(), runId, version: 1, digest: 'a'.repeat(64), status: 'approved', summary: '',
      impact: '', outsideScope: false, amountCredits: 0, createdAt: now,
      expiresAt: new Date(now.getTime() + 60_000), items: [] },
    item: { id: stepId, proposalId: randomUUID(), ordinal: 0, operation: 'update_story', targetType: 'episode',
      targetId, baseRevision: 'revision:before', label: 'tool', beforeSummary: '', afterSummary: '',
      amountCredits: 0, dependsOn: [], command },
    step: { id: stepId, runId, proposalItemId: stepId, ordinal: 0, label: 'tool', operation: 'update_story',
      targetType: 'episode', targetId, idempotencyKey: stepId, status: 'pending', beforeRevision: null,
      afterRevision: null, result: null, errorCode: null },
    command, expectedRevision: 'revision:before', jobs: [],
  };
}

function workCommand(targetId: string, payload: AgentWorkActionCommand['payload']): AgentWorkActionCommand {
  return { operation: 'execute_work_action', target_id: targetId, payload };
}

function episodeDraft() {
  return { title: '第1話', purpose: '出会い', storyInputMode: 'structured' as const, storyFullDraft: null,
    introduction: '導入', middle: '中盤', climax: '山場', endingHook: '引き' };
}

function episode(): Episode {
  return { id: episodeId, chapterId: randomUUID(), order: 1, ...episodeDraft(), estimatedPages: 8,
    entitiesInvolved: [], pageSkeletonGenerated: false, version: 3, editHistory: [], status: 'draft',
    productionNotesEnabled: true, productionNotes: [], createdAt: now, updatedAt: now };
}

function stateJob(): GenerationJob {
  return { id: jobId, userId: actorUserId, organizationId, jobType: 'entity_generate', status: 'completed',
    generationMode: null, creditCost: 1, params: { target: 'entity_state', entity_id: entityId,
      entity_state_id: stateId, state_revision: 'state:1' },
    result: { candidates: [{ ref_id: 'candidate-1', s3_key: 'session/private-candidate.png' }] },
    sqsMessageId: 'message', openaiRequestId: null, errorMessage: null, retryCount: 0, createdAt: now,
    startedAt: now, completedAt: now, expiresAt: null, cancelRequestedAt: null,
    cancelRequestedBy: null, cancelledAt: null, commitStartedAt: null };
}
