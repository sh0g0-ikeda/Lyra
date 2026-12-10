import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../../../../src/domain/errors/index.js';
import type { DatabaseClient, TransactionRunner } from '../../../../src/lib/db.js';
import { PostgresAgentHumanActionRepository, type AgentUndoChangeRecord } from '../../../../src/repositories/AgentHumanActionRepository.js';
import { PostgresAgentRepository } from '../../../../src/repositories/AgentRepository.js';
import { AgentMutationService } from '../../../../src/services/agent/AgentMutationService.js';
import type { AgentRepositoryTransactionPort, AgentUndoPreviewRecord } from '../../../../src/services/agent/AgentRepository.js';
import { AgentUndoService } from '../../../../src/services/agent/AgentUndoService.js';

describe('AgentUndoService transaction isolation', () => {
  // Confirmation must read the locked resource through the same connection; a
  // second pool connection can block on its own transaction during UI polling.
  it('取り消し確認中の再検証が同じトランザクションを使う', async () => {
    const fixture = createFixture();
    await expect(fixture.confirm()).resolves.toEqual({ runId: fixture.preview.runId });
    expect(fixture.readSettings).toHaveBeenCalledTimes(2);
    for (const call of fixture.readSettings.mock.calls) expect(call[0]).toBe(fixture.client);
  });

  it('DB障害を対象変更という競合に置き換えずロールバックへ伝える', async () => {
    const fixture = createFixture();
    const failure = Object.assign(new Error('database unavailable'), { code: '08006' });
    fixture.readSettings.mockRejectedValueOnce(failure);
    await expect(fixture.confirm()).rejects.toBe(failure);
    expect(fixture.restoreSettings).not.toHaveBeenCalled();
  });

  it('確認後に削除された対象は競合として取り消しを拒否する', async () => {
    const fixture = createFixture();
    fixture.readSettings.mockRejectedValueOnce(new NotFoundError('Settings not found'));
    await expect(fixture.confirm()).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(fixture.restoreSettings).not.toHaveBeenCalled();
  });
});

function createFixture() {
  const scope = { actorUserId: randomUUID(), organizationId: null };
  const client: DatabaseClient = { query: vi.fn(async () => { throw new Error('Unexpected SQL'); }) };
  const database: DatabaseClient & TransactionRunner = {
    query: vi.fn(async () => { throw new Error('Unexpected pooled SQL'); }),
    transaction: async (work) => work(client),
  };
  const repository = new PostgresAgentRepository(database);
  const humanRepository = new PostgresAgentHumanActionRepository();
  const change: AgentUndoChangeRecord = { id: randomUUID(), stepId: randomUUID(), proposalItemId: randomUUID(),
    stepOrdinal: 0, ordinal: 0, label: '設定変更', resourceType: 'chat', resourceId: randomUUID(),
    beforeRevision: 'before', afterRevision: 'after', beforeFingerprint: 'before', afterFingerprint: 'after',
    beforeSnapshot: { max_self_regenerations: 2, settings_version: 1 },
    afterSnapshot: { max_self_regenerations: 3, settings_version: 2 }, inverseCommand: { operation: 'update_settings' },
    dependsOn: [], undoStatus: 'available', undoReason: null };
  const preview: AgentUndoPreviewRecord = { id: randomUUID(), runId: randomUUID(), actorUserId: scope.actorUserId,
    digest: 'preview', status: 'pending', selectedChangeIds: [], metadata: { version: 1,
      changes: [{ change_id: change.id, status: 'safe', reason: null }] },
    expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(), confirmedAt: null };
  vi.spyOn(repository, 'readUndoPreview').mockResolvedValue(preview);
  const transaction = { confirmUndoMetadata: vi.fn(async () => ({ preview, replayed: false })),
    markChangesUndone: vi.fn(async () => 1) } as unknown as AgentRepositoryTransactionPort;
  vi.spyOn(repository, 'transaction').mockImplementation(async (work) => work(transaction, client));
  vi.spyOn(humanRepository, 'lockUndoContext').mockResolvedValue({ runId: preview.runId,
    chatId: change.resourceId, workId: randomUUID(), changes: [change] });
  const readSettings = vi.spyOn(humanRepository, 'readSettings').mockResolvedValue({ max_self_regenerations: 3, settings_version: 2 });
  const restoreSettings = vi.spyOn(humanRepository, 'restoreSettings').mockResolvedValue(undefined);
  vi.spyOn(humanRepository, 'markFullyUndoneSteps').mockResolvedValue(1);
  const service = new AgentUndoService({ database, repository, humanRepository, mutationService: new AgentMutationService() });
  return { client, preview, readSettings, restoreSettings, confirm: () => service.confirm(scope, preview.id,
    { digest: preview.digest, selected_change_ids: [change.id], idempotency_key: randomUUID() }) };
}
