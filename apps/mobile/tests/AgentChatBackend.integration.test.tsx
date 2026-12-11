import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Hono } from 'hono';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import { AgentChatScreen } from '@/screens/AgentChatScreen';
import type { AgentRequestTransport } from '@/lib/agentApi';
import type { AppEnv } from '../../../src/types/app.js';
import type { DatabaseClient, TransactionRunner } from '../../../src/lib/db.js';
import { env } from '../../../src/lib/env.js';
import { runPendingMigrations } from '../../../src/lib/migrations.js';
import { createAgentRoutes } from '../../../src/routes/agent.js';
import { errorHandler } from '../../../src/middleware/errorHandler.js';
import { createWorkChatAgentRuntime, type WorkChatAgentRuntime } from '../../../src/infrastructure/agent/WorkChatAgentRuntime.js';
import type { AgentImageStoragePort } from '../../../src/services/agent/AgentArtifactService.js';
import type { AgentPlannerPort } from '../../../src/services/agent/AgentPlanner.js';
import { PostgresPageGenerationExecutionRepository } from '../../../src/repositories/PageGenerationExecutionRepository.js';
import { PostgresGenerationJobRepository } from '../../../src/repositories/GenerationJobRepository.js';
import { PostgresCreditRepository } from '../../../src/repositories/CreditRepository.js';
import { CreditService } from '../../../src/services/credit/CreditService.js';
import { PageGenerationWorkerService, type RenderPageImageInput } from '../../../src/services/page/PageGenerationWorkerService.js';
import { PassthroughPagePromptCompiler } from '../../../src/services/page/PagePromptCompiler.js';
import { QuotedGenerationInputs } from '../../../src/services/generation/QuotedGenerationInputs.js';
import { LayoutGuideImageRenderer } from '../../../src/services/page/LayoutGuideImageRenderer.js';
import { GPT_IMAGE_25_SUNBURST, GPT_IMAGE_25_SUNBURST_SNAPSHOT } from '../../../src/domain/constants/openAIImageModel.js';
import { withPostgresTestMigrationLock } from '../../../tests/integration/postgresTestMigrationLock.js';

const state = vi.hoisted(() => ({ workId: '', episodeId: '', api: {} as { agentRequest?: AgentRequestTransport } }));
vi.mock('expo-crypto', () => ({ randomUUID: () => randomUUID() }));
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: vi.fn() }));
vi.mock('@/lib/download', () => ({ downloadAuthenticatedFile: vi.fn() }));
// Device file conversion is covered by its adapter and chat-screen tests; this
// suite connects React to real HTTP/repositories/PostgreSQL without native Expo.
vi.mock('@/lib/prepareEntityReferenceImage', () => ({ prepareEntityReferenceImage: async () => {
  throw new Error('This backend workflow does not pick a device image');
} }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ setParams: vi.fn() }), useRoute: () => ({ params: undefined }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('@/components/agent/OrihimeAvatar', () => ({ orihimeAvatar: 1 }));
vi.mock('@/components/agent/AgentTypingIndicator', () => ({ AgentTypingIndicator: () => <text>● ● ●</text> }));
vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: vi.fn() }) },
  FlatList: ({ data, renderItem, ListHeaderComponent, ListFooterComponent }: { data: { id: string }[]; renderItem: (input: { item: { id: string } }) => React.ReactNode; ListHeaderComponent: React.ReactNode; ListFooterComponent: React.ReactNode }) => <>{ListHeaderComponent}{data.map((item) => <React.Fragment key={item.id}>{renderItem({ item })}</React.Fragment>)}{ListFooterComponent}</>,
  Modal: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => visible ? <>{children}</> : null,
  Switch: 'switch', ScrollView: 'scroll-view', Image: 'image', Pressable: ({ children, onPress, ...props }: { children: React.ReactNode; onPress?: () => void }) => <button {...props} onClick={onPress}>{children}</button>, StyleSheet: { create: <T,>(value: T): T => value }, Text: 'text', TextInput: 'input', View: 'view',
}));
vi.mock('@/components/Screen', () => ({ Screen: ({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) => <>{children}{footer}</> }));
vi.mock('@/components/PrimaryButton', () => ({ PrimaryButton: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) => <button disabled={disabled} onClick={onPress}>{label}</button> }));
vi.mock('@/components/WorkspaceContextPicker', () => ({ WorkspaceContextPicker: () => null, useWorkspaceContextSelection: () => ({ selectedWorkId: state.workId, selectedChapterId: null, selectedEpisodeId: state.episodeId }) }));
vi.mock('@/components/RecordPicker', () => ({ RecordPicker: () => null }));
vi.mock('@/components/ImagePreviewModal', () => ({ ImagePreviewModal: () => null }));
vi.mock('@/state/appState', () => ({ useAppState: () => ({ api: state.api, selection: { organizationId: null }, language: 'ja', sessionKey: 'session' }) }));

