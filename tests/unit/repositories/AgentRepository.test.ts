import { describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../../src/lib/db.js';
import { PostgresAgentRepository } from '../../../src/repositories/AgentRepository.js';

function database(): DatabaseClient & TransactionRunner {
  return {
    query: vi.fn(async () => ({ rows: [], rowCount: 0, command: '', oid: 0, fields: [] })),
    transaction: vi.fn(async (work) => work({
      query: vi.fn(async () => ({ rows: [], rowCount: 0, command: '', oid: 0, fields: [] })),
    })),
  };
}

describe('PostgresAgentRepository input boundaries', () => {
  it('worker leaseの非正値をDBへ渡さない', async () => {
    const db = database();
    const repository = new PostgresAgentRepository(db);

    await expect(repository.claimNextRun({ workerId: 'worker', leaseDurationMs: 0 }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('proposal digestの不正な形式をDBへ渡さない', async () => {
    const db = database();
    const repository = new PostgresAgentRepository(db);

    await expect(repository.createProposal({
      runId: '10000000-0000-4000-8000-000000000001',
      leaseToken: '10000000-0000-4000-8000-000000000002',
      version: 1,
      digest: 'not-a-digest',
      summary: 'summary',
      impact: '',
      outsideScope: false,
      amountCredits: 0,
      expiresAt: new Date(Date.now() + 60_000),
      items: [],
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('message attachmentの重複を認可callback前に拒否する', async () => {
    const db = database();
    const repository = new PostgresAgentRepository(db);
    const attachmentId = '10000000-0000-4000-8000-000000000003';
    const authorize = vi.fn();

    await expect(repository.enqueueUserMessage({
      actorUserId: '10000000-0000-4000-8000-000000000004',
      organizationId: null,
      chatId: '10000000-0000-4000-8000-000000000005',
      clientRequestId: '10000000-0000-4000-8000-000000000006',
      text: 'test',
      attachmentIds: [attachmentId, attachmentId],
    }, authorize)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(authorize).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });
});
