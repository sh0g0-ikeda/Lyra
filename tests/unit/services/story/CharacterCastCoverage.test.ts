import { describe, expect, it } from 'vitest';
import {
  missingRequiredCast,
  namedScreenplaySpeakers,
  resolveRequiredCast,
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
    ])).toEqual({ resolvedNames: ['ミオ', 'カブ大臣'], missing: [] });
  });

  it('短い話者名と完全一致する候補があれば自己紹介に一致する別候補より優先する', () => {
    const source = ['大臣「カブ大臣と申します。」'];
    const required = namedScreenplaySpeakers(source);

    expect(resolveRequiredCast(source, required, [
      { name: '大臣', entityType: 'character' },
      { name: 'カブ大臣', entityType: 'character' },
    ])).toEqual({ resolvedNames: ['大臣'], missing: [] });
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
});