const suite = process.env.LYRA_AGENT_UI_DB_TEST === '1' && process.env.APP_ENV === 'test' ? describe : describe.skip;
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

// Native widgets, planner/provider, private image storage, queue and renderer are
// the only fakes; AgentChatScreen, AgentApi, Hono and the backend runtime are real.
suite('モバイルチャット画面と実バックエンドの3つの受け入れシナリオ', () => {
  it('story相談では正式データを変えず、全文脚本は承認後に既存見積を強制実行して保存する', async () => {
    const approvedManuscript = [
      'タイトル：赤髪の決意', '登場人物：主人公（黒髪の高校生）', '【本文】',
      '＃1ページ。朝の教室で主人公が窓際に立つ。＃', '主人公は赤髪を新たな決意の象徴として受け入れ、朝の教室へ向かう。', '主人公「今日から変わる」',
      '===', '＃2ページ。校庭へ踏み出す主人公を引きで描く。＃', '主人公は教室を出て、光の差す校庭へ歩き出す。', '主人公「行こう」',
    ].join('\n');
    const harness = await createHarness((fixture) => ({
      plan: vi.fn<AgentPlannerPort['plan']>().mockImplementation(async (input) => {
        if (input.instruction.includes('複数案')) {
          const story = await input.read({ tool: 'get_story', target_id: fixture.episodeId, query: 'episode', cursor: null });
          expect(JSON.stringify(story.data)).toContain('原本では黒髪の主人公が教室で振り返る');
          return { kind: 'respond', message: 'A案：赤髪を決意の象徴にする\nB案：赤髪を過去の謎に結びつける', summary: '相談への複数案', impact: '正式データは変更しない', operations: [] };
        }
        return { kind: 'propose', message: '選択した案をstoryに反映します。', summary: 'episode原稿の更新', impact: 'episodeのstory原稿', operations: [{
          id: 'story', label: '選択したA案を反映', dependsOn: [], command: { operation: 'update_story', target_id: fixture.episodeId,
            payload: { layer: 'episode', fields: { story_input_mode: 'full', story_full_draft: approvedManuscript } } },
        }] };
      }),
      review: async () => { throw new Error('consultation and story edits do not review images'); },
    }));
    try {
      const consultationRunId = await send(harness, '正式のstoryを読んで、赤髪の意味について複数案を相談したい');
      await processNext(harness); await refresh(harness);
      await eventually(() => expect(JSON.stringify(harness.renderer.toJSON())).toContain('A案：赤髪を決意の象徴にする'));
      expect(await storyDraft(harness)).toBe('原本では黒髪の主人公が教室で振り返る。');
      expect(await runStatus(harness, consultationRunId)).toBe('completed');
      expect(harness.queueSend).not.toHaveBeenCalled();

      const editorKey = ['episodes', 'session', 'personal', harness.fixture.workId];
      const otherSessionKey = ['episodes', 'other-session', 'personal', harness.fixture.workId];
      for (const key of [editorKey, otherSessionKey]) {
        harness.queries.setQueryDefaults(key, { gcTime: Infinity });
        harness.queries.setQueryData(key, { story: '原本のキャッシュ' });
      }
      const editRunId = await send(harness, '相談したA案を正式のstoryへ反映して');
      await processNext(harness); await refresh(harness);
      await eventually(() => expect(findButton(harness, '承認').props.disabled).toBe(false));
      expect(await storyDraft(harness)).toBe('原本では黒髪の主人公が教室で振り返る。');
      expect(await runStatus(harness, editRunId)).toBe('waiting_user');
      await click(harness, '承認');
      await eventuallyAsync(async () => expect(await runStatus(harness, editRunId)).toBe('queued'));
      await processNext(harness); await refresh(harness);
      expect(await storyDraft(harness)).toBe(approvedManuscript);
      expect((await harness.pool.query<{ estimated_pages: number }>('SELECT estimated_pages FROM episodes WHERE id=$1', [harness.fixture.episodeId])).rows[0]?.estimated_pages).toBe(2);
      expect(await runStatus(harness, editRunId)).toBe('completed');
      await eventually(() => expect(harness.queries.getQueryState(editorKey)?.isInvalidated).toBe(true));
      expect(harness.queries.getQueryState(otherSessionKey)?.isInvalidated).toBe(false);
      expect(await billing(harness)).toEqual({ credits: 30, debits: 0, jobs: 0 });
      expect(harness.queueSend).not.toHaveBeenCalled();
    } finally { await harness.cleanup(); }
  }, 120_000);

  it('赤髪変更と複数ページ生成を確認・明示採用し、画面からまとめて元に戻す', async () => {
    const harness = await createHarness((fixture) => ({
      plan: vi.fn<AgentPlannerPort['plan']>().mockResolvedValue({ kind: 'propose', message: '主人公の髪色と影響ページを更新します。', summary: '赤髪へ変更してページを再生成', impact: '主人公と対象ページ', operations: [
        { id: 'hair', label: '主人公の髪を赤くする', dependsOn: [], command: { operation: 'update_entity', target_id: fixture.entityId, payload: { structured_fields: { hair: { color: 'red' } } } } },
        { id: 'page', label: '赤髪を反映してページを再生成', dependsOn: ['hair'], command: { operation: 'generate_page', target_id: fixture.pageId, payload: { instructions: '主人公の赤い髪を正確に反映する', source_artifact_ids: [], render_style: 'color', source_candidate_items: [] } } },
        { id: 'page-2', label: '赤髪を反映して2ページ目も再生成', dependsOn: ['hair'], command: { operation: 'generate_page', target_id: fixture.page2Id, payload: { instructions: '2ページ目にも主人公の赤い髪を正確に反映する', source_artifact_ids: [], render_style: 'color', source_candidate_items: [] } } },
      ] }),
      review: vi.fn<AgentPlannerPort['review']>().mockResolvedValue({ passed: true, issues: [], correction: '' }),
    }));
    try {
      const runId = await send(harness, '主人公の髪を赤くして、すべてのページにも反映して');
      await processNext(harness); await refresh(harness);
      await eventually(() => expect(findButton(harness, '承認').props.disabled).toBe(false));
      expect(await hairColor(harness)).toBe('black');
      await click(harness, '承認');
      await eventuallyAsync(async () => expect(await runStatus(harness, runId)).toBe('queued'));
      await processNext(harness);
      expect(await hairColor(harness)).toBe('red');
      expect(await officialKey(harness, harness.fixture.pageId)).toBe('official/original.png');
      expect(await officialKey(harness, harness.fixture.page2Id)).toBe('official/second.png');
      await refresh(harness);
      expect(await runStatus(harness, runId)).toBe('waiting_user');
      expect((await billing(harness)).debits).toBe(0);
      await eventually(() => expect(findButton(harness, '承認').props.disabled).toBe(false));
      await click(harness, '承認');
      await processNext(harness);

      const rendered: RenderPageImageInput[] = [];
      const worker = createPageWorker(harness.database, harness.images, rendered);
      await expect(worker.processJob(await waitingJobId(harness, runId))).resolves.toEqual({ status: 'processed', jobStatus: 'completed' });
      expect(await harness.runtime.repository.wakeCompletedJobRuns(20)).toBe(1);
      await processNext(harness); await refresh(harness);
      await eventually(() => expect(findButton(harness, 'この候補を採用').props.disabled).toBe(false));
      expect(await officialKey(harness, harness.fixture.pageId)).toBe('official/original.png');
      await click(harness, 'この候補を採用');
      await eventuallyAsync(async () => expect(await runStatus(harness, runId)).toBe('queued'));
      await processNext(harness);

      await refresh(harness);
      expect(await runStatus(harness, runId)).toBe('waiting_user');
      expect((await billing(harness)).debits).toBe(1);
      await eventually(() => expect(findButton(harness, '承認').props.disabled).toBe(false));
      await click(harness, '承認');
      await processNext(harness);

      await expect(worker.processJob(await waitingJobId(harness, runId))).resolves.toEqual({ status: 'processed', jobStatus: 'completed' });
      expect(await harness.runtime.repository.wakeCompletedJobRuns(20)).toBe(1);
      await processNext(harness); await refresh(harness);
      await eventually(() => expect(findButton(harness, 'この候補を採用').props.disabled).toBe(false));
      await click(harness, 'この候補を採用');
      await eventuallyAsync(async () => expect(await runStatus(harness, runId)).toBe('queued'));
      await processNext(harness); await refresh(harness);

      expect(rendered).toHaveLength(2);
      expect(rendered.every((input) => /red|赤/u.test(input.prompt))).toBe(true);
      expect(await officialKey(harness, harness.fixture.pageId)).toContain('/agent/');
      expect(await officialKey(harness, harness.fixture.page2Id)).toContain('/agent/');
      await eventually(() => expect(findButton(harness, '元に戻す')).toBeDefined());
      await click(harness, '元に戻す');
      await eventually(() => expect(findButton(harness, '選択した変更を戻す').props.disabled).toBe(false));
      await click(harness, '選択した変更を戻す');
      await eventuallyAsync(async () => expect(await hairColor(harness)).toBe('black'));
      expect(await officialKey(harness, harness.fixture.pageId)).toBe('official/original.png');
      expect(await officialKey(harness, harness.fixture.page2Id)).toBe('official/second.png');
      expect(await billing(harness)).toEqual({ credits: 24, debits: 2, jobs: 2 });
    } finally { await harness.cleanup(); }
  }, 120_000);

  it('実pageと正式画像を読んだlayout案を承認し、生成候補を画面から採用する', async () => {
    const readEvidence: { page: string; image: string }[] = [];
    const harness = await createHarness((fixture) => ({
      plan: vi.fn<AgentPlannerPort['plan']>().mockImplementation(async (input) => {
        const page = await input.read({ tool: 'get_page', target_id: fixture.pageId, query: '', cursor: null });
        const image = await input.read({ tool: 'view_image', target_id: fixture.pageId, query: 'page', cursor: null });
        readEvidence.push({ page: JSON.stringify(page.data), image: JSON.stringify(image.images) });
        return { kind: 'propose', message: '右側に余白を作る構図へ改善して再生成します。', summary: 'layout改善とpage再生成', impact: '対象pageのpanel frameと候補画像', operations: [
          { id: 'layout', label: 'panel frameを右余白構図に変更', dependsOn: [], command: { operation: 'update_layout', target_id: fixture.pageId, payload: { frames: [{ panel_id: fixture.panelId, vertices: [{ x: 0, y: 0 }, { x: 0.82, y: 0 }, { x: 0.82, y: 1 }, { x: 0, y: 1 }], border_style: 'solid', border_width: 3, border_color: '#000000', z_index: 1, reading_order: 1 }] } } },
          { id: 'generate', label: '改善layoutでpageを再生成', dependsOn: ['layout'], command: { operation: 'generate_page', target_id: fixture.pageId, payload: { instructions: '承認済みの右余白layoutを保ち、主人公の同一性を維持する', source_artifact_ids: [], render_style: 'color', source_candidate_items: [] } } },
        ] };
      }),
      review: vi.fn<AgentPlannerPort['review']>().mockResolvedValue({ passed: true, issues: [], correction: '' }),
    }));
    try {
      const runId = await send(harness, 'このpageの実画像とpanel配置を見てlayoutを改善し、画像候補を作って');
      await processNext(harness); await refresh(harness);
      await eventually(() => expect(findButton(harness, '承認').props.disabled).toBe(false));
      expect(readEvidence[0]?.page).toContain(harness.fixture.panelId);
      expect(readEvidence[0]?.image).toContain('https://signed.invalid/official/original.png');
      expect(await frameRight(harness)).toBe(0.82);
      expect(await officialKey(harness, harness.fixture.pageId)).toBe('official/original.png');
      await click(harness, '承認');
      await eventuallyAsync(async () => expect(await runStatus(harness, runId)).toBe('queued'));
      await processNext(harness);
      expect(await frameRight(harness)).toBe(0.82);

      const rendered: RenderPageImageInput[] = [];
      const worker = createPageWorker(harness.database, harness.images, rendered);
      await expect(worker.processJob(await waitingJobId(harness, runId))).resolves.toEqual({ status: 'processed', jobStatus: 'completed' });
      expect(await harness.runtime.repository.wakeCompletedJobRuns(20)).toBe(1);
      await processNext(harness); await refresh(harness);
      await eventually(() => expect(findButton(harness, 'この候補を採用').props.disabled).toBe(false));
      expect(await officialKey(harness, harness.fixture.pageId)).toBe('official/original.png');
      await click(harness, 'この候補を採用');
      await eventuallyAsync(async () => expect(await runStatus(harness, runId)).toBe('queued'));
      await processNext(harness); await refresh(harness);
      expect(rendered).toHaveLength(1);
      expect(await officialKey(harness, harness.fixture.pageId)).toContain('/agent/');
      expect(await runStatus(harness, runId)).toBe('completed');
      await eventually(() => expect(harness.renderer.root.findAllByType('image')
        .some((node) => String(node.props.source?.uri).includes('/agent/'))).toBe(true));
      expect(await billing(harness)).toEqual({ credits: 27, debits: 1, jobs: 1 });
    } finally { await harness.cleanup(); }
  }, 120_000);
});

