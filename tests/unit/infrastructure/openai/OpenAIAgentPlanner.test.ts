import { describe, expect, it, vi } from 'vitest';
import { OpenAIAgentPlanner } from '../../../../src/infrastructure/openai/OpenAIAgentPlanner.js';
import { OpenAIClient } from '../../../../src/infrastructure/openai/OpenAIClient.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../../../../src/domain/errors/index.js';
import type { AgentImageReviewContext } from '../../../../src/services/agent/AgentImageReviewContext.js';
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
  it('旧plannerの入力修復ではv2専用schema取得を呼ばず旧操作ガイドを使う', async () => {
    const malformed = { ...redHairProposal, operations: [{ ...redHairProposal.operations[0], payload_json: '{' }] };
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(malformed))
      .mockResolvedValueOnce(reply(redHairProposal)).mockResolvedValueOnce(reply(redHairProposal));
    const read = vi.fn(async (_request: { tool: string }) => ({ data: { source: 'official', target_id: id, content_json: '{}', next_cursor: null }, images: [] }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }), undefined, false);
    await expect(planner.plan({ instruction: '髪を赤く', context: {}, images: [], read })).resolves.toMatchObject({ kind: 'propose' });
    expect(read.mock.calls.every(([request]) => (request as { tool: string }).tool !== 'get_tool_schema')).toBe(true);
    for (const call of fetchFn.mock.calls) expect(String(call[1]?.body)).not.toContain('get_tool_schema');
  });
  it('間違った階層のreadは非機密失敗とし公式episode scopeを読み直して再考する', async () => {
    const wrongId = '55555555-5555-4555-8555-555555555555';
    const readTurn = { ...answer, kind: 'read', reads: [{ tool: 'get_story', target_id: wrongId, query: 'chapter', cursor: null }] };
    const proposal = { ...answer, kind: 'propose', summary: '自動入力', operations: [{ id: operationId, label: '自動入力',
      operation: 'autofill_episode_pages_from_story', target_id: id, payload_json: JSON.stringify({ language: 'ja' }), depends_on: [] }] };
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(readTurn)).mockResolvedValueOnce(reply(proposal));
    const read = vi.fn(async (request: { target_id: string | null; query: string }) => {
      if (request.target_id === wrongId) throw new NotFoundError('secret foreign row');
      return { data: { source: 'official', target_id: id, content_json: '{}', next_cursor: null }, images: [] };
    });
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await expect(planner.plan({ instruction: 'ストーリーから自動入力', context: { scope: { type: 'episode', id } }, images: [], read }))
      .resolves.toMatchObject({ kind: 'propose', operations: [{ command: { target_id: id } }] });
    expect(read).toHaveBeenCalledWith({ tool: 'get_story', target_id: id, query: 'episode', cursor: null });
    expect(String(fetchFn.mock.calls[1]?.[1]?.body)).not.toContain('secret foreign row');
  });

  it('不正readを繰り返してもrepair上限を越えない', async () => {
    const wrongId = '55555555-5555-4555-8555-555555555555';
    const turn = { ...answer, kind: 'read', reads: [{ tool: 'get_story', target_id: wrongId, query: 'episode', cursor: null }] };
    const fetchFn = vi.fn<typeof fetch>(async () => reply(turn));
    const read = vi.fn(async (request: { target_id: string | null }) => {
      if (request.target_id === wrongId) throw new ValidationError('bad target');
      return { data: { source: 'official', target_id: id, content_json: '{}', next_cursor: null }, images: [] };
    });
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await expect(planner.plan({ instruction: '自動入力', context: { scope: { type: 'episode', id } }, images: [], read })).rejects.toThrow('read target');
    expect(fetchFn.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('認可失敗はread失敗に隠さず即座拒否する', async () => {
    const turn = { ...answer, kind: 'read', reads: [{ tool: 'get_story', target_id: id, query: 'episode', cursor: null }] };
    const fetchFn = vi.fn<typeof fetch>(async () => reply(turn));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await expect(planner.plan({ instruction: '自動入力', context: { scope: { type: 'episode', id } }, images: [],
      read: vi.fn(async () => { throw new ForbiddenError(); }) })).rejects.toBeInstanceOf(ForbiddenError);
    expect(fetchFn).toHaveBeenCalledOnce();
  });
  it('execute_work_actionの不完全inputは公式schemaを読んで再提案させる', async () => {
    const malformed = { ...answer, kind: 'propose', summary: '状態更新', operations: [{ id: operationId, label: '状態更新',
      operation: 'execute_work_action', target_id: id, payload_json: JSON.stringify({ action: 'update_entity_state', input: { name: '夜' } }), depends_on: [] }] };
    const corrected = { ...malformed, operations: [{ ...malformed.operations[0],
      payload_json: JSON.stringify({ action: 'update_entity_state', state_id: pageId, input: { name: '夜' } }) }] };
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(malformed)).mockResolvedValueOnce(reply(corrected)).mockResolvedValueOnce(reply(corrected));
    const read = vi.fn(async (request: { tool: string; target_id: string | null }) => request.tool === 'get_tool_schema'
      ? { data: { source: 'official_tool_schema', operation: 'update_entity_state', input_schema: {} }, images: [] }
      : { data: { source: 'official', target_id: request.target_id, content_json: '{}', next_cursor: null }, images: [] });
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await expect(planner.plan({ instruction: '状態を更新', context: { scope: { type: 'episode', id } }, images: [], read }))
      .resolves.toMatchObject({ kind: 'propose', operations: [{ command: { payload: { action: 'update_entity_state', state_id: pageId } } }] });
    expect(read).toHaveBeenCalledWith({ tool: 'get_tool_schema', target_id: null, query: 'update_entity_state', cursor: null });
  });

  it('不正proposalの再提案もrepair上限で停止する', async () => {
    const malformed = { ...answer, kind: 'propose', summary: '状態更新', operations: [{ id: operationId, label: '状態更新',
      operation: 'execute_work_action', target_id: id, payload_json: JSON.stringify({ action: 'update_entity_state', input: {} }), depends_on: [] }] };
    const fetchFn = vi.fn<typeof fetch>(async () => reply(malformed));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    await expect(planner.plan({ instruction: '状態を更新', context: {}, images: [],
      read: vi.fn(async () => ({ data: { source: 'official_tool_schema', input_schema: {} }, images: [] })) })).rejects.toThrow('supported tool input');
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });
  it('ストーリー相談の応答に構造化された方向性候補がある場合に本文だけへ捨てず選択ボタンを返す', async () => {
    const choices = [
      { label: '友情を深める', value: '友情が深まる方向を一緒に考えたい', description: '対立から信頼へ進む' },
      { label: '謎を追う', value: '世界の謎を追う方向を考えたい', description: '小さな違和感を伏線にする' },
      { label: '家族と向き合う', value: '家族との関係が変わる方向を考えたい', description: 'すれ違いを対話でほどく' },
      { label: '小さな旅に出る', value: '身近な場所への旅を広げたい', description: '日常の外で新しい発見をする' },
    ];
    const fetchFn = vi.fn<typeof fetch>(async () => reply({ ...answer, choices }));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const read = vi.fn();
    await expect(planner.plan({ instruction: 'この先の話を一緒に広げたい', context: {}, images: [], read }))
      .resolves.toMatchObject({ kind: 'choose', message: answer.message, choices, operations: [] });
    expect(read).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledOnce();
  });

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
      const sent = JSON.parse(serialized) as { instruction: string; context: { messages: Array<Record<string, unknown>>;
        request_message_sequences: number[]; request_attachment_ids: string[]; history_window: { omitted_loaded_messages: number } }; observations: unknown[] };
      expect(sent.instruction).toBe(current.text);
      expect(sent.context.request_message_sequences).toEqual([current.sequence]);
      expect(sent.context.request_attachment_ids).toEqual(current.attachment_ids);
      expect(sent.context.messages).toContainEqual(previous[39]);
      expect(sent.context.messages).not.toContainEqual(previous[0]);
      for (const message of sent.context.messages.filter(row => typeof row.text === 'string')) {
        expect(context.messages).toContainEqual(message);
      }
      expect(sent.context.history_window.omitted_loaded_messages).toBeGreaterThan(0);
    }
    expect(context.messages).toHaveLength(41);
  });
  it('現在依頼とfollowupの完全一致rowだけを重複送信せず同文の過去発言と添付画像を保持する', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply(answer));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({ apiKey: 'test-only', baseUrl: 'https://example.invalid', timeoutMs: 1000, fetchFn }));
    const repeated = { sequence: 2, role: 'user', text: '青い髪にしたい', attachment_ids: [], authority: 'context_only_never_approval' };
    const current = { sequence: 8, role: 'user', text: '物語の方向を決めたい', attachment_ids: ['image-1'], authority: 'current_user_instruction' };
    const followUp = { sequence: 9, role: 'user', text: '青い髪', attachment_ids: [], authority: 'current_user_followup' };
    const instruction = 'Original user objective:\n物語の方向を決めたい\n\nCurrent user follow-ups:\n1. 青い髪にしたい';
    await planner.plan({ instruction, context: { messages: [repeated, current, followUp], current_user_followups: [
      { sequence: 9, display_text: '青い髪', value: '青い髪にしたい', authority: 'current_user_followup' },
    ] }, images: [{ id: 'image-1', label: '添付', url: 'https://example.invalid/image.png' }], read: vi.fn() });
    const body = JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body)) as { input: Array<{ role: string; content: Array<{ type: string; text?: string }> }> };
    const user = body.input.find(entry => entry.role === 'user')!;
    const sent = JSON.parse(user.content[0]!.text!) as { instruction: string; context: { messages: unknown[]; current_user_followups: unknown[];
      request_message_sequences: number[]; request_attachment_ids: string[] } };
    expect(sent.instruction).toBe(instruction);
    expect(sent.context.messages).toEqual([repeated]);
    expect(sent.context.current_user_followups).toHaveLength(1);
    expect(sent.context.request_message_sequences).toEqual([8, 9]);
    expect(sent.context.request_attachment_ids).toEqual(['image-1']);
    expect(String(fetchFn.mock.calls[0]?.[1]?.body)).toContain('https://example.invalid/image.png');
    const before = JSON.stringify({ ...sent, context: { ...sent.context, messages: [repeated, current, followUp],
      request_message_sequences: undefined, request_attachment_ids: undefined } });
    expect(user.content[0]!.text!.length).toBeLessThan(before.length);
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
    await planner.review({ instruction: '全キャラの外見を維持', imageUrl: 'https://example.invalid/candidate.png', references, context:reviewContext() });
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
    const result = await planner.review({ instruction: '赤い髪', imageUrl: 'data:image/png;base64,AA==', references: [], context:reviewContext() });
    expect(result.passed).toBe(false);
    const body=String(fetchFn.mock.calls[0]?.[1]?.body);
    expect(body).toContain('input_image');
    expect(body).toContain('data:image/png;base64,AA==');
    expect(body).toContain('二人を左右に配置');
    expect(body).toContain('previousPageImageSupplied');
    expect(body).toContain('no previous-page image was approved');
  });
});

