import { describe, expect, it } from 'vitest';
import type {
  EpisodePagePlanContext,
  EpisodePagePlanSuggestion,
} from '../../../../src/domain/types/page.js';
import { EPISODE_FULL_STORY_DRAFT_MAX_CHARS } from '../../../../src/domain/constants/generation.js';
import {
  buildEpisodeBeatPlanCompilerBrief,
  buildEpisodeBeatPlanSegmentCompilerBrief,
  buildEpisodeDetailContinuitySupplement,
  buildEpisodePlanAuditArtifacts,
  buildEpisodePlanAuditVisualSnapshot,
  buildEpisodePlanAuditBrief,
  buildEpisodePlanAuditCoverageCatalog,
  buildEpisodePlanSourceReviewForContext,
  detectDeterministicContinuityIssues,
  EpisodeBeatPlanCoverageError,
  hasCompletePageSourceMapping,
  validateEpisodeBeatPlanCoverage,
  validateEpisodeBeatPlanOutlineCoverage,
} from '../../../../src/services/page/EpisodePlanContinuity.js';
import type {
  EpisodeBeatPlan,
  EpisodeBeatPlanOutline,
} from '../../../../src/services/page/EpisodeBeatPlanCompiler.js';
import { buildEpisodeAuditCapacityFixture } from '../../../fixtures/episodeAuditCapacity.js';

const PAGE_COUNT = 32;
const PANELS_PER_PAGE = 20;
const DIALOGUE_LINES_PER_PANEL = 20;
const MAX_CONTINUITY_BRIEF_CHARS = 150_000;

