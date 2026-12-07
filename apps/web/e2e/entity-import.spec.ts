import { expect, test, type Page, type Route } from '@playwright/test';
import type {
  ChapterRecord,
  BillingBalanceRecord,
  CompositionRecord,
  CurrentSessionRecord,
  EntityRecord,
  EpisodeRecord,
  OrganizationWorkspaceRecord,
  PageRecord,
  PanelFrameRecord,
  PanelRecord,
  SceneRecord,
  WorkRecord,
} from '../src/types/api';

const work: WorkRecord = {
  id: 'work-entity-import', organization_id: null, title: 'Import safety', genre: 'fantasy', world_setting: null, theme: null,
  main_entity_ids: [], starting_point: null, ending_point: null, overall_flow: null, version: 1, status: 'draft',
  created_at: '2026-10-05T00:00:00.000Z', updated_at: '2026-10-05T00:00:00.000Z',
};
const chapter: ChapterRecord = {
  id: 'chapter-entity-import', work_id: work.id, order: 1, title: 'Chapter', purpose: null, starting_state: null, ending_state: null,
  emotion_curve: null, entities_involved: [], key_beats: [], version: 1, status: 'draft',
  created_at: '2026-10-05T00:00:00.000Z', updated_at: '2026-10-05T00:00:00.000Z',
};
const episode: EpisodeRecord = {
  id: 'episode-entity-import', chapter_id: chapter.id, order: 1, title: 'Episode', purpose: null, story_input_mode: 'structured',
  story_full_draft: null, introduction: null, middle: null, climax: null, ending_hook: null, estimated_pages: 1,
  entities_involved: [], page_skeleton_generated: true, version: 1, status: 'draft',
  created_at: '2026-10-05T00:00:00.000Z', updated_at: '2026-10-05T00:00:00.000Z',
};
const existingEntity: EntityRecord = {
  id: 'entity-existing', work_id: work.id, entity_type: 'character', name: 'Existing', free_description: null,
  structured_fields: {}, prompt_supplement: null, speech_profile: {}, status: 'draft',
  created_at: '2026-10-05T00:00:00.000Z', updated_at: '2026-10-05T00:00:00.000Z',
};
const pageRecord: PageRecord = {
  id: 'page-entity-import', episode_id: episode.id, page_number: 1,
  layout_config: { type: 'template', template_id: 'standard_1', style_reference: { title: 'Server style', notes: '' } },
  story_source_scene_ids: [], story_page_purpose: null, story_continuity_note: null, dialogue_mode: 'mixed', page_dialogue_toggle: true,
  generation_mode: 'standard', generated_image: null, status: 'editing', panel_count: 2, frame_count: 1, balloon_count: 0,
  created_at: '2026-10-05T00:00:00.000Z', updated_at: '2026-10-05T00:00:00.000Z',
};
function panel(id: string, order: number): PanelRecord {
  return {
    id, page_id: pageRecord.id, order, panel_role: 'establish', panel_size: 'standard', situation_text: `Situation ${order}`,
    entities: [], composition: { source: 'ai_auto', gallery_item_id: null, composition_prompt: null, shot_type: null, angle: null, custom_note: null },
    dialogue_in_panel: true, dialogue: [], sfx_text: null, background_note: null, panel_notes: null,
    created_at: '2026-10-05T00:00:00.000Z', updated_at: '2026-10-05T00:00:00.000Z',
  };
}
const frame: PanelFrameRecord = {
  id: 'frame-entity-import', page_id: pageRecord.id, panel_id: 'panel-a',
  vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
  border_style: 'solid', border_width: 2, border_color: '#111111', z_index: 1, reading_order: 1,
};
const composition: CompositionRecord = {
  id: 'composition-entity-import', name: 'Medium', category: 'character', entity_count: 1, preview_cdn_url: null,
  composition_prompt: 'medium shot', shot_type: 'medium', angle: 'eye_level', tags: [], created_at: '2026-10-05T00:00:00.000Z',
};
const session: CurrentSessionRecord = {
  user: { id: 'user-1', email: 'fixture@example.test', display_name: null, plan_code: 'free' },
  personal_credits: { monthly_credits: 100, purchased_credits: 0, total_credits: 100, monthly_expires_at: null },
  organizations: [], capabilities: { web_image_delivery: false },
};
const organizationWorkspace: OrganizationWorkspaceRecord = {
  organization: {
    id: 'organization-import', type: 'business', name: 'Import Studio', legal_name: null, status: 'active',
    plan_key: 'enterprise_a', billing_email: null, created_by_user_id: 'user-1',
    created_at: '2026-10-05T00:00:00.000Z', updated_at: '2026-10-05T00:00:00.000Z',
  },
  membership: {
    id: 'membership-import', organization_id: 'organization-import', user_id: 'user-1', email: 'fixture@example.test',
    display_name: null, role: 'owner', status: 'active', invited_by_user_id: null, joined_at: '2026-10-05T00:00:00.000Z',
    created_at: '2026-10-05T00:00:00.000Z', updated_at: '2026-10-05T00:00:00.000Z',
  },
  balance: { monthly_credits: 11, purchased_credits: 0, total_credits: 11, monthly_expires_at: null },
};
const organizationWork: WorkRecord = { ...work, organization_id: organizationWorkspace.organization.id };

