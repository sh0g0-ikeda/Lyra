import { describe, expect, it } from 'vitest';
import {
  missingRequiredCast,
  namedScreenplaySpeakers,
  resolveRequiredCast,
  screenplaySpeakerLabels,
  validateIdentityBindings,
} from '../../../../src/services/story/CharacterCastCoverage.js';

describe('CharacterCastCoverage', () => {
  it('字下げと否定セリフを含む実際の話者だけを重複なく拾う', () => {
    expect(namedScreenplaySpeakers(['　アキ「ユイではない」\nユイ「いないよ」\r\nアキ『知ってる』']))
      .toEqual([{ name: 'アキ', name_quote: 'アキ「' }, { name: 'ユイ', name_quote: 'ユイ「' }]);
  });
  it('無名の役割とナレーションや文中の引用を必須キャラにしない', () => {
    expect(namedScreenplaySpeakers(['少年A「おはよう」\nナレーション「翌日」\nアキは「ユイ」と呼んだ。\nもしユイ「はい」\nシオリの声「はい」\n1. シオリ「はい」\nシオリとハル「はい」']))
      .toEqual([]);
  });
  it('空の入力は空集合を返し一度の抽出上限を越える話者は黙って切り捨てない', () => {
    expect(namedScreenplaySpeakers([])).toEqual([]);
    expect(() => namedScreenplaySpeakers([Array.from({ length: 31 }, (_, index) => `人物${index}「はい」`).join('\n')]))
      .toThrowError(expect.objectContaining({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' }));
  });
  it('名前があっても種類未確定なら不足として扱う', () => {
    const required = namedScreenplaySpeakers(['アキ「はい」\nユイ「はい」']);
    expect(missingRequiredCast(required, [{ name: 'アキ', entityType: 'character' }, { name: 'ユイ', entityType: null }]).map(person => person.name))
      .toEqual(['ユイ']);
  });

  it('同じ台詞行の明示的な自己紹介だけで短い話者名を一意な正式名へ解決する', () => {
    const source = ['・ミオ（九） 女\n・カブ大臣（年れい不明） 男\nミオ「こんにちは」\n大臣「カブ大臣と申します。怪しい者ではありません。」'];
    const required = namedScreenplaySpeakers(source);

    expect(resolveRequiredCast(source, required, [
      { name: 'ミオ', entityType: 'character' },
      { name: 'カブ大臣', entityType: 'character' },
    ], [{ surfaceName: '大臣', canonicalName: 'カブ大臣', quote: '大臣「カブ大臣と申します。' }]))
      .toEqual({ resolvedNames: ['ミオ', 'カブ大臣'], missing: [] });
  });

  it('短い話者名と完全一致する候補があれば自己紹介に一致する別候補より優先する', () => {
    const source = ['大臣「カブ大臣と申します。」'];
    const required = namedScreenplaySpeakers(source);

    expect(resolveRequiredCast(source, required, [
      { name: '大臣', entityType: 'character' },
      { name: 'カブ大臣', entityType: 'character' },
    ], [{ surfaceName: '大臣', canonicalName: 'カブ大臣', quote: source[0]! }]))
      .toEqual({ resolvedNames: ['大臣'], missing: [] });
  });

  it.each([
    '大臣「カブ大臣が来ました。」',
    '大臣「彼はカブ大臣と申します。」',
    '大臣「もし私がカブ大臣と申しましたら、驚きますか。」',
    '大臣「カブ大臣とは申しません。」',
  ])('単なる言及・第三者紹介・仮定・否定「%s」は正式名の根拠にしない', (dialogue) => {
    const source = [`・カブ大臣 男\n${dialogue}`];
    const required = namedScreenplaySpeakers(source);

    expect(missingRequiredCast(required, [
      { name: 'カブ大臣', entityType: 'character' },
    ], source).map(person => person.name)).toEqual(['大臣']);
  });

  it('自己紹介に一致する正式名が複数または種類未確定なら短い話者名を解決しない', () => {
    const source = ['大臣「カブ大臣と申します。豆大臣と申します。」'];
    const required = namedScreenplaySpeakers(source);

    expect(missingRequiredCast(required, [
      { name: 'カブ大臣', entityType: 'character' },
      { name: '豆大臣', entityType: 'character' },
    ], source).map(person => person.name)).toEqual(['大臣']);
    expect(missingRequiredCast(required, [
      { name: 'カブ大臣', entityType: null },
    ], source).map(person => person.name)).toEqual(['大臣']);
  });

  it.each([
    ['館長', '森野館長', '館長「僕は森野館長だ。」'],
    ['隊長', '青葉隊長', '隊長「俺が青葉隊長だ。」'],
    ['王女', 'ルナ王女', '王女「本名はルナ王女です。」'],
    ['リナ', 'リナ・セルジュ', 'リナ「呼び名はリナ・セルジュで。」'],
    ['博士', '星野博士', '博士「はじめまして、星野博士です。」'],
    ['館長', '佐藤一郎', '館長「もしもし、佐藤一郎です。」'],
    ['Captain', 'Captain Aoba', 'Captain: I am Captain Aoba.'],
    ['隊長', '青葉隊長', '隊長「紹介する。\n俺は青葉隊長だ。」'],
    ['館長', '佐藤一郎', '佐藤一郎：通称 館長\n【館長】はい'],
  ])('肯定表現を列挙せずsemantic監査済みの「%s→%s」を解決する', (surfaceName, canonicalName, quote) => {
    const source = [quote];
    const candidates = [{ name: canonicalName, entityType: 'character' as const }];
    const claims = [{ surface_name: surfaceName, canonical_name: canonicalName, quote, relation: 'same_character' as const }];
    const bindings = validateIdentityBindings(source, candidates, claims);

    expect(bindings).toEqual([{ surfaceName, canonicalName, quote }]);
    expect(resolveRequiredCast(source, [{ name: surfaceName, name_quote: `${surfaceName}「` }], candidates, bindings).missing)
      .toEqual([]);
  });

  it('profileのidentity quoteと離れた実話者labelを別々に原文検証する', () => {
    const profile = '佐藤一郎：通称 館長';
    const source = [`${profile}\n場面が変わる。\n館長「はい」`];

    expect(validateIdentityBindings(source, [{ name: '佐藤一郎', entityType: 'character' }], [{
      surface_name: '館長', canonical_name: '佐藤一郎', quote: profile, relation: 'same_character',
    }])).toEqual([{ surfaceName: '館長', canonicalName: '佐藤一郎', quote: profile }]);
  });

  it('会話labelがない散文でも両端名を含むsemantic alias根拠を受理する', () => {
    const quote = '春野リナ。友人からはリカと呼ばれる。';
    const source = [`${quote}\nリカは駅に向かった。`];

    expect(validateIdentityBindings(source, [{ name: '春野リナ', entityType: 'character' }], [{
      surface_name: 'リカ', canonical_name: '春野リナ', quote, relation: 'same_character',
    }])).toEqual([{ surfaceName: 'リカ', canonicalName: '春野リナ', quote }]);
  });

  it.each([
    ['リカ', '春野リナ', 'character' as const, 'リカ「登録名は春野リナです」'],
    ['館長', '佐藤一郎', 'character' as const, '館長「登録名は佐藤一郎です」'],
    ['隊長', 'ノヴァ', 'nonhuman' as const, '隊長「俺の登録名はノヴァだ」'],
  ])('正式名rowがなくてもtyped surface「%s」から原文中の「%s」へ昇格できる', (
    surfaceName, canonicalName, entityType, quote,
  ) => {
    expect(validateIdentityBindings([quote], [{ name: surfaceName, entityType }], [{
      surface_name: surfaceName, canonical_name: canonicalName, quote, relation: 'same_character',
    }])).toEqual([{ surfaceName, canonicalName, quote }]);
  });

  it('canonical未印字・typed surface不在・null surface・別人物言及ではsurface bootstrapを拒否する', () => {
    const validQuote = 'リカ「登録名は春野リナです」';
    const unrelatedQuote = 'リカ「ユウと春野リナを紹介する」';
    const claim = { surface_name: 'リカ', canonical_name: '春野リナ', quote: validQuote, relation: 'same_character' as const };

    expect(validateIdentityBindings(['リカ「登録名を伝えます」'], [
      { name: 'リカ', entityType: 'character' },
    ], [{ ...claim, quote: 'リカ「登録名を伝えます」' }])).toEqual([]);
    expect(validateIdentityBindings([validQuote], [
      { name: 'ユウ', entityType: 'character' },
    ], [claim])).toEqual([]);
    expect(validateIdentityBindings([validQuote], [
      { name: 'リカ', entityType: null },
    ], [claim])).toEqual([]);
    expect(validateIdentityBindings([unrelatedQuote], [
      { name: 'リカ', entityType: 'character' },
      { name: 'ユウ', entityType: 'character' },
    ], [{ ...claim, quote: unrelatedQuote }])).toEqual([]);
  });

  it('colonと隅付き括弧の話者を収集しgeneric roleも30人上限を越えて切り捨てない', () => {
    expect(screenplaySpeakerLabels(['Teacher: yes\n名前：台詞\n【先生】はい'])).toEqual([
      { name: 'Teacher', name_quote: 'Teacher:' },
      { name: '名前', name_quote: '名前：' },
      { name: '先生', name_quote: '【先生】' },
    ]);
    expect(() => screenplaySpeakerLabels([Array.from({ length: 31 }, (_, index) => `先生${index}：はい`).join('\n')]))
      .toThrowError(expect.objectContaining({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' }));
  });

  it('別人・未確定・造作引用・正式名内だけのrole・未確定typeをalias根拠にしない', () => {
    const source = ['・青葉隊長\n隊長「青葉隊長が来た。」'];
    const complete = [{ name: '青葉隊長', entityType: 'character' as const }];
    const base = { surface_name: '隊長', canonical_name: '青葉隊長', quote: source[0]!, relation: 'same_character' as const };

    expect(validateIdentityBindings(source, complete, [
      { ...base, relation: 'different_characters' },
      { ...base, relation: 'uncertain' },
      { ...base, quote: '隊長「私は青葉隊長だ。」' },
      { ...base, quote: '・青葉隊長' },
    ])).toEqual([]);
    expect(validateIdentityBindings(source, [{ name: '青葉隊長', entityType: null }], [base])).toEqual([]);
  });

  it('Latin短名が別単語内にあるだけのcanonicalまたはsurfaceをalias根拠にしない', () => {
    const canonicalSubstring = '案内係「Annaです」';
    const surfaceSubstring = 'Joanna says Anna Smith is here.';

    expect(validateIdentityBindings([canonicalSubstring], [{ name: 'Ann', entityType: 'character' }], [{
      surface_name: '案内係', canonical_name: 'Ann', quote: canonicalSubstring, relation: 'same_character',
    }])).toEqual([]);
    expect(validateIdentityBindings([surfaceSubstring], [{ name: 'Anna Smith', entityType: 'character' }], [{
      surface_name: 'Ann', canonical_name: 'Anna Smith', quote: surfaceSubstring, relation: 'same_character',
    }])).toEqual([]);
  });

  it('同じsurfaceの複数canonicalと推移・循環bindingをすべて拒否する', () => {
    const source = ['隊長「青葉隊長と赤城隊長を紹介する。」\n青葉隊長「隊長です。」'];
    const candidates = [
      { name: '青葉隊長', entityType: 'character' as const },
      { name: '赤城隊長', entityType: 'character' as const },
      { name: '隊長', entityType: 'character' as const },
    ];
    const claims = [
      { surface_name: '隊長', canonical_name: '青葉隊長', quote: source[0]!, relation: 'same_character' as const },
      { surface_name: '隊長', canonical_name: '赤城隊長', quote: source[0]!, relation: 'same_character' as const },
      { surface_name: '青葉隊長', canonical_name: '隊長', quote: source[0]!, relation: 'same_character' as const },
    ];

    expect(validateIdentityBindings(source, candidates, claims)).toEqual([]);
  });

  it('sourceで再検証できないaccepted bindingはrequired解決に使わない', () => {
    const source = ['館長「案内します」'];
    const required = namedScreenplaySpeakers(source);

    expect(resolveRequiredCast(source, required, [
      { name: '佐藤一郎', entityType: 'character' },
    ], [{ surfaceName: '館長', canonicalName: '佐藤一郎', quote: '館長「佐藤一郎です」' }]).missing)
      .toEqual(required);
  });

  it('identity issueのないexact人物は他人物への言及だけで推測排除しない', () => {
    const source = ['・三橋透、40歳。北館の館長。\n・三橋響、42歳。南館の館長。\n館長「案内を始めます」'];
    const required = namedScreenplaySpeakers(source);
    const candidates = [
      { name: '三橋透', entityType: 'character' as const },
      { name: '三橋響', entityType: 'character' as const },
      { name: '館長', entityType: 'character' as const },
    ];

    expect(resolveRequiredCast(source, required, candidates).missing).toEqual([]);
  });
});
