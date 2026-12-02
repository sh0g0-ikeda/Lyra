import { describe, expect, it } from 'vitest';
import { createOrihimeScenarioSvg, ORIHIME_SCENARIO_WIDTH, ORIHIME_SCENARIO_HEIGHT } from '../../../apps/web/src/orihime/scenarioPage.js';

// Spec §§2–5/8: one authored screenplay page; never rewrite, execute or clip text.
describe('ダウンロード用シナリオ1枚', () => {
  it('題名と本文を縦書き二段のA4縦1枚に配置する', () => {
    const svg = createOrihimeScenarioSvg('タイトル：月の駅\n作：作者\n○駅（夜）\n太郎「帰ろう」\n花子、うなずく。');
    expect(svg).toContain(`width="${ORIHIME_SCENARIO_WIDTH}" height="${ORIHIME_SCENARIO_HEIGHT}"`);
    expect(svg).toContain('writing-mode="vertical-rl"');
    expect(svg).toContain('月の駅');
    expect(svg).toContain('太郎「帰ろう」');
    expect(svg).not.toContain('作者');
    expect(svg).not.toContain('foreignObject');
  });
  it('長い本文を省略せず縮小し、悪意のある文字列もテキストにする', () => {
    const body = '○屋根裏（夜）\n太郎「<script>&こんにちは」\n'.repeat(200);
    const svg = createOrihimeScenarioSvg('タイトル：物語\n' + body);
    expect(svg).toContain('&lt;script&gt;&amp;');
    expect(svg).not.toContain('<script>');
    expect((svg.match(/こんにちは/gu) ?? []).length).toBe(200);
    expect(svg).not.toContain('…');
  });
  it('1枚に収まらない本文の場合に省略せず出力を中止する', () => {
    expect(() => createOrihimeScenarioSvg('本文'.repeat(100_000))).toThrow(/収まらない|長すぎ/);
  });
});