type State = {
  balance: BillingBalanceRecord;
  balanceRequests: number;
  balanceRequestsAfterImportCompletion: number;
  importCompleted: boolean;
  organizationBalance: OrganizationWorkspaceRecord['balance'];
  organizationBalanceRequestsAfterImportCompletion: number;
  organizationListRequestsAfterImportCompletion: number;
  referenceSetRequests: number;
  organizations: OrganizationWorkspaceRecord[];
  entities: EntityRecord[];
  scenes: SceneRecord[];
  pages: PageRecord[];
  panels: PanelRecord[];
  frames: PanelFrameRecord[];
  handleWrite?: (route: Route) => Promise<void>;
};

function createState(): State {
  return {
    balance: {
      monthly_credits: 11,
      purchased_credits: 0,
      total_credits: 11,
      monthly_expires_at: null,
      plan_code: 'free',
      current_period_end: null,
      cancel_at_period_end: false,
      subscription_plans: [],
    },
    balanceRequests: 0,
    balanceRequestsAfterImportCompletion: 0,
    importCompleted: false,
    organizationBalance: organizationWorkspace.balance,
    organizationBalanceRequestsAfterImportCompletion: 0,
    organizationListRequestsAfterImportCompletion: 0,
    referenceSetRequests: 0,
    organizations: [],
    entities: [existingEntity], scenes: [], pages: [pageRecord], panels: [panel('panel-a', 1), panel('panel-b', 2)], frames: [frame],
  };
}

async function seed(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.sessionStorage.setItem('lyra:web:manual-token', 'header.payload.signature');
    window.sessionStorage.setItem('lyra:web:workspace-view:email:session', 'story');
    window.localStorage.setItem('lyra:web:ui-language', 'en');
    window.localStorage.setItem('lyra:web:manga-tutorial:v1:email:session', 'seen');
  });
}

