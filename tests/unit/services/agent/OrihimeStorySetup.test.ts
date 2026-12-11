import { describe, expect, it } from 'vitest';
import { validateOrihimeStorySetup, type OrihimeStorySetupEpisode } from '../../../../src/services/agent/OrihimeStorySetup.js';
import { ValidationError } from '../../../../src/domain/errors/index.js';

const setup = { characters: [{ name: '愛', name_quote: '愛は黒髪で青い瞳をした細身の少女。', entity_type: 'character' as const,
  appearance: [
    { field: 'hair.color', value: '黒髪', quote: '愛は黒髪で青い瞳をした細身の少女。' },
    { field: 'eyes.color', value: '青い瞳', quote: '愛は黒髪で青い瞳をした細身の少女。' },
    { field: 'build', value: '細身', quote: '愛は黒髪で青い瞳をした細身の少女。' },
  ] }] };

describe('validateOrihimeStorySetup', () => {
  it('性格を自由記述の外見欄に入れても身体的外見の確認にはならない', () => {
    const quote = '愛は親切な主人公。';
    const mislabeled = {characters:[{name:'愛',name_quote:quote,entity_type:'character',
      appearance:[{field:'distinguishing_features',value:'親切',quote}]}]};
    expect(() => validateOrihimeStorySetup(fullEpisode(quote), mislabeled)).toThrow('具体的な身体的外見');
  });
  it('冒頭の登場人物をproofから省いた場合は抽出を開始しない', () => {
    const draft = ['タイトル：待ち合わせ','登場人物','・愛（十七）　愛は黒髪で青い瞳をした細身の少女。',
      '・凛（十七）　物語の主人公。','○駅（朝）','　　　愛は凛に手を振る。','愛「行こう」','凛「うん」'].join('\n');
    expect(() => validateOrihimeStorySetup(episode({storyInputMode:'full',storyFullDraft:draft}), setup)).toThrow('登場人物全員');
  });
  it('登場人物一覧のない四部本文は脚本形式を揃えるまで通さない', () => {
    expect(() => validateOrihimeStorySetup(episode({ introduction: '愛は黒髪で青い瞳をした細身の少女。',
      middle: '愛は駅へ向かう。', climax: '愛は立ち止まる。', endingHook: '愛は振り返る。' }), setup)).toThrow('脚本は');
    expect(() => validateOrihimeStorySetup(fullEpisode('愛は黒髪で青い瞳をした細身の少女。'), setup)).not.toThrow();
  });

  it('チャットだけの主張、他人の引用、性格だけの根拠を通さない', () => {
    expect(() => validateOrihimeStorySetup(episode({ introduction: '本文には名前がない。' }), setup)).toThrow('保存済み本文');
    expect(() => validateOrihimeStorySetup(episode({ introduction: '凛は黒髪で青い瞳をした細身の少女。' }), setup)).toThrow('愛');
    const artStyleOnly = { characters: [{ name: '愛', name_quote: '愛は水彩画風の少女。', entity_type: 'character' as const,
      appearance: [{ field: 'art_style', value: '水彩画風', quote: '愛は水彩画風の少女。' }] }] };
    expect(() => validateOrihimeStorySetup(episode({ introduction: '愛は水彩画風の少女。' }), artStyleOnly)).toThrow('具体的な身体的外見');
    const unsupportedField = { characters: [{ name: '愛', name_quote: '愛は黒髪だ。', entity_type: 'character' as const,
      appearance: [{ field: 'threat_level', value: '危険', quote: '愛は黒髪だ。' }] }] };
    try { validateOrihimeStorySetup(episode({ introduction: '愛は黒髪だ。' }), unsupportedField); }
    catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({ message: expect.stringContaining('外見項目') });
    }
  });

  it('脅威度・印象・年齢性別だけを身体的外見として扱わない', () => {
    const nonhumanThreatOnly = { characters: [{ name: '竜', name_quote: '竜は危険度が高い。', entity_type: 'nonhuman' as const,
      appearance: [{ field: 'threat_level', value: '危険度が高い', quote: '竜は危険度が高い。' }] }] };
    expect(() => validateOrihimeStorySetup(episode({ introduction: '竜は危険度が高い。' }), nonhumanThreatOnly)).toThrow('具体的な身体的外見');
    const impressionOnly = { characters: [{ name: '愛', name_quote: '愛はbright_friendlyな印象だ。', entity_type: 'character' as const,
      appearance: [{ field: 'first_impression', value: 'bright_friendly', quote: '愛はbright_friendlyな印象だ。' }] }] };
    expect(() => validateOrihimeStorySetup(episode({ introduction: '愛はbright_friendlyな印象だ。' }), impressionOnly)).toThrow('具体的な身体的外見');
    const demographicOnly = { characters: [{ name: '愛', name_quote: '愛はfemaleのadultだ。', entity_type: 'character' as const,
      appearance: [
        { field: 'gender_expression', value: 'female', quote: '愛はfemaleのadultだ。' },
        { field: 'age_range', value: 'adult', quote: '愛はfemaleのadultだ。' },
      ] }] };
    expect(() => validateOrihimeStorySetup(episode({ introduction: '愛はfemaleのadultだ。' }), demographicOnly)).toThrow('具体的な身体的外見');
  });

  it('髪と服装、または人外の形状と大きさは身体的外見として通す', () => {
    const hairAndClothing = { characters: [{ name: '愛', name_quote: '愛は黒髪で学生服を着ている。', entity_type: 'character' as const,
      appearance: [
        { field: 'hair.color', value: '黒髪', quote: '愛は黒髪で学生服を着ている。' },
        { field: 'clothing.category', value: '学生服', quote: '愛は黒髪で学生服を着ている。' },
      ] }] };
    expect(() => validateOrihimeStorySetup(fullEpisode('愛は黒髪で学生服を着ている。'), hairAndClothing)).not.toThrow();
    const nonhumanFormAndSize = { characters: [{ name: '竜', name_quote: '竜は巨大な竜だ。', entity_type: 'nonhuman' as const,
      appearance: [
        { field: 'base_form', value: '竜', quote: '竜は巨大な竜だ。' },
        { field: 'size', value: '巨大', quote: '竜は巨大な竜だ。' },
      ] }] };
    expect(() => validateOrihimeStorySetup(fullEpisode('竜は巨大な竜だ。', '竜'), nonhumanFormAndSize)).not.toThrow();
  });

  it('選択肢にない本文根拠の髪色を髪色fieldの自由入力として通す', () => {
    const profile = '愛は青紫と銀のグラデーションの髪をしている。';
    const customHair = { characters: [{ name: '愛', name_quote: profile, entity_type: 'character' as const,
      appearance: [{ field: 'hair.color', value: '青紫と銀のグラデーション', quote: profile }] }] };
    expect(() => validateOrihimeStorySetup(fullEpisode(profile), customHair)).not.toThrow();
  });

  it('既知色を含む選択肢外の服種別を明示fieldの自由入力として通す', () => {
    const profile = '愛は赤い宇宙服を着ている。';
    const customClothing = { characters: [{ name: '愛', name_quote: profile, entity_type: 'character' as const,
      appearance: [{ field: 'clothing.category', value: '赤い宇宙服', quote: profile }] }] };
    expect(() => validateOrihimeStorySetup(fullEpisode(profile), customClothing)).not.toThrow();
  });

  it('性格を選択式の髪色fieldへ誤分類しても自由入力の外見として通さない', () => {
    const profile = '愛は親切で、困っている人を助ける。';
    const mislabeled = { characters: [{ name: '愛', name_quote: profile, entity_type: 'character' as const,
      appearance: [{ field: 'hair.color', value: '親切', quote: profile }] }] };
    expect(() => validateOrihimeStorySetup(fullEpisode(profile), mislabeled)).toThrow('具体的な身体的外見');
  });
});

function episode(overrides: Partial<OrihimeStorySetupEpisode>): OrihimeStorySetupEpisode {
  return { storyInputMode: 'structured', storyFullDraft: null, introduction: null, middle: null, climax: null, endingHook: null,
    productionNotesEnabled: false, ...overrides };
}

function fullEpisode(profile: string, name = '愛'): OrihimeStorySetupEpisode {
  return episode({ storyInputMode: 'full', storyFullDraft: [
    'タイトル：待ち合わせ', '登場人物', '・' + name + '（十七）　' + profile,
    '○駅（朝）', '　　　' + name + 'は振り返る。', name + '「行こう」',
  ].join('\n') });
}
