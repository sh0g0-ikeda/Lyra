import { describe, expect, it, vi } from 'vitest';

import { AgentApi } from '@/lib/agentApi';

const id = '11111111-1111-4111-8111-111111111111';

describe('AgentApi', () => {
  it('capabilitiesが未導入の404では既存機能を止めずnullを返す', async () => {
    const request = vi.fn().mockRejectedValue({ status: 404 });
    await expect(new AgentApi(request, null).getCapabilities()).resolves.toBeNull();
  });

  it('drain中の既存会話用capabilityを後方互換の追加fieldとして受け取る', async () => {
    const request = vi.fn().mockResolvedValue({ enabled: false, drain_enabled: true, contract_version: 1, max_self_regenerations: 5, max_upload_bytes: 5 * 1024 * 1024 });
    await expect(new AgentApi(request, null).getCapabilities()).resolves.toMatchObject({ enabled: false, drain_enabled: true });
  });

  it('組織を指定してchatを解決し、入力を契約として検証する', async () => {
    const request = vi.fn().mockResolvedValue({ chat: { id, work_id: id, scope: { type: 'work', id }, created_at: '2026-12-09T00:00:00.000Z', updated_at: '2026-12-09T00:00:00.000Z', max_self_regenerations: 2 } });
    const api = new AgentApi(request, 'org id');
    await api.resolveChat({ type: 'work', id });
    expect(request).toHaveBeenCalledWith('/api/agent/v2/chats/resolve?organization_id=org%20id', expect.anything(), { method: 'PUT', body: { scope: { type: 'work', id } } });
  });

  it('空のメッセージはサーバーへ送らない', async () => {
    const request = vi.fn();
    expect(() => new AgentApi(request, null).sendMessage(id, { client_request_id: id, text: ' ', attachment_ids: [] })).toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('このキャラ・このコマの文脈を送信本文へ明示的に結び付ける', async () => {
    const otherId = '22222222-2222-4222-8222-222222222222';
    const request = vi.fn().mockResolvedValue({ message: { id, chat_id: id, sequence: 1, role: 'user', text: 'このコマを直して', run_id: null, attachment_ids: [], created_at: '2026-12-09T00:00:00.000Z' }, run: {} });
    await new AgentApi(request, null).sendMessage(id, { client_request_id: id, text: 'このコマを直して', attachment_ids: [], context: { entity_id: otherId, page_id: otherId, panel_id: otherId } });
    expect(request.mock.calls[0]?.[2]).toMatchObject({ body: { context: { entity_id: otherId, page_id: otherId, panel_id: otherId } } });
  });

  it('履歴cursorを組織スコープ付きで次ページへ送る', async () => {
    const request = vi.fn().mockResolvedValue({ chat: { id, work_id: id, scope: { type: 'work', id }, created_at: '2026-12-09T00:00:00.000Z', updated_at: '2026-12-09T00:00:00.000Z', max_self_regenerations: 2 }, messages: [], runs: [], artifacts: [], next_cursor: null });
    await new AgentApi(request, 'org').getMessages(id, 'older-token');
    expect(request.mock.calls[0]?.[0]).toBe(`/api/agent/v2/chats/${id}/messages?limit=100&choice_details=1&cursor=older-token&organization_id=org`);
  });

  it('選択カード詳細を後方互換の追加fieldとして受け取る', async () => {
    const request = vi.fn().mockResolvedValue({
      chat: { id, work_id: id, scope: { type: 'work', id }, created_at: '2026-12-09T00:00:00.000Z', updated_at: '2026-12-09T00:00:00.000Z', max_self_regenerations: 2 },
      messages: [], runs: [], artifacts: [], next_cursor: null,
      choice_cards: [{ id, run_id: id, version: 2, digest: 'a'.repeat(64), prompt: '選んでください', options: [{ id, label: '夜' }, { id: '22222222-2222-4222-8222-222222222222', label: '朝' }], expires_at: '2026-12-09T00:00:00.000Z', message_id: id, answered: true, selected_option_id: id }],
    });
    await expect(new AgentApi(request, null).getMessages(id)).resolves.toMatchObject({
      choice_cards: [{ message_id: id, answered: true, selected_option_id: id }],
    });
  });

  it('選択肢の決定はv2 decisionへrevisionとdigestと冪等keyを送る', async () => {
    const cardId = '22222222-2222-4222-8222-222222222222';
    const optionId = '33333333-3333-4333-8333-333333333333';
    const request = vi.fn().mockResolvedValue({ run: {} });
    await new AgentApi(request, 'org').choice(cardId, { option_id: optionId, expected_version: 3, choice_digest: 'b'.repeat(64), idempotency_key: id });
    expect(request).toHaveBeenCalledWith(`/api/agent/v2/choices/${cardId}/decision?organization_id=org`, expect.anything(), { method: 'POST', body: { option_id: optionId, expected_version: 3, choice_digest: 'b'.repeat(64), idempotency_key: id } });
  });

  it('選択肢への自由文返信は同じrunを再開するv2 endpointへ送る', async () => {
    const cardId = '22222222-2222-4222-8222-222222222222';
    const request = vi.fn().mockResolvedValue({ run: {} });
    await new AgentApi(request, null).replyToChoice(cardId, { text: '月明かりの雰囲気で', expected_version: 3, choice_digest: 'b'.repeat(64), idempotency_key: id });
    expect(request).toHaveBeenCalledWith(`/api/agent/v2/choices/${cardId}/reply`, expect.anything(), { method: 'POST', body: { text: '月明かりの雰囲気で', expected_version: 3, choice_digest: 'b'.repeat(64), idempotency_key: id } });
  });

  it('会話resetは確認済み本文と同じ冪等keyを送る', async () => {
    const request = vi.fn().mockResolvedValue({ chat: { id, work_id: id, scope: { type: 'work', id }, created_at: '2026-12-09T00:00:00.000Z', updated_at: '2026-12-09T00:00:00.000Z', max_self_regenerations: 2 } });
    await new AgentApi(request, 'org').resetChat(id, '22222222-2222-4222-8222-222222222222');
    expect(request).toHaveBeenCalledWith(`/api/agent/v2/chats/${id}/reset?organization_id=org`, expect.anything(), { method: 'POST', body: { confirm: true, idempotency_key: '22222222-2222-4222-8222-222222222222' } });
  });

  it('画像添付はdata URLと用途を検証して送る', async () => {
    const request = vi.fn().mockResolvedValue({ artifact: { id, chat_id: id, run_id: null, kind: 'reference', status: 'available', purpose: 'style', mime_type: 'image/png', size_bytes: 1, image_url: null, thumbnail_url: null, revision: 1, target_type: null, target_id: null, target_revision: null, source_artifact_ids: [], regeneration_count: 0, review: null, created_at: '2026-12-09T00:00:00.000Z', retained_until: null } });
    await new AgentApi(request, null).uploadImage(id, { client_request_id: id, data_url: 'data:image/png;base64,AA==', purpose: 'style' });
    expect(request.mock.calls[0]?.[0]).toBe(`/api/agent/chats/${id}/attachments`);
  });
});