async function mockApi(route: Route, state: State): Promise<void> {
  const request = route.request();
  const url = new URL(request.url());
  const pathname = url.pathname;
  const json = async (body: unknown, status = 200): Promise<void> => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  if (request.method() !== 'GET') {
    if (state.handleWrite !== undefined) return state.handleWrite(route);
    return json({});
  }
  if (pathname === '/api/me') return json(session);
  if (pathname === '/api/organizations') {
    if (state.importCompleted) {
      state.organizationListRequestsAfterImportCompletion += 1;
    }
    return json({ organizations: state.organizations });
  }
  if (pathname === '/api/organizations/organization-import/credits/balance') {
    if (state.importCompleted) {
      state.organizationBalanceRequestsAfterImportCompletion += 1;
    }
    return json({ organization_id: organizationWorkspace.organization.id, ...state.organizationBalance });
  }
  if (pathname === '/api/auth/capabilities') return json({ google_sign_in: false, google_linking: false, google_ios: false });
  if (pathname === '/api/generation-quote-capabilities') return json({ image_model: 'gpt-image-2' });
  if (pathname === '/api/story/production-notes-capabilities') return json({ enabled: false });
  if (pathname === '/api/story/page-skeleton-capabilities') return json({ preserve_generated_images: true });
  if (pathname === '/api/works') {
    return json({
      works: url.searchParams.get('organization_id') === organizationWorkspace.organization.id ? [organizationWork] : [work],
    });
  }
  if (pathname === `/api/works/${work.id}/chapters`) return json({ chapters: [chapter] });
  if (pathname === `/api/chapters/${chapter.id}/episodes`) return json({ episodes: [episode] });
  if (pathname === `/api/works/${work.id}/entities`) return json({ entities: state.entities });
  if (/^\/api\/entities\/[^/]+\/reference-set$/.test(pathname)) {
    state.referenceSetRequests += 1;
    const entityId = pathname.split('/')[3] ?? '';
    return json({ entity_id: entityId, primary_ref_id: null, status: 'empty', updated_at: '2026-10-05T00:00:00.000Z', reference_images: [] });
  }
  if (pathname === `/api/episodes/${episode.id}/scenes`) return json({ scenes: state.scenes });
  if (pathname === `/api/episodes/${episode.id}/pages`) return json({ pages: state.pages });
  if (pathname === `/api/pages/${pageRecord.id}/panels`) return json({ panels: state.panels });
  if (pathname === `/api/pages/${pageRecord.id}/frames`) return json({ frames: state.frames });
  if (pathname === `/api/pages/${pageRecord.id}/balloons`) return json({ balloons: [] });
  if (pathname === `/api/pages/${pageRecord.id}/generation-readiness`) return json({ ready: true, blockers: [], warnings: [], estimated_credit_cost: 3, page_revision: 'revision-1' });
  if (pathname === '/api/compositions') return json({ compositions: [composition] });
  if (pathname === '/api/billing/balance') {
    state.balanceRequests += 1;
    if (state.importCompleted) {
      state.balanceRequestsAfterImportCompletion += 1;
    }
    return json(state.balance);
  }
  if (/^\/api\/jobs\//.test(pathname)) return json({ id: pathname.split('/').at(-1), job_type: 'entity_generate', status: 'queued', generation_mode: 'standard', credit_cost: 1, params: { entity_id: 'entity-created' }, result: null, error_message: null, retry_count: 0, created_at: '2026-10-05T00:00:00.000Z', started_at: null, completed_at: null, expires_at: null, cancel_requested_at: null, cancelled_at: null, commit_started_at: null });
  return json(state.balance);
}

async function open(page: Page, state: State, tab: 'Entities' | 'Story' | 'Pages'): Promise<void> {
  await seed(page);
  await page.route('**/api/**', (route) => mockApi(route, state));
  await page.goto('/');
  const stepLabel = {
    Story: '1. Story',
    Entities: '2. Characters',
    Pages: '3. Pages',
  }[tab];
  await page.getByRole('navigation', { name: 'Manga creation steps' }).getByRole('button', { name: stepLabel, exact: true }).click();
}

const imagePngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=';
const imageFile = { name: 'reference.png', mimeType: 'image/png', buffer: Buffer.from(imagePngBase64, 'base64') };

// Design contract (Unified Spec §§2, 6, 7, 10): a paid import analysis may
// auto-confirm only its exact accepted upload token. It must never start preview
// generation. Once confirmation starts, an error is an unknown outcome: the
// client refreshes the saved reference set and never resubmits that token.
const confirmedReferenceSet = (entityId: string, refId = 'ref-upload') => ({
  entity_id: entityId,
  primary_ref_id: refId,
  status: 'partial',
  updated_at: '2026-10-05T00:00:02.000Z',
  reference_images: [{
    ref_id: refId,
    cdn_url: null,
    source: 'upload',
    created_at: '2026-10-05T00:00:02.000Z',
    image_model: null,
    image_provider: null,
    image_provider_model: null,
    image_generation_mode: null,
  }],
});

test('画像import成功はそのupload tokenだけを即時確定し、生成せずpersonal残高を更新する', async ({ page }) => {
  const state = createState();
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  state.handleWrite = async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    writes.push({ path: pathname, body });
    if (pathname === '/api/entities/import-image') {
      state.balance = { ...state.balance, monthly_credits: 10, total_credits: 10 };
      state.importCompleted = true;
      await route.fulfill({ json: { suggested_fields: {}, prompt_supplement: 'robot', tmp_image_token: 'robot-v1' } });
      return;
    }
    if (pathname === '/api/entities/entity-existing/reference/confirm') {
      expect(body).toEqual({
        selected_candidate_tokens: ['robot-v1'],
        primary_candidate_token: 'robot-v1',
        prompt_supplement: 'robot',
      });
      await route.fulfill({ json: confirmedReferenceSet('entity-existing') });
      return;
    }
    throw new Error(`Unexpected write ${pathname}`);
  };

  await open(page, state, 'Entities');
  await expect.poll(() => state.balanceRequests).toBeGreaterThan(0);
  await page.locator('input[type=file]').setInputFiles(imageFile);
  await expect(page.locator('.notice.success')).toBeVisible();
  await expect.poll(() => writes.filter((entry) => entry.path.endsWith('/reference/confirm')).length).toBe(1);
  expect(writes.some((entry) => entry.path === '/api/generation-quotes' || entry.path.endsWith('/generate-reference'))).toBe(false);
  await expect.poll(() => state.balanceRequestsAfterImportCompletion).toBe(1);
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await expect(page.locator('.billing-balance-grid .metric').first()).toContainText('10');
});

