import { describe, expect, it, vi } from 'vitest';
import { OpenAIAgentPlanner } from '../../../../src/infrastructure/openai/OpenAIAgentPlanner.js';
import { OpenAIClient } from '../../../../src/infrastructure/openai/OpenAIClient.js';
const id = '11111111-1111-4111-8111-111111111111';
const operationId = '22222222-2222-4222-8222-222222222222';
const pageId = '33333333-3333-4333-8333-333333333333';
const otherPanelId = '44444444-4444-4444-8444-444444444444';
function reply(value: unknown): Response { return new Response(JSON.stringify({ output_text: JSON.stringify(value), status: 'completed' }), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
const answer = { kind: 'respond', message: '案は二つあります。', summary: '', impact: '', reads: [], operations: [] };
const redHairProposal = { ...answer, kind: 'propose', message: '髪色だけを赤に変更する提案です。', summary: 'ハルの髪色を赤に変更', impact: '目・服・名前は変更しません。', operations: [{
  id: operationId, label: 'ハルの髪色', operation: 'update_entity', target_id: id,
  payload_json: JSON.stringify({ structured_fields: { hair: { color: 'red' }, eyes: { color: 'blue' }, clothes: 'white shirt' } }), depends_on: [],
}] };
describe('画像と関連会話を読む制作エージェント', () => {
  it.each([true, false])('creative=%sでもstrict APIへ全field必須のschemaを送りunused nullを受理する', async (creativeToolsEnabled) => {
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      const payload = JSON.parse(String(init?.body)) as { text: { format: { schema: unknown } } };
      assertStrictObjectSchemas(payload.text.format.schema);
      return reply({ ...answer, continue_operation_id: null, choices: null });
    });
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, maxRetries: 1, fetchFn }), undefined, creativeToolsEnabled);
    await expect(planner.plan({ instruction: '相談', context: {}, images: [], read: vi.fn() })).resolves.toMatchObject({ kind: 'respond', operations: [] });
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('strict APIのnull descriptionを省略に戻して選択肢の値と説明を保持する', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply({ ...answer, kind: 'choose', continue_operation_id: null, choices: [
      { label: 'A', value: 'a', description: null }, { label: 'B', value: 'b', description: '別の展開' },
    ] }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, maxRetries: 1, fetchFn }));
    await expect(planner.plan({ instruction: '候補を2つ', context: {}, images: [], read: vi.fn() })).resolves.toMatchObject({ kind: 'choose', choices: [
      { label: 'A', value: 'a' }, { label: 'B', value: 'b', description: '別の展開' },
    ] });
  });

  it('旧チャットのplannerには新しい選択カードを返させない', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply({ ...answer, kind: 'choose', choices: [
      { label: 'A', value: 'a' }, { label: 'B', value: 'b' },
    ] }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }), undefined, false);
    await expect(planner.plan({ instruction: '相談', context: {}, images: [], read: vi.fn() })).rejects.toThrow();
  });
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
    const read = vi.fn(async () => ({ data: { source: 'official', content_json: '{"title":"作品"}', next_cursor: null }, images: [] }));
    const result = await planner.plan({ instruction: 'ストーリーを相談したい', context: { work_id: id }, images: [], read });
    expect(result.operations).toEqual([]); expect(result.message).toBe(answer.message);
    expect(read).toHaveBeenCalledWith({ tool: 'get_story', target_id: id, query: 'work', cursor: null });
  });
  it('既存キャラを読まない変更提案を受理せず正式設定を読んでから再提案させる', async () => {
    const blind = { ...redHairProposal, operations: [{ ...redHairProposal.operations[0]!, payload_json: JSON.stringify({ structured_fields: { hair: { color: 'red' } } }) }] };
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(blind)).mockResolvedValueOnce(reply(redHairProposal));
    const read = vi.fn(async () => ({ data: { source: 'official', target_id: id,
      content_json: JSON.stringify({ entities: [{ id, name: 'ハル', structured_fields: {
        hair: { color: 'black' }, eyes: { color: 'blue' }, clothes: 'white shirt',
      } }] }), next_cursor: null }, images: [] }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const result = await planner.plan({ instruction: 'ハルの髪を赤に設定変更してください。目の色や服や名前は変えないでください。今回は画像生成不要です。',
      context: { selected: { entity_id: id } }, images: [], read });
    expect(read).toHaveBeenCalledWith({ tool: 'get_entity', target_id: id, query: '', cursor: null });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(String(fetchFn.mock.calls[1]?.[1]?.body)).toContain('white shirt');
    expect(result).toMatchObject({ kind: 'propose', operations: [{ command: { operation: 'update_entity', target_id: id } }] });
  });
  it('明示変更を先送りする応答も選択対象を読んで提案へ一度だけ修復する', async () => {
    const deferred = { ...answer, message: '必要であれば次に変更提案を作成できます。' };
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(deferred)).mockResolvedValueOnce(reply(redHairProposal));
    const read = vi.fn(async () => ({ data: { source: 'official', target_id: id,
      content_json: JSON.stringify({ entities: [{ id, name: 'ハル', structured_fields: {
        hair: { color: 'black' }, eyes: { color: 'blue' },
      } }] }), next_cursor: null }, images: [] }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const result = await planner.plan({ instruction: 'ハルの髪を赤に設定変更してください。', context: { selected: { entity_id: id } }, images: [], read });
    expect(read).toHaveBeenCalledOnce();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(String(fetchFn.mock.calls[1]?.[1]?.body)).toContain('SERVER VALIDATION FEEDBACK');
    expect(result.kind).toBe('propose');
  });
  it('正式対象の末尾chunkだけを読んだ提案は先頭から連続して読むまで受理しない', async () => {
    const lastChunkRead = { ...answer, kind: 'read', reads: [{ tool: 'get_entity', target_id: id, query: '', cursor: '24000' }] };
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(lastChunkRead))
      .mockResolvedValueOnce(reply(redHairProposal)).mockResolvedValueOnce(reply(redHairProposal));
    const read = vi.fn(async (request: { cursor: string | null }) => request.cursor === null
      ? { data: { source: 'official', target_id: id, content_json: '{"entities":[', next_cursor: '24000' }, images: [] }
      : { data: { source: 'official', target_id: id, content_json: ']}', next_cursor: null }, images: [] });
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const result = await planner.plan({ instruction: 'ハルの髪を赤に設定変更してください。', context: { selected: { entity_id: id } }, images: [], read });
    expect(read.mock.calls.map(([request]) => request.cursor)).toEqual(['24000', null]);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(result.kind).toBe('propose');
  });
  it('旧版では20ページを束ねる提案を維持しv2では一括承認を拒否する', async () => {
    const workId = '55555555-5555-4555-8555-555555555555';
    const pageIds = Array.from({ length: 20 }, (_, index) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(index + 1).padStart(12, '0')}`);
    const entityOperationId = '66666666-6666-4666-8666-666666666666';
    const proposal = { ...answer, kind: 'propose', summary: '髪色変更後に全ページを生成', operations: [
      { id: entityOperationId, label: '髪色変更', operation: 'update_entity', target_id: id,
        payload_json: JSON.stringify({ structured_fields: { hair: { color: 'red' } } }), depends_on: [] },
      ...pageIds.map((targetId, index) => ({
        id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(index + 1).padStart(12, '0')}`, label: `${index + 1}ページ生成`,
        operation: 'generate_page', target_id: targetId,
        payload_json: JSON.stringify({ instructions: '保存済み入力から生成', source_artifact_ids: [], render_style: 'color', source_candidate_items: [] }),
        depends_on: [entityOperationId],
      })),
    ] };
    const initialRead = { ...answer, kind: 'read', reads: [
      { tool: 'get_entity', target_id: id, query: '', cursor: null },
      { tool: 'list_pages', target_id: workId, query: '', cursor: null },
    ] };
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(initialRead)).mockImplementation(async () => reply(proposal));
    const read = vi.fn(async (request: { tool: string }) => request.tool === 'get_entity'
      ? { data: { source: 'official', content_json: JSON.stringify({ entities: [{ id }] }), next_cursor: null, revision: 'entity-1' }, images: [] }
      : { data: { source: 'official', items: pageIds.map((pageId) => ({ id: pageId })), next_cursor: null }, images: [] });
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }), undefined, false);
    const result = await planner.plan({ instruction: 'ハルを赤髪にして全ページを生成してください。', context: { work_id: workId }, images: [], read });
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.kind).toBe('propose');
    expect(result.operations[0]?.command.operation).toBe('update_entity');
    expect(result.operations).toHaveLength(21);
    const v2 = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000,
      fetchFn: async () => reply(proposal) }));
    await expect(v2.plan({ instruction: '全ページを生成', context: {}, images: [], read })).rejects.toThrow('<=1');
  });
  it('対象panel UUIDが別panelの本文にあるだけの変更提案を正式対象既読として受理しない', async () => {
    const proposal = { ...answer, kind: 'propose', summary: '対象コマを変更', operations: [{
      id: operationId, label: 'コマ変更', operation: 'update_panel', target_id: id,
      payload_json: JSON.stringify({ situation_text: '夕焼けの街' }), depends_on: [],
    }] };
    const fetchFn = vi.fn<typeof fetch>(async () => reply(proposal));
    const read = vi.fn(async () => ({ data: { source: 'official', target_id: pageId,
      content_json: JSON.stringify({ panels: [{ id: otherPanelId, dialogue: [{ text: `参照 ${id}` }] }] }),
      next_cursor: null, revision: 'revision-1' }, images: [] }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await expect(planner.plan({ instruction: '対象コマの状況を変更してください。',
      context: { selected: { panel_id: id, page_id: pageId } }, images: [], read })).rejects
      .toThrow('Agent proposed edits without reading the official targets');
    expect(read).toHaveBeenCalledWith({ tool: 'get_page', target_id: pageId, query: '', cursor: null });
  });
  it('新規キャラ作成と単一値settingsは既存設定の置換ではないため追加readを要求しない', async () => {
    const cases = [
      { operation: 'create_entity', payload_json: JSON.stringify({ entity_type: 'character', name: 'ユキ' }) },
      { operation: 'update_settings', payload_json: JSON.stringify({ max_self_regenerations: 1 }) },
    ] as const;
    for (const item of cases) {
      const proposal = { ...answer, kind: 'propose', summary: '確認してください', operations: [{
        id: operationId, label: '変更', operation: item.operation, target_id: id, payload_json: item.payload_json, depends_on: [],
      }] };
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(reply(proposal));
      const read = vi.fn();
      const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
      await expect(planner.plan({ instruction: '変更してください', context: {}, images: [], read })).resolves.toMatchObject({ kind: 'propose' });
      expect(fetchFn).toHaveBeenCalledOnce();
      expect(read).not.toHaveBeenCalled();
    }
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
  it('承認済みツール結果を見た後に完全一致する次の操作IDだけを続行する', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply({
      ...answer,
      kind: 'continue',
      continue_operation_id: operationId,
    }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const result = await planner.plan({
      instruction: 'キャラを自動入力してからページを作る',
      context: { execution_history: [{ id, result: { characters: 2 } }] },
      images: [],
      read: vi.fn(),
      approvedOperations: [{ id: operationId, label: 'ページ骨組みを生成' }],
    });
    expect(result).toMatchObject({ kind: 'continue', continueOperationId: operationId, operations: [] });
  });
  it('承認されていない操作IDの続行を拒否する', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply({ ...answer, kind: 'continue', continue_operation_id: operationId }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await expect(planner.plan({ instruction: '続けて', context: {}, images: [], read: vi.fn(), approvedOperations: [] }))
      .rejects.toThrow('承認済み操作');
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

function assertStrictObjectSchemas(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(assertStrictObjectSchemas); return; }
  if (typeof value !== 'object' || value === null) return;
  const schema = value as Record<string, unknown>;
  if (schema.type === 'object' && typeof schema.properties === 'object' && schema.properties !== null) {
    expect(schema.additionalProperties).toBe(false);
    expect([...(schema.required as string[] ?? [])].sort()).toEqual(Object.keys(schema.properties).sort());
  }
  Object.values(schema).forEach(assertStrictObjectSchemas);
}
