import { describe, expect, it, vi } from 'vitest';
import { AgentGenerationService } from '../../../../src/services/agent/AgentGenerationService.js';

const context = {
  actorUserId: '00000000-0000-4000-8000-000000000001',
  organizationId: null,
  workId: '00000000-0000-4000-8000-000000000002',
  chatId: '00000000-0000-4000-8000-000000000003',
  runId: '00000000-0000-4000-8000-000000000004',
  stepId: '00000000-0000-4000-8000-000000000005',
  leaseToken: '00000000-0000-4000-8000-00000000000b',
};

describe('AgentGenerationService', () => {
  it('再起動後も durable receipt の token と binding で見積を accept する', async () => {
    const quotes = {
      issue: vi.fn().mockResolvedValue({
        quote: { id: '00000000-0000-4000-8000-000000000006', plan: { amountCredits: 3, inputRevision: 'rev-1', imageModel: 'gpt-image-2' } },
        quoteToken: 'server-secret-token',
      }),
      accept: vi.fn().mockResolvedValue({ quote: { acceptedJobId: '00000000-0000-4000-8000-000000000009' } }),
    };
    const repository = {
      saveQuoteReceipt: vi.fn(),
      findQuoteReceipt: vi.fn().mockResolvedValue({
        quoteId: '00000000-0000-4000-8000-000000000006', quoteToken: 'server-secret-token', artifactId: '00000000-0000-4000-8000-000000000007',
        requestKey: null, acceptedJobId: null, amountCredits: 3, inputRevision: 'rev-1', imageModel: 'gpt-image-2',
        expiresAt: new Date('2100-01-01T00:00:00.000Z'),
      }),
      findScoped: vi.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000007', runId: context.runId, stepId: context.stepId, targetType: 'page', targetId: '00000000-0000-4000-8000-000000000008', targetRevision: 'target-rev-1', generationInputRevision: 'rev-1', sourceArtifactIds: [], regenerationCount: 0 }),
      bindAcceptedGeneration: vi.fn(),
    };

    const first = new AgentGenerationService(quotes, repository as never);
    await first.begin(context, { operation: 'page_generate', targetId: '00000000-0000-4000-8000-000000000008' }, '00000000-0000-4000-8000-000000000007');
    const restarted = new AgentGenerationService(quotes, repository as never);
    await expect(restarted.accept(context, {
      quoteId: '00000000-0000-4000-8000-000000000006',
      requestKey: '00000000-0000-4000-8000-00000000000a',
      artifactId: '00000000-0000-4000-8000-000000000007',
    })).resolves.toEqual({ jobId: '00000000-0000-4000-8000-000000000009' });

    expect(quotes.accept).toHaveBeenCalledWith(expect.objectContaining({
      userId: context.actorUserId,
      quoteId: '00000000-0000-4000-8000-000000000006',
      quoteToken: 'server-secret-token',
      requestKey: '00000000-0000-4000-8000-00000000000a',
      agentCandidate: expect.objectContaining({ artifactId: '00000000-0000-4000-8000-000000000007' }),
    }));
  });
});