test('画像importが500でも返還済みpersonal残高を再取得する', async ({ page }) => {
  const state = createState();
  state.handleWrite = async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/entities/import-image') {
      // The server has already completed its compensating refund before responding.
      state.balance = { ...state.balance, monthly_credits: 11, total_credits: 11 };
      state.importCompleted = true;
      await route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'analysis failed' } } });
      return;
    }
    throw new Error(`Unexpected write ${pathname}`);
  };

  await open(page, state, 'Entities');
  await expect.poll(() => state.balanceRequests).toBeGreaterThan(0);
  await page.locator('input[type=file]').setInputFiles(imageFile);
  await expect(page.locator('.notice.error')).toBeVisible();
  await expect.poll(() => state.balanceRequestsAfterImportCompletion).toBe(1);
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await expect(page.locator('.billing-balance-grid .metric').first()).toContainText('11');
});

test('画像import成功後は元organizationの残高と一覧だけを再取得する', async ({ page }) => {
  test.skip(process.env.VITE_ORGANIZATION_FEATURES_ENABLED?.trim().toLowerCase() !== 'true', 'organization UI is disabled');
  const state = createState();
  state.organizations = [organizationWorkspace];
  state.handleWrite = async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    if (pathname === '/api/entities/import-image') {
      expect(url.searchParams.get('organization_id')).toBe(organizationWorkspace.organization.id);
      state.organizationBalance = { ...state.organizationBalance, monthly_credits: 10, total_credits: 10 };
      state.organizations = [{ ...organizationWorkspace, balance: state.organizationBalance }];
      state.importCompleted = true;
      await route.fulfill({ json: { suggested_fields: {}, prompt_supplement: 'robot', tmp_image_token: 'robot-org-v1' } });
      return;
    }
    if (pathname === '/api/entities/entity-existing/reference/confirm') {
      expect(url.searchParams.get('organization_id')).toBe(organizationWorkspace.organization.id);
      await route.fulfill({ json: confirmedReferenceSet('entity-existing', 'ref-org-upload') });
      return;
    }
    throw new Error(`Unexpected write ${pathname}`);
  };

  await page.addInitScript((organizationId) => window.localStorage.setItem('lyra:web:selected-organization:email:session', organizationId), organizationWorkspace.organization.id);
  await open(page, state, 'Entities');
  await page.locator('input[type=file]').setInputFiles(imageFile);
  await expect(page.locator('.notice.success')).toBeVisible();
  await expect.poll(() => state.organizationBalanceRequestsAfterImportCompletion).toBe(1);
  await expect.poll(() => state.organizationListRequestsAfterImportCompletion).toBe(1);
  expect(state.balanceRequestsAfterImportCompletion).toBe(0);
});

