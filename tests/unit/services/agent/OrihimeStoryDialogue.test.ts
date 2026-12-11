import { describe, expect, it } from 'vitest';
import { parseOrihimeScreenplay, selectStoryChoices, presentOrihimeMessage, STORY_CHECKPOINT_CHOICES } from '../../../../src/services/agent/OrihimeStoryDialogue.js';

const screenplay = [
  'タイトル：図書館の約束', '', '登場人物',
  '・アキ（十七）　黒髪のボブで、紺色の制服を着ている。',
  '・ユイ（十七）　長い茶髪で、白いカーディガンを着ている。', '',
  '○図書館（夕方）',
  '　　　アキが紺色の制服の袖を直し、本を閉じる。',
  'アキ「また明日、ここで会おう」',
  'ユイ「うん」と、うなずく。',
].join('\n');

describe('Orihime story dialogue', () => {
  // Design: the reference screenplay is a source format contract, not a prose
  // completeness guess. Draft proposals must declare cast before named speech.
  it('冒頭人物と場面・ト書き・話者付き台詞を持つ脚本を受け入れる', () => {
    expect(parseOrihimeScreenplay(screenplay)).toMatchObject({
      title: '図書館の約束', characters: [{ name: 'アキ' }, { name: 'ユイ' }], sceneCount: 1, dialogueCount: 2,
    });
  });
  it.each([
    ['人物一覧がない', screenplay.replace(/登場人物[\s\S]*?○/u, '○')],
    ['人物のプロフィールがない', screenplay.replace('・アキ（十七）　黒髪のボブで、紺色の制服を着ている。', '・アキ（十七）')],
    ['場面の時刻がない', screenplay.replace('○図書館（夕方）', '○図書館')],
    ['話者が不明', screenplay.replace('アキ「また明日、ここで会おう」', '「また明日、ここで会おう」')],
    ['人物一覧にない話者', screenplay.replace('アキ「また明日、ここで会おう」', 'ケン「また明日、ここで会おう」')],
    ['人物名が重複', screenplay.replace('・ユイ（十七）', '・アキ（十七）')],
    ['ト書きがない', screenplay.replace('　　　アキが紺色の制服の袖を直し、本を閉じる。', '')],
  ])('%sの場合は脚本入力の提案を拒否する', (_reason, draft) => {
    expect(() => parseOrihimeScreenplay(draft)).toThrow();
  });
  it('字下げト書き中の引用は話者不明の台詞と誤認しない', () => {
    expect(() => parseOrihimeScreenplay(screenplay.replace('本を閉じる。', '「出口」の看板を見る。'))).not.toThrow();
  });
  it('場面ごとに無言の描写を置けて、台詞の話者には心の声表記を使える', () => {
    const draft = screenplay.replace('アキ「', 'アキ（心の声）「') + '\n○廊下（夜）\n　　　足音が遠ざかる。';
    expect(parseOrihimeScreenplay(draft).sceneCount).toBe(2);
  });
  it('実質的な方向相談に四回答した後の方向選択は深掘りか脚本作成の二択になる', () => {
    const choices = [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }, { label: 'C', value: 'c' }, { label: 'D', value: 'd' }];
    expect(selectStoryChoices(choices, 'story_direction', { current_user_followups: [
      { value: '親友との信頼を深める' }, { value: '祭りの夜を舞台にする' },
      { value: '隠していた約束を明かす' }, { value: '最後は二人で帰る' },
    ] })).toEqual(STORY_CHECKPOINT_CHOICES);
  });
  it('空回答を方向性として水増しせず、昼や夜の一文字回答は有効な方向として数える', () => {
    const choices = [{ label: '対立を描く', value: 'conflict' }, { label: '約束を描く', value: 'promise' }];
    expect(selectStoryChoices(choices, 'story_direction', { current_user_followups: [
      { value: '' }, { value: '昼' }, { value: '夜' }, { value: '友情を深める' }, { value: '秘密を明かす' },
    ] })).toEqual(STORY_CHECKPOINT_CHOICES);
  });
  it.each([0, 2])('モデルが早期に区切りを求めても有効回答が%i件なら元の方向選択を続ける', answerCount => {
    const choices = [{ label: '対立を描く', value: 'conflict' }, { label: '約束を描く', value: 'promise' }];
    const followups = [{ value: '昼' }, { value: '親友との約束' }].slice(0, answerCount);
    expect(selectStoryChoices(choices, 'story_checkpoint', { current_user_followups: followups })).toEqual(choices);
  });
  it('キャラ設定や一般の質問には方向相談の二択を押し付けない', () => {
    const choices = [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }];
    for (const purpose of ['character_setup', 'general'] as const) {
      expect(selectStoryChoices(choices, purpose, { current_user_followups: [{}, {}, {}] })).toEqual(choices);
    }
  });
  it('深掘りを選んだ後は追加の相談を進め、四回答後に再び作成の区切りを提示する', () => {
    const choices = [{label:'対立を描く',value:'conflict'},{label:'約束を描く',value:'promise'}];
    const history = [{value:'親友との信頼'},{value:'祭りの夜'},{value:'秘密の約束'},{value:'二人で帰る'},
      {value:STORY_CHECKPOINT_CHOICES[0].value}];
    expect(selectStoryChoices(choices,'story_direction',{current_user_followups:history})).toEqual(choices);
    expect(selectStoryChoices(choices,'story_direction',{current_user_followups:[...history,{value:'conflict'}]})).toEqual(choices);
    expect(selectStoryChoices(choices,'story_direction',{current_user_followups:[...history,
      {value:'対立を強める'},{value:'約束を思い出す'},{value:'友達が助ける'},{value:'朝に仲直りする'}]})).toEqual(STORY_CHECKPOINT_CHOICES);
  });
  it('今の設定で作ると回答した後は同じ二択を繰り返さない', () => {
    const choices = [{ label: '名前を決める', value: 'name' }, { label: '外見を決める', value: 'appearance' }];
    expect(selectStoryChoices(choices, 'story_direction', { current_user_followups: [{ value: 'a' }, { value: STORY_CHECKPOINT_CHOICES[1].value }] })).toEqual(choices);
  });
  it('ユーザーが今すぐ作成を選んだ場合は回答数に関係なく元の作成フローを続ける', () => {
    const choices = [{ label: '脚本を作る', value: 'create-now' }];
    expect(selectStoryChoices(choices, 'story_checkpoint', { current_user_followups: [
      { value: STORY_CHECKPOINT_CHOICES[1].value },
    ] })).toEqual(choices);
  });
  it('Orihimeの返事だけの語尾を揃え、既存のコト！は重複しない', () => {
    expect(presentOrihimeMessage('一緒に決めよ、コト！')).toBe('一緒に決めよ、コト！');
    expect(presentOrihimeMessage('次は外見を決めよっか！')).toBe('次は外見を決めよっか、コト！');
    expect(screenplay).not.toContain('コト！');
  });
  it('ページ・コマ・作画指示を共通原稿パーサーの意味どおり保った脚本を受け入れる', () => {
    const commanded = screenplay.replace('○図書館（夕方）', [
      '===', '○図書館（夕方）', '#この場面は窓と二人を引きで見せる#',
    ].join('\n')).concat('\n---\n　　　二人が並んで図書館を出る。\nアキ「また明日」\n===');
    expect(parseOrihimeScreenplay(commanded)).toMatchObject({ title: '図書館の約束', sceneCount: 1, dialogueCount: 3 });
  });
});
