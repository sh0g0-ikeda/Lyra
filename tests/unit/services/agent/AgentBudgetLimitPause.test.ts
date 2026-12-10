import { OrihimeBudgetLimitError } from '../../../../src/domain/agent/OrihimeBudget.js';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AgentPlannerPort } from '../../../../src/services/agent/AgentPlanner.js';
import type {
  AgentChatRecord,
  AgentMessageRecord,
  AgentProposalRecord,
  AgentRepositoryPort,
  AgentRunClaim,
} from '../../../../src/services/agent/AgentRepository.js';
import type { AgentOperationService } from '../../../../src/services/agent/AgentOperationService.js';
import type { AgentProposalService } from '../../../../src/services/agent/AgentProposalService.js';
import { AgentRunProcessor } from '../../../../src/services/agent/AgentRunProcessor.js';

describe('Agent budget limit pause', () => {
  it.each(['budget_limit', 'output_incomplete', 'held', 'pricing_unavailable'] as const)('%sは明確なメッセージを保存し自動チャージ再開から分離する', async (reason) => {
    const actorUserId = randomUUID();
    const workId = randomUUID();
    const chatId = randomUUID();
    const requestId = randomUUID();
    const runId = randomUUID();
    const leaseToken = randomUUID();
    const proposalId = randomUUID();
    const now = new Date();
    const chat: AgentChatRecord = { id: chatId, workId, scope: { type: 'work', id: workId },
      maxSelfRegenerations: 2, settingsVersion: 1, createdAt: now, updatedAt: now };
    const request: AgentMessageRecord = { id: requestId, chatId, sequence: 1, role: 'user', actorUserId,
      runId, text: '作品を削除', attachmentIds: [], context: { origin: 'orihime_v2' }, createdAt: now };
    const run: AgentRunClaim['run'] = { id: runId, chatId, requestMessageId: requestId, actorUserId,
      organizationId: null, status: 'running', waitReason: null, stateVersion: 1, processingToken: leaseToken,
      leaseExpiresAt: new Date(now.getTime() + 60_000), cancelRequestedAt: null, cancelRequestedBy: null,
      partialInfo: {}, errorCode: null, createdAt: now, updatedAt: now, completedAt: null };
    const proposal: AgentProposalRecord = { id: proposalId, runId, version: 1, digest: 'a'.repeat(64),
      status: 'approved', summary: 'delete', impact: 'permanent', outsideScope: false, amountCredits: 0,
      createdAt: now, expiresAt: new Date(now.getTime() + 60_000), items: [] };
    const listSteps = vi.fn(async () => {
      return [];
    });
    const appendAssistantMessage=vi.fn(async()=>undefined);const transitionRun=vi.fn(async()=>run);
    const bound={lockRunForStep:vi.fn(async()=>run),appendAssistantMessage,transitionRun};
    const transaction=vi.fn(async(work:(value:typeof bound)=>Promise<unknown>)=>work(bound));
    const repository = {
      findRequestContext: vi.fn(async () => ({ run, chat, request })),
      listProposals: vi.fn(async () => [proposal]),
      listSteps,
      transaction,
    } as unknown as AgentRepositoryPort;
    const planner = { plan: vi.fn(async () => { throw new Error('terminal outcome must not replan'); }) } as unknown as AgentPlannerPort;
    const operations = { executeApproved: vi.fn(async () => {
      throw reason === 'budget_limit' ? new OrihimeBudgetLimitError()
        : reason === 'held' ? Object.assign(new Error('held'),{code:'ORIHIME_BUDGET_HELD'})
        : reason === 'pricing_unavailable' ? Object.assign(new Error('pricing'),{code:'ORIHIME_PRICING_UNAVAILABLE'})
        : Object.assign(new Error('incomplete'), { code: 'ORIHIME_BUDGET_INSUFFICIENT', outputIncomplete: true });
    }) } as unknown as AgentOperationService;
    const processor = new AgentRunProcessor(
      repository,
      planner,
      { read: async () => { throw new Error('terminal outcome must not read work context'); } },
      null as unknown as AgentProposalService,
      operations,
      { recoverIfRequested: async () => null },
    );

    await processor.process({ run, leaseToken, reclaimed: false });

    expect(operations.executeApproved).toHaveBeenCalledOnce();
    expect(listSteps).toHaveBeenCalled();
    expect(appendAssistantMessage).toHaveBeenCalledWith(expect.objectContaining({text:expect.stringContaining(
      reason === 'budget_limit' ? 'この残高では必要なAI利用費を確保できない'
        : reason === 'held' ? 'AI利用費を確認するため'
        : reason === 'pricing_unavailable' ? '料金情報を確認できない' : '一度停止して対象を小さくした新しい依頼')}));
    expect(transitionRun).toHaveBeenCalledWith(expect.objectContaining({status:'waiting_user',
      waitReason:reason === 'budget_limit' || reason === 'pricing_unavailable' ? 'additional_credit' : 'clarification',
      partialInfo:expect.objectContaining({orihime_budget_wait:false,orihime_budget_limit:reason === 'budget_limit',
        orihime_output_incomplete:reason === 'output_incomplete',orihime_budget_held:reason === 'held',
        orihime_pricing_wait:reason === 'pricing_unavailable',orihime_budget_error:reason})}));
    expect(planner.plan).not.toHaveBeenCalled();
  });
});