test('new draft importは追加入力を保持してCreate後bindしたexact tokenを自動確定する', async ({ page }) => {
  const state = createState();
  let releaseImport!: () => void; let releaseCreate!: () => void;
  const importPending = new Promise<void>((resolve) => { releaseImport = resolve; });
  const createPending = new Promise<void>((resolve) => { releaseCreate = resolve; });
  const bodies: Array<{ path: string; body: Record<string, unknown> }> = [];
  state.handleWrite = async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    bodies.push({ path, body });
    if (path === '/api/entities/import-image') { await importPending; await route.fulfill({ json: { suggested_fields: { art_style: 'anime' }, prompt_supplement: 'imported prompt', tmp_image_token: 'draft-v3' } }); return; }
    if (path === `/api/works/${work.id}/entities`) {
      await createPending;
      const created: EntityRecord = { ...existingEntity, id: 'entity-created', name: String(body.name), free_description: body.free_description as string | null, structured_fields: body.structured_fields as Record<string, unknown>, prompt_supplement: body.prompt_supplement as string | null, updated_at: '2026-10-05T00:00:01.000Z' };
      state.entities = [created, ...state.entities]; await route.fulfill({ json: created }); return;
    }
    if (path === '/api/entities/entity-created/reference-candidate/bind') { await route.fulfill({ json: { candidate_token: 'bound-v1' } }); return; }
    if (path === '/api/entities/entity-created/reference/confirm') {
      expect(body).toEqual({ selected_candidate_tokens: ['bound-v1'], primary_candidate_token: 'bound-v1', prompt_supplement: 'imported prompt' });
      await route.fulfill({ json: confirmedReferenceSet('entity-created') }); return;
    }
    if (path === '/api/entities/entity-created' && route.request().method() === 'PUT') { const current = state.entities[0]!; const saved = { ...current, ...body, updated_at: '2026-10-05T00:00:02.000Z' }; state.entities[0] = saved as EntityRecord; await route.fulfill({ json: saved }); return; }
    throw new Error(`Unexpected write ${route.request().method()} ${path}`);
  };
  await open(page, state, 'Entities');
  await page.getByRole('button', { name: 'New character', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Imported hero');
  const importRequest = page.waitForRequest((request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/entities/import-image');
  await page.locator('input[type=file]').setInputFiles(imageFile); await importRequest;
  await page.getByRole('textbox', { name: 'Free description', exact: true }).fill('Typed while import waited');
  await page.getByRole('combobox', { name: 'Art style', exact: true }).selectOption('manga');
  const createRequest = page.waitForRequest((request) => request.method() === 'POST' && new URL(request.url()).pathname === `/api/works/${work.id}/entities`);
  releaseImport(); await createRequest;
  await expect(page.getByRole('textbox', { name: 'Free description', exact: true })).toHaveValue('Typed while import waited');
  await expect(page.getByRole('combobox', { name: 'Art style', exact: true })).toHaveValue('manga');

  await page.getByRole('textbox', { name: 'Free description', exact: true }).fill('Typed after create started');
  releaseCreate();
  await expect(page.getByRole('button', { name: 'Save character', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Free description', exact: true })).toHaveValue('Typed after create started');
  await expect.poll(() => bodies.filter((entry) => entry.path.endsWith('/reference/confirm')).length).toBe(1);
  expect(bodies.find((entry) => entry.path.endsWith('/reference-candidate/bind'))?.body).toEqual({ candidate_token: 'draft-v3' });
  expect(bodies.some((entry) => entry.path === '/api/generation-quotes')).toBe(false);
  expect(bodies.some((entry) => entry.path.endsWith('/generate-reference'))).toBe(false);
});

test('確定結果が不明な場合は再送せず、確定状態の再読込だけを行う', async ({ page }) => {
  const state = createState(); let imports = 0; let creates = 0; let binds = 0; let confirmations = 0;
  state.handleWrite = async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (path === '/api/entities/import-image') { imports += 1; await route.fulfill({ json: { suggested_fields: {}, prompt_supplement: 'prompt', tmp_image_token: 'draft-retry' } }); return; }
    if (path === `/api/works/${work.id}/entities`) { creates += 1; const created = { ...existingEntity, id: 'entity-created', name: String(body.name), prompt_supplement: body.prompt_supplement as string, updated_at: '2026-10-05T00:00:01.000Z' }; state.entities = [created, ...state.entities]; await route.fulfill({ json: created }); return; }
    if (path === '/api/entities/entity-created/reference-candidate/bind') { binds += 1; await route.fulfill({ json: { candidate_token: 'bound-retry' } }); return; }
    if (path === '/api/entities/entity-created/reference/confirm') {
      confirmations += 1;
      expect(body).toEqual({ selected_candidate_tokens: ['bound-retry'], primary_candidate_token: 'bound-retry', prompt_supplement: 'prompt' });
      await route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'confirm failed' } } });
      return;
    }
    throw new Error(`Unexpected write ${path}`);
  };
  await open(page, state, 'Entities');
  await page.getByRole('button', { name: 'New character', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Retry hero');
  await page.locator('input[type=file]').setInputFiles(imageFile);
  await expect(page.locator('.notice.error')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save character', exact: true })).toBeVisible();
  const readsBeforeRefresh = state.referenceSetRequests;
  await expect(page.getByRole('button', { name: 'Refresh confirmation status', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Refresh confirmation status', exact: true }).click();
  await expect.poll(() => state.referenceSetRequests).toBeGreaterThan(readsBeforeRefresh);
  expect({ imports, creates, binds, confirmations }).toEqual({ imports: 1, creates: 1, binds: 1, confirmations: 1 });
});

test('確定前のbind失敗は解析とCreateを繰り返さず同じ候補から再開する', async ({ page }) => {
  const state = createState(); let imports = 0; let creates = 0; let binds = 0; let confirmations = 0;
  state.handleWrite = async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/entities/import-image') { imports += 1; await route.fulfill({ json: { suggested_fields: {}, prompt_supplement: 'prompt', tmp_image_token: 'draft-bind' } }); return; }
    if (path === `/api/works/${work.id}/entities`) { creates += 1; const created = { ...existingEntity, id: 'entity-created', name: 'Bind hero' }; state.entities = [created, ...state.entities]; await route.fulfill({ json: created }); return; }
    if (path === '/api/entities/entity-created/reference-candidate/bind') {
      binds += 1;
      if (binds === 1) await route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'bind failed' } } });
      else await route.fulfill({ json: { candidate_token: 'bound-bind' } });
      return;
    }
    if (path === '/api/entities/entity-created/reference/confirm') { confirmations += 1; await route.fulfill({ json: confirmedReferenceSet('entity-created') }); return; }
    throw new Error(`Unexpected write ${path}`);
  };
  await open(page, state, 'Entities');
  await page.getByRole('button', { name: 'New character', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Bind hero');
  await page.locator('input[type=file]').setInputFiles(imageFile);
  await expect(page.getByRole('button', { name: 'Retry confirming imported image', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Retry confirming imported image', exact: true }).click();
  await expect(page.locator('.notice.success')).toBeVisible();
  expect({ imports, creates, binds, confirmations }).toEqual({ imports: 1, creates: 1, binds: 2, confirmations: 1 });
});

test('new draft作成の応答が不明な場合は有料解析とCreateを盲目的に再送しない', async ({ page }) => {
  const state = createState(); let imports = 0; let creates = 0;
  state.handleWrite = async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/entities/import-image') {
      imports += 1;
      await route.fulfill({ json: { suggested_fields: {}, prompt_supplement: 'prompt', tmp_image_token: 'draft-unknown-create' } });
      return;
    }
    if (path === `/api/works/${work.id}/entities`) {
      creates += 1;
      await route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'create outcome unknown' } } });
      return;
    }
    throw new Error(`Unexpected write ${path}`);
  };
  await open(page, state, 'Entities');
  await page.getByRole('button', { name: 'New character', exact: true }).first().click();
  await page.locator('input[type=file]').setInputFiles(imageFile);
  await expect(page.locator('.notice.error')).toBeVisible();
  await page.getByRole('button', { name: 'Retry confirming imported image', exact: true }).click();
  await expect(page.locator('.notice.error')).toContainText('could not be confirmed');
  expect({ imports, creates }).toEqual({ imports: 1, creates: 1 });
});

test('同tickのimport再送を一回に絞り、new draftを一度だけ作成・bind・確定する', async ({ page }) => {
  const state = createState(); let imports = 0; let creates = 0; let binds = 0; let confirmations = 0; let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  state.handleWrite = async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/entities/import-image') { imports += 1; await pending; await route.fulfill({ json: { suggested_fields: {}, prompt_supplement: '', tmp_image_token: 'draft-only' } }); return; }
    if (path === `/api/works/${work.id}/entities`) {
      creates += 1;
      const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      expect(body.name).toBe('Imported character');
      const created = { ...existingEntity, id: 'entity-created', name: String(body.name), updated_at: '2026-10-05T00:00:01.000Z' };
      state.entities = [created, ...state.entities]; await route.fulfill({ json: created }); return;
    }
    if (path === '/api/entities/entity-created/reference-candidate/bind') { binds += 1; await route.fulfill({ json: { candidate_token: 'bound-only' } }); return; }
    if (path === '/api/entities/entity-created/reference/confirm') { confirmations += 1; await route.fulfill({ json: confirmedReferenceSet('entity-created') }); return; }
    throw new Error(`Unexpected write ${path}`);
  };
  await open(page, state, 'Entities');
  await page.getByRole('button', { name: 'New character', exact: true }).first().click();
  await page.locator('input[type=file]').evaluate((input, base64) => {
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'candidate.png', { type: 'image/png' }));
    Object.defineProperty(input, 'files', { configurable: true, value: transfer.files });
    input.dispatchEvent(new Event('change', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
  }, imagePngBase64);
  await expect.poll(() => imports).toBe(1); release();
  await expect(page.locator('.notice.success')).toBeVisible();
  expect({ imports, creates, binds, confirmations }).toEqual({ imports: 1, creates: 1, binds: 1, confirmations: 1 });
});