interface Fixture { userId: string; workId: string; episodeId: string; entityId: string; pageId: string; page2Id: string; panelId: string }
interface Harness {
  admin: Pool; pool: Pool; database: DatabaseClient & TransactionRunner; runtime: WorkChatAgentRuntime; fixture: Fixture;
  renderer: ReactTestRenderer; queries: QueryClient; images: MemoryAgentImages; queueSend: ReturnType<typeof vi.fn>;
  cleanup(): Promise<void>;
}

async function createHarness(plannerFactory: (fixture: Fixture) => AgentPlannerPort): Promise<Harness> {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const address = new URL(process.env.DATABASE_URL ?? '');
  if (!['127.0.0.1', 'localhost'].includes(address.hostname) || !['15436', '55468'].includes(address.port) || address.pathname !== '/lyra_test') throw new Error('UI integration requires the isolated local agent database');
  const schema = `agent_mobile_ui_${process.pid}_${Date.now()}_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: address.toString() });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: address.toString(), options: `-c search_path=${schema},public`, max: 12 });
  const database = bind(pool);
  await withPostgresTestMigrationLock(admin, () => runPendingMigrations(database, { migrationsDir: fileURLToPath(new URL('../../../migrations', import.meta.url)) }));
  const fixture = await seed(pool);
  const images = new MemoryAgentImages();
  const queueSend = vi.fn(async () => ({ messageId: 'mobile-ui-agent-message' }));
  const runtime = createWorkChatAgentRuntime({ ...env, WORK_CHAT_AGENT_ENABLED: true, GENERATION_ENABLED: true,
    PAGE_GENERATION_ENABLED: true, ENTITY_GENERATION_ENABLED: true, GENERATION_QUOTES_ENABLED: true,
    ENTITY_IMPORT_ANALYSIS_ENABLED: true, ENTITY_STATE_REFERENCE_GENERATION_ENABLED: true,
    GENERATION_JOB_CANCELLATION_ENABLED: true, OPENAI_IMAGE_SUNBURST_ENABLED: true, LOCAL_IMAGE_FALLBACK_ENABLED: false,
    OPENAI_API_KEY: 'local-test-no-provider-call', S3_BUCKET_IMAGES: 'test-private', AWS_REGION: 'ap-northeast-1',
    SQS_QUEUE_URL_GENERATION: 'https://sqs.ap-northeast-1.amazonaws.com/123/standard',
    WORK_CHAT_AGENT_QUEUE_URL: 'https://sqs.ap-northeast-1.amazonaws.com/123/agent', ORIHIME_ENABLED: true,
    ORIHIME_CREDIT_REVENUE_FLOOR_MICRO_JPY: '10000000', ORIHIME_PROVIDER_FX_MICRO_JPY_PER_USD: '150000000',
    ORIHIME_PRICING_VERSION: 'mobile-ui-test', ORIHIME_PRICING_VERIFIED_AT: new Date(Date.now()-60_000).toISOString(),
    ORIHIME_PRICING_VALID_UNTIL: new Date(Date.now()+86_400_000).toISOString(),
  }, database, 'canonical', { planner: sequentialPlanner(plannerFactory(fixture)), images, queue: { enqueueJob: queueSend, wakeWorker: async () => {} } })!;
  const app = new Hono<AppEnv>(); app.onError(errorHandler);
  app.route('/api/agent', createAgentRoutes({ service: runtime.application, orihime: runtime.orihime,
    authMiddleware: async (c, next) => { c.set('user', { id: fixture.userId, supabaseId: fixture.userId, email: `${fixture.userId}@example.invalid`, displayName: null, planCode: 'free' }); await next(); },
    rateLimitMiddleware: async (_c, next) => { await next(); },
  }));
  const agentRequest: AgentRequestTransport = async <T,>(path: string, contract: ZodType<T>, init?: { method?: string; body?: unknown }): Promise<T> => {
    const response = await app.request(path, { method: init?.method ?? 'GET', headers: { 'Content-Type': 'application/json' }, ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
    if (!response.ok) throw new Error(`Agent HTTP ${response.status}: ${await response.text()}`);
    return contract.parse(await response.json());
  };
  state.workId = fixture.workId;
  state.episodeId = fixture.episodeId;
  state.api = Object.assign({ agentRequest }, {
    getEntities: async () => ({ entities: [{ id: fixture.entityId, name: '主人公' }] }),
    getPages: async () => ({ pages: [{ id: fixture.pageId, page_number: 1 }, { id: fixture.page2Id, page_number: 2 }] }),
    getPanels: async () => ({ panels: [{ id: fixture.panelId, order: 1 }] }),
  });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<QueryClientProvider client={queries}><AgentChatScreen /></QueryClientProvider>); });
  await eventually(() => expect(renderer.root.findByType('input').props.editable).toBe(true));
  return { admin, pool, database, runtime, fixture, renderer, queries, images, queueSend,
    cleanup: async () => {
      await act(async () => { await queries.cancelQueries(); renderer.unmount(); }); queries.clear(); state.workId = ''; state.episodeId = ''; state.api = {};
      // AgentApi requests already in flight are not abortable by React Query.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
    },
  };
}

/** The provider fake follows the production v2 contract: after observing each
 * durable result, issue only the next operation; never pre-approve later images. */
function sequentialPlanner(source: AgentPlannerPort): AgentPlannerPort {
  const plan: AgentPlannerPort['plan'] = async (input) => {
    const proposed = await source.plan(input);
    if (proposed.kind !== 'propose') return proposed;
    const context = input.context as { execution_history?: { label: string; status: string }[] };
    const done = new Set(context.execution_history?.filter((step) => step.status === 'completed').map((step) => step.label) ?? []);
    const operation = proposed.operations.find((candidate) => !done.has(candidate.label));
    if (operation === undefined) return { kind: 'respond', message: '依頼された編集を完了しました。', summary: '', impact: '', operations: [] };
    return { ...proposed, summary: operation.label, operations: [{ ...operation, dependsOn: [] }] };
  };
  return { plan, next: plan, review: source.review.bind(source) };
}

async function seed(pool: Pool): Promise<Fixture> {
  const userId = randomUUID(), workId = randomUUID(), chapterId = randomUUID(), episodeId = randomUUID();
  const entityId = randomUUID(), pageId = randomUUID(), page2Id = randomUUID(), panelId = randomUUID(), panel2Id = randomUUID(), refId = randomUUID();
  await pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [userId, `${userId}@example.invalid`]);
  await pool.query('INSERT INTO credit_balances(user_id,purchased_credits) VALUES($1,30)', [userId]);
  await pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Mobile UI acceptance')", [workId, userId]);
  await pool.query('INSERT INTO chapters(id,work_id,"order") VALUES($1,$2,1)', [chapterId, workId]);
  await pool.query('INSERT INTO episodes(id,chapter_id,"order",title,story_input_mode,story_full_draft) VALUES($1,$2,1,$3,$4,$5)', [episodeId, chapterId, 'Red hair episode', 'full', '原本では黒髪の主人公が教室で振り返る。']);
  await pool.query("INSERT INTO entities(id,work_id,user_id,entity_type,name,structured_fields,status) VALUES($1,$2,$3,'character','主人公',$4::jsonb,'ready')", [entityId, workId, userId, JSON.stringify({ hair: { color: 'black', length: 'short' } })]);
  await pool.query("INSERT INTO reference_sets(entity_id,reference_images,primary_ref_id,status) VALUES($1,$2::jsonb,$3,'ready')", [entityId, JSON.stringify([{ ref_id: refId, s3_key: `saved/${userId}/entities/${entityId}/${refId}.png`, cdn_url: 'https://old.invalid/ref.png', source: 'upload', image_model: GPT_IMAGE_25_SUNBURST, provider_model_id: GPT_IMAGE_25_SUNBURST_SNAPSHOT, provider: 'openai', created_at: new Date().toISOString() }]), refId]);
  await pool.query("INSERT INTO pages(id,episode_id,page_number,status,generated_image,generation_mode,layout_config) VALUES($1,$2,1,'generated',$3::jsonb,'standard',$4::jsonb)", [pageId, episodeId, JSON.stringify({ s3_key: 'official/original.png', cdn_url: null, generation_mode: 'standard', generated_at: new Date().toISOString() }), JSON.stringify({ type: 'template', template_id: 'splash_1' })]);
  await pool.query("INSERT INTO pages(id,episode_id,page_number,status,generated_image,generation_mode,layout_config) VALUES($1,$2,2,'generated',$3::jsonb,'standard',$4::jsonb)", [page2Id, episodeId, JSON.stringify({ s3_key: 'official/second.png', cdn_url: null, generation_mode: 'standard', generated_at: new Date().toISOString() }), JSON.stringify({ type: 'template', template_id: 'splash_1' })]);
  await pool.query('INSERT INTO panels(id,page_id,"order",situation_text,entities) VALUES($1,$2,1,$3,$4::jsonb)', [panelId, pageId, '主人公が朝の教室で振り返る', JSON.stringify([{ entity_id: entityId, state_id: null, role: 'primary', expression: 'calm', action: 'standing_firm', position: 'center' }])]);
  await pool.query('INSERT INTO panel_frames(page_id,panel_id,vertices,reading_order) VALUES($1,$2,$3::jsonb,1)', [pageId, panelId, JSON.stringify([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }])]);
  await pool.query('INSERT INTO panels(id,page_id,"order",situation_text,entities) VALUES($1,$2,1,$3,$4::jsonb)', [panel2Id, page2Id, '主人公が放課後の廊下を歩く', JSON.stringify([{ entity_id: entityId, state_id: null, role: 'primary', expression: 'calm', action: 'standing_firm', position: 'center' }])]);
  await pool.query('INSERT INTO panel_frames(page_id,panel_id,vertices,reading_order) VALUES($1,$2,$3::jsonb,1)', [page2Id, panel2Id, JSON.stringify([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }])]);
  return { userId, workId, episodeId, entityId, pageId, page2Id, panelId };
}

class MemoryAgentImages implements AgentImageStoragePort {
  public async store(input: Parameters<AgentImageStoragePort['store']>[0]): Promise<{ s3Key: string; thumbnailS3Key: string }> {
    const prefix = `saved/${input.userId}/agent/${input.workId}/${input.artifactId}`;
    return { s3Key: `${prefix}/reference.png`, thumbnailS3Key: `${prefix}/thumbnail.webp` };
  }
  public async signedUrl(key: string): Promise<string> { return `https://signed.invalid/${key}`; }
}