describe('EpisodePlanContinuity', () => {
  it('監査visual snapshotは4文字以上の同一panel可視値だけを正規化して保持する', () => {
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1);
    suggestion.pages[0]!.panels = suggestion.pages[0]!.panels.slice(0, 1);
    const panel = suggestion.pages[0]!.panels[0]!;
    panel.situationText = ' 奏が  屋上庭園へ走る ';
    panel.composition = { ...panel.composition, compositionPrompt: '屋上庭園', customNote: '短い値' };
    panel.backgroundNote = '長廊下';

    const snapshot = buildEpisodePlanAuditVisualSnapshot(suggestion);
    panel.situationText = '変更後の本文';
    panel.composition = { ...panel.composition, compositionPrompt: '変更後の構図' };
    panel.backgroundNote = '変更後の背景';

    expect(snapshot).toEqual({ panels: [{
      pageId: suggestion.pages[0]!.pageId,
      panelOrder: panel.order,
      situationText: ['奏が 屋上庭園へ走る'],
      composition: ['屋上庭園'],
      backgroundNote: [],
    }] });
  });
  it('audits true dialogue counts, complete voice IDs and frame area before shortened visuals',()=>{
    const context=buildContext();const plan=buildBeatPlan();const suggestion=buildVerboseSuggestion();
    suggestion.pages=suggestion.pages.slice(0,1);suggestion.pages[0]!.panels=suggestion.pages[0]!.panels.slice(0,1);
    suggestion.pages[0]!.panels[0]!.dialogue=Array.from({length:5},(_,i)=>({entityId:'voice-id',text:`exact-${i}`,type:'thought',position:'right'}));
    expect(detectDeterministicContinuityIssues(suggestion)).toContainEqual(expect.objectContaining({code:'dialogue_density',severity:'error'}));
    const brief=buildEpisodePlanAuditBrief({context,plan,suggestion,language:'ja'});
    expect(brief).toContain('[TEXT DISTRIBUTION]');expect(brief).toContain('lines=5');
    expect(brief).toContain('p1.d5="exact-4"|thought:voice-id@right');
  });

  it('16ページ4コマの監査では完全台詞を正本にしてvisual要約へ重複させず全refを保持する', () => {
    // Capacity contract: COMPLETE DIALOGUE is the one exact authored dialogue body.
    const { context, plan, suggestion } = buildEpisodeAuditCapacityFixture();
    const artifacts = buildEpisodePlanAuditArtifacts({
      context,
      plan,
      suggestion,
      language: 'ja',
      sourceOwnedPageContext: true,
    });
    const brief = artifacts.compilerBrief;

    expect(brief.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
    for (const page of suggestion.pages) {
      expect(brief).toContain(`Page ${page.pageNumber} (${page.pageId})`);
      expect(brief).toContain(`鍵${page.pageNumber}を確認して扉${page.pageNumber}を開ける。`);
      expect(brief).toContain(`進行中の足音${page.pageNumber}は次のページまで続く。`);
      const catalogPage = artifacts.coverageCatalog.pages.find((candidate) => candidate.pageId === page.pageId);
      expect(catalogPage?.sources.some((source) => source.ref === 'source'
        && source.text.includes(`鍵${page.pageNumber}を確認して扉${page.pageNumber}を開ける。`))).toBe(true);
      for (const panel of page.panels) {
        const dialogue = panel.dialogue?.[0];
        expect(dialogue).toBeDefined();
        expect(brief.split(dialogue!.text).length - 1).toBe(1);
        expect(brief).toContain(`p${panel.order}.d1=${JSON.stringify(dialogue!.text)}|speech:10000000-0000-4000-8000-000000000001@right`);
        expect(catalogPage?.outputs).toContainEqual(expect.objectContaining({
          ref: `p${panel.order}.d1`,
          text: dialogue!.text,
        }));
        expect(brief).toContain(`p${panel.order}.s=`);
        expect(brief).toContain(`p${panel.order}.b=`);
        expect(brief).toContain(`p${panel.order}.c=`);
        expect(brief).toContain(`p${panel.order}.x=`);
        expect(brief).toContain(`p${panel.order}.n=`);
        expect(brief).toContain(`p${panel.order}.e=`);
      }
    }
    expect(brief).not.toMatch(/^  Panel \d+\|[^\n]*\|d=/mu);
    expect(artifacts.coverageCatalog.pages).toHaveLength(16);
    expect(artifacts.coverageCatalog.pages.every((page) => page.outputs.some((output) => output.ref === 'p1.d1'))).toBe(true);
    expect(artifacts.coverageCatalog.grounding).toBeDefined();
    expect(artifacts.coverageCatalog.grounding?.pages.every(
      (page) => page.authorities.some((authority) => authority.ref === 'page_source'),
    )).toBe(true);
    expect(artifacts.coverageCatalog.sourceReview).toBeUndefined();
    expect(brief).not.toContain('[SOURCE UNIT REVIEW - COMPLETE ORIGINAL SOURCE]');
    expect(brief.match(/\[COMPLETE ORIGINAL SOURCE WITH PAGE OWNERSHIP\]/gu)).toHaveLength(1);
    expect(brief.match(/\[PAGE-LOCAL ORIGINAL SOURCE\]/gu)).toHaveLength(16);
    expect(brief).not.toContain('[FULL STORY DRAFT - SOURCE DATA]');
  });

  it('source-owned監査のcanonical原文はglobal prefixと全page sliceをrawのまま連結できる', () => {
    // Source-owned audits reserve one canonical raw-source display: global prefix
    // followed by every exact page slice. The normal audit brief has no second
    // source-unit proof display.
    const context = buildContext();
    context.pages = context.pages.slice(0, 2);
    const exactGlobal = '  序文。\r\n';
    const exactPageOne = '1ページ目：開始する。  \r\n次の動作へ進む。\t\r\n';
    const exactPageTwo = '2ページ目：完了する。 \t';
    context.episode.storyFullDraft = exactGlobal + exactPageOne + exactPageTwo;
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 2);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 2).map((page) => ({
      ...page,
      panels: page.panels.slice(0, 1),
    }));

    const artifacts = buildEpisodePlanAuditArtifacts({
      context,
      plan,
      suggestion,
      language: 'ja',
      sourceOwnedPageContext: true,
    });
    const brief = artifacts.compilerBrief;

    expect(brief.match(/\[COMPLETE ORIGINAL SOURCE WITH PAGE OWNERSHIP\]/gu)).toHaveLength(1);
    expect(brief).not.toContain('[FULL STORY DRAFT - SOURCE DATA]');
    expect(brief.match(/\[PAGE-LOCAL ORIGINAL SOURCE\]/gu)).toHaveLength(2);
    expect(readCanonicalSourceBlock(brief, 'GLOBAL ORIGINAL SOURCE')).toBe(exactGlobal);
    expect(readCanonicalPageSourceBlock(brief, 1, pageId(1))).toBe(exactPageOne);
    expect(readCanonicalPageSourceBlock(brief, 2, pageId(2))).toBe(exactPageTwo);
    expect(
      readCanonicalSourceBlock(brief, 'GLOBAL ORIGINAL SOURCE')
      + readCanonicalPageSourceBlock(brief, 1, pageId(1))
      + readCanonicalPageSourceBlock(brief, 2, pageId(2)),
    ).toBe(context.episode.storyFullDraft);

    const firstCatalogPage = artifacts.coverageCatalog.pages[0]!;
    expect(firstCatalogPage.sources).toHaveLength(1);
    const displayedSourceText = firstCatalogPage.sources[0]!.text;
    expect(brief).toContain(displayedSourceText);
    expect(displayedSourceText).toContain(exactPageOne);
    expect(displayedSourceText).toContain(exactPageTwo);
    expect(displayedSourceText).toContain('次の動作へ進む');
    expect(displayedSourceText).not.toContain('動作へ進む。\t\r\n2ページ目');
    expect(brief).toContain(exactPageOne);
    expect(artifacts.coverageCatalog.grounding?.pages[0]?.authorities)
      .toContainEqual({ ref: 'global_source', text: exactGlobal, kind: 'original_global' });
    expect(artifacts.coverageCatalog.grounding?.pages[0]?.authorities)
      .toContainEqual({ ref: 'page_source', text: exactPageOne, kind: 'original_page' });
    expect(artifacts.coverageCatalog.grounding?.pages[1]).toEqual(expect.objectContaining({
      pageId: pageId(2),
      authorities: expect.arrayContaining([
        { ref: 'page_source', text: exactPageTwo, kind: 'original_page' },
      ]),
      outputs: expect.arrayContaining([expect.objectContaining({ ref: 'p1.s' })]),
    }));
  });

  it.each([
    ['missing', (pages: EpisodePagePlanSuggestion['pages']) => pages.slice(0, 1)],
    ['duplicate', (pages: EpisodePagePlanSuggestion['pages']) => [pages[0]!, pages[0]!]],
    ['unknown', (pages: EpisodePagePlanSuggestion['pages']) => [
      pages[0]!,
      { ...pages[1]!, pageId: '00000000-0000-4000-8000-999999999999' },
    ]],
  ])('source-owned監査は%s draft page setをprovider送信前に拒否する', (_case, mutatePages) => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 2);
    context.episode.storyFullDraft = '1ページ目：開始する。\n2ページ目：完了する。';
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 2);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = mutatePages(suggestion.pages.slice(0, 2));

    expect(() => buildEpisodePlanAuditArtifacts({
      context,
      plan,
      suggestion,
      language: 'ja',
      sourceOwnedPageContext: true,
    })).toThrow('Source-owned episode audit requires an exact one-to-one draft page set');
  });

  it('source-owned監査でも原文8k上限を超える入力はcanonical表示前に拒否する', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    context.episode.storyFullDraft = `1ページ目：${'原'.repeat(EPISODE_FULL_STORY_DRAFT_MAX_CHARS)}`;
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1);

    expect(() => buildEpisodePlanAuditArtifacts({
      context,
      plan,
      suggestion,
      language: 'ja',
      sourceOwnedPageContext: true,
    })).toThrow('Episode full story draft exceeds the prompt source limit');
  });

  it('coverage catalogは原作sourceと実panel出力だけを短いrefで列挙する', () => {
    const context = buildContext();
    const plan = buildBeatPlan();
    const suggestion = buildVerboseSuggestion();
    context.pages = context.pages.slice(0, 1);
    plan.pages = plan.pages.slice(0, 1);
    suggestion.pages = suggestion.pages.slice(0, 1);
    suggestion.pages[0]!.panels = suggestion.pages[0]!.panels.slice(0, 1);
    suggestion.pages[0]!.panels[0]!.dialogue = suggestion.pages[0]!.panels[0]!.dialogue?.slice(0, 1);
    const catalog = buildEpisodePlanAuditCoverageCatalog({ context, plan, suggestion });

    expect(catalog.pages).toHaveLength(1);
    expect(catalog.pages[0]?.sources.map((source) => source.ref)).toEqual(['source', 'ledger']);
    expect(catalog.pages[0]?.outputs.length).toBeGreaterThan(0);
    expect(catalog.pages[0]?.outputs.every((output) => output.panelOrder !== null)).toBe(true);
    expect(catalog.pages[0]?.outputs.some((output) => output.ref.startsWith('page.'))).toBe(false);
    const brief = buildEpisodePlanAuditBrief({ context, plan, suggestion, language: 'ja' });
    expect(brief).toContain('[COMPLETE DIALOGUE]');
    expect(brief).not.toContain('source_coverage');
  });

  it('監査表示の空白正規化をvisual・dialogueとcoverage catalogで共有する', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    context.episode.storyFullDraft = '原作の改行は\n  そのまま保持する。';
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    plan.pages[0]!.storyBeats = ['再び\n   押す'];
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1);
    suggestion.pages[0]!.panels = [{
      order: 1,
      situationText: '再び\n   押す',
      backgroundNote: '雨\t\tの   港',
      composition: {
        source: 'custom',
        compositionPrompt: '扉を\r\n  中央へ置く',
        customNote: '暗部を   保つ',
      },
      panelNotes: '動作を\n 継続',
      dialogue: [{
        entityId: null,
        text: 'もう一度\n   押す',
        type: 'narration',
        position: 'top',
      }],
      entities: [],
    }];

    const artifacts = buildEpisodePlanAuditArtifacts({ context, plan, suggestion, language: 'ja' });
    const page = artifacts.coverageCatalog.pages[0];

    expect(artifacts.compilerBrief).toContain('p1.s="再び 押す"');
    expect(artifacts.compilerBrief).toContain('p1.b="雨 の 港"');
    expect(artifacts.compilerBrief).toContain('p1.c="扉を 中央へ置く"');
    expect(artifacts.compilerBrief).toContain('p1.x="暗部を 保つ"');
    expect(artifacts.compilerBrief).toContain('p1.n="動作を 継続"');
    expect(artifacts.compilerBrief).toContain('p1.d1="もう一度 押す"');
    expect(artifacts.compilerBrief).toContain('narrator label below is the display alias for entity_id=null');
    expect(artifacts.compilerBrief).not.toContain('source_quote');
    expect(page?.outputs).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: 'p1.s', text: '再び 押す' }),
      expect.objectContaining({ ref: 'p1.b', text: '雨 の 港' }),
      expect.objectContaining({ ref: 'p1.c', text: '扉を 中央へ置く' }),
      expect.objectContaining({ ref: 'p1.x', text: '暗部を 保つ' }),
      expect.objectContaining({ ref: 'p1.n', text: '動作を 継続' }),
      expect.objectContaining({ ref: 'p1.d1', text: 'もう一度 押す' }),
    ]));
    expect(artifacts.compilerBrief).toContain(context.episode.storyFullDraft);
    expect(page?.sources.find((source) => source.ref === 'source')?.text)
      .toContain(context.episode.storyFullDraft);
    const ledger = page?.sources.find((source) => source.ref === 'ledger')?.text;
    expect(ledger).toContain('beats=再び 押す');
    expect(artifacts.compilerBrief).toContain(ledger);
    expect(suggestion.pages[0]?.panels[0]?.dialogue?.[0]?.text).toBe('もう一度\n   押す');
    expect(context.episode.storyFullDraft).toBe('原作の改行は\n  そのまま保持する。');
  });

  it('動的budgetで切り詰めたvisualはsynthetic ellipsisをcatalogへ入れない', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1);
    suggestion.pages[0]!.panels = suggestion.pages[0]!.panels.slice(0, 1);
    suggestion.pages[0]!.panels[0]!.dialogue = [];

    const artifacts = buildEpisodePlanAuditArtifacts({ context, plan, suggestion, language: 'ja' });
    const situation = artifacts.coverageCatalog.pages[0]?.outputs.find(
      (output) => output.ref === 'p1.s',
    );

    expect(situation?.text.endsWith('...')).toBe(false);
    expect(artifacts.compilerBrief).toContain(`p1.s="${situation?.text}"…`);
    expect(situation?.text).not.toContain('固有の状況'.repeat(300));
  });

  it('切り詰めていない実fieldのliteral ellipsisはcatalogに保持する', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1);
    suggestion.pages[0]!.panels = [{
      order: 1,
      situationText: '扉を閉じる...',
      dialogue: [],
      entities: [],
    }];

    const artifacts = buildEpisodePlanAuditArtifacts({ context, plan, suggestion, language: 'ja' });
    const situation = artifacts.coverageCatalog.pages[0]?.outputs.find(
      (output) => output.ref === 'p1.s',
    );

    expect(situation?.text).toBe('扉を閉じる...');
    expect(artifacts.compilerBrief).toContain('p1.s="扉を閉じる..."|');
  });

  it('直接ref・短い台詞の非引用注記・literal ellipsisを同じartifactで示す', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1);
    suggestion.pages[0]!.panels = [{
      order: 3,
      situationText: '扉を閉じる...',
      dialogue: [{ entityId: null, type: 'narration', position: 'right', text: '届いた' }],
      entities: [],
    }];

    const artifacts = buildEpisodePlanAuditArtifacts({ context, plan, suggestion, language: 'ja' });
    const outputs = artifacts.coverageCatalog.pages[0]?.outputs ?? [];
    const panelLine = artifacts.compilerBrief.split('\n').find((line) => line.includes('Panel 3'));

    expect(panelLine).toContain('p3.s="扉を閉じる..."');
    expect(panelLine?.length).toBeLessThanOrEqual(702);
    expect(artifacts.compilerBrief).toContain('p3.d1="届いた" (not citable: fewer than 4 characters)');
    expect(artifacts.compilerBrief).not.toContain('source_ref=');
    expect(artifacts.compilerBrief).not.toContain('issue_grounding');
    expect(outputs).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: 'p3.s', text: '扉を閉じる...' }),
      expect.objectContaining({ ref: 'p3.d1', text: '届いた' }),
    ]));
    expect(suggestion.pages[0]?.panels[0]?.dialogue?.[0]?.text).toBe('届いた');
  });

  it('JSON escape後の直接ref表示も各panel 700文字と全体150k以内へ切り詰める', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 6);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 6);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 6).map((page) => ({
      ...page,
      panels: page.panels.slice(0, 20).map((panel) => ({
        ...panel,
        situationText: `状況${'"\\'.repeat(500)}`,
        backgroundNote: `背景${'"\\'.repeat(500)}`,
        composition: {
          source: 'custom' as const,
          compositionPrompt: `構図${'"\\'.repeat(500)}`,
          customNote: `演出${'"\\'.repeat(500)}`,
        },
        panelNotes: `注記${'"\\'.repeat(500)}`,
        dialogue: [],
        entities: [],
      })),
    }));

    const artifacts = buildEpisodePlanAuditArtifacts({ context, plan, suggestion, language: 'ja' });
    const panelLines = artifacts.compilerBrief.split('\n').filter((line) => /^  Panel \d+\|/u.test(line));

    expect(artifacts.compilerBrief.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
    expect(panelLines).toHaveLength(120);
    expect(panelLines.every((line) => line.length <= 702)).toBe(true);
    expect(artifacts.coverageCatalog.pages.flatMap((page) => page.outputs)
      .every((output) => !output.text.endsWith('…'))).toBe(true);
    expect(suggestion.pages[0]?.panels[0]?.situationText).toBe(`状況${'"\\'.repeat(500)}`);
  });

  it('監査 brief は全15ページで所有台帳と実パネルを同じページ entry に並べる', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 15);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 15);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 15).map((page) => ({
      ...page,
      panels: [{
        order: 1,
        situationText: `実パネル-${page.pageNumber}`,
        dialogue: [],
        entities: [],
      }],
    }));

    for (const page of plan.pages) {
      page.storyBeats = [`所有出来事-${page.pageNumber}`];
      page.newInformation = [`新情報-${page.pageNumber}`];
      page.textPlan = {
        requiredTextBeats: [`必須テキスト-${page.pageNumber}`],
        visualOnlyBeats: [`必須映像-${page.pageNumber}`],
        densityReason: `密度理由-${page.pageNumber}`,
      };
    }

    const brief = buildEpisodePlanAuditBrief({ context, plan, suggestion, language: 'ja' });
    const compiledDraft = brief.slice(
      brief.indexOf('[COMPILED EPISODE DRAFT]'),
      brief.indexOf('[TEXT DISTRIBUTION]'),
    );

    for (const page of plan.pages) {
      const header = `Page ${page.pageNumber} (${page.pageId})`;
      const nextPage = plan.pages.find((candidate) => candidate.pageNumber === page.pageNumber + 1);
      const start = compiledDraft.indexOf(header);
      const end = nextPage === undefined
        ? compiledDraft.length
        : compiledDraft.indexOf(`Page ${nextPage.pageNumber} (${nextPage.pageId})`, start + header.length);
      const pageEntry = compiledDraft.slice(start, end);

      expect(start).toBeGreaterThanOrEqual(0);
      expect(pageEntry).toContain(`owner_page_id=${page.pageId}`);
      expect(pageEntry).toContain(`story_beats=所有出来事-${page.pageNumber}`);
      expect(pageEntry).toContain(`new_information=新情報-${page.pageNumber}`);
      expect(pageEntry).toContain(`required_text=必須テキスト-${page.pageNumber}`);
      expect(pageEntry).toContain(`visual_only=必須映像-${page.pageNumber}`);
      expect(pageEntry).toContain(`Panel 1`);
    }
    expect(brief.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
  });

  it('全話台帳 brief にページ容量とシーン内のキャラ状態を含める', () => {
    const context = buildContext();
    context.entities = [
      {
        id: '10000000-0000-4000-8000-000000000001',
        name: '春香',
        entityType: 'character',
        freeDescription: null,
        promptSupplement: null,
        structuredFields: {},
      },
    ];
    context.scenes = [
      {
        id: '20000000-0000-4000-8000-000000000001',
        order: 1,
        location: '駅前',
        time: '夕方',
        atmosphere: '緊迫',
        involvedEntityIds: ['10000000-0000-4000-8000-000000000001'],
        entityStates: [
          {
            entityId: '10000000-0000-4000-8000-000000000001',
            stateId: '30000000-0000-4000-8000-000000000001',
            costumeNote: '制服',
            costumeRefId: null,
            conditionNote: '左頬に新しい傷がある',
            hairNote: null,
            expressionDefault: '痛みをこらえる',
            extraNote: null,
          },
        ],
      },
    ];

    const brief = buildEpisodeBeatPlanCompilerBrief(context, 'ja');

    expect(brief).toContain(`Page 1 (${pageId(1)}) | frame_count=${PANELS_PER_PAGE}`);
    expect(brief).toContain('春香: costume=制服 / condition=左頬に新しい傷がある / expression=痛みをこらえる');
  });

  it('現在 chunk の所有情報は許可上限の最後の story beat まで保持する', () => {
    const context = buildContext();
    const plan = buildBeatPlan();
    const finalBeatMarker = 'CURRENT-OWNERSHIP-FINAL-BEAT';
    plan.pages[0]!.storyBeats = Array.from(
      { length: 8 },
      (_unused, index) => `${index + 1}:${'ページ固有の出来事'.repeat(18)}${index === 7 ? finalBeatMarker : ''}`,
    );

    const brief = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds: new Set([pageId(1)]),
      completedPages: [],
    });

    expect(brief).toContain(finalBeatMarker);
    expect(brief.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
  });

  it('明示page見出しの原文をbeat・detail・auditの同一pageへexactに補足する', () => {
    const context = buildContext();
    context.pages = [context.pages[8]!, context.pages[14]!];
    context.episode.storyFullDraft = [
      'タイトル：灯台への道',
      '9ページ目：扉を最初に押すが動かない。小石を取り除き、再び扉を押して暗い内部を見てから灯台へ入る。',
      '15ページ目：装置を十分に充電し、手を離しても点灯が続く。',
      '「一歩ずつでも、光にたどり着ける」。絵本を閉じて座る。',
      '本文中の「2ページ目：という本の見出し」はpage delimiterではない。',
    ].join('\n');
    const plan = buildBeatPlan();
    plan.pages = [plan.pages[8]!, plan.pages[14]!];
    plan.pages[0]!.storyBeats = ['小石を除けば入場可能になる。'];
    plan.pages[1]!.storyBeats = ['光を確認して座る。'];
    const outline = {
      pages: plan.pages.map((page) => ({
        pageId: page.pageId,
        pageNumber: page.pageNumber,
        storyAnchor: `page-${page.pageNumber}`,
        reservedTransition: `transition-${page.pageNumber}`,
      })),
    };
    const exactPage9 = '9ページ目：扉を最初に押すが動かない。小石を取り除き、再び扉を押して暗い内部を見てから灯台へ入る。';
    const exactPage15 = [
      '15ページ目：装置を十分に充電し、手を離しても点灯が続く。',
      '「一歩ずつでも、光にたどり着ける」。絵本を閉じて座る。',
      '本文中の「2ページ目：という本の見出し」はpage delimiterではない。',
    ].join('\n');

    const segment = buildEpisodeBeatPlanSegmentCompilerBrief({
      context,
      language: 'ja',
      outline,
      targetPages: [context.pages[0]!],
      completedPages: [],
    });
    const segmentLocal = section(segment, '[TARGET PAGE ORIGINAL SOURCE]', '[FUTURE RESERVED PAGES]');
    expect(segmentLocal).toContain(exactPage9);
    expect(segmentLocal).not.toContain(exactPage15);

    const detail = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds: new Set([pageId(9)]),
      completedPages: [],
    });
    const detailLocal = section(detail, '[CURRENT CHUNK ORIGINAL SOURCE]', '[CURRENT CHUNK OWNERSHIP]');
    expect(detailLocal).toContain(exactPage9);
    expect(detailLocal).not.toContain(exactPage15);
    expect(detail).toContain('the exact original source excerpt is the source of truth');

    const suggestion = buildVerboseSuggestion();
    suggestion.pages = [suggestion.pages[8]!, suggestion.pages[14]!].map((page) => ({
      ...page,
      panels: page.panels.slice(0, 1),
    }));
    const audit = buildEpisodePlanAuditBrief({ context, plan, suggestion, language: 'ja' });
    const page9Local = section(
      audit,
      `[PAGE-LOCAL ORIGINAL SOURCE] Page 9 (${pageId(9)})`,
      `Page 9 (${pageId(9)}) |`,
    );
    const page15Local = section(
      audit,
      `[PAGE-LOCAL ORIGINAL SOURCE] Page 15 (${pageId(15)})`,
      `Page 15 (${pageId(15)}) |`,
    );
    expect(page9Local).toContain(exactPage9);
    expect(page9Local).not.toContain(exactPage15);
    expect(page15Local).toContain(exactPage15);
    expect(page15Local).not.toContain(exactPage9);
    expect(audit.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
  });

  it('完全なpage原文ではgenerated beat台帳だけをdetail・repair・audit判断から除外する', () => {
    const context = buildContext();
    context.pages = [context.pages[0]!, context.pages[8]!, context.pages[14]!];
    context.entities = [{
      id: '10000000-0000-4000-8000-000000000001',
      name: 'ココ',
      entityType: 'character',
      freeDescription: '生成された人物要約',
      promptSupplement: null,
      structuredFields: {},
    }];
    context.scenes = [{
      id: '20000000-0000-4000-8000-000000000001',
      order: 1,
      location: '灯台',
      time: '夜',
      atmosphere: '静か',
      involvedEntityIds: ['10000000-0000-4000-8000-000000000001'],
      entityStates: [{
        entityId: '10000000-0000-4000-8000-000000000001',
        stateId: '30000000-0000-4000-8000-000000000001',
        costumeNote: '赤いスカーフ',
        costumeRefId: null,
        conditionNote: '首から外さない',
        hairNote: null,
        expressionDefault: null,
        extraNote: null,
      }],
    }];
    context.episode.storyFullDraft = [
      '1ページ目：帰港する船が灯台の光を航路の目印にして進む。',
      '9ページ目：扉を押すが動かず、小石を取り除き、もう一度押してから中へ入る。',
      '15ページ目：装置を十分に充電し、手を離しても灯りが続く。絵本を閉じて座る。',
    ].join('\n');
    const plan = buildBeatPlan();
    plan.pages = [plan.pages[0]!, plan.pages[8]!, plan.pages[14]!];
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = [suggestion.pages[0]!, suggestion.pages[8]!, suggestion.pages[14]!]
      .map((page) => ({ ...page, panels: page.panels.slice(0, 1) }));
    const currentPageIds = new Set(context.pages.map((page) => page.pageId));

    expect(hasCompletePageSourceMapping(context)).toBe(true);
    const detailBefore = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds,
      completedPages: [],
      sourceOwnedPageContext: true,
    });
    const repairBefore = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds,
      completedPages: [],
      currentDraftPages: suggestion.pages,
      repairIssues: [{
        code: 'source_omission',
        severity: 'error',
        pageIds: [pageId(9)],
        message: '再度押して入る動作がない。',
        repairInstruction: '原文順に戻す。',
      }],
      sourceOwnedPageContext: true,
    });
    const auditBefore = buildEpisodePlanAuditArtifacts({
      context,
      plan,
      suggestion,
      language: 'ja',
      sourceOwnedPageContext: true,
    });

    for (const page of plan.pages) {
      page.storyBeats = [`改変された生成beat-${page.pageNumber}`];
      page.entryState = `改変entry-${page.pageNumber}`;
      page.exitState = `改変exit-${page.pageNumber}`;
      page.newInformation = [`改変情報-${page.pageNumber}`];
      page.dialogueIntent = `改変会話-${page.pageNumber}`;
      page.handoff = `改変handoff-${page.pageNumber}`;
      page.textPlan = {
        requiredTextBeats: [`改変text-${page.pageNumber}`],
        visualOnlyBeats: [`改変visual-${page.pageNumber}`],
        densityReason: `改変density-${page.pageNumber}`,
      };
    }

    const detailAfter = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds,
      completedPages: [],
      sourceOwnedPageContext: true,
    });
    const auditAfter = buildEpisodePlanAuditArtifacts({
      context,
      plan,
      suggestion,
      language: 'ja',
      sourceOwnedPageContext: true,
    });

    expect(detailAfter).toBe(detailBefore);
    expect(auditAfter).toEqual(auditBefore);
    for (const value of [detailBefore, repairBefore, auditBefore.compilerBrief]) {
      expect(value).toContain('帰港する船が灯台の光を航路の目印にして進む');
      expect(value).toContain('小石を取り除き、もう一度押してから中へ入る');
      expect(value).toContain('十分に充電し、手を離しても灯りが続く。絵本を閉じて座る');
      expect(value).not.toContain('[GLOBAL EPISODE LEDGER]');
      expect(value).not.toContain('[CURRENT CHUNK OWNERSHIP]');
      expect(value).not.toContain('[FUTURE RESERVED BEATS]');
    }
    expect(repairBefore).toContain('[CURRENT CHUNK DRAFT TO REPAIR]');
    expect(auditBefore.coverageCatalog.pages.every(
      (page) => page.sources.map((source) => source.ref).join(',') === 'source',
    )).toBe(true);
    const grounding = auditBefore.coverageCatalog.grounding;
    expect(grounding?.pages).toHaveLength(3);
    const pageNineAuthorities = grounding?.pages.find((page) => page.pageId === pageId(9))?.authorities;
    expect(pageNineAuthorities)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          ref: 'page_source',
          kind: 'original_page',
          text: expect.stringContaining('小石を取り除き、もう一度押してから中へ入る'),
        }),
        expect.objectContaining({ ref: 'source_context', kind: 'source_context' }),
      ]));
    expect(pageNineAuthorities)
      .not.toEqual(expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('改変された生成beat') }),
      ]));
    const sourceContext = pageNineAuthorities?.find((authority) => authority.ref === 'source_context')?.text;
    expect(sourceContext).toContain('[SCENES]');
    expect(sourceContext).toContain('condition=首から外さない');
    expect(sourceContext).not.toContain('[AVAILABLE ENTITIES]');
    expect(sourceContext).not.toContain('生成された人物要約');
    expect(sourceContext).not.toContain('[CHAPTER]');
    expect(sourceContext).not.toContain('[EPISODE STORY]');
    expect(sourceContext).not.toContain('旅の変化を描く');
    expect(auditBefore.compilerBrief).not.toContain('[SOURCE UNIT REVIEW - COMPLETE ORIGINAL SOURCE]');
    expect(auditBefore.coverageCatalog.sourceReview).toBeUndefined();
  });

  it('source-owned監査でも内部planが監査対象全ページを所有しない場合は拒否する', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 2);
    context.episode.storyFullDraft = '1ページ目：開始する。\n2ページ目：完了する。';
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 2).map((page) => ({
      ...page,
      panels: page.panels.slice(0, 1),
    }));

    expect(() => buildEpisodePlanAuditArtifacts({
      context,
      plan,
      suggestion,
      language: 'ja',
      sourceOwnedPageContext: true,
    })).toThrow('Episode audit is missing page ownership');
  });

  it('page原文対応が曖昧な場合はtrusted modeをOFFにしてlegacy台帳を維持する', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 2);
    context.episode.storyFullDraft = '1ページ目：一部だけ。';
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 2);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 2).map((page) => ({
      ...page,
      panels: page.panels.slice(0, 1),
    }));

    expect(hasCompletePageSourceMapping(context)).toBe(false);
    const detail = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds: new Set([pageId(1)]),
      completedPages: [],
      sourceOwnedPageContext: false,
    });
    const audit = buildEpisodePlanAuditArtifacts({
      context,
      plan,
      suggestion,
      language: 'ja',
      sourceOwnedPageContext: false,
    });

    expect(detail).toContain('[GLOBAL EPISODE LEDGER]');
    expect(detail).toContain('[CURRENT CHUNK OWNERSHIP]');
    expect(audit.compilerBrief).toContain('[GLOBAL EPISODE LEDGER]');
    expect(audit.coverageCatalog.pages[0]?.sources.map((source) => source.ref))
      .toEqual(['source', 'ledger']);
    expect(audit.coverageCatalog.sourceReview).toBeUndefined();
  });

  it('110page原文でreview表示予算を超える場合は部分unitを返さず全体fallbackする', () => {
    const context = buildContext();
    const pageTemplate = context.pages[0]!;
    context.pages = Array.from({ length: 110 }, (_, index) => ({
      ...pageTemplate,
      pageId: pageId(index + 1),
      pageNumber: index + 1,
    }));
    context.episode.storyFullDraft = context.pages.map((page) =>
      `${page.pageNumber}ページ目：原文の全節を確認する。`,
    ).join('\r\n');

    expect(hasCompletePageSourceMapping(context)).toBe(true);
    expect(buildEpisodePlanSourceReviewForContext(context)).toBeNull();
  });

  it('通常監査briefはsource unit reviewを表示せずcanonical原文を保持する', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    context.episode.storyFullDraft = `1ページ目：短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。短い事実。`;
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1).map((page) => ({
      ...page,
      panels: page.panels.slice(0, 1),
    }));

    const artifacts = buildEpisodePlanAuditArtifacts({
      context, plan, suggestion, language: 'ja', sourceOwnedPageContext: true,
    });
    expect(artifacts.coverageCatalog.sourceReview).toBeUndefined();
    expect(artifacts.compilerBrief).not.toContain('[SOURCE UNIT REVIEW - COMPLETE ORIGINAL SOURCE]');
    expect(artifacts.compilerBrief).toContain('[COMPLETE ORIGINAL SOURCE WITH PAGE OWNERSHIP]');
    expect(artifacts.compilerBrief).toContain('[PAGE-LOCAL ORIGINAL SOURCE] Page 1');
    expect(artifacts.compilerBrief).toContain(context.episode.storyFullDraft);
    expect(artifacts.compilerBrief).not.toContain('[FULL STORY DRAFT - SOURCE DATA]');
  });

  it('page見出し前の原文をtrimせずoriginal_global unitとauthorityへ保持する', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    context.episode.storyFullDraft = '  序文。\r\n1ページ目：扉を開ける。  ';
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1).map((page) => ({
      ...page, panels: page.panels.slice(0, 1),
    }));

    const artifacts = buildEpisodePlanAuditArtifacts({
      context, plan, suggestion, language: 'ja', sourceOwnedPageContext: true,
    });
    const sourceReview = buildEpisodePlanSourceReviewForContext(context);
    expect(sourceReview?.catalog.units[0]).toMatchObject({
      scope: 'global', pageId: null, sourceRef: 'global_source', start: 0, text: '  序文。\r\n',
    });
    expect(sourceReview?.catalog.units[1]).toMatchObject({
      scope: 'page', pageId: pageId(1), sourceRef: 'page_source', start: 0,
    });
    expect(artifacts.coverageCatalog.sourceReview).toBeUndefined();
    expect(artifacts.coverageCatalog.grounding?.pages[0]?.authorities).toContainEqual({
      ref: 'global_source', text: '  序文。\r\n', kind: 'original_global',
    });
  });

  it('曖昧なpage見出しでは局所補足を全体OFFにして旧FULL STORY全文を保持する', () => {
    const variants = [
      '見出しのない原文。',
      '1ページ目：開始。\n1ページ目：重複。',
      '1ページ目：開始。\n3ページ目：未知。',
      '2ページ目：後半。\n1ページ目：前半。',
      '1ページ目：一部だけ。',
    ];
    for (const storyFullDraft of variants) {
      const context = buildContext();
      context.pages = context.pages.slice(0, 2);
      context.episode.storyFullDraft = storyFullDraft;
      const plan = buildBeatPlan();
      plan.pages = plan.pages.slice(0, 2);
      const suggestion = buildVerboseSuggestion();
      suggestion.pages = suggestion.pages.slice(0, 2);
      const sourceBrief = buildEpisodeBeatPlanCompilerBrief(context, 'ja');
      const detail = buildEpisodeDetailContinuitySupplement({
        context,
        plan,
        currentPageIds: new Set([pageId(1)]),
        completedPages: [],
      });

      expect(sourceBrief).toContain(storyFullDraft);
      expect(detail).not.toContain('[CURRENT CHUNK ORIGINAL SOURCE]');

      expect(() => buildEpisodePlanAuditArtifacts({
        context,
        plan,
        suggestion,
        language: 'ja',
        sourceOwnedPageContext: true,
      })).toThrow('Source-owned page context requires a complete original source mapping');
    }

    const duplicateContext = buildContext();
    duplicateContext.pages = duplicateContext.pages.slice(0, 2);
    duplicateContext.pages[1] = { ...duplicateContext.pages[1]!, pageNumber: 1 };
    duplicateContext.episode.storyFullDraft = '1ページ目：最初。\n1ページ目：重複。';
    const duplicatePlan = buildBeatPlan();
    duplicatePlan.pages = duplicatePlan.pages.slice(0, 2);
    const duplicateDetail = buildEpisodeDetailContinuitySupplement({
      context: duplicateContext,
      plan: duplicatePlan,
      currentPageIds: new Set([pageId(1)]),
      completedPages: [],
    });
    expect(duplicateDetail).not.toContain('[CURRENT CHUNK ORIGINAL SOURCE]');
  });

  it('page-local原文はraw CRLFと末尾空白を保持し先頭indent見出しを適格化しない', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 2);
    const exactPage1 = '1ページ目：開始する。  \r\n次の動作へ進む。\t\r\n';
    context.episode.storyFullDraft = `前書き\r\n${exactPage1}2ページ目：完了する。 \t`;
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 2);
    const detail = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds: new Set([pageId(1)]),
      completedPages: [],
    });
    const local = section(detail, '[CURRENT CHUNK ORIGINAL SOURCE]', '[CURRENT CHUNK OWNERSHIP]');
    expect(local).toContain(exactPage1);

    context.episode.storyFullDraft = '  1ページ目：indentされた開始。\r\n2ページ目：完了。';
    const indented = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds: new Set([pageId(1)]),
      completedPages: [],
    });
    expect(indented).not.toContain('[CURRENT CHUNK ORIGINAL SOURCE]');
  });

  it('repairでもpage-local原文を保持しaudit最大budgetでは局所補足をall-or-noneにする', () => {
    const context = buildContext();
    context.episode.storyFullDraft = context.pages
      .map((page) => `${page.pageNumber}ページ目：${`原文-${page.pageNumber}-`.repeat(24)}`)
      .join('\n');
    const plan = buildBeatPlan();
    const suggestion = buildVerboseSuggestion();
    const currentDraftPages = suggestion.pages.slice(-3);
    const currentPageIds = new Set(currentDraftPages.map((page) => page.pageId));
    const repair = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds,
      completedPages: suggestion.pages.filter((page) => !currentPageIds.has(page.pageId)),
      currentDraftPages,
      repairIssues: [{
        code: 'source_omission',
        severity: 'error',
        pageIds: [pageId(PAGE_COUNT)],
        message: '原文の完了動作がない。',
        repairInstruction: '原文どおり最後まで描く。',
      }],
    });
    const repairLocal = section(repair, '[CURRENT CHUNK ORIGINAL SOURCE]', '[CURRENT CHUNK OWNERSHIP]');
    expect(repairLocal).toContain(`${PAGE_COUNT}ページ目：原文-${PAGE_COUNT}-`);
    expect(repairLocal).not.toContain('1ページ目：原文-1-');

    for (const page of suggestion.pages) {
      page.panels = page.panels.slice(0, 8);
      for (const panel of page.panels) {
        panel.dialogue = [{
          entityId: null,
          type: 'narration',
          position: 'right',
          text: `完全台詞-${page.pageNumber}-${panel.order}`,
        }];
      }
    }
    const audit = buildEpisodePlanAuditBrief({ context, plan, suggestion, language: 'ja' });
    const localSourceCount = audit.match(/\[PAGE-LOCAL ORIGINAL SOURCE\]/gu)?.length ?? 0;
    expect([0, PAGE_COUNT]).toContain(localSourceCount);
    expect(audit).toContain(`p8.d1="完全台詞-${PAGE_COUNT}-8"`);
    expect(audit.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
  }, 20_000);

  it('同じページ内でも重複した story beat を台帳として採用しない', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    plan.pages[0]!.storyBeats = [
      '主人公が閉ざされた扉を初めて発見する。',
      '主人公が閉ざされた扉を初めて発見する。',
    ];

    expect(() => validateEpisodeBeatPlanCoverage(context, plan)).toThrow(
      'duplicate story beat',
    );
  });

  it.each([
    [
      'missing_page',
      (plan: EpisodeBeatPlan): void => { plan.pages = plan.pages.slice(0, 2); },
    ],
    [
      'duplicate_page',
      (plan: EpisodeBeatPlan): void => { plan.pages = [plan.pages[0]!, plan.pages[0]!, plan.pages[2]!]; },
    ],
    [
      'foreign_page',
      (plan: EpisodeBeatPlan): void => { plan.pages[1] = { ...plan.pages[1]!, pageId: pageId(99) }; },
    ],
    [
      'page_number_mismatch',
      (plan: EpisodeBeatPlan): void => { plan.pages[1] = { ...plan.pages[1]!, pageNumber: 99 }; },
    ],
  ] as const)('beat planのページcoverage違反を専用エラーの%sとして分類する', (reason, mutate) => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 3);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 3);
    mutate(plan);

    const error = captureError(() => validateEpisodeBeatPlanCoverage(context, plan));

    expect(error).toBeInstanceOf(EpisodeBeatPlanCoverageError);
    expect((error as EpisodeBeatPlanCoverageError).reason).toBe(reason);
    expect(error.message).toBe(
      'Episode beat plan must assign every existing page exactly once with its current page number',
    );
  });

  it('有効なID同士でもページ番号を交差させたbeat planを番号不一致として拒否する', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 2);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 2);
    plan.pages = [
      { ...plan.pages[0]!, pageNumber: 2 },
      { ...plan.pages[1]!, pageNumber: 1 },
    ];

    const error = captureError(() => validateEpisodeBeatPlanCoverage(context, plan));

    expect(error).toBeInstanceOf(EpisodeBeatPlanCoverageError);
    expect((error as EpisodeBeatPlanCoverageError).reason).toBe('page_number_mismatch');
  });

  it('既存ページのIDと番号が正しければbeat planの配列順は問わない', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 3);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 3).reverse();

    expect(() => validateEpisodeBeatPlanCoverage(context, plan)).not.toThrow();
  });

  it('重複story beatはページcoverage専用エラーとして扱わない', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    plan.pages[0]!.storyBeats = [
      '主人公が閉ざされた扉を初めて発見する。',
      '主人公が閉ざされた扉を初めて発見する。',
    ];

    const error = captureError(() => validateEpisodeBeatPlanCoverage(context, plan));

    expect(error).not.toBeInstanceOf(EpisodeBeatPlanCoverageError);
    expect(error.message).toContain('duplicate story beat');
  });

  it('outlineのページcoverage違反も既存メッセージを保った専用エラーにする', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 2);
    const outline: EpisodeBeatPlanOutline = {
      pages: context.pages.map((page) => ({
        pageId: page.pageId,
        pageNumber: page.pageNumber,
        storyAnchor: `Page ${page.pageNumber}`,
        reservedTransition: `Next ${page.pageNumber}`,
      })),
    };
    outline.pages[1] = { ...outline.pages[1]!, pageNumber: 99 };

    const error = captureError(() => validateEpisodeBeatPlanOutlineCoverage(context, outline));

    expect(error).toBeInstanceOf(EpisodeBeatPlanCoverageError);
    expect((error as EpisodeBeatPlanCoverageError).reason).toBe('page_number_mismatch');
    expect(error.message).toBe(
      'Episode beat plan outline must assign every existing page exactly once with its current page number',
    );
  });

  it('最大構成でも監査 brief を上限内に収めつつ全ページを残す', () => {
    const context = buildContext();
    const plan = buildBeatPlan();
    const suggestion = buildVerboseSuggestion();

    expect(()=>buildEpisodePlanAuditBrief({context,plan,suggestion,language:'ja'})).toThrow('complete dialogue');
    for(const page of suggestion.pages) { page.panels=page.panels.slice(0,8); for(const panel of page.panels) panel.dialogue=[{entityId:null,type:'narration',position:'right',text:`page-${page.pageNumber}-panel-${panel.order}`}]; }
    const brief = buildEpisodePlanAuditBrief({
      context,
      plan,
      suggestion,
      language: 'ja',
    });

    expect(brief.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
    expect(briefContainsPage(brief, 1)).toBe(true);
    expect(briefContainsPage(brief, PAGE_COUNT)).toBe(true);
    expect(brief).toContain(`Panel 8`);
  }, 20_000);

  it('局所台帳の追加分だけが上限を超える場合は旧必須情報を保って補足だけを省く', () => {
    const context = buildContext();
    const sourceEndMarker = 'FULL-SOURCE-END-MARKER';
    context.episode.storyFullDraft = `FULL-SOURCE-BEGIN-${'原文'.repeat(3_970)}-${sourceEndMarker}`;
    const plan = buildBeatPlan();
    const suggestion = buildVerboseSuggestion();
    const finalDialogueMarker = 'FINAL-COMPLETE-DIALOGUE-MARKER';
    for (const page of suggestion.pages) {
      page.panels = page.panels.slice(0, 8);
      for (const panel of page.panels) {
        const isFinal = page.pageNumber === PAGE_COUNT && panel.order === 8;
        panel.dialogue = [{
          entityId: null,
          type: 'narration',
          position: 'right',
          text: `${isFinal ? finalDialogueMarker : 'BOUNDARY-DIALOGUE'}-${page.pageNumber}-${panel.order}-${'情報'.repeat(30)}`,
        }];
      }
    }

    const brief = buildEpisodePlanAuditBrief({ context, plan, suggestion, language: 'ja' });
    const compiledDraft = brief.slice(
      brief.indexOf('[COMPILED EPISODE DRAFT]'),
      brief.indexOf('[TEXT DISTRIBUTION]'),
    );

    expect(brief.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
    expect(brief).toContain(sourceEndMarker);
    expect(brief).toContain('[GLOBAL EPISODE LEDGER]');
    expect(brief).toContain(finalDialogueMarker);
    expect(brief).toContain('[TEXT DISTRIBUTION]');
    expect(briefContainsPage(compiledDraft, 1)).toBe(true);
    expect(briefContainsPage(compiledDraft, PAGE_COUNT)).toBe(true);
    expect(compiledDraft).not.toContain('owner_page_id=');
  }, 20_000);

  it('proof表示を除いた上限付近でも主体属性と構図・演出メモを安全上限内へ収める', () => {
    const entityId = '10000000-0000-4000-8000-000000000001';
    const context = buildContext();
    context.entities = [
      {
        id: entityId,
        name: '春香',
        entityType: 'character',
        freeDescription: null,
        promptSupplement: null,
        structuredFields: {},
      },
    ];
    const plan = buildBeatPlan();
    const suggestion = buildVerboseSuggestion();
    for (const page of suggestion.pages) {
      page.panels = page.panels.slice(0, 8);
      for (const panel of page.panels) {
        const marker = `${page.pageNumber}-${panel.order}`;
        panel.dialogue = [{
          entityId: null,
          type: 'narration',
          position: 'right',
          text: `台詞${marker}:${'固有の説明'.repeat(8)}`,
        }];
        panel.composition = {
          source: 'custom',
          galleryItemId: null,
          shotType: 'wide',
          angle: 'front',
          compositionPrompt: `外景${marker}:建物全体と港を遠景で見せる。`,
          customNote: `演出${marker}:人物を画面に出さない。`,
        };
        panel.panelNotes = `継続${marker}:作業は室内で続いている。`;
        panel.entities = [{
          entityId,
          role: 'primary',
          expression: 'determined',
          customExpression: null,
          action: 'custom',
          customAction: 'ハンドルを一定速度で回し続ける',
          position: 'center',
          facingDirection: 'front',
          effectNote: null,
          stateId: null,
        }];
      }
    }

    const brief = buildEpisodePlanAuditBrief({ context, plan, suggestion, language: 'ja' });
    expect(brief.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
    expect(brief).toContain('[COMPLETE DIALOGUE]');
    expect(brief).toContain('ハンドルを一定速度で回し続ける');
    expect(brief).not.toContain('source_coverage');
  }, 20_000);

  it('監査 brief は UUID ではなくキャラ名で登場人物と話者を識別できる', () => {
    const entityId = '10000000-0000-4000-8000-000000000001';
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    context.entities = [
      {
        id: entityId,
        name: '司カサネ',
        entityType: 'character',
        freeDescription: null,
        promptSupplement: null,
        structuredFields: {},
      },
    ];
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1);
    suggestion.pages[0]!.panels = [
      {
        order: 1,
        situationText: '司カサネが窓辺で手紙を開く。',
        dialogue: [
          {
            entityId,
            type: 'speech',
            position: 'right',
            text: 'これは私に届いた手紙だ。',
          },
        ],
        entities: [
          {
            entityId,
            role: 'primary',
            expression: 'surprised',
            customExpression: null,
            action: 'custom',
            customAction: '手紙を開く',
            position: 'right',
            facingDirection: 'three_quarter_left',
            effectNote: null,
            stateId: null,
          },
        ],
      },
    ];

    const brief = buildEpisodePlanAuditBrief({ context, plan, suggestion, language: 'ja' });

    expect(brief).toContain('p1.e="司カサネ');
    expect(brief).toContain('p1.d1="これは私に届いた手紙だ。"');
  });

  it('監査 brief は構図と演出メモ、可視主体の役割・動作・位置、off-panel 話者を保持する', () => {
    const entityId = '10000000-0000-4000-8000-000000000001';
    const context = buildContext();
    context.pages = context.pages.slice(0, 1);
    context.entities = [
      {
        id: entityId,
        name: '春香',
        entityType: 'character',
        freeDescription: null,
        promptSupplement: null,
        structuredFields: {},
      },
    ];
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 1);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 1);
    suggestion.pages[0]!.panels = [
      {
        order: 1,
        panelRole: 'establish',
        situationText: '建物の外観と港を遠景で見せる。',
        composition: {
          source: 'custom',
          galleryItemId: null,
          shotType: 'wide',
          angle: 'bird_eye',
          compositionPrompt: '建物の外から港までを広く見渡す。',
          customNote: '人物ではなく建物と光を主役にする。',
        },
        panelNotes: '直前の人物は建物内で作業を続けている。',
        backgroundNote: '夕暮れの港。',
        entities: [
          {
            entityId,
            role: 'primary',
            expression: 'calm',
            customExpression: null,
            action: 'standing_firm',
            customAction: null,
            position: 'center',
            facingDirection: 'front',
            effectNote: null,
            stateId: null,
          },
        ],
      },
      {
        order: 2,
        panelRole: 'transition',
        situationText: '港だけを映す。',
        dialogue: [
          {
            entityId,
            type: 'thought',
            position: 'right',
            text: '届いた。',
          },
        ],
        entities: [],
      },
    ];

    const brief = buildEpisodePlanAuditBrief({ context, plan, suggestion, language: 'ja' });

    expect(brief).toContain('p1.c="建物の外から港までを広く見渡す。"');
    expect(brief).toContain('p1.x="人物ではなく建物と光を主役にする。"');
    expect(brief).toContain('p1.n="直前の人物は建物内で作業を続けている。"');
    expect(brief).toContain('春香{role=primary,action=standing_firm,position=center}');
    expect(brief).toContain('p2.e=none');
    expect(brief).toContain('p2.d1="届いた。"');
    expect(brief).toContain(
      'Check every source fact against visible compiled fields and COMPLETE DIALOGUE',
    );
    expect(brief).not.toContain('source_coverage');
  });

  it('決定論的に検出した重複を同じ監査のerror対象として渡す', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 2);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 2);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 2).map((page) => ({
      ...page,
      panels: [
        {
          order: 1,
          situationText: `ページ${page.pageNumber}だけの状況。`,
          dialogue: [
            {
              entityId: null,
              type: 'narration',
              position: 'top',
              text: 'そこにいるの？',
            },
          ],
        },
      ],
    }));

    const brief = buildEpisodePlanAuditBrief({ context, plan, suggestion, language: 'ja' });

    expect(brief).toContain('[DETERMINISTIC FINDINGS]');
    expect(brief).toContain(`duplicate_dialogue | pages=${pageId(2)}`);
  });

  it('source-owned監査は同じcodeの決定論findingをvalidatorと同じ個別page集合で表示する', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 3);
    context.episode.storyFullDraft = [
      '1ページ目：最初の合図を確認する。',
      '2ページ目：次の合図を確認する。',
      '3ページ目：最後の合図を確認する。',
    ].join('\n');
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 3);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 3).map((page) => ({
      ...page,
      panels: [{
        order: 1,
        situationText: `ページ${page.pageNumber}だけの状況。`,
        dialogue: [{
          entityId: null,
          type: 'narration',
          position: 'top',
          text: '同じ長い確認台詞を繰り返す。',
        }],
      }],
    }));

    const artifacts = buildEpisodePlanAuditArtifacts({
      context,
      plan,
      suggestion,
      language: 'ja',
      sourceOwnedPageContext: true,
    });

    const findingLines = artifacts.compilerBrief.split('\n')
      .filter((line) => line.startsWith('duplicate_dialogue | pages='));
    expect(findingLines).toEqual([
      expect.stringContaining(`pages=${pageId(2)} |`),
      expect.stringContaining(`pages=${pageId(3)} |`),
    ]);
    expect(findingLines.join('\n')).not.toContain(`${pageId(2)},${pageId(3)}`);
    expect(artifacts.coverageCatalog.grounding?.deterministicIssues
      .filter((issue) => issue.code === 'duplicate_dialogue'))
      .toEqual([
        expect.objectContaining({ pageIds: [pageId(2)] }),
        expect.objectContaining({ pageIds: [pageId(3)] }),
      ]);
  });

  it('最大構成でも後続 chunk 用 brief を上限内に収めつつ既出ページを残す', () => {
    const context = buildContext();
    const plan = buildBeatPlan();
    const suggestion = buildVerboseSuggestion();
    const currentPageId = pageId(PAGE_COUNT);

    const brief = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds: new Set([currentPageId]),
      completedPages: suggestion.pages.filter((page) => page.pageId !== currentPageId),
    });

    expect(brief.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
    expect(briefContainsPage(brief, 1)).toBe(true);
    expect(briefContainsPage(brief, PAGE_COUNT - 1)).toBe(true);
    expect(briefContainsPage(brief, PAGE_COUNT)).toBe(true);
  });

  it('最大構成の修復 brief でも既出ページと修復対象 chunk を上限内に保持する', () => {
    const context = buildContext();
    const plan = buildBeatPlan();
    const suggestion = buildVerboseSuggestion();
    const currentDraftPages = suggestion.pages.slice(-3);
    const currentPageIds = new Set(currentDraftPages.map((page) => page.pageId));
    const completedPages = suggestion.pages.filter((page) => !currentPageIds.has(page.pageId));
    const completedMarker = 'COMPLETED-PAGE-MARKER';
    const draftMarker = 'CURRENT-DRAFT-MARKER';
    completedPages[0]!.panels[0]!.situationText = completedMarker;
    currentDraftPages[1]!.panels[0]!.situationText = draftMarker;

    const brief = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds,
      completedPages,
      currentDraftPages,
      repairIssues: [
        {
          code: 'page_handoff_break',
          severity: 'error',
          pageIds: [pageId(PAGE_COUNT)],
          message: '最終ページへの接続が急すぎる。',
          repairInstruction: '前ページの終了状態から連続する導入へ修正する。',
        },
      ],
    });

    expect(brief.length).toBeLessThanOrEqual(MAX_CONTINUITY_BRIEF_CHARS);
    expect(brief).toContain('[CURRENT CHUNK DRAFT TO REPAIR]');
    expect(brief).toContain(completedMarker);
    expect(brief).toContain(draftMarker);
    expect(briefContainsPage(brief, PAGE_COUNT)).toBe(true);
  });

  it('修復 brief は修復前の対象 chunk を示して問題のないコマを維持させる', () => {
    const context = buildContext();
    context.pages = context.pages.slice(0, 3);
    const plan = buildBeatPlan();
    plan.pages = plan.pages.slice(0, 3);
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 3);
    const preservedSituation = 'このコマは監査対象ではないので内容を維持する。';
    suggestion.pages[1]!.panels[0]!.situationText = preservedSituation;
    suggestion.pages[1]!.panels[0]!.composition = {
      source: 'custom',
      galleryItemId: null,
      shotType: 'close_up',
      angle: 'worm_eye',
      compositionPrompt: '手前の封筒から奥の人物へ視線を誘導する。',
      customNote: '人物の右目だけを光らせる。',
    };
    suggestion.pages[1]!.panels[0]!.backgroundNote = '夕暮れの郵便局と赤いポスト。';
    suggestion.pages[1]!.panels[0]!.panelNotes = '次のコマへ手紙の向きをつなぐ。';
    suggestion.pages[1]!.panels[0]!.sfxText = 'カサ';

    const brief = buildEpisodeDetailContinuitySupplement({
      context,
      plan,
      currentPageIds: new Set(plan.pages.map((page) => page.pageId)),
      completedPages: [],
      currentDraftPages: suggestion.pages,
      repairIssues: [
        {
          code: 'duplicate_dialogue',
          severity: 'error',
          pageIds: [pageId(3)],
          message: 'ページ3のセリフが重複している。',
          repairInstruction: 'ページ3だけを前進するセリフへ直す。',
        },
      ],
    });

    expect(brief).toContain('[CURRENT CHUNK DRAFT TO REPAIR]');
    expect(brief).toContain(preservedSituation);
    expect(brief).toContain('shot=close_up');
    expect(brief).toContain('angle=worm_eye');
    expect(brief).toContain('composition=手前の封筒から奥の人物へ視線を誘導する。');
    expect(brief).toContain('background=夕暮れの郵便局と赤いポスト。');
    expect(brief).toContain('notes=次のコマへ手紙の向きをつなぐ。');
    expect(brief).toContain('sfx=カサ');
  });

  it('隣接ページを含むページ横断の同一状況を重複として検出する', () => {
    const repeatedSituation = '同じ駅のホームで主人公が到着を待っている。';
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 3).map((page) => ({
      ...page,
      panels: [
        {
          order: 1,
          situationText: repeatedSituation,
          dialogue: [
            {
              entityId: null,
              type: 'narration',
              position: 'top',
              text: `ページ${page.pageNumber}だけの異なるナレーション。`,
            },
          ],
        },
      ],
    }));

    const issues = detectDeterministicContinuityIssues(suggestion);

    expect(issues.filter((issue) => issue.code === 'duplicate_visual_beat')).toEqual([
      expect.objectContaining({ pageIds: [pageId(2)] }),
      expect.objectContaining({ pageIds: [pageId(3)] }),
    ]);
  });

  it('短くても意味を持つ同一セリフをページ横断で検出する', () => {
    const suggestion = buildVerboseSuggestion();
    suggestion.pages = suggestion.pages.slice(0, 2).map((page) => ({
      ...page,
      panels: [
        {
          order: 1,
          situationText: `ページ${page.pageNumber}だけの異なる状況。`,
          dialogue: [
            {
              entityId: null,
              type: 'narration',
              position: 'top',
              text: 'そこにいるの？',
            },
          ],
        },
      ],
    }));

    const issues = detectDeterministicContinuityIssues(suggestion);

    expect(issues.filter((issue) => issue.code === 'duplicate_dialogue')).toEqual([
      expect.objectContaining({ pageIds: [pageId(2)] }),
    ]);
  });
});

