import { describe, expect, it } from 'vitest';

import { createOrihimePrintHtml, hasScriptOverflow, OrihimePrintInputError } from '../../../apps/web/src/orihime/print.js';
import { parseOrihimeScreenplay } from '../../../apps/web/src/orihime/screenplay.js';

describe('Orihime exhibition printing', () => {
  const images = ['https://images.example.test/1.png', 'https://images.example.test/2.png', 'https://images.example.test/3.png', 'https://images.example.test/4.png'];

  it('脚本先頭の題名を取り出し、本文から題名と単独の作者表記だけを除く', () => {
    expect(parseOrihimeScreenplay('月と海\n作：山田花子\n\n波が寄せる。\n「帰ろう」')).toEqual({
      title: '月と海', body: '\n波が寄せる。\n「帰ろう」', filenameStem: '月と海',
    });
  });

  it('見出し形式の題名を取り出し、物語本文を改変しない', () => {
    expect(parseOrihimeScreenplay('タイトル：星の旅\n\n地の文 <b>そのまま</b>\n台詞「&」')).toMatchObject({
      title: '星の旅', body: '\n地の文 <b>そのまま</b>\n台詞「&」',
    });
    expect(parseOrihimeScreenplay('# 屋根裏の、ひみつ\n○屋根裏（夜）')).toMatchObject({title:'屋根裏の、ひみつ',body:'○屋根裏（夜）'});
    expect(parseOrihimeScreenplay('**タイトル**：屋根裏の、ひみつ\n\n本文。')).toMatchObject({title:'屋根裏の、ひみつ',body:'\n本文。'});
  });

  it('地の文・役名・場面見出しを題名として補わない', () => {
    expect(parseOrihimeScreenplay('夜の駅。\n\n彼は振り返った。').title).toBe('');
    expect(parseOrihimeScreenplay('【教室】\n\n朝のホームルーム').title).toBe('');
    expect(parseOrihimeScreenplay('太郎：\n「行こう」').title).toBe('');
  });

  it('A4縦の表面を縦長4枠の右開きで配置し、裏面を縦書き二段構成にする', () => {
    const html = createOrihimePrintHtml({ title: '織姫001', script: 'タイトル：本当の題名\n\n本文', imageUrls: images });
    expect(html).toContain('@page { size: A4 portrait; margin: 10mm; }');
    expect(html).toContain('width:190mm; height:276mm;');
    expect(html).toContain('data-page-number="1"');
    expect(html).toContain('.orihime-front .page-1 { right:0; top:0; }');
    expect(html).toContain('.orihime-front .page-2 { left:0; top:0; }');
    expect(html).toContain('.orihime-front .page-3 { right:0; bottom:0; }');
    expect(html).toContain('.orihime-front .page-4 { left:0; bottom:0; }');
    expect(html).toContain('writing-mode:vertical-rl');
    expect(html).toContain('orihime-script-band');
    expect(html).toContain('本当の題名');
    expect(html).not.toContain('織姫001');
  });

  it('表面では脚本の題名を漫画の上に安全に表示し、題名がなければ見出しを設けない', () => {
    const front = (script: string): string => createOrihimePrintHtml({title:'織姫001',script,imageUrls:images}).split('<main>')[1]!.split('</section>')[0]!;
    expect(front('タイトル：星と<月> & 海\n本文')).toMatch(/<h1[^>]*>星と&lt;月&gt; &amp; 海<\/h1>.*<figure/u);
    expect(front('○学校（昼）\n「おはよう」')).not.toMatch(/<h1|織姫001/u);
  });

  it('脚本と属性をエスケープし、安全でない画像URLを拒否する', () => {
    const html = createOrihimePrintHtml({ title: 'unused', script: 'タイトル：題\n<script>alert(1)</script>', imageUrls: images });
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(() => createOrihimePrintHtml({ title: 'x', script: '本文', imageUrls: ['javascript:alert(1)', ...images.slice(1)] })).toThrow(OrihimePrintInputError);
    expect(() => createOrihimePrintHtml({ title: 'x', script: '本文', imageUrls: images.slice(0, 3) })).toThrow(OrihimePrintInputError);
  });

  it('縦書きの横方向・縦方向いずれのオーバーフローも検知する', () => {
    expect(hasScriptOverflow([{ scrollWidth: 101, clientWidth: 100, scrollHeight: 80, clientHeight: 100 }])).toBe(true);
    expect(hasScriptOverflow([{ scrollWidth: 80, clientWidth: 100, scrollHeight: 101, clientHeight: 100 }])).toBe(true);
    expect(hasScriptOverflow([{ scrollWidth: 100, clientWidth: 100, scrollHeight: 100, clientHeight: 100 }])).toBe(false);
  });
});
