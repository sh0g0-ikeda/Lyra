import { describe, expect, it, vi } from 'vitest';
import { AgentApplicationService } from '../../../../src/services/agent/AgentApplicationService.js';

const id = '11111111-1111-4111-8111-111111111111';
const actor = { actorUserId: id, organizationId: null };
const now = new Date('2026-12-10T00:00:00Z');
const message = { id, chatId: id, sequence: 1, role: 'user', actorUserId: id, runId: id,
  text: 'この話を直して', attachmentIds: [], context: {}, createdAt: now };
function fixture(scopeType: 'episode' | 'work' = 'episode'): {
  service: AgentApplicationService;
  enqueue: ReturnType<typeof vi.fn>;
  listImages: ReturnType<typeof vi.fn>;
  listMessages: ReturnType<typeof vi.fn>;
} {
  const enqueue = vi.fn().mockResolvedValue({ message, run: { id } });
  const listImages = vi.fn().mockResolvedValue([]);
  const listMessages = vi.fn().mockResolvedValue([{ ...message, role: 'assistant', runId: null, attachmentIds: [id] }]);
  const service = new AgentApplicationService({ enabled: true, database: { query: vi.fn() } as never,
    repository: {
      findChat: vi.fn().mockResolvedValue({ id, workId: id, scope: { type: scopeType, id }, maxSelfRegenerations: 2, settingsVersion: 1, createdAt: now, updatedAt: now }),
      enqueueUserMessage: enqueue,
      listMessages,
      listRuns: vi.fn().mockResolvedValue([]),
    } as never,
    artifacts: { listByIds: listImages } as never, proposals: {} as never, humanActions: {} as never,
  });
  vi.spyOn(service, 'getRun').mockResolvedValue({ id } as never);
  return { service, enqueue, listImages, listMessages };
}
const input = { client_request_id: id, text: 'この話を直して', attachment_ids: [] };

describe('Orihimeの話単位受付', () => {
  it('v2送信の場合にサーバーが信頼済みoriginとbusy拒否を設定する', async () => {
    const { service, enqueue } = fixture();
    await service.sendOrihime(actor, id, input);
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
      actorUserId: id, chatId: id, rejectWhileBusy: true, context: { origin: 'orihime_v2' },
    }), expect.any(Function));
  });
  it('既存v1送信の場合に新しいクレジット同意やprotocolを付け足さない', async () => {
    const { service, enqueue } = fixture();
    await service.send(actor, id, input);
    expect(enqueue.mock.calls[0]?.[0]).not.toHaveProperty('rejectWhileBusy');
    expect(enqueue.mock.calls[0]?.[0]).toHaveProperty('context', undefined);
  });
  it('v2で作品チャットを指定した場合に送信前に拒否する', async () => {
    const { service, enqueue } = fixture('work');
    await expect(service.sendOrihime(actor, id, input)).rejects.toThrow();
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('クライアントがoriginを偽装した場合に厳格入力検証で拒否する', async () => {
    const { service, enqueue } = fixture();
    await expect(service.sendOrihime(actor, id, { ...input, context: { origin: 'unmetered' } } as never)).rejects.toThrow();
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('v2履歴取得の場合にアシスタントが提示した保存画像も返却対象にする', async () => {
    const { service, listImages } = fixture();
    await service.episodeMessages(actor, id, { limit: 20, cursor: null });
    expect(listImages).toHaveBeenCalledWith({ ...actor, workId: id }, [id]);
  });
  it('選択カードをv2だけへ公開しhidden valueや内部contextを返さない', async () => {
    const { service, listMessages } = fixture();
    listMessages.mockResolvedValue([{ ...message, role: 'assistant', runId: null, context: { choice_card: JSON.stringify({
      id, run_id: id, version: 1, digest: 'a'.repeat(64), prompt: 'どちらにしますか',
      options: [{ id, label: '朝', value: 'secret-morning' }, { id, label: '夜', value: 'secret-night' }], expires_at: now.toISOString(),
    }) } }]);
    const legacy = await service.messages(actor, id, { limit: 20, cursor: null });
    expect(legacy).not.toHaveProperty('choice_cards');
    const result = await service.episodeMessagesWithChoiceCards(actor, id, { limit: 20, cursor: null });
    expect(result.choice_cards).toHaveLength(1);
    expect(result.choice_cards[0]?.options[0]).toEqual({ id, label: '朝' });
    expect(result.messages[0]).not.toHaveProperty('context');
    expect(JSON.stringify(result)).not.toContain('secret-');
  });
});