function buildContext(): EpisodePagePlanContext {
  return {
    episodeId: 'episode-1',
    workId: 'work-1',
    chapter: {
      id: 'chapter-1',
      title: '長編テスト',
      purpose: '全ページを通して物語を前進させる。',
      startingState: '主人公は出発前にいる。',
      endingState: '主人公は目的地へ到着する。',
      emotionCurve: '静かな始まりから緊張が高まる。',
      keyBeats: ['出発する', '障害を越える', '目的地へ着く'],
    },
    episode: {
      title: '長い旅',
      purpose: '旅の変化を描く。',
      introduction: '主人公が旅立つ。',
      middle: '障害を順番に越える。',
      climax: '最後の障害と向き合う。',
      endingHook: '目的地で新しい事実を知る。',
      estimatedPages: PAGE_COUNT,
    },
    scenes: [],
    entities: [],
    pages: Array.from({ length: PAGE_COUNT }, (_unused, index) => ({
      pageId: pageId(index + 1),
      pageNumber: index + 1,
      frameCount: PANELS_PER_PAGE,
      layoutConfig: {},
      status: 'designing',
      dialogueMode: 'image_baked',
      pageDialogueToggle: true,
      panels: [],
    })),
  };
}

function buildBeatPlan(): EpisodeBeatPlan {
  return {
    pages: Array.from({ length: PAGE_COUNT }, (_unused, index) => ({
      pageId: pageId(index + 1),
      pageNumber: index + 1,
      storyBeats: Array.from(
        { length: 12 },
        (_unusedBeat, beatIndex) =>
          `ページ${index + 1}の出来事${beatIndex + 1}:${'固有の物語情報'.repeat(30)}`,
      ),
      entryState: `ページ${index + 1}の開始状態:${'前ページから継続する状態'.repeat(35)}`,
      exitState: `ページ${index + 1}の終了状態:${'次ページへ渡す状態'.repeat(35)}`,
      newInformation: Array.from(
        { length: 12 },
        (_unusedInformation, informationIndex) =>
          `新情報${informationIndex + 1}:${'このページで初めて判明する情報'.repeat(20)}`,
      ),
      dialogueIntent: `会話意図:${'このページだけの会話目的'.repeat(35)}`,
      handoff: `引き継ぎ:${'次ページへつなぐ未解決事項'.repeat(35)}`,
    })),
  };
}