function createPageWorker(database: DatabaseClient & TransactionRunner, images: AgentImageStoragePort, rendered: RenderPageImageInput[]): PageGenerationWorkerService {
  return new PageGenerationWorkerService(
    new PostgresPageGenerationExecutionRepository(database),
    { buildPagePrompt: async () => { throw new Error('accepted quote must provide the frozen prompt'); } },
    new PassthroughPagePromptCompiler(),
    { assertRenderableState: async () => {}, buildInputImages: async () => { throw new Error('accepted quote must provide frozen images'); } },
    { buildPlan: async () => 'Keep the approved layout and character identity.' },
    { render: async (input) => { rendered.push(input); return { imageData: png, mimeType: 'image/png', openaiRequestId: 'local-ui-review-image', costUsd: 0, imageModel: GPT_IMAGE_25_SUNBURST, providerModelId: GPT_IMAGE_25_SUNBURST_SNAPSHOT, provider: 'openai' }; } },
    { store: async () => { throw new Error('agent jobs must not use official page storage'); } },
    new CreditService(new PostgresCreditRepository(database, database)), true, undefined,
    new PostgresGenerationJobRepository(database),
    new QuotedGenerationInputs(database, GPT_IMAGE_25_SUNBURST_SNAPSHOT, { loadByS3Key: async () => ({ imageData: png, mimeType: 'image/png' }) }, new LayoutGuideImageRenderer()),
    GPT_IMAGE_25_SUNBURST_SNAPSHOT, { audit: async () => ({ verdict: 'pass', directives: [] }) },
    { loadByS3Key: async () => ({ imageData: png, mimeType: 'image/png' }) }, images,
  );
}

