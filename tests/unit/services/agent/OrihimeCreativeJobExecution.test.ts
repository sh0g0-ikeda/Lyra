import { OrihimeBudgetLimitError } from '../../../../src/domain/agent/OrihimeBudget.js';
import { describe, expect, it, vi } from 'vitest';
import {
  OrihimeCreativeJobExecution,
  type OrihimeCreativeJobContext,
  type OrihimeCreativeJobRepositoryPort,
  type OrihimeCreativeJobRuntimePort,
} from '../../../../src/services/agent/OrihimeCreativeJobExecution.js';
import type { GenerationJob } from '../../../../src/domain/types/job.js';

const job: GenerationJob = {
  id: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  organizationId: null,
  jobType: 'episode_story_autofill',
  status: 'processing',
  generationMode: null,
  creditCost: 0,
  params: {},
  result: null,
  sqsMessageId: 'message',
  openaiRequestId: null,
  errorMessage: null,
  retryCount: 0,
  createdAt: new Date('2026-12-10T00:00:00.000Z'),
  startedAt: new Date('2026-12-10T00:00:01.000Z'),
  completedAt: null,
  expiresAt: null,
  cancelRequestedAt: null,
  cancelRequestedBy: null,
  cancelledAt: null,
  commitStartedAt: null,
};

const context: OrihimeCreativeJobContext = {
  jobId: job.id,
  actorUserId: job.userId,
  organizationId: null,
  runId: '33333333-3333-4333-8333-333333333333',
  runStatus: 'waiting_job',
  waitReason: null,
  budgetWaiting: false,
};

function harness(found: OrihimeCreativeJobContext | null = context): {
  service: OrihimeCreativeJobExecution;
  repository: OrihimeCreativeJobRepositoryPort;
  runtime: OrihimeCreativeJobRuntimePort;
} {
  const repository: OrihimeCreativeJobRepositoryPort = {
    findContext: vi.fn().mockResolvedValue(found),
    defer: vi.fn().mockResolvedValue(true),
    pauseForBudget: vi.fn().mockResolvedValue(true),
  };
  const runtime: OrihimeCreativeJobRuntimePort = {
    run: vi.fn(async (_context, operation) => operation()),
  };
  return { service: new OrihimeCreativeJobExecution(repository, runtime), repository, runtime };
}

describe('OrihimeCreativeJobExecution', () => {
  it('精算済み不完全応答はチャージで再開できない専用理由で停止する',async()=>{
    const {service,repository}=harness();
    const error=Object.assign(new Error('incomplete'),{code:'ORIHIME_BUDGET_INSUFFICIENT',outputIncomplete:true});
    await expect(service.run(job,async()=>{throw error;})).resolves.toEqual({status:'deferred'});
    expect(repository.pauseForBudget).toHaveBeenCalledWith(job,context,'output_incomplete');
  });
  it('不完全応答の確認待ちは子job再配信でもproviderを再実行しない',async()=>{
    const waiting={...context,runStatus:'waiting_user' as const,waitReason:'clarification',budgetWaiting:false,outputIncomplete:true};
    const {service,runtime}=harness(waiting);const operation=vi.fn();
    await expect(service.run(job,operation)).resolves.toEqual({status:'deferred'});
    expect(runtime.run).not.toHaveBeenCalled();expect(operation).not.toHaveBeenCalled();
  });
  it('100%でも実行不能な上限は通常チャージ不足と区別して停止する',async()=>{
    const {service,repository}=harness();
    await expect(service.run(job,async()=>{throw new OrihimeBudgetLimitError();})).resolves.toEqual({status:'deferred'});
    expect(repository.pauseForBudget).toHaveBeenCalledWith(job,context,'budget_limit');
  });
  it('Orihime由来でないジョブは既存どおりメーターなしで実行する', async () => {
    const { service, runtime } = harness(null);
    const operation = vi.fn().mockResolvedValue('done');

    await expect(service.run(job, operation)).resolves.toEqual({ status: 'completed', value: 'done' });
    expect(operation).toHaveBeenCalledOnce();
    expect(runtime.run).not.toHaveBeenCalled();
  });

  it('waiting_jobの信頼済みジョブだけをジョブメーター内で実行する', async () => {
    const { service, runtime } = harness();
    const operation = vi.fn().mockResolvedValue('done');

    await expect(service.run(job, operation)).resolves.toEqual({ status: 'completed', value: 'done' });
    expect(runtime.run).toHaveBeenCalledWith(context, operation);
  });

  it('チャージ待ちの再配信はproviderを呼ばず子ジョブをqueuedへ戻す', async () => {
    const waiting = { ...context, runStatus: 'waiting_user' as const, waitReason: 'additional_credit' as const, budgetWaiting: true };
    const { service, repository, runtime } = harness(waiting);
    const operation = vi.fn();

    await expect(service.run(job, operation)).resolves.toEqual({ status: 'deferred' });
    expect(repository.defer).toHaveBeenCalledWith(job, waiting);
    expect(runtime.run).not.toHaveBeenCalled();
    expect(operation).not.toHaveBeenCalled();
  });

  it.each([
    ['ORIHIME_BUDGET_INSUFFICIENT', 'insufficient'],
    ['ORIHIME_PRICING_UNAVAILABLE', 'pricing_unavailable'],
    ['ORIHIME_BUDGET_HELD', 'held'],
  ] as const)('%sは通常失敗にせず親runと子jobを予算待ちへ移す', async (code, reason) => {
    const { service, repository } = harness();
    const error = Object.assign(new Error('private provider detail'), { code });

    await expect(service.run(job, async () => { throw error; })).resolves.toEqual({ status: 'deferred' });
    expect(repository.pauseForBudget).toHaveBeenCalledWith(job, context, reason);
  });

  it('予算以外の失敗は既存workerの失敗処理へ返す', async () => {
    const { service, repository } = harness();
    const error = new Error('compiler failed');

    await expect(service.run(job, async () => { throw error; })).rejects.toBe(error);
    expect(repository.pauseForBudget).not.toHaveBeenCalled();
  });
});