function buildVerboseSuggestion(): EpisodePagePlanSuggestion {
  return {
    pages: Array.from({ length: PAGE_COUNT }, (_unused, pageIndex) => ({
      pageId: pageId(pageIndex + 1),
      pageNumber: pageIndex + 1,
      pagePurpose: `ページ${pageIndex + 1}の目的:${'固有の目的'.repeat(80)}`,
      continuityNote: `ページ${pageIndex + 1}の連続性:${'前後関係'.repeat(160)}`,
      panels: Array.from({ length: PANELS_PER_PAGE }, (_unusedPanel, panelIndex) => ({
        order: panelIndex + 1,
        panelRole: 'action',
        situationText: `ページ${pageIndex + 1}コマ${panelIndex + 1}:${'固有の状況'.repeat(300)}`,
        composition: {
          shotType: 'wide',
          angle: 'front',
        },
        backgroundNote: `背景:${'その場固有の背景'.repeat(300)}`,
        dialogue: Array.from(
          { length: DIALOGUE_LINES_PER_PANEL },
          (_unusedLine, lineIndex) => ({
            entityId: null,
            type: 'narration',
            position: 'top',
            text: `台詞${lineIndex + 1}:${'その場だけの長い台詞'.repeat(80)}`,
          }),
        ),
        entities: [],
      })),
    })),
  };
}

