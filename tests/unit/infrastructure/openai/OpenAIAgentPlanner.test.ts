import { describe, expect, it, vi } from 'vitest';
import { OpenAIAgentPlanner } from '../../../../src/infrastructure/openai/OpenAIAgentPlanner.js';
import { OpenAIClient } from '../../../../src/infrastructure/openai/OpenAIClient.js';
const id = '11111111-1111-4111-8111-111111111111';
function reply(value: unknown): Response { return new Response(JSON.stringify({ output_text: JSON.stringify(value), status: 'completed' }), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
const answer = { kind: 'respond', message: '案は二つあります。', summary: '', impact: '', reads: [], operations: [] };
describe('画像と関連会話を読む制作エージェント', () => {
  it('長いチャットの場合に直近の完全な発言と現在の依頼を残して検索結果の余地を確保する', async () => {
    const reads = Array.from({ length: 3 }, (_, index) => ({ tool: 'search_chats', target_id: null, query: `相談${index}`, cursor: null }));
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({ ...answer, kind: 'read', reads })).mockResolvedValueOnce(reply(answer));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const previous = Array.from({ length: 40 }, (_, index) => ({ sequence: index + 1, role: 'user', text: `過去${index}:` + 'あ'.repeat(2500), authority: 'context_only_never_approval' }));
    const current = { sequence: 41, role: 'user', text: 'この続きの相談', attachment_ids: ['current-image'], authority: 'current_user_instruction' };
    const context = { source: 'authorized_chat_context', messages: [...previous, current], selected: { page_id: id } };
    const read = vi.fn(async () => ({ data: { text: '検索'.repeat(11500) }, images: [] }));
    await expect(planner.plan({ instruction: current.text, context, images: [], read })).resolves.toMatchObject({ kind: 'respond' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    for (const call of fetchFn.mock.calls) {
      const payload = JSON.parse(String(call[1]?.body)) as { input: Array<{ role: string; content: Array<{ type: string; text?: string }> }> };
      const serialized = payload.input.find((entry) => entry.role === 'user')!.content[0]!.text!;
      expect(serialized.length).toBeLessThanOrEqual(96_000);
      const sent = JSON.parse(serialized) as { context: { messages: typeof context.messages; history_window: { omitted_loaded_messages: number } }; observations: unknown[] };
      expect(sent.context.messages.at(-1)).toEqual(current);
      expect(sent.context.messages).toContainEqual(previous[39]);
      expect(sent.context.messages).not.toContainEqual(previous[0]);
      for (const message of sent.context.messages) expect(context.messages).toContainEqual(message);
      expect(sent.context.history_window.omitted_loaded_messages).toBeGreaterThan(0);
    }
    expect(context.messages).toHaveLength(41);
  });
  it('履歴以外の正式データが上限を超える場合に黙って欠落させず拒否する', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply(answer));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await expect(planner.plan({ instruction: '相談', context: { official: 'あ'.repeat(96_000), messages: [] }, images: [], read: vi.fn() })).rejects.toThrow('context is too large');
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('参考画像が5枚以上の場合にも全てを画像検査へ渡す', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply({ passed: true, issues: [], correction: '' }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const references = Array.from({ length: 12 }, (_, index) => ({ id: `ref-${index}`, label: `参考${index}`, url: `https://example.invalid/ref-${index}.png` }));
    await planner.review({ instruction: '全キャラの外見を維持', imageUrl: 'https://example.invalid/candidate.png', references });
    for (const reference of references) expect(String(fetchFn.mock.calls[0]?.[1]?.body)).toContain(reference.url);
  });
  it('画像がcontext上限を超えた場合に直近の画像を渡し省略IDを明示する', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply(answer));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const images = Array.from({ length: 17 }, (_, index) => ({ id: `image-${index}`, label: `画像${index}`, url: `https://example.invalid/img-${index}.png` }));
    await planner.plan({ instruction: '直近の画像を見て', context: {}, images, read: vi.fn() });
    const body = String(fetchFn.mock.calls[0]?.[1]?.body);
    expect(body).toContain(images[16]!.url);
    expect(body).not.toContain(images[0]!.url);
    expect(body).toContain('omitted_image_ids');
    expect(body).toContain(images[0]!.id);
  });
  it('相談のみの場合に編集操作を返さず日本語の提案を返す', async () => {
    const fetchFn = vi.fn(async () => reply(answer));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const result = await planner.plan({ instruction: 'ストーリーを相談したい', context: { work_id: id }, images: [], read: vi.fn() });
    expect(result.operations).toEqual([]); expect(result.message).toBe(answer.message);
  });
  it('関連チャットを必要とした場合に読取ツールを呼び正式データと区別して再入力する', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(reply({ ...answer, kind: 'read', reads: [{ tool: 'search_chats', target_id: null, query: '主人公', cursor: null }] })).mockResolvedValueOnce(reply(answer));
    const read = vi.fn(async () => ({ data: { source: 'unapproved_conversation', text: '候補の話' }, images: [] }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await planner.plan({ instruction: '前の相談も見て', context: {}, images: [], read });
    expect(read).toHaveBeenCalledWith({ tool: 'search_chats', target_id: null, query: '主人公', cursor: null });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(String(fetchFn.mock.calls[1]?.[1]?.body)).toContain('unapproved_conversation');
  });
  it('プロバイダが承認やSQLを提案した場合に保存前に拒否する', async () => {
    const fetchFn = vi.fn(async () => reply({ ...answer, kind: 'propose', summary: '変更', operations: [{ id, label: '不正', operation: 'approve', target_id: id, payload_json: '{}', depends_on: [] }] }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await expect(planner.plan({ instruction: '変更', context: {}, images: [], read: vi.fn() })).rejects.toThrow();
  });
  it('画像評価の場合に実画像と指示をvision入力し結果を検証する', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply({ passed: false, issues: ['髪が黒い'], correction: '髪を赤にする' }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const result = await planner.review({ instruction: '赤い髪', imageUrl: 'data:image/png;base64,AA==', references: [] });
    expect(result.passed).toBe(false);
    expect(String(fetchFn.mock.calls[0]?.[1]?.body)).toContain('input_image');
    expect(String(fetchFn.mock.calls[0]?.[1]?.body)).toContain('data:image/png;base64,AA==');
  });
});
