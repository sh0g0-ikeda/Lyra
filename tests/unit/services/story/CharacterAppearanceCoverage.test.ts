import { describe, expect, it } from 'vitest';
import type { Episode } from '../../../../src/domain/types/story.js';
import {
  extractCharacterAutofillWithCoverage,
  type CharacterAppearanceCoverageResponse,
} from '../../../../src/services/story/CharacterAppearanceCoverage.js';
import type {
  StoryAiClientPort,
  StoryAiModelRequest,
} from '../../../../src/services/story/StoryAiClientPort.js';

describe('CharacterAppearanceCoverage', () => {
  // Spec §6: a channel can identify itself in the speaker slot alone. Keep
  // actual speakers mandatory, including a channel depicted as a character.
  it.each(['放送', '車内アナウンス', '校内放送', '自動音声', '無線', 'PA system'])(
    '音源ラベルだけの%sは、照合結果に除外指定がなくても人物の補完を要求しない', async name => {
      const line = '渚「間に合った」';
      const client = new FakeStoryAiClient([
        { name: '渚', name_quote: line, entity_type: 'character', appearance: [], changes: [] },
      ], emptyCoverage());
      const result = await extractCharacterAutofillWithCoverage(client, episode([line, name + '「次は『海の駅』です」'].join('\n')));
      expect(result.candidates.map(row => row.name)).toEqual(['渚']);
      expect(client.coverageRequests).toHaveLength(1);
    },
  );

  it('音源と同名でも、台詞しかない人物を根拠のない除外指定や名前だけで削除しない', async () => {
    const turn = 'ラジオ「行こう」';
    for (const nonvisual_cast of [[], [{ name: 'ラジオ', quote: 'ラジオ「別の台詞」', reason: 'voice_only' as const }]]) {
      const client = new FakeStoryAiClient([
        { name: 'ラジオ', name_quote: turn, entity_type: 'character', appearance: [], changes: [] },
      ], { ...emptyCoverage(), nonvisual_cast });
      const result = await extractCharacterAutofillWithCoverage(client, episode(turn));
      expect(result.candidates.map(row => row.name)).toEqual(['ラジオ']);
    }
  });

  it('台詞内で音源に言及しても、音源だけを除き、放送担当者と後で姿を現す同名のキャラは残す', async () => {
    const names = ['放送', '放送委員', 'ラジオ'];
    const turns = names.map(name => name + '「こんにちは」');
    turns[0] = '放送「本日の放送を終了します」';
    turns[1] = '放送委員「放送が終わったよ」';
    const client = new FakeStoryAiClient(names.map((name, i) => ({
      name, name_quote: turns[i]!, entity_type: 'character' as const, appearance: [], changes: [],
    })), { ...emptyCoverage(), nonvisual_cast: names.map((name, i) => ({
      name, quote: turns[i]!, reason: 'voice_only' as const,
    })) });
    const result = await extractCharacterAutofillWithCoverage(client, episode([...turns, 'ラジオが舞台に現れてお辞儀する。'].join('\n')));
    expect(result.candidates.map(row => row.name)).toEqual(['放送委員', 'ラジオ']);
  });

  // Spec §§3/6: speaker coverage protects drawable identities. Audit the entire
  // episode before repair so a voice or a mention cannot force a new cast row.
  it('初回と追加の両方から声だけの話者と会話で言及されただけの人物を外す', async () => {
    const broadcast = 'ラジオの声「明日は雨です」';
    const reply = 'ユナ「おじいちゃんも聞いてたよ」';
    const remote = '通話相手の凛は音声のみ。';
    const client = new FakeStoryAiClient([
      { name: 'ラジオの声', name_quote: broadcast, entity_type: 'character', appearance: [], changes: [] },
      { name: 'ユナ', name_quote: reply, entity_type: 'character', appearance: [], changes: [] },
      { name: '凛', name_quote: remote, entity_type: 'character', appearance: [], changes: [] },
    ], { ...emptyCoverage(), additions: [
      { name: 'おじいちゃん', name_quote: reply, entity_type: 'character', appearance: [], changes: [] },
    ], nonvisual_cast: [
      { name: '凛', quote: remote, reason: 'voice_only' },
      { name: 'おじいちゃん', quote: reply, reason: 'mention_only' },
    ] });
    const result = await extractCharacterAutofillWithCoverage(client, episode([broadcast, reply, remote, '凛「そうだね」'].join('\n')));
    expect(result.candidates.map(row => row.name)).toEqual(['ユナ']);
    expect(client.coverageRequests).toHaveLength(1);
  });

  it('照合で見逃された他人の台詞内だけの名前は保存せず、無言の登場人物は残す', async () => {
    const line = '花「祖父の哲也から手紙がきたよ」';
    const action = '祖母の葵は黙って頷く。';
    const client = new FakeStoryAiClient([
      { name: '花', name_quote: line, entity_type: 'character', appearance: [], changes: [] },
      { name: '哲也', name_quote: line, entity_type: 'character', appearance: [], changes: [] },
      { name: '葵', name_quote: action, entity_type: 'character', appearance: [], changes: [] },
    ], emptyCoverage());
    const result = await extractCharacterAutofillWithCoverage(client, episode([line, action].join('\n')));
    expect(result.candidates.map(row => row.name)).toEqual(['花', '葵']);
  });

  it('声だけの必須ラベルは補完しないが、後の場面で姿を見せる同一人物は残す', async () => {
    const quote = '管制官は無線の声だけ。';
    const early = '湊は電話越しに声だけが聞こえる。';
    const late = '数分後、湊が扉を開け、室内に入る。';
    const client = new FakeStoryAiClient([
      { name: '湊', name_quote: late, entity_type: 'character', appearance: [], changes: [] },
    ], { ...emptyCoverage(), nonvisual_cast: [
      { name: '管制官', quote, reason: 'voice_only' },
      { name: '湊', quote: early, reason: 'voice_only' },
    ] });
    const result = await extractCharacterAutofillWithCoverage(client, episode([quote, '管制官「どうぞ」', early, '湊「今行く」', late].join('\n')));
    expect(result.candidates.map(row => row.name)).toEqual(['湊']);
    expect(client.coverageRequests).toHaveLength(1);
  });

  it('別の人物の発話で繰り返し言及されても画面に登場させない', async () => {
    const line = '葵「手紙の送り主は清だよ」';
    const client = new FakeStoryAiClient([
      { name: '葵', name_quote: line, entity_type: 'character', appearance: [], changes: [] },
      { name: '清', name_quote: line, entity_type: 'character', appearance: [], changes: [] },
    ], { ...emptyCoverage(), nonvisual_cast: [{ name: '清', quote: line, reason: 'mention_only' }] });
    const result = await extractCharacterAutofillWithCoverage(client, episode([line, '葵「清が覚えててくれた」', '・清（70） 男性。手紙を書いた人。'].join('\n')));
    expect(result.candidates.map(row => row.name)).toEqual(['葵']);
  });

  it('捏造引用や普通の発話を非登場の根拠にして必須人物を省略できない', async () => {
    const client = new FakeStoryAiClient([], { ...emptyCoverage(), nonvisual_cast: [
      { name: '雪', quote: '雪は録音のみ。', reason: 'voice_only' },
      { name: '雪', quote: '雪「はい」', reason: 'mention_only' },
      { name: '雪', quote: '雪「はい」', reason: 'voice_only' },
    ] });
    await expect(extractCharacterAutofillWithCoverage(client, episode('雪「はい」')))
      .rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' });
    expect(client.coverageRequests).toHaveLength(2);
  });

  // Spec §§3/6: recover only ages attached to the matched cast entry. The
  // existing two extraction passes, stored field and job contract stay intact.
  it('人物紹介で名前の直後にある括弧の年齢は抽出から漏れても本人に歳付きで残す', async () => {
    const manuscript = '・ユキ（七十五） 女。店主。\n- タク (１６) 男性\n・ユキノ（４２歳） 医師。';
    const client = new FakeStoryAiClient([
      { name: 'ユキ', name_quote: '・ユキ（七十五） 女。', entity_type: 'character', appearance: [], changes: [] },
      { name: 'タク', name_quote: '- タク (１６) 男性', entity_type: 'character',
        appearance: [{ field: 'age_range', value: '１６', quote: 'タク (１６) 男性' }], changes: [] },
      { name: 'ユキノ', name_quote: 'ユキノ（４２歳）', entity_type: 'character', appearance: [], changes: [] },
    ], emptyCoverage());
    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));
    expect(result.candidates.map(row => [row.name, row.structuredFields.age_range])).toEqual([
      ['ユキ', '七十五歳'], ['タク', '16歳'], ['ユキノ', '42歳'],
    ]);
    expect(client.coverageRequests).toHaveLength(1);
  });

  it.each([
    '・ユキ（10） 頭身', '・ユキ（10頭身） 女', '・ユキ（160cm） 女', '・ユキ（十代） 女',
    '・ユキ（10〜12） 女', 'ユキ（10）「待って」', '台詞「ユキ（10） 女」',
    '・ユキ（17） 女\n・ユキ（48） 女', '・ユキノ（75） 女\n・ユキ 女',
    'ユキ（10）番の席に座る。', '・ユキ 女\n・ユキ（75）ではない。',
  ])('人物紹介以外の数字や競合する年齢を保存しない場合 %s', async manuscript => {
    const client = new FakeStoryAiClient([
      { name: 'ユキ', name_quote: 'ユキ', entity_type: 'character', appearance: [], changes: [] },
    ], emptyCoverage());
    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.structuredFields.age_range).toBeUndefined();
  });

  it('初回抽出の正式名を同じ台詞行の自己紹介で短い必須話者名へ結び付ける', async () => {
    const manuscript = '・ミオ 女\n・カブ大臣 男\nミオ「こんにちは」\n大臣「カブ大臣と申します。」';
    const client = new FakeStoryAiClient([
      { name: 'ミオ', name_quote: '・ミオ 女', entity_type: 'character', appearance: [], changes: [] },
      { name: 'カブ大臣', name_quote: '・カブ大臣 男', entity_type: 'character', appearance: [], changes: [] },
    ], { ...emptyCoverage(), identity_bindings: [
      { surface_name: '大臣', canonical_name: 'カブ大臣', quote: '大臣「カブ大臣と申します。」', relation: 'same_character' },
    ] });

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates.map(candidate => candidate.name)).toEqual(['ミオ', 'カブ大臣']);
    expect(client.coverageRequests).toHaveLength(1);
  });

  it('対象限定repairが返した正式名を自己紹介で短い必須話者名へ結び付ける', async () => {
    const manuscript = '・ミオ 女\n・カブ大臣 男\nミオ「こんにちは」\n大臣「カブ大臣と申します。」';
    const client = new FakeStoryAiClient([
      { name: 'ミオ', name_quote: '・ミオ 女', entity_type: 'character', appearance: [], changes: [] },
    ], [emptyCoverage(), {
      additions: [{ name: 'カブ大臣', name_quote: '・カブ大臣 男', entity_type: 'character', appearance: [], changes: [] }],
      unresolved: [],
      identity_bindings: [
        { surface_name: '大臣', canonical_name: 'カブ大臣', quote: '大臣「カブ大臣と申します。」', relation: 'same_character' },
      ],
    }]);

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates.map(candidate => candidate.name)).toEqual(['ミオ', 'カブ大臣']);
    expect(client.coverageRequests).toHaveLength(2);
    expect(JSON.parse(client.coverageRequests[1]!.userPrompt).required_missing_names).toEqual(['大臣']);
  });

  it('alias名で記された年齢と衣装を正式名候補へ統合しquoteは改変しない', async () => {
    const identity = '隊長「俺は青葉隊長だ。」';
    const appearance = '隊長「隊長は十六歳で、黒い制服を着ている。」';
    const client = new FakeStoryAiClient([
      { name: '青葉隊長', name_quote: identity, entity_type: 'character', appearance: [], changes: [] },
      { name: '隊長', name_quote: appearance, entity_type: 'character', appearance: [
        { field: 'age_range', value: '十六歳', quote: appearance },
        { field: 'clothing.category', value: '制服', quote: appearance },
        { field: 'clothing.main_color', value: '黒い', quote: appearance },
      ], changes: [] },
    ], { ...emptyCoverage(), identity_bindings: [
      { surface_name: '隊長', canonical_name: '青葉隊長', quote: identity, relation: 'same_character' },
    ] });

    const result = await extractCharacterAutofillWithCoverage(client, episode(`${identity}\n${appearance}`));

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      name: '青葉隊長', verifiedAliases: ['隊長'],
      structuredFields: { age_range: '十六歳', clothing: { category: 'school', main_color: 'black' } },
    });
    expect(result.candidates[0]?.choiceEvidence).toEqual(expect.arrayContaining([
      { field: 'clothing.category', value: 'school', quote: appearance },
    ]));
  });

  it.each([
    {
      title: '人名alias', surfaceName: 'リカ', canonicalName: '春野リナ', entityType: 'character' as const,
      identity: 'リカ「登録名は春野リナです」', body: null,
    },
    {
      title: 'generic role', surfaceName: '館長', canonicalName: '佐藤一郎', entityType: 'character' as const,
      identity: '館長「登録名は佐藤一郎です」', body: null,
    },
    {
      title: 'nonhuman alias', surfaceName: '隊長', canonicalName: 'ノヴァ', entityType: 'nonhuman' as const,
      identity: '隊長「俺の登録名はノヴァだ」', body: '隊長は金属の体を持つ四本腕のロボットである。',
    },
  ])('正式名rowがなくてもtyped surfaceだけから$canonicalNameへ統合する（$title）', async ({
    surfaceName, canonicalName, entityType, identity, body,
  }) => {
    const source = body === null ? identity : `${identity}\n${body}`;
    const extraction = entityType === 'nonhuman' && body !== null
      ? [{
        name: surfaceName, name_quote: identity, entity_type: 'nonhuman' as const,
        appearance: [{ field: 'base_form' as const, value: '金属の体を持つ四本腕のロボット', quote: body }],
        changes: [],
      }]
      : [{
        name: surfaceName, name_quote: identity, entity_type: 'character' as const,
        appearance: [], changes: [],
      }];
    const client = new FakeStoryAiClient(extraction, { ...emptyCoverage(), identity_bindings: [{
      surface_name: surfaceName, canonical_name: canonicalName, quote: identity, relation: 'same_character',
    }] });

    const result = await extractCharacterAutofillWithCoverage(client, episode(source));

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      name: canonicalName, entityType, verifiedAliases: [surfaceName],
      ...(entityType === 'nonhuman' ? { structuredFields: { base_form: 'robot' } } : {}),
    });
    expect(client.coverageRequests).toHaveLength(1);
  });

  it('正式名rowに載ったalias所有の年齢と衣装をbinding後にraw evidenceから再評価する', async () => {
    const profile = '・青葉馨、28歳。人間の男性。';
    const identity = '隊長「俺の本名は青葉馨だ。」';
    const appearance = '隊長は16歳で、黒い制服を着ている。';
    const client = new FakeStoryAiClient([{
      name: '青葉馨', name_quote: profile, entity_type: 'character', appearance: [
        { field: 'age_range', value: '16歳', quote: appearance },
        { field: 'clothing.category', value: '制服', quote: appearance },
        { field: 'clothing.main_color', value: '黒い', quote: appearance },
      ], changes: [],
    }], { ...emptyCoverage(), identity_bindings: [
      { surface_name: '隊長', canonical_name: '青葉馨', quote: identity, relation: 'same_character' },
    ] });

    const result = await extractCharacterAutofillWithCoverage(
      client,
      episode(`${profile}\n${identity}\n${appearance}`),
    );

    expect(result.candidates).toMatchObject([{
      name: '青葉馨', verifiedAliases: ['隊長'],
      structuredFields: { age_range: '16歳', clothing: { category: 'school', main_color: 'black' } },
    }]);
    expect(result.candidates[0]?.choiceEvidence).toContainEqual({
      field: 'clothing.main_color', value: 'black', quote: appearance,
    });
  });

  it('正式名の人外rowに載ったalias所有の身体根拠をbinding後に再検証して保持する', async () => {
    const profile = '・ノヴァ。通称は隊長。';
    const identity = '隊長「俺の登録名はノヴァだ」';
    const body = '隊長は金属の体を持つ四本腕のロボットである。';
    const client = new FakeStoryAiClient([{
      name: 'ノヴァ', name_quote: profile, entity_type: 'nonhuman', appearance: [
        { field: 'base_form', value: '金属の体を持つ四本腕のロボット', quote: body },
      ], changes: [],
    }], { ...emptyCoverage(), identity_bindings: [
      { surface_name: '隊長', canonical_name: 'ノヴァ', quote: identity, relation: 'same_character' },
    ] });

    const result = await extractCharacterAutofillWithCoverage(
      client,
      episode(`${profile}\n${identity}\n${body}`),
    );

    expect(result.candidates).toMatchObject([{
      name: 'ノヴァ', entityType: 'nonhuman', verifiedAliases: ['隊長'],
      structuredFields: { base_form: 'robot' },
    }]);
  });

  it('複数の既存人物に結び付く曖昧な役名を第三の人物として追加しない', async () => {
    const manuscript = '・三橋透、40歳。北館の館長。\n・三橋響、42歳。南館の館長。\n館長「案内を始めます」\nどちらの館長の発言かは不明である。';
    const client = new FakeStoryAiClient([
      { name: '三橋透', name_quote: '・三橋透、40歳。北館の館長。', entity_type: 'character', appearance: [], changes: [] },
      { name: '三橋響', name_quote: '・三橋響、42歳。南館の館長。', entity_type: 'character', appearance: [], changes: [] },
      { name: '館長', name_quote: '館長「案内を始めます」', entity_type: 'character', appearance: [], changes: [] },
    ], { ...emptyCoverage(), identity_issues: [{
      surface_name: '館長', quote: 'どちらの館長の発言かは不明である。', reason: 'ambiguous_identity',
    }] });

    await expect(extractCharacterAutofillWithCoverage(client, episode(manuscript)))
      .rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE', statusCode: 503 });
    expect(client.coverageRequests).toHaveLength(2);
  });

  it('英語colon話者の曖昧な呼称もexact候補だけでidentity issueを解除しない', async () => {
    const manuscript = '・Mina Ross, Director of North Hall.\n・Maya Ross, Director of South Hall.\nDirector: We begin now.\nWhich Director spoke is unclear.';
    const client = new FakeStoryAiClient([
      { name: 'Mina Ross', name_quote: '・Mina Ross, Director of North Hall.', entity_type: 'character', appearance: [], changes: [] },
      { name: 'Maya Ross', name_quote: '・Maya Ross, Director of South Hall.', entity_type: 'character', appearance: [], changes: [] },
      { name: 'Director', name_quote: 'Director:', entity_type: 'character', appearance: [], changes: [] },
    ], { ...emptyCoverage(), identity_issues: [{
      surface_name: 'Director', quote: 'Which Director spoke is unclear.', reason: 'ambiguous_identity',
    }] });

    await expect(extractCharacterAutofillWithCoverage(client, episode(manuscript)))
      .rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE', statusCode: 503 });
    expect(client.coverageRequests).toHaveLength(2);
  });

  it('外見だけのambiguous reviewはidentity hard gateにせず候補を保持する', async () => {
    const manuscript = 'ミオ「こんにちは」\nその目は緑色に見える。';
    const client = new FakeStoryAiClient([
      { name: 'ミオ', name_quote: 'ミオ「こんにちは」', entity_type: 'character', appearance: [], changes: [] },
    ], { additions: [], identity_issues: [], unresolved: [
      { quote: 'その目は緑色に見える。', reason: 'ambiguous_character' },
    ] });

    await expect(extractCharacterAutofillWithCoverage(client, episode(manuscript)))
      .resolves.toMatchObject({ candidates: [{ name: 'ミオ' }] });
  });

  it('初回で不正だった名前の根拠を照合の正しい話者ラベルで修復する', async () => {
    const manuscript = 'アキ「ユイではない」\nユイ「知らないよ」';
    const client = new FakeStoryAiClient([
      { name: 'アキ', name_quote: 'アキ「ユイではない」', entity_type: 'character', appearance: [], changes: [] },
      { name: 'ユイ', name_quote: 'ユイではない', entity_type: 'character', appearance: [], changes: [] },
    ], { additions: [{ name: 'ユイ', name_quote: 'ユイ「知らないよ」', entity_type: 'character', appearance: [], changes: [] }], unresolved: [] });

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates.map(candidate => candidate.name)).toEqual(['アキ', 'ユイ']);
  });

  it('話者が両パスから欠けた場合に一度だけ対象を絞って照合し不足を回収する', async () => {
    const client = new FakeStoryAiClient([
      { name: 'アキ', name_quote: 'アキ「おはよう」', entity_type: 'character', appearance: [], changes: [] },
    ], [emptyCoverage(), { additions: [{ name: 'ユイ', name_quote: 'ユイ「おはよう」', entity_type: 'character', appearance: [], changes: [] }], unresolved: [] }]);

    const result = await extractCharacterAutofillWithCoverage(client, episode('アキ「おはよう」\nユイ「おはよう」'));

    expect(result.candidates.map(candidate => candidate.name)).toEqual(['アキ', 'ユイ']);
    expect(client.coverageRequests).toHaveLength(2);
    expect(JSON.parse(client.coverageRequests[1]!.userPrompt).required_missing_names).toEqual(['ユイ']);
  });

  it('必須話者の種類が未確定なら無言で欠落させず保存前に安定したエラーにする', async () => {
    const client = new FakeStoryAiClient([
      { name: 'ユイ', name_quote: 'ユイ「いるよ」', entity_type: null, appearance: [], changes: [] },
    ], emptyCoverage());

    await expect(extractCharacterAutofillWithCoverage(client, episode('ユイ「いるよ」')))
      .rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE', statusCode: 503 });
    expect(client.coverageRequests).toHaveLength(2);
  });

  it('外見の根拠がない人外判定を照合の人間判定と競合させて欠落させない', async () => {
    const client = new FakeStoryAiClient([
      { name: 'ユイ', name_quote: 'ユイ「いるよ」', entity_type: 'nonhuman', appearance: [], changes: [] },
    ], { additions: [{ name: 'ユイ', name_quote: 'ユイ「いるよ」', entity_type: 'character', appearance: [], changes: [] }], unresolved: [] });

    const result = await extractCharacterAutofillWithCoverage(client, episode('ユイは人間の学生だ。\nユイ「いるよ」'));

    expect(result.candidates).toMatchObject([{ name: 'ユイ', entityType: 'character' }]);
  });

  it('明記された竜を照合の根拠なし人間判定で人間化しない', async () => {
    const body = 'ルゥは青い竜だ。';
    const client = new FakeStoryAiClient([
      { name: 'ルゥ', name_quote: body, entity_type: 'nonhuman', appearance: [{ field: 'base_form', value: '青い竜', quote: body }], changes: [] },
    ], { additions: [{ name: 'ルゥ', name_quote: 'ルゥ「いるよ」', entity_type: 'character', appearance: [], changes: [] }], unresolved: [] });

    const result = await extractCharacterAutofillWithCoverage(client, episode(`${body}\nルゥ「いるよ」`));

    expect(result.candidates).toMatchObject([{ name: 'ルゥ', entityType: 'nonhuman', structuredFields: { base_form: 'dragon' } }]);
  });

  it('原文に根拠のある人間と竜の矛盾を三度目のラベルだけで上書きしない', async () => {
    const human = 'ユイは人間だ。';
    const dragon = 'ユイは竜だ。';
    const client = new FakeStoryAiClient([
      { name: 'ユイ', name_quote: dragon, entity_type: 'nonhuman', appearance: [{ field: 'base_form', value: '竜', quote: dragon }], changes: [] },
    ], { additions: [{ name: 'ユイ', name_quote: human, entity_type: 'character', appearance: [], changes: [] }], unresolved: [] });

    await expect(extractCharacterAutofillWithCoverage(client, episode(`${human}\n${dragon}\nユイ「いるよ」`)))
      .rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' });
  });

  it('初回と照合が落とした明示的な髪色と目色を原文から補う', async () => {
    const client = new FakeStoryAiClient(
      [{
        name: 'アキ', name_quote: 'アキは黒髪で、青い瞳をしている。', entity_type: 'character',
        appearance: [], changes: [],
      }],
      emptyCoverage(),
    );

    const result = await extractCharacterAutofillWithCoverage(
      client,
      episode('アキは黒髪で、青い瞳をしている。'),
    );

    expect(result.unresolved).toEqual([]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.structuredFields).toMatchObject({
      hair: { color: 'black' },
      eyes: { color: 'blue' },
    });
  });

  it('仮定の外見や変化後の外見を基本設定に補わない', async () => {
    const manuscript = 'もしアキが黒髪なら目立つ。その後、アキの髪は白く変わった。アキの目は緑色に変わった。';
    const client = new FakeStoryAiClient(
      [{ name: 'アキ', name_quote: 'アキの髪は白く変わった。', entity_type: 'character', appearance: [], changes: [] }],
      emptyCoverage(),
    );

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates[0]?.structuredFields).toEqual({});
  });

  it.each([
    'ミオの目は緑色に変わっていた。',
    'ミオの目が緑色になっている。',
  ])('状態変化中の目色「%s」を基本設定に補わない', async (manuscript) => {
    const client = new FakeStoryAiClient(
      [{ name: 'ミオ', name_quote: manuscript, entity_type: 'character', appearance: [], changes: [] }],
      emptyCoverage(),
    );

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates[0]?.structuredFields).not.toHaveProperty('eyes.color');
  });

  it('一コマ限りの照明による見かけの髪色で基本の髪色を競合させない', async () => {
    const base = 'ハルは黒髪の人間だ。';
    const lighting = '一コマだけ、照明でハルの髪が緑色に見える。すぐに照明が消える。';
    const client = new FakeStoryAiClient(
      [{
        name: 'ハル', name_quote: base, entity_type: 'character', changes: [],
        appearance: [{ field: 'hair.color', value: '黒髪', quote: base }],
      }],
      emptyCoverage(),
    );

    const result = await extractCharacterAutofillWithCoverage(client, episode(`${base}\n${lighting}`));

    expect(result.candidates[0]?.structuredFields).toEqual({ hair: { color: 'black' } });
    expect(result.unresolved).toEqual([]);
  });

  it('500文字を超える原文ではスキャナーを安全に省略する', async () => {
    const manuscript = `アキは${'とても'.repeat(170)}黒髪。`;
    const client = new FakeStoryAiClient(
      [{ name: 'アキ', name_quote: 'アキ', entity_type: 'character', appearance: [], changes: [] }],
      emptyCoverage(),
    );

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates[0]?.structuredFields).toEqual({});
  });

  it('照合で解決できない根拠を理由付きで返す', async () => {
    const client = new FakeStoryAiClient(
      [{ name: 'アキ', name_quote: 'アキが立っていた。', entity_type: 'character', appearance: [], changes: [] }],
      {
        additions: [],
        unresolved: [{ quote: 'アキは青い。', reason: 'unverified_trait' }],
      },
    );

    const result = await extractCharacterAutofillWithCoverage(
      client,
      episode('アキが立っていた。アキは青い。'),
    );

    expect(result.unresolved).toEqual([
      { quote: 'アキは青い。', reason: 'unverified_trait' },
    ]);
  });

  it('必須の独立照合が未実装なら候補を返さず失敗する', async () => {
    const client: StoryAiClientPort = {
      async *streamCollaboration() {},
      async generatePageSkeleton() { return []; },
      async improveEpisodeDraft() { return { introduction: null, middle: null, climax: null, endingHook: null }; },
      async extractCharacterAutofill() { return []; },
    };

    await expect(extractCharacterAutofillWithCoverage(client, episode('アキが立っていた。')))
      .rejects.toThrow('Character autofill coverage is unavailable');
  });

  it('照合に原文全体と初回抽出結果を渡す', async () => {
    const manuscript = 'アキは黒髪。\nユイは青い瞳。';
    const client = new FakeStoryAiClient([], emptyCoverage());

    await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    const payload = JSON.parse(client.coverageRequest?.userPrompt ?? '{}') as {
      original_manuscript?: string[];
      first_extraction?: unknown[];
    };
    expect(payload.original_manuscript).toEqual([manuscript]);
    expect(payload.first_extraction).toEqual([]);
  });

  it('初回の捏造引用を取得済み扱いせず照合で回収した甲冑と銀色を保持する', async () => {
    const manuscript = 'カイは白髪の少女。髪型はおかっぱで、目は左が赤、右が青。銀色の甲冑を装着している。';
    const client = new FakeStoryAiClient([{
      name: 'カイ', name_quote: 'カイは', entity_type: 'character', changes: [],
      appearance: [
        { field: 'hair.color', value: '白髪', quote: 'カイは白髪の少女' },
        { field: 'clothing.category', value: '甲冑', quote: 'カイ。銀色の甲冑' },
        { field: 'clothing.main_color', value: '銀色', quote: 'カイ。銀色の甲冑' },
      ],
    }], {
      additions: [{
        name: 'カイ', name_quote: 'カイは', entity_type: 'character', changes: [],
        appearance: [
          { field: 'clothing.category', option_id: 'armor', value: '甲冑', quote: '銀色の甲冑' },
          { field: 'clothing.main_color', option_id: 'custom', value: '銀色', quote: '銀色の甲冑' },
        ],
      }], unresolved: [],
    });

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));
    const payload = JSON.parse(client.coverageRequest?.userPrompt ?? '{}') as {
      first_extraction: Array<{ appearance: Array<{ field: string }> }>;
    };

    expect(payload.first_extraction[0]?.appearance.map(trait => trait.field)).toEqual(['hair.color']);
    expect(result.candidates[0]?.structuredFields).toMatchObject({
      hair: { color: 'white' }, clothing: { category: 'armor' },
    });
    expect(result.candidates[0]?.freeDescription).toContain('銀色の甲冑');
    expect(result.unresolved).toEqual([]);
  });

  it('人物への帰属を確認できない原文の装備を消さず確認項目に残す', async () => {
    const manuscript = 'カイは白髪。レンが入る。銀色の甲冑を装着している。';
    const client = new FakeStoryAiClient([
      { name: 'カイ', name_quote: 'カイは白髪', entity_type: 'character', changes: [],
        appearance: [{ field: 'clothing.category', value: '甲冑', quote: '銀色の甲冑' }] },
      { name: 'レン', name_quote: 'レンが入る', entity_type: 'character', changes: [], appearance: [] },
    ], emptyCoverage());

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates.find(character => character.name === 'カイ')?.structuredFields).not.toHaveProperty('clothing');
    expect(result.unresolved).toContainEqual({ quote: '銀色の甲冑', reason: 'ambiguous_character' });
  });

  it('捏造引用しか返らなくても実在する特徴だけを未確認として残す', async () => {
    const manuscript = 'カイは白髪。銀色の甲冑を装着している。';
    const client = new FakeStoryAiClient([{
      name: 'カイ', name_quote: 'カイは', entity_type: 'character', changes: [],
      appearance: [
        { field: 'clothing.category', value: '甲冑', quote: 'カイ。銀色の甲冑' },
        { field: 'distinguishing_features', value: '赤い翼', quote: 'カイには赤い翼がある' },
      ],
    }], emptyCoverage());

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.unresolved).toEqual([{ quote: '甲冑', reason: 'unverified_trait' }]);
    expect(result.candidates[0]?.freeDescription ?? '').not.toContain('赤い翼');
  });

  it('二段階の棄却が大量でも確認項目を既存APIの上限内に収める', async () => {
    const first = Array.from({ length: 30 }, (_, index) => ({
      name: `人物${index}`, name_quote: `人物${index}は立つ。`, entity_type: 'character' as const, changes: [],
      appearance: Array.from({ length: 64 }, (_, offset) => ({
        field: 'distinguishing_features' as const, value: `特徴${index * 64 + offset}番`, quote: `存在しない引用${index * 64 + offset}番`,
      })),
    }));
    const omitted = Array.from({ length: 64 }, (_, index) => ({
      field: 'distinguishing_features' as const, option_id: null, value: `追加特徴${index}番`, quote: `存在しない追加引用${index}番`,
    }));
    const manuscript = first.map(character => character.name_quote).join('')
      + [...first.flatMap(character => character.appearance), ...omitted].map(trait => trait.value).join('、');
    const client = new FakeStoryAiClient(first, {
      additions: [{ name: '人物0', name_quote: '人物0は立つ。', entity_type: 'character', changes: [], appearance: omitted }], unresolved: [],
    });

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates).toHaveLength(30);
    expect(result.unresolved).toHaveLength(1920);
    expect(result.unresolved.every(issue => manuscript.includes(issue.quote))).toBe(true);
  });

  it('短い主語省略と複数人を混同せず、未分類の傷をreviewに残す', async () => {
    const manuscript = 'ミオは黒髪。目は緑色。左頬に星形の傷がある。ソラは金髪で青い瞳。ユイの目は緑色。';
    const client = new FakeStoryAiClient([
      { name: 'ミオ', name_quote: 'ミオは黒髪。', entity_type: 'character', appearance: [], changes: [] },
      { name: 'ソラ', name_quote: 'ソラは金髪で青い瞳。', entity_type: 'character', appearance: [], changes: [] },
      { name: 'ユイ', name_quote: 'ユイの目は緑色。', entity_type: 'character', appearance: [], changes: [] },
    ], emptyCoverage());

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));
    const byName = new Map(result.candidates.map(candidate => [candidate.name, candidate]));

    expect(byName.get('ミオ')?.structuredFields).toMatchObject({ hair: { color: 'black' }, eyes: { color: 'green' } });
    expect(byName.get('ソラ')?.structuredFields).toMatchObject({ hair: { color: 'blonde' }, eyes: { color: 'blue' } });
    expect(byName.get('ユイ')?.structuredFields).toMatchObject({ eyes: { color: 'green' } });
    expect(result.unresolved).toContainEqual({ quote: '左頬に星形の傷がある。', reason: 'unverified_trait' });
  });

  it('人外の色と部位数を一つの原文証拠のまま保つ', async () => {
    const manuscript = 'ルウは赤い角が二本ある竜だ。';
    const client = new FakeStoryAiClient([], {
      additions: [{
        name: 'ルウ', name_quote: manuscript, entity_type: 'nonhuman', changes: [],
        appearance: [{ field: 'distinctive_features', option_id: null, value: '赤い角が二本', quote: manuscript }],
      }],
      unresolved: [],
    });

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates[0]?.structuredFields).toMatchObject({ distinctive_features: '赤い角が二本' });
  });

  it('人物紹介の非人型という注記で肯定された人外の容姿を捨てない', async () => {
    const header = '* 黒影の魔物（人型ではない存在）\n   * 容姿： ';
    const body = '漆黒のタールと煙が混ざり合ったような不定形の怪物。'
      + '体中に無数の時計の針が突き刺さっており、顔の位置に割れた文字盤のような白い仮面がある。';
    const client = new FakeStoryAiClient([{
      name: '黒影の魔物', name_quote: '黒影の魔物', entity_type: 'nonhuman', changes: [],
      appearance: [
        { field: 'base_form', value: '漆黒のタールと煙が混ざり合ったような不定形の怪物', quote: header + body },
        { field: 'distinctive_features', value: '体中に無数の時計の針が突き刺さっており', quote: header + body },
        { field: 'distinctive_features', value: '顔の位置に割れた文字盤のような白い仮面がある', quote: header + body },
      ],
    }], emptyCoverage());

    const result = await extractCharacterAutofillWithCoverage(client, episode(header + body));

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.entityType).toBe('nonhuman');
    expect(result.candidates[0]?.structuredFields.base_form).toBe('custom');
    for (const literal of ['漆黒', 'タール', '煙', '不定形', '無数の時計の針', '白い仮面']) {
      expect(result.candidates[0]?.structuredFields.distinctive_features).toContain(literal);
      expect(result.candidates[0]?.freeDescription).toContain(literal);
    }
    const payload = JSON.parse(client.coverageRequest?.userPrompt ?? '{}') as {
      first_extraction: Array<{ appearance: unknown[] }>;
    };
    expect(payload.first_extraction[0]?.appearance).toHaveLength(3);
    expect(result.unresolved).toEqual([]);
  });

  it('人外の分類注記を許しても仮定の仮面を基本外見に追加しない', async () => {
    const manuscript = '* 黒影の魔物（人型ではない存在）\n   * 容姿： 漆黒の不定形の怪物。もし白い仮面があれば目立つ。';
    const client = new FakeStoryAiClient([{
      name: '黒影の魔物', name_quote: '黒影の魔物', entity_type: 'nonhuman', changes: [],
      appearance: [{ field: 'base_form', value: '漆黒の不定形の怪物', quote: '漆黒の不定形の怪物' }],
    }], {
      additions: [{ name: '黒影の魔物', name_quote: '黒影の魔物', entity_type: 'nonhuman', changes: [],
        appearance: [{ field: 'distinctive_features', option_id: null, value: '白い仮面', quote: 'もし白い仮面があれば目立つ' }] }],
      unresolved: [],
    });

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.structuredFields.base_form).toBe('custom');
    expect(result.candidates[0]?.freeDescription).toContain('漆黒の不定形の怪物');
    expect(result.candidates[0]?.freeDescription).not.toContain('白い仮面');
  });

  it('照合が誤った選択肢IDを返しても原文から導ける値だけを保存候補にする', async () => {
    const firstSentence = 'ミオは黒い短髪で、白と青のしましまの上着を着ている。';
    const secondSentence = '目は一重で緑色である。';
    const manuscript = `${firstSentence}${secondSentence}ミオが扉を開く。窓から光が差し込む。`;
    const client = new FakeStoryAiClient([{
      name: 'ミオ', name_quote: firstSentence, entity_type: 'character', changes: [],
      appearance: [
        { field: 'eyes.eyelid_type', value: '一重', quote: 'ミオ。目は一重で緑色である。' },
        { field: 'eyes.color', value: '緑色', quote: 'ミオ。目は一重で緑色である。' },
      ],
    }], {
      additions: [{
        name: 'ミオ', name_quote: firstSentence, entity_type: 'character', changes: [],
        appearance: [
          { field: 'hair.color', option_id: 'gold', value: '黒い短髪', quote: firstSentence },
          { field: 'clothing.description', option_id: 'blue', value: '白と青のしましまの上着', quote: firstSentence },
          { field: 'eyes.color', option_id: 'red', value: '赤い瞳', quote: 'ミオの目は赤い。' },
        ],
      }],
      unresolved: [],
    });

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.structuredFields).toMatchObject({
      hair: { color: 'black', length: 'short' },
      eyes: { eyelid_type: 'single', color: 'green' },
      clothing: { description: '白と青のしましまの上着' },
    });
    expect(result.candidates[0]?.structuredFields).not.toMatchObject({ eyes: { color: 'red' } });
    expect(result.candidates[0]?.freeDescription).toContain('白と青のしましまの上着');
  });

  it('人外プロフィール内の変化を照合後も状態変化として保持し基本外見には混ぜない', async () => {
    const change = '黒影の魔物の顔に白い仮面が現れる';
    const manuscript = ` * 黒影の魔物（人型ではない存在）\n   * 容姿： 不定形の怪物。${change}。`;
    const client = new FakeStoryAiClient([{
      name: '黒影の魔物', name_quote: '黒影の魔物', entity_type: 'nonhuman', changes: [],
      appearance: [{ field: 'base_form', value: '不定形の怪物', quote: '不定形の怪物' }],
    }], {
      additions: [{
        name: '黒影の魔物', name_quote: '黒影の魔物', entity_type: 'nonhuman',
        appearance: [{ field: 'distinctive_features', option_id: null, value: '白い仮面', quote: change }],
        changes: [{ name: '仮面の出現', description: '白い仮面が現れる', quote: change }],
      }], unresolved: [],
    });

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates[0]?.structuredFields).toMatchObject({ base_form: 'custom' });
    expect(result.candidates[0]?.freeDescription).not.toContain('白い仮面');
    expect(result.candidates[0]?.changes).toEqual([
      { name: '白い仮面が現れる', description: '白い仮面が現れる', quote: change },
    ]);
  });

  it('仮定文の一重と目色を直前の人物の外見として回収しない', async () => {
    const manuscript = 'ミオは黒髪。もし目が一重で緑色なら、印象が変わる。';
    const client = new FakeStoryAiClient(
      [{ name: 'ミオ', name_quote: 'ミオは黒髪。', entity_type: 'character', appearance: [], changes: [] }],
      emptyCoverage(),
    );

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates[0]?.structuredFields).not.toHaveProperty('eyes');
  });

  it('目と髪の間に別の説明があるとき髪色を目色にしない', async () => {
    const manuscript = 'ミオの目は細く髪は緑色である。';
    const client = new FakeStoryAiClient(
      [{ name: 'ミオ', name_quote: manuscript, entity_type: 'character', appearance: [], changes: [] }],
      emptyCoverage(),
    );

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates[0]?.structuredFields).not.toHaveProperty('eyes.color');
  });

  it('目色の後に上着の二重構造があっても二重まぶたにしない', async () => {
    const manuscript = 'ミオの目は緑色で上着は二重構造である。';
    const client = new FakeStoryAiClient(
      [{ name: 'ミオ', name_quote: manuscript, entity_type: 'character', appearance: [], changes: [] }],
      emptyCoverage(),
    );

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates[0]?.structuredFields).toMatchObject({ eyes: { color: 'green' } });
    expect(result.candidates[0]?.structuredFields).not.toHaveProperty('eyes.eyelid_type');
  });

  it('初回抽出で保持済みの省略外見に重複reviewを出さない', async () => {
    const manuscript = 'ミオは黒髪。左頬に星形の傷がある。';
    const client = new FakeStoryAiClient([{
      name: 'ミオ', name_quote: 'ミオは黒髪。', entity_type: 'character', changes: [],
      appearance: [{ field: 'distinguishing_features', value: '星形の傷', quote: manuscript }],
    }], emptyCoverage());

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));

    expect(result.candidates[0]?.freeDescription).toContain('星形の傷');
    expect(result.unresolved).toEqual([]);
  });

  it('直前の人外主体を越えて省略外見を人間に誤帰属しない', async () => {
    const manuscript = 'ミオは黒髪。ルゥは青い生き物。目は緑色。';
    const client = new FakeStoryAiClient([
      { name: 'ミオ', name_quote: 'ミオは黒髪。', entity_type: 'character', appearance: [], changes: [] },
      { name: 'ルゥ', name_quote: 'ルゥは青い生き物。', entity_type: 'nonhuman', appearance: [], changes: [] },
    ], emptyCoverage());

    const result = await extractCharacterAutofillWithCoverage(client, episode(manuscript));
    const mio = result.candidates.find(candidate => candidate.name === 'ミオ');

    expect(mio?.structuredFields).toMatchObject({ hair: { color: 'black' } });
    expect(mio?.structuredFields).not.toMatchObject({ eyes: { color: 'green' } });
  });

  it('初回抽出内の同名競合は両方を保留し後続スキャンで復活させない', async () => {
    const green = 'アキの目は緑色。';
    const blue = 'アキの目は青い。';
    const client = new FakeStoryAiClient([
      { name: 'アキ', name_quote: green, entity_type: 'character', appearance: [{ field: 'eyes.color', value: '緑色', quote: green }], changes: [] },
      { name: 'アキ', name_quote: blue, entity_type: 'character', appearance: [{ field: 'eyes.color', value: '青い', quote: blue }], changes: [] },
    ], emptyCoverage());

    const result = await extractCharacterAutofillWithCoverage(client, episode(`${green}${blue}`));

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.structuredFields).not.toHaveProperty('eyes.color');
    expect(result.unresolved).toEqual(expect.arrayContaining([
      { quote: green, reason: 'conflicting_traits' },
      { quote: blue, reason: 'conflicting_traits' },
    ]));
  });
});

