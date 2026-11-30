import { describe, expect, it } from 'vitest';
import { missingRequiredCast, namedScreenplaySpeakers } from '../../../../src/services/story/CharacterCastCoverage.js';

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
});
