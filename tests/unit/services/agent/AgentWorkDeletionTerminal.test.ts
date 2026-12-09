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

describe('Agent work deletion terminal', () => {
  it('terminal receipt確定後は作品再readや再planを行わない', async () => {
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
    let terminalReached = false;
    const listSteps = vi.fn(async () => {
      if (terminalReached) throw new Error('terminal outcome must not reread steps');
      return [];
    });
    const transaction = vi.fn(async () => { throw new Error('terminal outcome must not enter follow-up transaction'); });
    const repository = {
      findRequestContext: vi.fn(async () => ({ run, chat, request })),
      listProposals: vi.fn(async () => [proposal]),
      listSteps,
      transaction,
    } as unknown as AgentRepositoryPort;
    const planner = { plan: vi.fn(async () => { throw new Error('terminal outcome must not replan'); }) } as unknown as AgentPlannerPort;
    const operations = { executeApproved: vi.fn(async () => { terminalReached = true; return { kind: 'terminal' as const }; }) } as unknown as AgentOperationService;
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
    expect(transaction).not.toHaveBeenCalled();
    expect(planner.plan).not.toHaveBeenCalled();
  });
});
