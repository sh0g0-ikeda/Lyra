import { describe, expect, it, vi } from 'vitest';
import { AgentChoiceService, parseStoredAgentChoiceCard, projectAgentChoiceCard, projectAgentChoiceCardDetails,
  type AgentChoiceRepositoryPort } from '../../../../src/services/agent/AgentChoiceService.js';
import type { AgentRunClaim } from '../../../../src/services/agent/AgentRepository.js';

const runId = '11111111-1111-4111-8111-111111111111';
const chatId = '22222222-2222-4222-8222-222222222222';
const actorUserId = '33333333-3333-4333-8333-333333333333';
const claim: AgentRunClaim = {
  leaseToken: '44444444-4444-4444-8444-444444444444', reclaimed: false,
  run: { id: runId, chatId, requestMessageId: '55555555-5555-4555-8555-555555555555', actorUserId,
    organizationId: null, status: 'running', waitReason: null, stateVersion: 3,
    processingToken: '44444444-4444-4444-8444-444444444444', leaseExpiresAt: new Date(),
    cancelRequestedAt: null, cancelRequestedBy: null, partialInfo: {}, errorCode: null,
    createdAt: new Date(), updatedAt: new Date(), completedAt: null },
};

describe('Orihimeの選択カード', () => {
  it('モデルの選択肢にserver IDとdigestを付け、内部valueをv2表示から隠す', async () => {
    let serialized = '';
    const repository: AgentChoiceRepositoryPort = {
      createChoiceCard: vi.fn(async (input) => {
        serialized = input.serializedCard;
        return { id: '66666666-6666-4666-8666-666666666666', chatId, sequence: 2, role: 'assistant' as const, actorUserId: null,
          runId, text: input.prompt, attachmentIds: [], context: { choice_card: input.serializedCard }, createdAt: new Date() };
      }),
      decideChoice: vi.fn(),
    };
    const service = new AgentChoiceService(repository, () => new Date('2026-12-10T00:00:00.000Z'));
    const result = await service.create({ claim, prompt: 'どちらの方向にしますか？', choices: [
      { label: '王道', value: 'classic_story' }, { label: '意外性', description: '黒幕を変える', value: 'twist_story' },
    ] });
    expect(result.card.options).toHaveLength(2);
    expect(result.card.options[0]).not.toHaveProperty('value');
    expect(result.card.options.every((option) => /^[0-9a-f-]{36}$/u.test(option.id))).toBe(true);
    expect(parseStoredAgentChoiceCard(serialized).options.map((option) => option.value)).toEqual(['classic_story', 'twist_story']);
    expect(projectAgentChoiceCard({ choice_card: serialized })).toEqual(result.card);
  });

  it('回答済みカードは保存元messageと選択IDだけを公開する', async () => {
    let serialized = '';
    const repository: AgentChoiceRepositoryPort = {
      createChoiceCard: vi.fn(async (input) => {
        serialized = input.serializedCard;
        return { id: '66666666-6666-4666-8666-666666666666', chatId, sequence: 2, role: 'assistant' as const, actorUserId: null,
          runId, text: input.prompt, attachmentIds: [], context: { choice_card: input.serializedCard }, createdAt: new Date() };
      }), decideChoice: vi.fn(),
    };
    const created = await new AgentChoiceService(repository, () => new Date('2026-12-10T00:00:00.000Z')).create({ claim,
      prompt: '選んでください', choices: [{ label: '案A', value: 'hidden-command-a' }, { label: '案B', value: 'hidden-command-b' }] });
    const stored = parseStoredAgentChoiceCard(serialized);
    const message = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', context: { choice_card: serialized,
      choice_decision: JSON.stringify({ option_id: stored.options[0]!.id, value: 'hidden-command-a', version: stored.version,
        digest: stored.digest, idempotency_key: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }) } };
    const result = projectAgentChoiceCardDetails(message);
    expect(result).toMatchObject({ message_id: message.id, answered: true, selected_option_id: created.card.options[0]!.id });
    expect(JSON.stringify(result)).not.toContain('hidden-command');
  });
});
