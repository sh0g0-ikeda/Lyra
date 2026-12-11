import { describe, expect, it } from 'vitest';
import { omitOrihimePageCountHints } from '../../../../src/services/agent/OrihimeStoryDialogue.js';

describe('Orihime page-count source boundary',()=>{
 it('本文相談では画面の初期推定ページ数を条件にしない',()=>{
  const source={story:{id:'episode',estimatedPages:4,storyFullDraft:'４ページという本を見つけた。'},related:{episodes:[{estimated_pages:4,title:'話'}]}};
  expect(omitOrihimePageCountHints(source)).toEqual({story:{id:'episode',storyFullDraft:'４ページという本を見つけた。'},related:{episodes:[{title:'話'}]}});
  expect(source.story.estimatedPages).toBe(4);
 });
 it('現在のページそのものや台詞に含む数字は消さない',()=>{
  expect(omitOrihimePageCountHints({pages:[{order:4,panel_count:6}],text:'4人で行く'})).toEqual({pages:[{order:4,panel_count:6}],text:'4人で行く'});
 });
});
