import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AgentRunClaim, AgentWorkerFailureResult } from '../../../../src/services/agent/AgentRepository.js';
import { AgentRunWorkerService } from '../../../../src/services/agent/AgentRunWorkerService.js';
import { AgentCancellationSettlementPendingError } from '../../../../src/services/agent/AgentRunSignals.js';
import { StructuredOpenAIResponseError } from '../../../../src/infrastructure/openai/StructuredOpenAIResponse.js';

describe('AgentRunWorkerService',()=>{
  it('失効権限を精算後に価格回復し既存通知outboxとclaimへ進む',async()=>{
    const fixture=worker();await fixture.service.runOnce();
    expect(fixture.pricingRecovery.recoverWaiting).toHaveBeenCalledWith(100);
    const order=fixture.pricingRecovery.recoverWaiting.mock.invocationCallOrder[0]!;
    expect(fixture.repository.settleUnauthorizedWaitingRuns.mock.invocationCallOrder[0]!).toBeLessThan(order);
    expect(order).toBeLessThan(fixture.repository.claimNextRun.mock.invocationCallOrder[0]!);
    expect(fixture.notifications.captureRun).toHaveBeenCalledWith(fixture.claim.run.id);
  });
  it('停止後はwakeもclaimも開始しない',async()=>{const fixture=worker();await fixture.service.stop();
    await expect(fixture.service.runOnce()).resolves.toMatchObject({outcome:'stopped',claimed:false});
    expect(fixture.repository.wakeCompletedJobRuns).not.toHaveBeenCalled();});
  it('claimをprocessorへ渡し完了状態を通知outboxへcaptureする',async()=>{const fixture=worker();
    await expect(fixture.service.runOnce()).resolves.toMatchObject({outcome:'processed',processed:true});
    expect(fixture.processor.process).toHaveBeenCalledWith(fixture.claim);expect(fixture.notifications.captureRun).toHaveBeenCalledWith(fixture.claim.run.id);});
  it('queue dispatch前のcrashで残ったagent creative jobをclaim前に再dispatchする',async()=>{const fixture=worker();
    await fixture.service.runOnce();
    expect(fixture.creativeDispatcher.recoverMissing).toHaveBeenCalledWith(100);
    expect(fixture.creativeDispatcher.recoverMissing.mock.invocationCallOrder[0])
      .toBeLessThan(fixture.repository.claimNextRun.mock.invocationCallOrder[0]!);});
  it('一時障害はfence付きsettlementでbounded retryへ送る',async()=>{const fixture=worker();fixture.processor.process.mockRejectedValueOnce(new Error('transport'));
    fixture.repository.settleWorkerFailure.mockResolvedValueOnce({outcome:'retry_scheduled',attemptCount:1,run:fixture.claim.run});
    await expect(fixture.service.runOnce()).resolves.toMatchObject({outcome:'retry_scheduled',processed:false});
    expect(fixture.repository.settleWorkerFailure).toHaveBeenCalledWith(expect.objectContaining({runId:fixture.claim.run.id,
      leaseToken:fixture.claim.leaseToken,retryable:true,maxAttempts:4}));expect(fixture.notifications.captureRun).not.toHaveBeenCalled();});
  it('retryableなstructured output失敗は既存retry budgetへ送る',async()=>{const fixture=worker();
    fixture.processor.process.mockRejectedValueOnce(new StructuredOpenAIResponseError('invalid payload','invalid_payload',true,null));
    await fixture.service.runOnce();expect(fixture.repository.settleWorkerFailure).toHaveBeenCalledWith(expect.objectContaining({retryable:true}));});
  it('refusalのstrucured output失敗は再試行しない',async()=>{const fixture=worker();
    fixture.processor.process.mockRejectedValueOnce(new StructuredOpenAIResponseError('refused','refusal',false,null));
    await fixture.service.runOnce();expect(fixture.repository.settleWorkerFailure).toHaveBeenCalledWith(expect.objectContaining({retryable:false}));});
  it('取消job精算待ちはterminal failureにせずcancel_requestedのまま延期する',async()=>{const fixture=worker();
    fixture.processor.process.mockRejectedValueOnce(new AgentCancellationSettlementPendingError());
    await expect(fixture.service.runOnce()).resolves.toMatchObject({outcome:'cancel_deferred'});
    expect(fixture.repository.deferCancellationRecovery).toHaveBeenCalledWith(expect.objectContaining({runId:fixture.claim.run.id}));
    expect(fixture.repository.settleWorkerFailure).not.toHaveBeenCalled();});
});

function worker(){const claim=claimFixture();const settleWorkerFailure=vi.fn(async():Promise<AgentWorkerFailureResult>=>
  ({outcome:'terminal_failed',attemptCount:1,run:claim.run}));const repository={settleUnauthorizedWaitingRuns:vi.fn(async()=>0),wakeCompletedJobRuns:vi.fn(async()=>0),claimNextRun:vi.fn(async()=>claim),
  renewRunLease:vi.fn(async()=>true),settleWorkerFailure,
  deferCancellationRecovery:vi.fn(async()=>true)};const processor={process:vi.fn(async()=>{})};const notifications={captureRun:vi.fn(async()=>null),recoverMissing:vi.fn(async()=>0)};
  const creativeDispatcher={recoverMissing:vi.fn(async()=>0)};
  const pricingRecovery={recoverWaiting:vi.fn(async()=>0)};
  const service=new AgentRunWorkerService(repository,processor,notifications,{workerId:'agent-test',leaseDurationMs:10_000,
    now:()=>new Date('2026-12-09T00:00:00.000Z')},creativeDispatcher,pricingRecovery);return{claim,repository,processor,notifications,creativeDispatcher,pricingRecovery,service};}
function claimFixture():AgentRunClaim{const now=new Date('2026-12-09T00:00:00.000Z');return{leaseToken:randomUUID(),reclaimed:false,run:{
  id:randomUUID(),chatId:randomUUID(),requestMessageId:randomUUID(),actorUserId:randomUUID(),organizationId:null,status:'running',waitReason:null,
  stateVersion:2,processingToken:randomUUID(),leaseExpiresAt:new Date(now.getTime()+10_000),cancelRequestedAt:null,cancelRequestedBy:null,
  partialInfo:{},errorCode:null,createdAt:now,updatedAt:now,completedAt:null}};}