async function send(harness: Harness, text: string): Promise<string> {
  const before = Number((await harness.pool.query('SELECT count(*)::int AS count FROM agent_runs')).rows[0].count);
  await act(async () => harness.renderer.root.findByType('input').props.onChangeText(text));
  await click(harness, '送信');
  await eventuallyAsync(async () => expect(Number((await harness.pool.query('SELECT count(*)::int AS count FROM agent_runs')).rows[0].count)).toBe(before + 1));
  await eventually(() => expect(harness.renderer.root.findByType('input').props.value).toBe(''));
  return (await harness.pool.query('SELECT id FROM agent_runs ORDER BY created_at DESC,id DESC LIMIT 1')).rows[0].id as string;
}
async function processNext(harness: Harness): Promise<void> {
  let claim: Awaited<ReturnType<typeof harness.runtime.repository.claimNextRun>> = null;
  await vi.waitFor(async () => {
    claim = await harness.runtime.repository.claimNextRun({ workerId: 'mobile-ui-test', leaseDurationMs: 120_000 });
    if (claim === null) throw new Error(`Expected a claimable run: ${JSON.stringify((await harness.pool.query('SELECT status,wait_reason FROM agent_runs ORDER BY created_at')).rows)}`);
  }, { timeout: 5000 });
  if (claim === null) throw new Error('Expected a claimable run');
  await act(async () => { await harness.runtime.processor.process(claim); });
}
function findButton(harness: Harness, label: string) {
  const button = harness.renderer.root.findAll((node) => node.type === 'button' && (node.children.join('') === label || node.props.accessibilityLabel === label))[0];
  if (button === undefined) throw new Error(`Missing button: ${label}`);
  return button;
}
async function click(harness: Harness, label: string): Promise<void> {
  await act(async () => { findButton(harness, label).props.onClick(); await new Promise((resolve) => setTimeout(resolve, 25)); });
}
async function refresh(harness: Harness): Promise<void> { await act(async () => { await harness.queries.invalidateQueries({ queryKey: ['agent-messages'] }); }); }
async function waitingJobId(harness: Harness, runId: string): Promise<string> {
  const run = await harness.runtime.application.getRun({ actorUserId: harness.fixture.userId, organizationId: null }, runId);
  const jobId = run.steps.find((step) => step.status === 'waiting_job')?.job_id;
  if (jobId === null || jobId === undefined) throw new Error(`Expected waiting job: ${JSON.stringify(run.steps)}`);
  return jobId;
}
async function runStatus(harness: Harness, runId: string): Promise<string> { return (await harness.pool.query('SELECT status FROM agent_runs WHERE id=$1', [runId])).rows[0].status as string; }
async function storyDraft(harness: Harness): Promise<string> { return (await harness.pool.query('SELECT story_full_draft FROM episodes WHERE id=$1', [harness.fixture.episodeId])).rows[0].story_full_draft as string; }
async function hairColor(harness: Harness): Promise<string> { return (await harness.pool.query("SELECT structured_fields#>>'{hair,color}' AS color FROM entities WHERE id=$1", [harness.fixture.entityId])).rows[0].color as string; }
async function officialKey(harness: Harness, pageId: string): Promise<string | null> { return (await harness.pool.query("SELECT generated_image->>'s3_key' AS key FROM pages WHERE id=$1", [pageId])).rows[0]?.key ?? null; }
async function frameRight(harness: Harness): Promise<number> {
  const vertices = (await harness.pool.query<{ vertices: { x: number; y: number }[] }>('SELECT vertices FROM panel_frames WHERE page_id=$1 ORDER BY reading_order LIMIT 1', [harness.fixture.pageId])).rows[0]?.vertices;
  if (vertices === undefined) throw new Error('Expected a panel frame');
  return vertices[1]!.x;
}
async function billing(harness: Harness): Promise<{ credits: number; debits: number; jobs: number }> {
  return (await harness.pool.query(`SELECT balance.purchased_credits AS credits,
    (SELECT count(*)::int FROM credit_ledger WHERE user_id=$1 AND type='consume') AS debits,
    (SELECT count(*)::int FROM generation_jobs WHERE user_id=$1) AS jobs FROM credit_balances balance WHERE user_id=$1`, [harness.fixture.userId])).rows[0];
}
async function eventually(assertion: () => void): Promise<void> {
  await vi.waitFor(async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); }); assertion(); }, { timeout: 5000 });
}
async function eventuallyAsync(assertion: () => Promise<void>): Promise<void> {
  await vi.waitFor(async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); await assertion(); }); }, { timeout: 5000 });
}
function bind(pool: Pool): DatabaseClient & TransactionRunner {
  return { query: <T extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<T>> => pool.query<T>(sql, values ? [...values] : undefined),
    transaction: async <T,>(work: (client: DatabaseClient) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try { await client.query('BEGIN'); const result = await work({ query: <R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]) => client.query<R>(sql, values ? [...values] : undefined) }); await client.query('COMMIT'); return result; }
      catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
  };
}