test('Storyでは非推奨のscene入力を隠し、初期表示でscene書込みを送らない', async ({ page }) => {
  const state = createState();
  state.handleWrite = async (route) => {
    throw new Error(`Unexpected write ${route.request().method()} ${new URL(route.request().url()).pathname}`);
  };
  await open(page, state, 'Story');
  await expect(page.getByText('Scenes', { exact: true })).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Location', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeHidden();
  expect(state.scenes).toEqual([]);
});

test('ページ設計開始に失敗した場合は未保存のpage入力を消さない', async ({ page }) => {
  const state = createState();
  let pageSaves = 0;
  let skeletonRequests = 0;
  state.handleWrite = async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/api/pages/${pageRecord.id}` && route.request().method() === 'PUT') {
      pageSaves += 1;
      const body = route.request().postDataJSON() as Record<string, unknown>;
      expect(body.style_reference).toEqual({ title: 'Keep after failure', notes: null });
      const saved = {
        ...pageRecord,
        layout_config: { ...pageRecord.layout_config, style_reference: body.style_reference },
        updated_at: '2026-10-05T00:00:01.000Z',
      };
      state.pages = [saved];
      await route.fulfill({ json: saved });
      return;
    }
    if (path === `/api/episodes/${episode.id}` && route.request().method() === 'PUT') { await route.fulfill({ json: episode }); return; }
    if (path === `/api/episodes/${episode.id}/generate-page-skeleton`) {
      skeletonRequests += 1;
      await route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'skeleton failed' } } });
      return;
    }
    throw new Error(`Unexpected write ${path}`);
  };
  await open(page, state, 'Pages');
  const style = page.getByRole('textbox', { name: 'Art style reference', exact: true }); await style.fill('Keep after failure');
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Autofill manga settings', exact: true }).click();
  await expect(page.locator('.notice.error')).toBeVisible(); await expect(style).toHaveValue('Keep after failure');
  expect({ pageSaves, skeletonRequests }).toEqual({ pageSaves: 1, skeletonRequests: 1 });
});

test('panel削除はdirty framesを一度の確認で守りnonselected削除後も選択を維持する', async ({ page }) => {
  const state = createState(); let deletes = 0;
  state.handleWrite = async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/panels/panel-b' && route.request().method() === 'DELETE') { deletes += 1; state.panels = state.panels.filter((item) => item.id !== 'panel-b'); await route.fulfill({ status: 204 }); return; }
    if (path === '/api/panels/panel-a' && route.request().method() === 'DELETE') { deletes += 1; await route.fulfill({ status: 204 }); return; }
    throw new Error(`Unexpected write ${path}`);
  };
  await open(page, state, 'Pages');
  await page.getByText('Advanced frame geometry', { exact: true }).click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).first().fill('0.25');
  page.once('dialog', (dialog) => dialog.dismiss()); await page.locator('.panel-delete-button').click();
  expect(deletes).toBe(0); await expect(page.getByRole('spinbutton', { name: 'X', exact: true }).first()).toHaveValue('0.25');
  let confirmations = 0; page.once('dialog', async (dialog) => { confirmations += 1; await dialog.accept(); });
  await page.locator('.panel-order-row').nth(1).getByRole('button', { name: 'Delete panel', exact: true }).click();
  await expect.poll(() => deletes).toBe(1); expect(confirmations).toBe(1);
  await expect(page.locator('.panel-order-row').first()).toHaveClass(/active/);
  await expect(page.getByRole('textbox', { name: 'Situation', exact: true })).toHaveValue('Situation 1');
});

test('import待機中にTypeを変更しても元typeの候補を保持し戻せば再解析せずbind・確定する',async({page})=>{
  const state=createState();let imports=0,creates=0,binds=0,confirmations=0;let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  state.handleWrite=async route=>{
    const path=new URL(route.request().url()).pathname;
    const body=(route.request().postDataJSON()??{}) as Record<string,unknown>;
    if(path==='/api/entities/import-image'){imports+=1;await pending;await route.fulfill({json:{suggested_fields:{art_style:'anime'},prompt_supplement:'original character prompt',tmp_image_token:'draft-original-type'}});return;}
    if(path==='/api/works/'+work.id+'/entities'){
      creates+=1;const created:EntityRecord={...existingEntity,id:'entity-created',entity_type:body.entity_type as EntityRecord['entity_type'],name:String(body.name),updated_at:'2026-10-05T00:00:01.000Z'};
      state.entities=[created,...state.entities];await route.fulfill({json:created});return;
    }
    if(path==='/api/entities/entity-created/reference-candidate/bind'){
      binds+=1;expect(body).toEqual({candidate_token:'draft-original-type'});await route.fulfill({json:{candidate_token:'bound-original-type'}});return;
    }
    if(path==='/api/entities/entity-created/reference/confirm'){
      confirmations+=1;expect(body).toEqual({selected_candidate_tokens:['bound-original-type'],primary_candidate_token:'bound-original-type',prompt_supplement:'original character prompt'});await route.fulfill({json:confirmedReferenceSet('entity-created')});return;
    }
    throw new Error('Unexpected write '+path);
  };
  await open(page,state,'Entities');await page.getByRole('button',{name:'New character',exact:true}).first().click();
  await page.getByRole('textbox',{name:'Name',exact:true}).fill('Keep original image');
  const sent=page.waitForRequest(request=>new URL(request.url()).pathname==='/api/entities/import-image');
  await page.locator('input[type=file]').setInputFiles(imageFile);await sent;
  const type=page.getByRole('combobox',{name:'Type',exact:true});await type.selectOption('object');release();
  await expect(page.locator('.notice.info')).toBeVisible();
  await page.getByRole('button',{name:'Create character',exact:true}).click();
  await expect(page.locator('.notice.error')).toBeVisible();expect(creates).toBe(0);
  await type.selectOption('character');await page.getByRole('button',{name:'Retry confirming imported image',exact:true}).click();
  await expect(page.locator('.notice.success')).toBeVisible();expect({imports,creates,binds,confirmations}).toEqual({imports:1,creates:1,binds:1,confirmations:1});
});
