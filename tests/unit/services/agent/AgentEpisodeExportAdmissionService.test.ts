import { describe, expect, it, vi } from 'vitest';
import { AgentEpisodeExportAdmissionService } from '../../../../src/services/agent/AgentEpisodeExportAdmissionService.js';
import type { AgentRepositoryPort, AgentRepositoryTransactionPort } from '../../../../src/services/agent/AgentRepository.js';
import type { AgentActionExecutionContext } from '../../../../src/services/agent/AgentOperationService.js';
import type { DatabaseClient } from '../../../../src/lib/db.js';

describe('Agent episode export admission', () => {
  it('停止済みrunでは書き出しjobを作成しない', async () => {
    const createExport = vi.fn();
    const transaction = { lockRunForStep: async () => ({ status: 'cancel_requested', cancelRequestedAt: new Date() }) } as unknown as AgentRepositoryTransactionPort;
    const repository = { transaction: (callback: (port: AgentRepositoryTransactionPort, client: DatabaseClient) => Promise<unknown>) => callback(transaction, {} as DatabaseClient) } as unknown as AgentRepositoryPort;
    const service = new AgentEpisodeExportAdmissionService(repository, () => ({ createExport }));
    await expect(service.create({ claim: { run: { id: 'run' }, leaseToken: 'lease' } } as unknown as AgentActionExecutionContext,
      { format: 'pdf', pageIds: [], idempotencyKey: 'step' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(createExport).not.toHaveBeenCalled();
  });
});