class FakeStoryAiClient implements StoryAiClientPort {
  public coverageRequest: StoryAiModelRequest | null = null;
  public coverageRequests: StoryAiModelRequest[] = [];

  public constructor(
    private readonly extraction: Awaited<ReturnType<NonNullable<StoryAiClientPort['extractCharacterAutofill']>>>,
    private readonly coverage: CharacterAppearanceCoverageResponse | CharacterAppearanceCoverageResponse[],
  ) {}

  public async *streamCollaboration(): AsyncGenerator<string, void, void> {}
  public async generatePageSkeleton() { return []; }
  public async improveEpisodeDraft() { return { introduction: null, middle: null, climax: null, endingHook: null }; }
  public async extractCharacterAutofill() { return this.extraction; }
  public async reconcileCharacterAutofillCoverage(request: StoryAiModelRequest) {
    this.coverageRequest = request;
    this.coverageRequests.push(request);
    return Array.isArray(this.coverage) ? this.coverage[Math.min(this.coverageRequests.length - 1, this.coverage.length - 1)]! : this.coverage;
  }
}

function emptyCoverage(): CharacterAppearanceCoverageResponse {
  return { additions: [], unresolved: [] };
}

function episode(storyFullDraft: string): Episode {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    chapterId: '22222222-2222-4222-8222-222222222222',
    order: 1,
    title: null,
    purpose: null,
    storyInputMode: 'full',
    storyFullDraft,
    introduction: null,
    middle: null,
    climax: null,
    endingHook: null,
    estimatedPages: 1,
    entitiesInvolved: [],
    pageSkeletonGenerated: false,
    version: 1,
    editHistory: [],
    status: 'draft',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
}