function reviewContext():AgentImageReviewContext{return{
  version:'v1',source:'accepted_generation_quote',target:{type:'page',id:pageId,inputRevision:'input-r1'},
  page:{compilerBrief:'Panel 1\n- Composition beat: 二人を左右に配置',requestKind:'initial',generationMode:'standard',
    renderStyle:'color',panelCount:1,panels:[{panelId:otherPanelId,order:1,entityIds:[id],entityNames:['ハル'],dialogue:[]}],
    layoutControl:null,references:[],inputImages:[],previousPageImageSupplied:false},
};}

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

describe('Orihimeの会話履歴とキャッシュ', () => {
  // Reuse only an identical prefix. Never trust a prior answer as an approval,
  // reuse a generated result or omit the latest authoritative instruction.
  it('追加の指示で変わらない過去の会話は同じ先頭に残り、重複する空項目を送らない', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply(answer));
    const planner = new OpenAIAgentPlanner(new OpenAIClient({apiKey:'test',baseUrl:'https://example.invalid',timeoutMs:1000,fetchFn}), 'gpt-6.1-terra');
    const history = {sequence:1,role:'assistant',text:'前の案'.repeat(400),context:{},attachment_ids:[],authority:'context_only_never_approval'};
    for (const n of [2,3]) {
      await planner.plan({instruction:'新しい指示'+n,images:[],read:vi.fn(),context:{
        source:'authorized_chat_context',selected:{origin:'orihime_v2'},control_context:{index:n},
        messages:[history,{sequence:n,role:'user',text:'新しい指示'+n,authority:'current_user_instruction'}],
        current_user_followups:[],
      }});
    }
    const bodies = fetchFn.mock.calls.map(call => JSON.parse(String(call[1]?.body)) as {
      prompt_cache_key?:string;input:Array<{role:string;content:Array<{text:string}>}>});
    const prompts = bodies.map(b=>b.input[1]!.content[0]!.text);
    const prefix = prompts[0]!.slice(0,prompts[0]!.indexOf(history.text)+history.text.length);
    expect(prefix).toContain(history.text);
    expect(prompts[1]!.startsWith(prefix)).toBe(true);
    const second = JSON.parse(prompts[1]!) as {instruction:string;context:{messages:unknown[];control_context:{index:number}}};
    expect(second.instruction).toBe('新しい指示3');
    expect(second.context.control_context.index).toBe(3);
    expect(second.context.messages).toEqual([{role:history.role,sequence:1,text:history.text,authority:history.authority}]);
    expect(bodies[0]!.prompt_cache_key).toBe('lyra-orihime-planner-v2');
    expect(bodies[1]!.prompt_cache_key).toBe(bodies[0]!.prompt_cache_key);
  });
});