function pageId(pageNumber: number): string {
  return `00000000-0000-4000-8000-${String(pageNumber).padStart(12, '0')}`;
}

function captureError(run: () => void): Error {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected operation to throw');
}

function briefContainsPage(brief: string, pageNumber: number): boolean {
  return brief.includes(`Page ${pageNumber} (${pageId(pageNumber)})`);
}

function readCanonicalSourceBlock(brief: string, label: string): string {
  const startMarker = `[${label}]`;
  const endMarker = `[END ${label}]`;
  return readExactSourceBlock(brief, startMarker, endMarker);
}

function readCanonicalPageSourceBlock(brief: string, pageNumber: number, id: string): string {
  return readExactSourceBlock(
    brief,
    `[PAGE-LOCAL ORIGINAL SOURCE] Page ${pageNumber} (${id})`,
    `[END PAGE-LOCAL ORIGINAL SOURCE] Page ${pageNumber} (${id})`,
  );
}

function readExactSourceBlock(brief: string, startMarker: string, endMarker: string): string {
  const start = brief.indexOf(`${startMarker}\n`);
  const end = brief.indexOf(`\n${endMarker}`, start + startMarker.length + 1);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return brief.slice(start + startMarker.length + 1, end);
}

function section(value: string, startMarker: string, endMarker: string): string {
  const start = value.indexOf(startMarker);
  const end = value.indexOf(endMarker, start + startMarker.length);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return value.slice(start, end);
}
