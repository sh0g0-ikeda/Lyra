import { expect, test as base, type ConsoleMessage, type Locator, type Page, type Route } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CurrentSessionRecord, OrganizationWorkspaceRecord } from '../src/types/api';

// React's error boundary catches render failures before pageerror can report them.
// Keep both diagnostics in the mocked smoke gate and its failure artifacts.
const test = base.extend<{ browserRuntimeErrors: void }>({
  browserRuntimeErrors: [async ({ page }, use, testInfo) => {
    const errors: string[] = [];
    const onPageError = (error: Error): void => { errors.push(error.stack ?? error.message); };
    const onConsoleError = (message: ConsoleMessage): void => {
      if (message.type() === 'error' && message.text().includes('Unexpected web render failure')) {
        errors.push(message.text());
      }
    };
    page.on('pageerror', onPageError);
    page.on('console', onConsoleError);
    await use();
    page.off('pageerror', onPageError);
    page.off('console', onConsoleError);
    if (errors.length > 0) {
      await testInfo.attach('browser-runtime-errors', {
        body: errors.join('\n\n'),
        contentType: 'text/plain',
      });
    }
    expect(errors, 'The console must not throw or enter its render error boundary').toEqual([]);
  }, { auto: true }],
});

const manualTokenStorageKey = 'lyra:web:manual-token';

test('配信中のWebで開いたタブが切り替え後も下書きを保持してPDFを保存できる', async ({ page }, testInfo) => {
  const assets = testInfo.outputPath('released-assets');
  execFileSync('node', ['scripts/restoreReleasedAssets.mjs', assets]);
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.addInitScript(() => {
    const expiresAt = Date.now() + 3_600_000;
    const audience = '6b2h941o888u2l7ejhv5jog94';
    const token = (claims: Record<string, string | number>): string =>
      'fixture.' + btoa(JSON.stringify({ exp: Math.floor(expiresAt / 1000), ...claims })) + '.fixture';
    sessionStorage.setItem('lyra:web:cognito-session', JSON.stringify({
      accessToken: token({ token_use: 'access', client_id: audience }),
      idToken: token({ token_use: 'id', aud: audience }),
      expiresAt,
    }));
  });
  const pdfChunk = 'jspdf.es.min-7UXyf_23.js';
  let cutover = false;
  const requestedAfterCutover: string[] = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://app.lyra-editor.com') return route.abort();
    if (url.pathname.startsWith('/api/')) return mockApi(route);
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><html><head><link rel="stylesheet" href="/assets/index-CYnoo3yv.css"></head><body><div id="root"></div><script type="module" src="/assets/index-D8wmWVX6.js"></script></body></html>',
    });
    const filename = /^\/assets\/([\w.-]+\.(?:js|css))$/u.exec(url.pathname)?.[1];
    if (!filename || (filename === pdfChunk && !cutover)) return route.abort();
    if (cutover) requestedAfterCutover.push(filename);
    return route.fulfill({ body: await readFile(join(assets, filename)), contentType: filename.endsWith('.css') ? 'text/css' : 'text/javascript' });
  });
  await page.goto('https://app.lyra-editor.com/');
  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Unsaved text from the released tab');
  cutover = true;
  await openMangaStep(page, '3. Pages');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export all', exact: true }).click();
  const download = await downloadPromise;
  const pdfPath = testInfo.outputPath('released-tab.pdf');
  await download.saveAs(pdfPath);
  expect((await readFile(pdfPath)).subarray(0, 5).toString()).toBe('%PDF-');
  expect(requestedAfterCutover).toContain(pdfChunk);
  await openMangaStep(page, '1. Story');
  await expect(draft).toHaveValue('Unsaved text from the released tab');
});
const uiLanguageStorageKey = 'lyra:web:ui-language';
const workspaceViewStorageKey = 'lyra:web:workspace-view:email:session';
const mangaTutorialStorageKey = 'lyra:web:manga-tutorial:v1:email:session';
const legacyTrackedJobsStorageKey = 'lyra:web:tracked-jobs:email:session';
const validFixturePng = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAPCAYAAADd/14OAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVQokWNQSDjwnxjMMKpQYTR4EshMFADq+FD6KvaDMAAAAABJRU5ErkJggg==';

// Unified Spec §2/§10: additive bootstrap creates the complete editing target;
// retries reuse the request ID and one-shots hide only their validated graph.
for (const mode of ['one_shot', 'series'] as const) {
  test(`${mode}を作成した場合に最初の本文編集へ直接進み再訪しても形式を保つ`, async ({ page }, testInfo) => {
    await seedEnglishUi(page);
    await seedAuthenticatedSession(page);
    const createdWork = { ...work, id: '22222222-2222-4222-8222-222222222222', title: 'New short story' };
    const createdChapter = { ...chapter, id: 'new-chapter', work_id: createdWork.id, title: 'Chapter 1' };
    const createdEpisode = { ...episode, id: 'new-episode', chapter_id: createdChapter.id, title: 'Episode 1',
      introduction: '', middle: '', climax: '', ending_hook: '', page_skeleton_generated: false };
    let created = false;
    const requests: Record<string, unknown>[] = [];
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/work-bootstraps') {
        requests.push(route.request().postDataJSON() as Record<string, unknown>);
        if (requests.length === 1) return route.fulfill({ status: 503, json: { error: { code: 'TEMPORARY', message: 'Try again' } } });
        created = true;
        return route.fulfill({ json: { work: createdWork, chapter: createdChapter, episode: createdEpisode, mode } });
      }
      if (path === '/api/work-creation-metadata') return route.fulfill({ json: { metadata: created ? [{
        work_id: createdWork.id, mode, entry_chapter_id: createdChapter.id, entry_episode_id: createdEpisode.id,
      }] : [] } });
      if (path === '/api/works' && route.request().method() === 'GET') return route.fulfill({ json: { works: mode === 'one_shot' ? (created ? [createdWork] : []) : (created ? [work, createdWork] : [work]) } });
      if (path === `/api/works/${createdWork.id}/chapters`) return route.fulfill({ json: { chapters: [createdChapter] } });
      if (path === `/api/chapters/${createdChapter.id}/episodes`) return route.fulfill({ json: { episodes: [createdEpisode] } });
      if (path === `/api/works/${createdWork.id}/entities`) return route.fulfill({ json: { entities: [] } });
      if (path === `/api/episodes/${createdEpisode.id}/pages`) return route.fulfill({ json: { pages: [] } });
      if (path === `/api/episodes/${createdEpisode.id}/scenes`) return route.fulfill({ json: { scenes: [] } });
      return mockApi(route);
    });
    await page.goto('/');
    const sidebar = page.locator('aside.sidebar');
    await sidebar.getByRole('button', { name: mode === 'one_shot' ? 'Create one-shot' : 'Create series', exact: true }).click();
    await sidebar.getByRole('textbox', { name: 'Title', exact: true }).fill(createdWork.title);
    const create = sidebar.getByRole('button', { name: 'Create', exact: true });
    await create.click();
    await expect(create).toBeEnabled();
    await expect.poll(() => requests.length).toBe(1);
    await create.click();
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[1]).toMatchObject({ title: createdWork.title, mode, request_id: expect.any(String) });
    await expect(page.getByRole('textbox', { name: 'Whole story draft', exact: true })).toHaveValue('');
    await expect(page.locator('.creation-context')).toContainText(createdWork.title);
    await expect(page.locator('.manga-library')).toHaveCount(0);
    const createdNode = sidebar.getByRole('button', { name: createdWork.title, exact: true }).locator('..').locator('..');
    if (mode === 'one_shot') await expect(createdNode.locator('.story-hierarchy-children')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.creation-context')).toContainText(createdWork.title);
    await expect(page.getByRole('textbox', { name: 'Whole story draft', exact: true })).toBeVisible();
    if (mode === 'one_shot') {
      await expect(sidebar.getByRole('button', { name: createdWork.title, exact: true }).locator('..').locator('..').locator('.story-hierarchy-children')).toHaveCount(0);
      await expect(page.locator('.episode-draft-section').getByRole('textbox', { name: 'Title', exact: true })).toHaveCount(0);
      await expect(page.locator('.episode-draft-section button.danger')).toHaveCount(0);
    }
    await expect(page.locator('.splash-overlay')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`${mode}-editor-desktop.png`) });
    if (mode === 'one_shot') {
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByRole('textbox', { name: 'Whole story draft', exact: true })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('one_shot-editor-mobile.png') });
    }
  });
}

test('キャラ画面を開くと写真と空枠が並び、拡大と人物選択を別々に操作できる', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  const cast = Array.from({ length: 9 }, (_, index) => ({
    ...entity, id: index === 0 ? entity.id : `cast-${index + 1}`, name: `Actor ${index + 1}`,
  }));
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/api/works/${work.id}/entities`) return route.fulfill({ json: { entities: cast } });
    if (path === `/api/entities/${cast[0].id}/reference-set`) return route.fulfill({ json: {} });
    if (path.endsWith('/reference-set')) {
      const hasPhoto = path === '/api/entities/cast-2/reference-set';
      return route.fulfill({ json: { entity_id: path.split('/')[3], status: hasPhoto ? 'ready' : 'empty',
        primary_ref_id: hasPhoto ? 'saved-portrait' : null, updated_at: entity.updated_at,
        reference_images: hasPhoto ? [{ ref_id: 'saved-portrait', source: 'generated', created_at: entity.updated_at }] : [],
      } });
    }
    if (path === '/api/entities/cast-2/reference/saved-portrait/image') return route.fulfill({
      contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
    });
    return mockApi(route);
  });
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  const roster = page.getByRole('group', { name: 'Character portraits' });
  await expect(roster.getByRole('button', { name: 'Actor 1 Character', exact: true })).toBeVisible();
  await expect(roster.getByRole('button', { name: 'Actor 1 Character', exact: true }).locator('img')).toHaveCount(0);
  await expect(roster.getByRole('button', { name: 'Enlarge image of Actor 1', exact: true })).toHaveCount(0);
  await expect(roster.getByRole('button', { name: 'Actor 2 Character', exact: true }).locator('img')).toBeVisible();
  await roster.getByRole('button', { name: 'Enlarge image of Actor 2', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('img')).toBeVisible();
  await dialog.getByRole('button').click();
  await expect(page.getByLabel('Name', { exact: true }).first()).toHaveValue('Actor 1');
  await roster.getByRole('button', { name: 'Actor 2 Character', exact: true }).click();
  await expect(page.getByLabel('Name', { exact: true }).first()).toHaveValue('Actor 2');
  await page.getByRole('button', { name: 'Next characters' }).click();
  await roster.getByRole('button', { name: 'Actor 9 Character', exact: true }).click();
  await expect(page.getByLabel('Name', { exact: true }).first()).toHaveValue('Actor 9');
  await page.getByLabel('Select character', { exact: true }).selectOption(cast[0].id);
  await expect(roster.getByRole('button', { name: 'Actor 1 Character', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

// Unified Spec §2/§6/§7/§8/§10: Web only changes this editor UI. Keep the
// authenticated standard preview/confirm API flow intact and reachable.
test('キャラ編集は生成した新規画像だけを自動確定できる', async ({ page }, testInfo) => {
  const previewJobId = 'entity-preview-job';
  let confirmed = false;
  let quoteRequests = 0;
  let acceptRequests = 0;
  let confirmRequests = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('https://cdn.example.test/preview-token.png', async (route) => {
    await route.fulfill({ contentType: 'image/png', body: Buffer.from(validFixturePng, 'base64') });
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/me') {
      await route.fulfill({ json: { ...currentSession, capabilities: { web_image_delivery: true } } });
      return;
    }
    if (pathname === `/api/entities/${entity.id}/reference-set`) {
      await route.fulfill({ json: confirmed ? {
        entity_id: entity.id, primary_ref_id: 'confirmed-ref', status: 'ready', updated_at: entity.updated_at,
        reference_images: [{ ref_id: 'confirmed-ref', source: 'generated', created_at: entity.updated_at }],
      } : { entity_id: entity.id, primary_ref_id: null, status: 'empty', updated_at: entity.updated_at, reference_images: [] } });
      return;
    }
    if (pathname === '/api/generation-quote-capabilities') {
      await route.fulfill({ json: { image_model: 'gpt-image-2.5-sunburst' } });
      return;
    }
    if (pathname === '/api/generation-quotes' && request.method() === 'POST') {
      quoteRequests += 1;
      await route.fulfill({ json: {
        quote_id: 'preview-quote', quote_token: 'preview-token-secret', operation: 'entity_preview', target_id: entity.id,
        billing_scope: { kind: 'personal', organization_id: null }, image_model: 'gpt-image-2.5-sunburst', quality: 'medium',
        render_style: 'color', reference_count: 0, amount_credits: 1, pricing_version: 'v1', input_revision: 'a'.repeat(64),
        expires_at: '2099-01-01T00:00:00.000Z', blockers: [],
      } });
      return;
    }
    if (pathname === '/api/generation-quotes/preview-quote/accept' && request.method() === 'POST') {
      acceptRequests += 1;
      const payload = request.postDataJSON() as Record<string, unknown>;
      expect(payload.quote_token).toBe('preview-token-secret');
      expect(typeof payload.request_key).toBe('string');
      await route.fulfill({ json: { quote_id: 'preview-quote', job_id: previewJobId, status: 'queued', amount_credits: 1,
        charged_credits: 1, refunded_credits: 0, accepted_at: '2026-12-07T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z' } });
      return;
    }
    if (pathname === `/api/jobs/${previewJobId}`) {
      await route.fulfill({ json: {
        id: previewJobId, job_type: 'entity_generate', status: 'completed', generation_mode: 'standard', credit_cost: 1,
        params: { entity_id: entity.id }, result: { candidates: [{ candidate_token: 'preview-token', cdn_url: 'https://cdn.example.test/preview-token.png' }] }, error_message: null,
        retry_count: 0, created_at: entity.created_at, started_at: entity.created_at, completed_at: entity.updated_at,
        expires_at: null, cancel_requested_at: null, cancelled_at: null, commit_started_at: null,
      } });
      return;
    }
    if (pathname === `/api/entities/${entity.id}/reference-candidate/preview-token/image`) {
      await route.fulfill({ contentType: 'image/png', body: Buffer.from(validFixturePng, 'base64') });
      return;
    }
    if (pathname === `/api/entities/${entity.id}/reference/confirmed-ref/image`) {
      await route.fulfill({ contentType: 'image/png', body: Buffer.from(validFixturePng, 'base64') });
      return;
    }
    if (pathname === `/api/entities/${entity.id}/reference/confirm` && request.method() === 'POST') {
      confirmRequests += 1;
      expect(request.postDataJSON()).toMatchObject({ selected_candidate_tokens: ['preview-token'], primary_candidate_token: 'preview-token' });
      confirmed = true;
      await route.fulfill({ json: { entity_id: entity.id, primary_ref_id: 'confirmed-ref', status: 'ready', updated_at: entity.updated_at, reference_images: [] } });
      return;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  const editor = page.getByRole('heading', { name: 'Character editor', exact: true }).locator('xpath=ancestor::section[1]');
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  const type = editor.getByRole('combobox', { name: 'Type', exact: true });
  await expect(name).toBeVisible();
  await expect(type).toBeVisible();
  expect((await name.boundingBox())!.x).toBeLessThan((await type.boundingBox())!.x);

  await page.getByRole('button', { name: 'Check the character appearance', exact: true }).click();
  await expect.poll(() => quoteRequests).toBe(1);
  await expect(page.getByRole('dialog', { name: 'Confirm image generation', exact: true })).toBeVisible();
  expect(acceptRequests).toBe(0);
  await page.getByRole('dialog', { name: 'Confirm image generation', exact: true }).getByRole('button', { name: 'Generate character image', exact: true }).click();
  await expect.poll(() => acceptRequests).toBe(1);
  await expect.poll(() => confirmRequests).toBe(1);
  await expect(page.getByText('Confirmed references', { exact: true })).toBeVisible();
  await page.locator('.preview-confirm-grid').screenshot({ path: testInfo.outputPath('character-preview-auto-confirm-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath('character-preview-confirm-mobile.png') });
});

test('単一画像の残高不足ではacceptせず購入・プラン導線を表示する', async ({ page }) => {
  let acceptRequests = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/generation-quote-capabilities') {
      await route.fulfill({ json: { image_model: 'gpt-image-2.5-sunburst' } });
      return;
    }
    if (pathname === '/api/generation-quotes' && request.method() === 'POST') {
      await route.fulfill({ json: {
        quote_id: 'insufficient-quote', quote_token: 'opaque', operation: 'entity_preview', target_id: entity.id,
        billing_scope: { kind: 'personal', organization_id: null }, image_model: 'gpt-image-2.5-sunburst', quality: 'medium',
        render_style: 'color', reference_count: 0, amount_credits: 5, pricing_version: 'v1', input_revision: 'a'.repeat(64),
        expires_at: '2099-01-01T00:00:00.000Z', blockers: [],
      } });
      return;
    }
    if (pathname === '/api/billing/balance') {
      await route.fulfill({ json: { monthly_credits: 2, purchased_credits: 0, total_credits: 2, monthly_expires_at: null, plan_code: 'free', subscription_plans: [] } });
      return;
    }
    if (pathname.includes('/generation-quotes/insufficient-quote/accept')) {
      acceptRequests += 1;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  await page.getByRole('button', { name: 'Check the character appearance', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm image generation', exact: true });
  await expect(dialog.getByRole('alert')).toContainText('You need 5 credits, but the current balance is 2.');
  expect(acceptRequests).toBe(0);
  await dialog.getByRole('button', { name: 'View credits and plans', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible();
  expect(acceptRequests).toBe(0);
});

test('新規キャラ下書きは生成を無効化し、画像追加を一つのラベルで案内する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockApi(route));
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  await page.getByRole('button', { name: 'New character', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Check the character appearance', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja');
  await expect(page.getByText('画像をアップロードしてキャラクターを追加', { exact: true })).toBeVisible();
});

test('話の名前付きキャラを一括保存し、保存済み選択肢を通常の編集画面で再読込できる', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  const rin = {
    ...entity,
    id: 'entity-rin',
    name: 'Rin',
    // The server omitted gender; the editor must retain that blank instead of selecting a default.
    structured_fields: { hair: { color: 'silver' } },
    updated_at: '2026-04-27T00:00:00.000Z',
  };
  let currentRin = rin;
  let savedEntities = [entity];
  let autofillRequests = 0;
  const appearanceReviewRequests: Array<Record<string, unknown>> = [];
  let appearanceReviewConflict = true;
  let unresolvedOnly = false;
  const imageGenerationRequests: string[] = [];
  await page.route('**/api/**', async route => {
    const requestUrl = new URL(route.request().url());
    const path = requestUrl.pathname;
    if (path === '/api/story/character-autofill-capabilities') return route.fulfill({ json: { enabled: true } });
    if (path === `/api/episodes/${episode.id}/character-autofill`) {
      autofillRequests += 1;
      expect(requestUrl.searchParams.get('appearance_review')).toBe('1');
      expect(route.request().postDataJSON()).toEqual({ version: episode.version });
      savedEntities = [entity, currentRin];
      return route.fulfill({ json: {
        version: episode.version,
        characters: [
          { entity_id: rin.id, name: rin.name, created: true, states_added: 0 },
          { entity_id: entity.id, name: entity.name, created: false, states_added: 1 },
        ],
        skipped_names: unresolvedOnly ? [] : ['Unknown twin'],
        appearance_review: {
          suggestions: unresolvedOnly ? [] : [
            { entity_id: rin.id, name: rin.name, field: 'hair.color', value: 'black', quote: 'Rin had black hair.', expected_updated_at: rin.updated_at },
            { entity_id: rin.id, name: rin.name, field: 'hair.color', value: 'black', quote: 'Her raven hair shone.', expected_updated_at: rin.updated_at },
            { entity_id: rin.id, name: rin.name, field: 'eyes.color', value: 'blue', quote: 'Her eyes were blue.', expected_updated_at: rin.updated_at },
          ],
          unresolved: [{ quote: 'A red light moved in the shadows.', reason: 'unverified_trait' }],
        },
      } });
    }
    if (path === `/api/entities/${rin.id}/appearance-review` && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      appearanceReviewRequests.push(body);
      if (appearanceReviewConflict) {
        appearanceReviewConflict = false;
        currentRin = { ...currentRin, updated_at: '2026-04-27T00:01:00.000Z' };
        savedEntities = [entity, currentRin];
        return route.fulfill({ status: 409, json: { error: { code: 'RESOURCE_STALE', message: 'Reload the character.' } } });
      }
      currentRin = {
        ...currentRin,
        structured_fields: body.field === 'hair.color'
          ? { ...currentRin.structured_fields, hair: { color: body.value } }
          : { ...currentRin.structured_fields, eyes: { color: body.value } },
        updated_at: body.field === 'hair.color' ? '2026-04-27T00:02:00.000Z' : '2026-04-27T00:03:00.000Z',
      };
      savedEntities = [entity, currentRin];
      return route.fulfill({ json: currentRin });
    }
    if (path === `/api/entities/${rin.id}` && route.request().method() === 'GET') return route.fulfill({ json: currentRin });
    if (path.includes('/reference/generate') || path.includes('/preview')) imageGenerationRequests.push(path);
    if (path === `/api/works/${work.id}/entities` && route.request().method() === 'GET') {
      return route.fulfill({ json: { entities: savedEntities } });
    }
    if (path === `/api/entities/${rin.id}/reference-set`) {
      return route.fulfill({ json: {
        entity_id: rin.id,
        primary_ref_id: null,
        status: 'empty',
        updated_at: rin.updated_at,
        reference_images: [],
      } });
    }
    return mockApi(route);
  });
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  await page.getByLabel('Free description', { exact: true }).first().fill('Keep this unsaved edit');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Extract characters from script', exact: true }).click();
  await expect.poll(() => autofillRequests).toBe(0);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Extract characters from script', exact: true }).click();
  await expect.poll(() => autofillRequests).toBe(1);
  await expect(page.getByText('2 saved characters are available in the character portraits above.', { exact: true })).toBeVisible();
  await expect(page.getByText('Unknown twin', { exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply this field', exact: true })).toHaveCount(0);
  const reviewDetails = page.locator('details.advanced-disclosure').filter({ hasText: 'Review saved-character details' });
  await expect(reviewDetails).toHaveCount(1);
  await expect(reviewDetails).not.toHaveAttribute('open', '');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja');
  await page.getByRole('button', { name: 'アカウントメニュー', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const autofillPanel = page
    .getByRole('heading', { name: 'キャラ情報の自動入力', exact: true })
    .locator('xpath=ancestor::section[1]');
  const extractCharacters = page.getByRole('button', { name: '脚本からキャラ情報を抽出', exact: true });
  await expect(extractCharacters).toBeVisible();
  await expect(autofillPanel.getByRole('button', { name: '脚本からキャラ情報を抽出', exact: true })).toHaveCount(0);
  await extractCharacters.evaluate((element) => window.scrollBy(0, element.getBoundingClientRect().top - 230));
  await page.screenshot({ path: '../../.tmp/web-final-characters-mobile.png' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'アカウントメニュー', exact: true }).click();
  await page.getByRole('combobox', { name: '言語', exact: true }).selectOption('en');
  await reviewDetails.locator('summary').click();
  await expect(page.getByText('Unknown twin', { exact: true })).toBeVisible();
  await expect(page.getByText('Hair color', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Rin had black hair.', { exact: false })).toBeVisible();
  await expect(page.getByText('This could not be verified as a character trait.', { exact: true })).not.toBeVisible();
  await expect(page.getByText('A red light moved in the shadows.', { exact: false })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply this field', exact: true })).toHaveCount(3);
  await page.getByRole('button', { name: 'Rin Character', exact: true }).click();
  await expect(page.getByLabel('Name', { exact: true }).first()).toHaveValue('Rin');
  await expect(page.getByRole('combobox', { name: 'Gender', exact: true })).toHaveValue('');
  await expect(page.getByRole('combobox', { name: 'Hair color', exact: true })).toHaveValue('silver');
  await page.getByLabel('Free description', { exact: true }).first().fill('Keep this pending review edit');
  await page.getByRole('button', { name: 'Apply this field', exact: true }).first().click();
  await expect(page.getByText('This character changed elsewhere. The latest character was loaded; review and apply again.', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Free description', { exact: true }).first()).toHaveValue('Keep this pending review edit');
  await page.getByRole('button', { name: 'Apply this field', exact: true }).first().click();
  await expect.poll(() => appearanceReviewRequests).toHaveLength(2);
  expect(appearanceReviewRequests[0]).toEqual({ field: 'hair.color', value: 'black', expected_updated_at: rin.updated_at });
  expect(appearanceReviewRequests[1]).toEqual({ field: 'hair.color', value: 'black', expected_updated_at: '2026-04-27T00:01:00.000Z' });
  await expect(page.getByRole('button', { name: 'Apply this field', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Apply this field', exact: true }).click();
  await expect.poll(() => appearanceReviewRequests).toHaveLength(3);
  expect(appearanceReviewRequests[2]).toEqual({ field: 'eyes.color', value: 'blue', expected_updated_at: '2026-04-27T00:02:00.000Z' });
  await expect(page.getByLabel('Free description', { exact: true }).first()).toHaveValue('Keep this pending review edit');
  expect(imageGenerationRequests).toEqual([]);

  await page.reload();
  await openMangaStep(page, '2. Characters');
  await page.getByRole('button', { name: 'Rin Character', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Gender', exact: true })).toHaveValue('');
  await expect(page.getByRole('combobox', { name: 'Hair color', exact: true })).toHaveValue('black');
  await expect(page.getByRole('combobox', { name: 'Hair color', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Hair color', exact: true })).toHaveValue('black');
  unresolvedOnly = true;
  await page.getByRole('button', { name: 'Extract characters from script', exact: true }).click();
  await expect.poll(() => autofillRequests).toBe(2);
  await expect(page.getByText('2 saved characters are available in the character portraits above.', { exact: true })).toBeVisible();
  await expect(reviewDetails).toHaveCount(0);
  await expect(page.getByText('A red light moved in the shadows.', { exact: false })).not.toBeVisible();
  await page.getByRole('button', { name: 'Rin Character', exact: true }).click();
  await expect(page.getByLabel('Name', { exact: true }).first()).toHaveValue('Rin');
});

test('話から抽出した外見をキャラ欄で確認でき、既存キャラには編集した状態だけを保存する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  const writes: { path: string; body: unknown }[] = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/story/character-suggestion-capabilities') return route.fulfill({ json: { enabled: true } });
    if (path.endsWith('/character-suggestions')) return route.fulfill({ json: { version: 1, characters: [
      { name: 'Rin', name_quote: 'Rin wears a silver coat.', entity_type: 'character', status: 'new', entity_ids: [],
        appearance: [{ field: 'clothing', value: 'silver coat', quote: 'Rin wears a silver coat.' },
          { field: 'clothing', value: 'blue belt', quote: 'Rin has a blue belt.' }], changes: [] },
      { name: entity.name, name_quote: 'Mizuki tears her sleeve.', entity_type: 'character', status: 'existing', entity_ids: [entity.id],
        appearance: [], changes: [{ label: 'Torn sleeve', description: 'tears her sleeve', quote: 'Mizuki tears her sleeve.' }] },
    ] } });
    if (route.request().method() !== 'GET') writes.push({ path, body: route.request().postDataJSON() });
    if (path === '/api/entities/' + entity.id + '/states') {
      return route.fulfill({ json: route.request().method() === 'GET' ? { entity_states: [] } : { id: 'new-state' } });
    }
    return mockApi(route);
  });
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  await page.getByRole('button', { name: 'Find from this episode' }).click();
  await page.getByRole('button', { name: 'Open new draft' }).click();
  await expect(page.getByLabel('Name', { exact: true }).first()).toHaveValue('Rin');
  await expect(page.getByLabel('Clothing details', { exact: true })).toHaveValue('silver coat / blue belt');
  await expect(page.getByLabel('Free description', { exact: true }).first()).toHaveValue('');
  await page.getByRole('button', { name: 'Edit state', exact: true }).click();
  await page.getByLabel('State description', { exact: true }).fill('Her left sleeve is torn');
  expect(writes).toEqual([]);
  await page.getByRole('button', { name: 'Save state', exact: true }).click();
  await expect.poll(() => writes).toEqual([{ path: '/api/entities/' + entity.id + '/states',
    body: { name: 'Torn sleeve', description: 'Her left sleeve is torn' } }]);
});
const personalTrackedJobsStorageKey = `${legacyTrackedJobsStorageKey}:workspace:personal`;
const cancellableStoryJobId = '77777777-7777-4777-8777-777777777777';
const skeletonProgressJobId = '99999999-9999-4999-8999-999999999999';

const work = {
  id: '11111111-1111-4111-8111-111111111111',
  user_id: 'user-1',
  title: 'Moonlit Regiment',
  genre: 'fantasy',
  world_setting: 'Empire under eclipse.',
  theme: 'duty versus desire',
  main_entity_ids: ['entity-1'],
  starting_point: 'A border garrison.',
  ending_point: 'A shattered capital.',
  overall_flow: 'Escalation to coup.',
  version: 1,
  edit_history: [],
  status: 'draft',
  created_at: '2026-04-26T00:00:00.000Z',
  updated_at: '2026-04-26T00:00:00.000Z',
};

const chapter = {
  id: 'chapter-1',
  work_id: work.id,
  order: 1,
  title: 'First movement',
  purpose: 'Set the political baseline.',
  starting_state: null,
  ending_state: null,
  emotion_curve: null,
  entities_involved: ['entity-1'],
  key_beats: ['Arrival'],
  version: 1,
  edit_history: [],
  status: 'draft',
  created_at: '2026-04-26T00:00:00.000Z',
  updated_at: '2026-04-26T00:00:00.000Z',
};

const episode = {
  id: '33333333-3333-4333-8333-333333333333',
  chapter_id: chapter.id,
  order: 1,
  title: 'Arrival',
  purpose: 'Introduce the assignment.',
  introduction: 'Arrival at the fort.',
  middle: 'A suspicious briefing.',
  climax: 'A duel in the rain.',
  ending_hook: 'An unseen observer.',
  estimated_pages: 8,
  entities_involved: ['entity-1'],
  starting_entity_states: [
    {
      entity_id: 'entity-1',
      state_id: '88888888-8888-4888-8888-888888888888',
    },
  ],
  page_skeleton_generated: true,
  version: 1,
  edit_history: [],
  status: 'draft',
  created_at: '2026-04-26T00:00:00.000Z',
  updated_at: '2026-04-26T00:00:00.000Z',
};

const entity = {
  id: 'entity-1',
  work_id: work.id,
  user_id: 'user-1',
  entity_type: 'character',
  name: 'Mizuki',
  free_description: 'Black long hair swordswoman',
  structured_fields: { art_style: 'anime' },
  prompt_supplement: 'anime swordswoman',
  speech_profile: {},
  status: 'draft',
  created_at: '2026-04-26T00:00:00.000Z',
  updated_at: '2026-04-26T00:00:00.000Z',
};

const pageRecord = {
  id: '44444444-4444-4444-8444-444444444444',
  episode_id: episode.id,
  page_number: 1,
  layout_config: { type: 'template', template_id: '3-panel-standard' },
  story_source_scene_ids: [],
  story_page_purpose: null,
  story_continuity_note: null,
  dialogue_mode: 'mixed',
  page_dialogue_toggle: true,
  generation_mode: 'standard',
  generated_image: {
    s3_key: 'session/user-1/pages/page-1/job-1.png',
    cdn_url: 'https://cdn.example.test/page-1.png',
    generation_mode: 'standard',
    generated_at: '2026-04-26T00:00:00.000Z',
  },
  status: 'generated',
  panel_count: 1,
  frame_count: 1,
  balloon_count: 1,
  created_at: '2026-04-26T00:00:00.000Z',
  updated_at: '2026-04-26T00:00:00.000Z',
};

const frame = {
  id: 'frame-1',
  page_id: pageRecord.id,
  panel_id: 'panel-1',
  vertices: [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ],
  border_style: 'solid',
  border_width: 2,
  border_color: '#111111',
  z_index: 1,
  reading_order: 1,
};

const panel = {
  id: 'panel-1',
  page_id: pageRecord.id,
  order: 1,
  panel_role: 'setup',
  panel_size: 'medium',
  situation_text: 'Mizuki enters the fort.',
  entities: [],
  composition: {
    source: 'ai_auto',
    gallery_item_id: null,
    composition_prompt: null,
    shot_type: null,
    angle: null,
    custom_note: null,
  },
  dialogue_in_panel: true,
  dialogue: [],
  sfx_text: null,
  background_note: null,
  panel_notes: null,
  created_at: '2026-04-26T00:00:00.000Z',
  updated_at: '2026-04-26T00:00:00.000Z',
};

const balloon = {
  id: 'balloon-1',
  page_id: pageRecord.id,
  speaker_entity_id: entity.id,
  balloon_type: 'speech',
  writing_mode: 'horizontal',
  text: 'We are late.',
  position: { x: 12, y: 14, width: 24, height: 18 },
  tail: null,
  font_size: 18,
  font_family: 'Noto Sans JP',
  panel_order_reference: 1,
  z_index: 1,
};

const composition = {
  id: 'composition-1',
  name: 'Heroic medium',
  category: 'character',
  entity_count: 1,
  preview_s3_key: null,
  preview_cdn_url: null,
  composition_prompt: 'heroic medium shot',
  shot_type: 'medium',
  angle: 'eye_level',
  tags: ['hero'],
  created_at: '2026-04-26T00:00:00.000Z',
};

const currentSession: CurrentSessionRecord = {
  user: {
    id: work.user_id,
    email: 'fixture@example.test',
    display_name: null,
    plan_code: 'free',
  },
  personal_credits: {
    monthly_credits: 100,
    purchased_credits: 40,
    total_credits: 140,
    monthly_expires_at: null,
  },
  organizations: [],
  capabilities: { web_image_delivery: false },
};

async function mockApi(
  route: Route,
  options: { legacyBilling?: boolean; legacyJobCancellationFields?: boolean; skeletonJobStatus?: 'queued' | 'processing'; creditRecovery?: boolean } = {},
): Promise<void> {
  const url = new URL(route.request().url());
  const { pathname } = url;

  const json = (body: unknown): Promise<void> =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });

  if (pathname === '/api/me') {
    return json(currentSession);
  }

  if (pathname === '/api/auth/capabilities') {
    return json({ google_sign_in: false, google_linking: false, google_ios: false });
  }

  if (pathname === '/api/story/page-skeleton-capabilities') {
    return json({ preserve_generated_images: true });
  }

  if (pathname === '/api/generation-quote-capabilities') {
    return json({ image_model: 'gpt-image-2' });
  }

  if (pathname === '/api/generation-quotes' && route.request().method() === 'POST') {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    return json({
      quote_id: 'generic-quote', quote_token: 'generic-token', operation: body.operation, target_id: body.target_id,
      billing_scope: { kind: 'personal', organization_id: null }, image_model: body.image_model, quality: 'medium',
      render_style: body.render_style ?? 'color', reference_count: 0,
      amount_credits: body.operation === 'entity_preview' ? 1 : 3, pricing_version: 'v1', input_revision: 'a'.repeat(64),
      expires_at: '2099-01-01T00:00:00.000Z', blockers: [],
    });
  }

  if (pathname === '/api/generation-quotes/generic-quote/accept' && route.request().method() === 'POST') {
    return json({ quote_id: 'generic-quote', job_id: 'job-1', status: 'queued', amount_credits: 3,
      charged_credits: 3, refunded_credits: 0, accepted_at: '2026-12-07T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z' });
  }

  if (pathname === '/api/generation-quotes/generic-quote' && route.request().method() === 'GET') {
    return json({ quote_id: 'generic-quote', job_id: null, status: null, amount_credits: 3,
      charged_credits: 0, refunded_credits: 0, accepted_at: null, expires_at: '2099-01-01T00:00:00.000Z' });
  }

  if (pathname === '/api/works') {
    if (route.request().method() === 'GET') {
      return json({ works: [work] });
    }
    if (route.request().method() === 'POST') {
      return json(work);
    }
  }

  if (pathname === `/api/works/${work.id}/chapters`) {
    if (route.request().method() === 'GET') {
      return json({ chapters: [chapter] });
    }
    if (route.request().method() === 'POST') {
      return json(chapter);
    }
  }

  if (pathname === `/api/chapters/${chapter.id}` && route.request().method() === 'PUT') {
    return json(chapter);
  }

  if (pathname === `/api/chapters/${chapter.id}` && route.request().method() === 'DELETE') {
    return route.fulfill({ status: 204 });
  }

  if (pathname === `/api/chapters/${chapter.id}/episodes`) {
    if (route.request().method() === 'GET') {
      return json({ episodes: [episode] });
    }
    if (route.request().method() === 'POST') {
      return json(episode);
    }
  }

  if (pathname === `/api/episodes/${episode.id}` && route.request().method() === 'PUT') {
    return json(episode);
  }

  if (pathname === `/api/episodes/${episode.id}/generate-page-skeleton`) {
    return json({ pages_created: 1, panels_created: 3 });
  }

  if (pathname === `/api/episodes/${episode.id}/scenes`) {
    return json({ scenes: [] });
  }

  if (pathname === `/api/episodes/${episode.id}/pages`) {
    return json({ pages: [pageRecord] });
  }

  if (pathname === `/api/pages/${pageRecord.id}` && route.request().method() === 'PUT') {
    return json(pageRecord);
  }

  if (pathname === `/api/pages/${pageRecord.id}/export-image`) {
    return route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
    });
  }
  if (pathname === `/api/panels/${panel.id}` && route.request().method() === 'PUT') {
    return json(panel);
  }
  if (pathname === `/api/panels/${panel.id}/entities` && route.request().method() === 'PUT') {
    return json({ entities: panel.entities });
  }

  if (pathname === `/api/works/${work.id}/entities`) {
    if (route.request().method() === 'GET') {
      return json({ entities: [entity] });
    }
    if (route.request().method() === 'POST') {
      return json(entity);
    }
  }

  if (pathname === `/api/entities/${entity.id}` && route.request().method() === 'PUT') {
    return json(entity);
  }

  if (pathname === `/api/entities/${entity.id}/reference-set`) {
    return json({
      entity_id: entity.id,
      primary_ref_id: 'ref-1',
      status: 'ready',
      updated_at: '2026-04-26T00:00:00.000Z',
      reference_images: [
        {
          ref_id: 'ref-1',
          s3_key: 'saved/user-1/entities/entity-1/ref-1.png',
          cdn_url: 'https://cdn.example.test/ref-1.png',
          source: 'generated',
          created_at: '2026-04-26T00:00:00.000Z',
        },
      ],
    });
  }

  if (pathname === `/api/pages/${pageRecord.id}/panels`) {
    return json({ panels: [panel] });
  }

  if (pathname === `/api/pages/${pageRecord.id}/frames`) {
    return json({ frames: [frame] });
  }

  if (pathname === `/api/pages/${pageRecord.id}/balloons`) {
    return json({ balloons: [balloon] });
  }

  if (pathname === '/api/compositions') {
    return json({ compositions: [composition] });
  }

  if (pathname === '/api/billing/balance') {
    return json({
      ...(options.creditRecovery ? { paid_generation_blocked: true, recovery_credits_due: 7 } : {}),
      monthly_credits: 100,
      purchased_credits: 40,
      total_credits: 140,
      monthly_expires_at: null,
      ...(options.legacyBilling
        ? {}
        : {
            plan_code: 'free',
            subscription_plans: [],
          }),
    });
  }

  if (pathname === `/api/jobs/${cancellableStoryJobId}/cancel` && route.request().method() === 'POST') {
    return json({
      id: cancellableStoryJobId,
      job_type: 'episode_story_autofill',
      status: 'cancelled',
      generation_mode: null,
      credit_cost: 0,
      params: { episode_id: episode.id, language: 'en' },
      result: {
        progress_stage: 'cancelled',
        progress_message: 'Story plan autofill was stopped.',
      },
      error_message: null,
      retry_count: 0,
      created_at: '2026-04-26T00:00:00.000Z',
      started_at: null,
      completed_at: '2026-04-26T00:00:02.000Z',
      expires_at: null,
      cancel_requested_at: '2026-04-26T00:00:02.000Z',
      cancelled_at: '2026-04-26T00:00:02.000Z',
      commit_started_at: null,
    });
  }

  if (pathname === `/api/jobs/${skeletonProgressJobId}`) {
    return json({
      id: skeletonProgressJobId,
      job_type: 'episode_page_skeleton',
      status: options.skeletonJobStatus ?? 'queued',
      generation_mode: null,
      credit_cost: 0,
      params: { episode_id: episode.id, language: 'ja' },
      result: {},
      error_message: null,
      retry_count: 0,
      created_at: '2026-04-26T00:00:00.000Z',
      started_at: null,
      completed_at: null,
      expires_at: null,
      cancel_requested_at: null,
      cancelled_at: null,
      commit_started_at: null,
    });
  }

  if (pathname === `/api/jobs/${cancellableStoryJobId}`) {
    return json({
      id: cancellableStoryJobId,
      job_type: 'episode_story_autofill',
      status: 'queued',
      generation_mode: null,
      credit_cost: 0,
      params: { episode_id: episode.id, language: 'en' },
      result: {
        progress_stage: 'queued',
        progress_message: 'Queued. This process can take around 20 minutes.',
      },
      error_message: null,
      retry_count: 0,
      created_at: '2026-04-26T00:00:00.000Z',
      started_at: null,
      completed_at: null,
      expires_at: null,
      ...(options.legacyJobCancellationFields
        ? {}
        : {
            cancel_requested_at: null,
            cancelled_at: null,
            commit_started_at: null,
          }),
    });
  }

  if (pathname.startsWith('/api/jobs/')) {
    return json({
      id: 'job-1',
      job_type: 'page_generate',
      status: 'completed',
      generation_mode: 'standard',
      credit_cost: 10,
      params: { page_id: pageRecord.id },
      result: {},
      error_message: null,
      retry_count: 0,
      created_at: '2026-04-26T00:00:00.000Z',
      started_at: '2026-04-26T00:00:01.000Z',
      completed_at: '2026-04-26T00:00:02.000Z',
      expires_at: null,
      cancel_requested_at: null,
      cancelled_at: null,
      commit_started_at: null,
    });
  }

  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: '{}',
  });
}

// Unified Spec §2/§10: the four-destination shell only changes navigation.
// Returning-editor fixtures explicitly restore Story while fresh fixtures exercise
// the library/tutorial entry; neither path may save, generate, or discard drafts.
async function seedAuthenticatedSession(page: Page, options: { fresh?: boolean } = {}): Promise<void> {
  await page.addInitScript(({ fresh, manualTokenKey, tutorialKey, workspaceViewKey }) => {
    window.sessionStorage.setItem(manualTokenKey, 'header.payload.signature');
    if (!fresh) {
      window.sessionStorage.setItem(workspaceViewKey, 'story');
      window.localStorage.setItem(tutorialKey, 'seen');
    }
  }, {
    fresh: options.fresh === true,
    manualTokenKey: manualTokenStorageKey,
    tutorialKey: mangaTutorialStorageKey,
    workspaceViewKey: workspaceViewStorageKey,
  });
}

function mangaCreationSteps(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Manga creation steps' });
}

async function openMangaStep(page: Page, label: '1. Story' | '2. Characters' | '3. Pages'): Promise<void> {
  const step = mangaCreationSteps(page).getByRole('button', { name: label, exact: true });
  if (await step.count() === 0) {
    const primaryNavigation = page.getByRole('navigation', { name: 'Primary navigation' });
    const mobileNavigation = page.getByRole('navigation', { name: 'Mobile navigation' });
    const desktopEdit = primaryNavigation.getByRole('button', { name: 'Edit', exact: true });
    const edit = await desktopEdit.isVisible()
      ? desktopEdit
      : mobileNavigation.getByRole('button', { name: 'Edit', exact: true });
    await edit.click();
    await step.click();
    return;
  }
  await step.click();
}

async function seedEnglishUi(page: Page): Promise<void> {
  await page.addInitScript((storageKey) => {
    window.localStorage.setItem(storageKey, 'en');
  }, uiLanguageStorageKey);
}

async function seedTrackedJobs(
  page: Page,
  jobIds: string[],
  storageKey = personalTrackedJobsStorageKey,
): Promise<void> {
  await page.addInitScript(({ storageKey, values }) => {
    window.localStorage.setItem(storageKey, JSON.stringify(values));
  }, { storageKey, values: jobIds });
}

function storyNavigationFixtures(): {
  works: Array<typeof work>;
  chapters: Record<string, Array<typeof chapter>>;
  episodes: Record<string, Array<typeof episode>>;
} {
  const secondWork = { ...work, id: 'work-2', title: 'Sunward Company' };
  const secondChapter = { ...chapter, id: 'chapter-2', work_id: work.id, order: 2, title: 'Second movement' };
  const otherWorkChapter = { ...chapter, id: 'chapter-3', work_id: secondWork.id, title: 'Sunward opening' };
  const secondEpisode = {
    ...episode,
    id: 'episode-2',
    order: 2,
    title: 'Countermarch',
    story_full_draft: 'Server text for the second episode.',
  };
  const otherWorkEpisode = {
    ...episode,
    id: 'episode-3',
    chapter_id: otherWorkChapter.id,
    title: 'Dawn patrol',
    story_full_draft: 'Server text for the other work.',
  };
  return {
    works: [work, secondWork],
    chapters: { [work.id]: [chapter, secondChapter], [secondWork.id]: [otherWorkChapter] },
    episodes: { [chapter.id]: [episode, secondEpisode], [secondChapter.id]: [secondEpisode], [otherWorkChapter.id]: [otherWorkEpisode] },
  };
}

async function mockStoryNavigationApi(
  route: Route,
  fixtures: ReturnType<typeof storyNavigationFixtures>,
  onEpisodePut?: (route: Route) => Promise<void>,
): Promise<void> {
  const request = route.request();
  const pathname = new URL(request.url()).pathname;
  if (pathname === '/api/works' && request.method() === 'GET') {
    await route.fulfill({ json: { works: fixtures.works } });
    return;
  }
  const workMatch = /^\/api\/works\/([^/]+)\/chapters$/.exec(pathname);
  if (workMatch !== null && request.method() === 'GET') {
    await route.fulfill({ json: { chapters: fixtures.chapters[workMatch[1]] ?? [] } });
    return;
  }
  const chapterMatch = /^\/api\/chapters\/([^/]+)\/episodes$/.exec(pathname);
  if (chapterMatch !== null && request.method() === 'GET') {
    await route.fulfill({ json: { episodes: fixtures.episodes[chapterMatch[1]] ?? [] } });
    return;
  }
  if (/^\/api\/episodes\/[^/]+$/.test(pathname) && request.method() === 'PUT' && onEpisodePut !== undefined) {
    await onEpisodePut(route);
    return;
  }
  await mockApi(route);
}

const organizationWorkspace: OrganizationWorkspaceRecord = {
  organization: {
    id: 'organization-1', type: 'business', name: 'Studio North', legal_name: null, status: 'active',
    plan_key: 'enterprise_a', billing_email: null, created_by_user_id: work.user_id,
    created_at: '2026-04-26T00:00:00.000Z', updated_at: '2026-04-26T00:00:00.000Z',
  },
  membership: {
    id: 'membership-1', organization_id: 'organization-1', user_id: work.user_id, email: 'fixture@example.test',
    display_name: null, role: 'owner', status: 'active', invited_by_user_id: null, joined_at: '2026-04-26T00:00:00.000Z',
    created_at: '2026-04-26T00:00:00.000Z', updated_at: '2026-04-26T00:00:00.000Z',
  },
  balance: { monthly_credits: 100, purchased_credits: 40, total_credits: 140, monthly_expires_at: null },
};

async function mockStoryNavigationWithOrganizationApi(
  route: Route,
  fixtures: ReturnType<typeof storyNavigationFixtures>,
): Promise<void> {
  if (new URL(route.request().url()).pathname === '/api/organizations') {
    await route.fulfill({ json: { organizations: [organizationWorkspace] } });
    return;
  }
  await mockStoryNavigationApi(route, fixtures);
}

const secondEntity = {
  ...entity,
  id: 'entity-2',
  name: 'Rin',
  free_description: 'A scout with a red scarf.',
};

async function mockEntityDirtyApi(
  route: Route,
  onEntityPut?: (route: Route) => Promise<void>,
): Promise<void> {
  const request = route.request();
  const pathname = new URL(request.url()).pathname;
  if (pathname === `/api/works/${work.id}/entities` && request.method() === 'GET') {
    await route.fulfill({ json: { entities: [entity, secondEntity] } });
    return;
  }
  if (/^\/api\/entities\/[^/]+\/reference-set$/.test(pathname) && request.method() === 'GET' && pathname !== `/api/entities/${entity.id}/reference-set`) {
    await route.fulfill({ json: { entity_id: pathname.split('/')[3], primary_ref_id: null, status: 'empty', updated_at: entity.updated_at, reference_images: [] } });
    return;
  }
  if (/^\/api\/entities\/[^/]+$/.test(pathname) && request.method() === 'PUT' && onEntityPut !== undefined) {
    await onEntityPut(route);
    return;
  }
  await mockApi(route);
}

test('shows auth screen without token', async ({ page }) => {
  await seedEnglishUi(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Lyra Japan' })).toBeVisible();
  await expect(page.getByText('Lyra AI manga editor')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use token' })).toBeVisible();
});

test('renders the console with mocked api responses', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/generation-batch-capabilities') {
      return route.fulfill({ json: {
        enabled: true, image_model: 'gpt-image-2.5-sunburst', selections: ['missing_only'],
        render_styles: ['color', 'monochrome'], max_items: 20, quote_ttl_seconds: 600,
      } });
    }
    if (pathname === '/api/generation-batches' && request.method() === 'GET') {
      return route.fulfill({ json: { batches: [{
        batch_id: '11111111-1111-4111-8111-111111111111',
        work_id: work.id,
        kind: 'pages', episode_id: '33333333-3333-4333-8333-333333333333', status: 'running',
        selection: 'missing_only', render_style: 'color', image_model: 'gpt-image-2.5-sunburst',
        pricing_version: 'v1', maximum_credits: 7.5, auto_confirm: true,
        expires_at: '2026-11-22T00:10:00.000Z', accepted_at: '2026-11-22T00:01:00.000Z',
        created_at: '2026-11-22T00:00:00.000Z', updated_at: '2026-11-22T00:01:00.000Z',
        progress: { total: 3, completed: 1, skipped: 0, failed: 0, active: 1, pending: 1 },
        items: [], blockers: [], active_job_ids: [],
      }] } });
    }
    return mockApi(route);
  });

  await page.goto('/');

  await expect(page.getByRole('button', { name: 'Moonlit Regiment', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '1 First movement', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '1 Arrival', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Collapse work', exact: true }).click();
  await expect(page.getByRole('button', { name: '1 First movement', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand work', exact: true }).click();
  await expect(page.getByRole('button', { name: '1 First movement', exact: true })).toBeVisible();
  await expect(mangaCreationSteps(page).getByRole('button', { name: '1. Story', exact: true })).toBeVisible();
  await expect(mangaCreationSteps(page).getByRole('button', { name: '2. Characters', exact: true })).toBeVisible();
  await expect(mangaCreationSteps(page).getByRole('button', { name: '3. Pages', exact: true })).toBeVisible();

  await openMangaStep(page, '2. Characters');
  await expect(page.getByRole('button', { name: 'Mizuki Character', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check the character appearance' })).toBeVisible();

  await openMangaStep(page, '3. Pages');
  const pageList = page.locator('.page-section-pages');
  const pageGeneration = page.locator('.page-section-generate');
  const pagePlanning = page.locator('.page-section-planning');
  await expect(pageList.getByTestId('generation-batch-pages')).toHaveCount(0);
  await expect(pageGeneration.getByTestId('generation-batch-pages')).toContainText('Batch: running · 1/3');
  await expect(page.getByRole('textbox', { name: 'Situation' })).toHaveValue('Mizuki enters the fort.');
  await page.screenshot({ path: '../../.tmp/web-generation-batch-progress.png', fullPage: true });
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja');
  await expect(pageGeneration.getByRole('button', { name: 'このページのみ生成（推奨）', exact: true })).toBeVisible();
  await expect(pageGeneration.getByRole('button', { name: '未生成の画像を一括生成', exact: true })).toBeVisible();
  await expect(pageGeneration.getByRole('button', { name: /このページのみ生成（.*カラー|モノクロ/ })).toHaveCount(0);
  await expect(pagePlanning.getByTestId('generation-batch-pages')).toHaveCount(0);
  await page.getByRole('button', { name: 'アカウントメニュー', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await pageGeneration.evaluate((element) => window.scrollBy(0, element.getBoundingClientRect().top - 230));
  await page.screenshot({ path: '../../.tmp/web-final-pages-mobile.png' });
});

test('古い停止バッチが更新されても、新しい一括生成と停止後の部分進捗を表示する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  let returnCancelledBatch = false;
  let pageListRequests = 0;
  const oldCancelledBatch = {
    batch_id: '21111111-1111-4111-8111-111111111111',
    work_id: work.id,
    kind: 'pages',
    episode_id: '33333333-3333-4333-8333-333333333333',
    status: 'cancelled',
    selection: 'missing_only',
    render_style: 'color',
    image_model: 'gpt-image-2.5-sunburst',
    pricing_version: 'v1',
    maximum_credits: 0,
    auto_confirm: true,
    expires_at: '2026-11-22T00:10:00.000Z',
    accepted_at: '2026-11-22T00:01:00.000Z',
    created_at: '2026-11-22T00:00:00.000Z',
    updated_at: '2026-11-22T00:10:00.000Z',
    progress: { total: 0, completed: 0, skipped: 0, failed: 0, active: 0, pending: 0 },
    items: [], blockers: [], active_job_ids: [],
  };
  const partialBatch = {
    ...oldCancelledBatch,
    batch_id: '31111111-1111-4111-8111-111111111111',
    status: 'running',
    accepted_at: '2026-11-22T00:02:00.000Z',
    created_at: '2026-11-22T00:02:00.000Z',
    updated_at: '2026-11-22T00:02:00.000Z',
    progress: { total: 2, completed: 0, skipped: 0, failed: 0, active: 1, pending: 1 },
  };
  await page.route('**/api/**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/generation-batch-capabilities') {
      return route.fulfill({ json: {
        enabled: true, image_model: 'gpt-image-2.5-sunburst', selections: ['missing_only'],
        render_styles: ['color', 'monochrome'], max_items: 20, quote_ttl_seconds: 600,
      } });
    }
    if (pathname === '/api/generation-batches' && request.method() === 'GET') {
      return route.fulfill({ json: { batches: [
        oldCancelledBatch,
        returnCancelledBatch
          ? { ...partialBatch, status: 'cancelled', progress: { total: 2, completed: 1, skipped: 0, failed: 0, active: 0, pending: 0 } }
          : partialBatch,
      ] } });
    }
    if (pathname === `/api/episodes/${episode.id}/pages` && request.method() === 'GET') pageListRequests += 1;
    return mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '3. Pages');
  const pageGeneration = page.locator('.page-section-generate');
  await expect(pageGeneration.getByTestId('generation-batch-pages')).toContainText('Batch: running · 0/2');
  await expect(pageGeneration.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect.poll(() => pageListRequests).toBeGreaterThan(0);
  const requestsBeforePartialSuccess = pageListRequests;

  returnCancelledBatch = true;

  await expect(pageGeneration.getByTestId('generation-batch-pages')).toContainText('Batch: cancelled · 1/2');
  await expect.poll(() => pageListRequests).toBeGreaterThan(requestsBeforePartialSuccess);
});

test('回収保留の場合に有料画像生成を止めて無料の話編集を維持する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', route => mockApi(route, { creditRecovery: true }));
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'Paid generation is paused' })).toBeVisible();
  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Editing remains available during recovery');
  await expect(draft).toHaveValue('Editing remains available during recovery');
  await openMangaStep(page, '2. Characters');
  await expect(page.getByRole('button', { name: 'Check the character appearance' })).toBeDisabled();
  await openMangaStep(page, '3. Pages');
  await expect(page.getByRole('button', { name: 'Generate this page only (recommended)', exact: true })).toBeDisabled();
});

test('未保存の話から別の話を選ぶ場合にCancelすると入力と選択を保持しPUTしない', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  let episodePutCount = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures, async (pendingRoute) => {
    episodePutCount += 1;
    await pendingRoute.fulfill({ json: episode });
  }));
  await page.goto('/');

  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Unsaved full episode draft');
  page.once('dialog', async (dialog) => {
    expect(dialog.type()).toBe('confirm');
    expect(dialog.message()).toBe('Discard unsaved story changes and leave? Cancel keeps editing.');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: '2 Countermarch', exact: true }).click();

  await expect(draft).toHaveValue('Unsaved full episode draft');
  await expect(page.getByRole('button', { name: '1 Arrival', exact: true }).locator('xpath=..')).toHaveClass(/active/);
  expect(episodePutCount).toBe(0);
});

test('未保存の話を破棄して移動し戻る場合はサーバー本文へ戻りPUTしない', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  let episodePutCount = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures, async (pendingRoute) => {
    episodePutCount += 1;
    await pendingRoute.fulfill({ json: episode });
  }));
  await page.goto('/');

  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Discard this local draft');
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '2 Countermarch', exact: true }).click();
  await expect(draft).toHaveValue('Server text for the second episode.');
  await page.getByRole('button', { name: '1 Arrival', exact: true }).click();

  await expect(draft).toHaveValue('Arrival at the fort.\n\nA suspicious briefing.\n\nA duel in the rain.\n\nAn unseen observer.');
  expect(episodePutCount).toBe(0);
});

test('同じ話の再選択とタブ往復では未保存の本文を確認なしで保持する', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures));
  await page.goto('/');

  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Keep this draft across harmless navigation');
  page.on('dialog', (dialog) => { throw new Error(`unexpected ${dialog.type()} dialog: ${dialog.message()}`); });
  await page.getByRole('button', { name: '1 Arrival', exact: true }).click();
  await openMangaStep(page, '2. Characters');
  await openMangaStep(page, '1. Story');

  await expect(draft).toHaveValue('Keep this draft across harmless navigation');
});

test('未保存の想定ページ数は章と作品の変更をCancelしても保持しPUTしない', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  let episodePutCount = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures, async (pendingRoute) => {
    episodePutCount += 1;
    await pendingRoute.fulfill({ json: episode });
  }));
  await page.goto('/');

  const estimatedPages = page.getByRole('spinbutton', { name: 'Estimated pages', exact: true });
  await estimatedPages.fill('13');
  for (const target of ['2 Second movement', 'Sunward Company']) {
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: target, exact: true }).click();
    await expect(estimatedPages).toHaveValue('13');
  }
  expect(episodePutCount).toBe(0);
});

test('見積前に同じ本文を保存し、古い推定結果では編集中のページ数を上書きしない', async ({ page }, testInfo) => {
  const fixtures = storyNavigationFixtures();
  const requests: Record<string, unknown>[] = [];
  const savedDrafts: string[] = [];
  const requestOrder: string[] = [];
  let releaseStaleEstimate: (() => void) | null = null;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname === '/api/story/estimate-pages' && request.method() === 'POST') {
      requestOrder.push('estimate');
      requests.push(request.postDataJSON() as Record<string, unknown>);
      if (requests.length === 2) {
        await new Promise<void>((resolve) => { releaseStaleEstimate = resolve; });
        await route.fulfill({ json: { panel_count: 36, calculated_pages: 9, estimated_pages: 9, explicit_page_count: null } });
        return;
      }
      await route.fulfill({ json: { panel_count: 6, calculated_pages: 2, estimated_pages: 6, explicit_page_count: 6 } });
      return;
    }
    await mockStoryNavigationApi(route, fixtures, async (pendingRoute) => {
      const payload = pendingRoute.request().postDataJSON() as Record<string, unknown>;
      requestOrder.push('save');
      savedDrafts.push(String(payload.story_full_draft ?? ''));
      await pendingRoute.fulfill({ json: { ...episode, ...payload } });
    });
  });
  await page.goto('/');

  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  const estimate = page.getByRole('button', { name: 'Estimate pages from story length', exact: true });
  const pages = page.getByRole('spinbutton', { name: 'Estimated pages', exact: true });
  const manualDraft = Array.from({ length: 6 }, (_value, index) => `Unsaved scene ${index + 1}`).join('\n===\n');
  await draft.fill(manualDraft);
  await estimate.click();
  await expect.poll(() => requests.length).toBe(1);
  expect(savedDrafts).toEqual([manualDraft]);
  expect(requestOrder.slice(0, 2)).toEqual(['save', 'estimate']);
  expect((requests[0].base_draft as Record<string, unknown>).story_full_draft).toBe(manualDraft);
  await expect(pages).toHaveValue('6');
  await expect(page.getByRole('status').filter({ hasText: '6 pages from manual page boundaries' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '6 panels' })).toHaveCount(0);
  await expect(page.locator('.splash-overlay')).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 900 });
  const desktopButton = await estimate.boundingBox();
  const desktopInput = await pages.boundingBox();
  expect(desktopButton).not.toBeNull();
  expect(desktopInput).not.toBeNull();
  expect(desktopButton?.x).toBeLessThan(desktopInput?.x ?? 0);
  await page.locator('.episode-draft-section').screenshot({ path: testInfo.outputPath('page-estimate-desktop.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileButton = await estimate.boundingBox();
  const mobileInput = await pages.boundingBox();
  expect(mobileButton).not.toBeNull();
  expect(mobileInput).not.toBeNull();
  expect(mobileButton?.x).toBeLessThan(mobileInput?.x ?? 0);
  await page.locator('.episode-draft-section').screenshot({ path: testInfo.outputPath('page-estimate-mobile.png') });

  await draft.fill('Changed while the next estimate is waiting.');
  await estimate.click();
  await expect.poll(() => requests.length).toBe(2);
  expect(savedDrafts.at(-1)).toBe('Changed while the next estimate is waiting.');
  expect((requests[1].base_draft as Record<string, unknown>).story_full_draft).toBe('Changed while the next estimate is waiting.');
  await draft.fill('Newest unsaved story must keep the current page count.');
  releaseStaleEstimate?.();
  await expect(estimate).toBeEnabled();
  await expect(pages).toHaveValue('6');
});

test('1話の上限20ページを超える入力は保存せず20ページは保存する', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  const savedCounts: number[] = [];
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures, async (pending) => {
    const payload = pending.request().postDataJSON() as Record<string, unknown>;
    if (typeof payload.estimated_pages === 'number') savedCounts.push(payload.estimated_pages);
    await pending.fulfill({ json: { ...episode, estimated_pages: payload.estimated_pages } });
  }));
  await page.goto('/');
  const pages = page.getByRole('spinbutton', { name: 'Estimated pages', exact: true });
  await expect(pages).toHaveAttribute('max', '20');
  await pages.fill('21');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: /estimated pages/i })).toBeVisible();
  expect(savedCounts).toEqual([]);
  await expect(pages).toHaveValue('21');
  await pages.fill('20');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => savedCounts).toEqual([20]);
});

test('既存32ページの話は本文を保存してもページ数を切り詰めない', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  const legacyEpisode = { ...episode, estimated_pages: 32 };
  fixtures.episodes[chapter.id] = [legacyEpisode];
  const savedCounts: number[] = [];
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures, async (pending) => {
    const payload = pending.request().postDataJSON() as Record<string, unknown>;
    if (typeof payload.estimated_pages === 'number') savedCounts.push(payload.estimated_pages);
    await pending.fulfill({ json: { ...legacyEpisode, story_input_mode: 'full', story_full_draft: 'Legacy story edit' } });
  }));
  await page.goto('/');
  const pages = page.getByRole('spinbutton', { name: 'Estimated pages', exact: true });
  await expect(pages).toHaveValue('32');
  await page.getByRole('textbox', { name: 'Whole story draft', exact: true }).fill('Legacy story edit');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => savedCounts).toEqual([32]);
  await expect(pages).toHaveValue('32');
});

test('遅い保存の古い応答は後続の話入力を上書きしない', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  let releaseSave: (() => void) | undefined;
  const saveStarted = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures, async (pendingRoute) => {
    await saveStarted;
    await pendingRoute.fulfill({ json: { ...episode, story_full_draft: 'Old server save response', version: 2 } });
  }));
  await page.goto('/');

  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('First save payload');
  const requestStarted = page.waitForRequest((request) => request.method() === 'PUT' && new URL(request.url()).pathname === `/api/episodes/${episode.id}`);
  const responseFinished = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api/episodes/${episode.id}`);
  await page.locator('.episode-save-desktop').click();
  await requestStarted;
  await draft.fill('Later local edit must win');
  await page.getByRole('button', { name: '2 Countermarch', exact: true }).click();
  await expect(page.getByRole('button', { name: '1 Arrival', exact: true }).locator('xpath=..')).toHaveClass(/active/);
  releaseSave?.();
  await (await responseFinished).finished();
  await expect(page.locator('.episode-save-desktop')).toBeEnabled();
  await expect(draft).toHaveValue('Later local edit must win');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: '2 Countermarch', exact: true }).click();
  await expect(draft).toHaveValue('Later local edit must win');
});

test('空の作品を経由して破棄後に戻る場合はサーバー本文へ戻り、その後の編集を再びguardする', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  fixtures.chapters['work-2'] = [];
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures));
  await page.goto('/');

  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Discard through empty work');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Sunward Company', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Episode draft', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Moonlit Regiment', exact: true }).click();

  await expect(draft).toHaveValue('Arrival at the fort.\n\nA suspicious briefing.\n\nA duel in the rain.\n\nAn unseen observer.');
  await draft.fill('Fresh edit after empty work roundtrip');
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toBe('Discard unsaved story changes and leave? Cancel keeps editing.');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: '2 Countermarch', exact: true }).click();
  await expect(draft).toHaveValue('Fresh edit after empty work roundtrip');
});

test('workspace UIを隠しても作品切替Cancelは未保存話を保持し、破棄後の往復もguardする', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  let episodePutCount = 0;
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => {
    if (route.request().method() === 'PUT' && new URL(route.request().url()).pathname.startsWith('/api/episodes/')) {
      episodePutCount += 1;
    }
    return mockStoryNavigationWithOrganizationApi(route, fixtures);
  });
  await page.goto('/');

  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await expect(page.getByRole('combobox', { name: 'Scope', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Workspace', exact: true })).toHaveCount(0);
  await draft.fill('Keep through work switch cancel');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Sunward Company', exact: true }).click();
  await expect(draft).toHaveValue('Keep through work switch cancel');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Sunward Company', exact: true }).click();
  await page.getByRole('button', { name: 'Moonlit Regiment', exact: true }).click();
  await expect(draft).toHaveValue('Arrival at the fort.\n\nA suspicious briefing.\n\nA duel in the rain.\n\nAn unseen observer.');
  await draft.fill('Guard after work roundtrip');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Sunward Company', exact: true }).click();
  await expect(draft).toHaveValue('Guard after work roundtrip');
  expect(episodePutCount).toBe(0);
});

test('失敗した話の保存は本文を保持して再編集できる', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  let releasePages: (() => void) | undefined;
  const pagesPending = new Promise<void>((resolve) => { releasePages = resolve; });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === `/api/episodes/${episode.id}/pages`) {
      await pagesPending;
    }
    await mockStoryNavigationApi(route, fixtures, async (pendingRoute) => {
      await pendingRoute.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'save failed' } }) });
    });
  });
  const initialPagesRequest = page.waitForRequest((request) => request.method() === 'GET' && new URL(request.url()).pathname === `/api/episodes/${episode.id}/pages`);
  const initialPagesResponse = page.waitForResponse((response) => response.request().method() === 'GET' && new URL(response.url()).pathname === `/api/episodes/${episode.id}/pages`);
  await page.goto('/');
  await initialPagesRequest;

  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Keep after failed save');
  const failedResponse = page.waitForResponse((response) => response.status() === 500 && response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api/episodes/${episode.id}`);
  await page.locator('.episode-save-desktop').click();
  await (await failedResponse).finished();
  releasePages?.();
  await (await initialPagesResponse).finished();
  await expect(page.locator('.notice.error')).toBeVisible();
  await expect(page.locator('.episode-save-desktop')).toBeEnabled();
  await expect(draft).toHaveValue('Keep after failed save');
  await draft.fill('Edited after failed save');
  await expect(draft).toHaveValue('Edited after failed save');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: '2 Countermarch', exact: true }).click();
  await expect(draft).toHaveValue('Edited after failed save');
});

test('遅い話名変更の応答は変更中の本文を上書きしない', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  let releaseRename: (() => void) | undefined;
  const renamePending = new Promise<void>((resolve) => { releaseRename = resolve; });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures, async (pendingRoute) => {
    await renamePending;
    const renamed = { ...episode, title: 'Renamed arrival', version: 2 };
    fixtures.episodes[chapter.id] = [renamed, fixtures.episodes[chapter.id][1]];
    await pendingRoute.fulfill({ json: renamed });
  }));
  await page.goto('/');

  await page.getByRole('button', { name: 'Actions for episode “Arrival”', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Rename episode', exact: true }).click();
  const title = page.getByRole('textbox', { name: 'Episode title', exact: true });
  await title.fill('Renamed arrival');
  const renameRequest = page.waitForRequest((request) => request.method() === 'PUT' && new URL(request.url()).pathname === `/api/episodes/${episode.id}`);
  const renameResponse = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api/episodes/${episode.id}`);
  await title.press('Enter');
  await renameRequest;
  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Text edited while rename is pending');
  releaseRename?.();
  await (await renameResponse).finished();
  await expect(page.getByRole('button', { name: '1 Renamed arrival', exact: true })).toBeVisible();
  await expect(page.locator('.notice.success')).toBeVisible();
  await expect(draft).toHaveValue('Text edited while rename is pending');
});

test('作品作成待機中に話を編集した場合は新しい作品を自動選択せず本文を保持する', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  const createdWork = { ...work, id: 'work-created', title: 'Created while editing' };
  let releaseCreate: (() => void) | undefined;
  const createPending = new Promise<void>((resolve) => { releaseCreate = resolve; });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/work-bootstraps' && request.method() === 'POST') {
      await createPending;
      fixtures.works.push(createdWork);
      fixtures.chapters[createdWork.id] = [];
      await route.fulfill({ json: { work: createdWork, chapter, episode, mode: 'series' } });
      return;
    }
    await mockStoryNavigationApi(route, fixtures);
  });
  await page.goto('/');

  await page.locator('aside.sidebar').getByRole('button', { name: 'Create series', exact: true }).click();
  const createForm = page.locator('.sidebar-create-work form');
  await createForm.getByRole('textbox', { name: 'Title', exact: true }).fill(createdWork.title);
  const createRequest = page.waitForRequest((request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/work-bootstraps');
  const createResponse = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/work-bootstraps');
  await createForm.getByRole('button', { name: 'Create', exact: true }).click();
  await createRequest;
  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Story edited while work creation is pending');
  releaseCreate?.();
  await (await createResponse).finished();
  await expect(page.getByRole('button', { name: createdWork.title, exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Your current edits are kept');
  await expect(draft).toHaveValue('Story edited while work creation is pending');
  await expect(page.getByRole('button', { name: 'Moonlit Regiment', exact: true }).locator('xpath=..')).toHaveClass(/active/);
});

test('未保存の話がある場合にブラウザ再読込をキャンセルすると入力を保持する', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures));
  await page.goto('/');
  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Keep this draft when reload is cancelled');
  let navigations = 0;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigations += 1;
  });
  const warning = page.waitForEvent('dialog');
  // A dismissed beforeunload deliberately prevents a navigation load event.
  const reloadRequested = page.evaluate(() => window.location.reload());
  const dialog = await warning;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await reloadRequested;
  expect(navigations).toBe(0);
  await expect(draft).toHaveValue('Keep this draft when reload is cancelled');
});

test('同じ話のversionを再取得する場合に未保存本文を上書きしない', async ({ page, context }) => {
  const fixtures = storyNavigationFixtures();
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures));
  await page.goto('/');
  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Keep local text across background refetch');
  const remote = { ...episode, story_full_draft: 'Updated remotely', version: 2 };
  fixtures.episodes[chapter.id] = [remote, fixtures.episodes[chapter.id][1]];
  // React Query intentionally treats data as fresh for 5 seconds in this app.
  await page.waitForTimeout(5_100);
  const refetched = page.waitForResponse((response) => response.request().method() === 'GET' && new URL(response.url()).pathname === `/api/chapters/${chapter.id}/episodes`);
  await context.setOffline(true);
  await context.setOffline(false);
  const response = await refetched;
  await response.finished();
  const body = await response.json() as { episodes: Array<{ version: number }> };
  expect(body.episodes[0].version).toBe(2);
  await expect(draft).toHaveValue('Keep local text across background refetch');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: '2 Countermarch', exact: true }).click();
  await expect(draft).toHaveValue('Keep local text across background refetch');
});

test('保存済みの話を再編集せず切り替える場合は確認せず保存内容を保持する', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockStoryNavigationApi(route, fixtures, async (pendingRoute) => {
    const payload = pendingRoute.request().postDataJSON() as Record<string, unknown>;
    const saved = { ...episode, story_full_draft: String(payload.story_full_draft), version: 2 };
    fixtures.episodes[chapter.id] = [saved, fixtures.episodes[chapter.id][1]];
    await pendingRoute.fulfill({ json: saved });
  }));
  await page.goto('/');
  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Saved clean draft');
  const savedResponse = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api/episodes/${episode.id}`);
  await page.locator('.episode-save-desktop').click();
  await (await savedResponse).finished();
  await expect(page.locator('.notice.success')).toBeVisible();
  page.on('dialog', (dialog) => { throw new Error(`Unexpected ${dialog.type()} dialog after successful save`); });
  await page.getByRole('button', { name: '2 Countermarch', exact: true }).click();
  await expect(draft).toHaveValue('Server text for the second episode.');
  await page.getByRole('button', { name: '1 Arrival', exact: true }).click();
  await expect(draft).toHaveValue('Saved clean draft');
});

test('未保存キャラから別キャラを選ぶ場合にCancelすると入力と選択を保持しPUTしない', async ({ page }) => {
  let entityPutCount = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockEntityDirtyApi(route, async (pendingRoute) => {
    entityPutCount += 1;
    await pendingRoute.fulfill({ json: entity });
  }));
  await page.goto('/');
  await openMangaStep(page, '2. Characters');

  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Mizuki');
  await expect(description).toHaveValue(entity.free_description);
  await description.fill('Unsaved Mizuki description');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: /Rin/u }).click();

  await expect(description).toHaveValue('Unsaved Mizuki description');
  await expect(page.getByRole('button', { name: /^Mizuki\b/u })).toHaveClass(/active/);
  expect(entityPutCount).toBe(0);
});

test('同じキャラのreconnect refetchは未保存の自由記述を上書きしない', async ({ page }) => {
  let entityReads = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname === `/api/works/${work.id}/entities` && request.method() === 'GET') {
      entityReads += 1;
      await route.fulfill({ json: { entities: [{ ...entity, free_description: entityReads > 1 ? 'Updated remote character description' : entity.free_description, updated_at: `2026-04-26T00:00:0${entityReads}.000Z` }, secondEntity] } });
      return;
    }
    await mockEntityDirtyApi(route);
  });
  await page.goto('/');
  await openMangaStep(page, '2. Characters');

  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Mizuki');
  await expect(description).toHaveValue(entity.free_description);
  await description.fill('Keep across entity refetch');
  // The query uses a five-second stale window before reconnect can trigger a fetch.
  await page.waitForTimeout(5_100);
  const refetched = page.waitForResponse((response) =>
    response.request().method() === 'GET' && new URL(response.url()).pathname === `/api/works/${work.id}/entities`
  );
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  const response = await refetched;
  await response.finished();
  const body = await response.json() as { entities: Array<{ id: string; updated_at: string }> };
  expect(body.entities[0]).toMatchObject({
    id: entity.id,
    updated_at: '2026-04-26T00:00:02.000Z',
  });
  expect(entityReads).toBeGreaterThan(1);
  await expect(description).toHaveValue('Keep across entity refetch');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Reset draft', exact: true }).click();
  await expect(description).toHaveValue('Updated remote character description');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(entity.name);
});

test('遅いキャラ保存の応答は保存待機中の追加入力を上書きしない', async ({ page }) => {
  let releaseSave: (() => void) | undefined;
  const savePending = new Promise<void>((resolve) => { releaseSave = resolve; });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockEntityDirtyApi(route, async (pendingRoute) => {
    await savePending;
    await pendingRoute.fulfill({ json: { ...entity, free_description: 'Stale saved description', updated_at: '2026-04-26T00:00:02.000Z' } });
  }));
  await page.goto('/');
  await openMangaStep(page, '2. Characters');

  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Mizuki');
  await expect(description).toHaveValue(entity.free_description);
  await description.fill('First entity save');
  const requestStarted = page.waitForRequest((request) => request.method() === 'PUT' && new URL(request.url()).pathname === `/api/entities/${entity.id}`);
  const responseFinished = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api/entities/${entity.id}`);
  await page.getByRole('button', { name: 'Save character', exact: true }).click();
  await requestStarted;
  await description.fill('Later entity edit must win');
  releaseSave?.();
  await (await responseFinished).finished();
  await expect(page.locator('.notice.success')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save character', exact: true })).toBeEnabled();
  await expect(description).toHaveValue('Later entity edit must win');
});

test('未保存キャラを破棄して別キャラへ移動し戻る場合はサーバー値を復元しPUTしない', async ({ page }) => {
  let entityPutCount = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockEntityDirtyApi(route, async (pendingRoute) => {
    entityPutCount += 1;
    await pendingRoute.fulfill({ json: entity });
  }));
  await page.goto('/');
  await openMangaStep(page, '2. Characters');

  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(description).toHaveValue(entity.free_description);
  await description.fill('Discard this character draft');
  let warnings = 0;
  page.once('dialog', (dialog) => { warnings += 1; return dialog.accept(); });
  await page.getByRole('button', { name: /Rin/u }).click();
  await expect(description).toHaveValue(secondEntity.free_description);
  expect(warnings).toBe(1);
  await page.getByRole('button', { name: 'Mizuki Character', exact: true }).click();
  await expect(description).toHaveValue(entity.free_description);
  expect(entityPutCount).toBe(0);
});

test('新規キャラdraftから既存キャラを選ぶ場合にCancelすると新規入力を保持する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockEntityDirtyApi(route));
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Mizuki');
  await page.getByRole('button', { name: 'New character', exact: true }).first().click();

  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('Unsaved new character');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: /Rin/u }).click();
  await expect(name).toHaveValue('Unsaved new character');
  await expect(page.getByText('Creating a new character. Saving here will add a new record and will not overwrite existing characters.', { exact: true })).toBeVisible();
});

test('キャラResetをCancelすると入力を保持し破棄確定後は同じ既存キャラへ戻る', async ({ page }) => {
  let writes = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => {
    if (route.request().method() !== 'GET') writes += 1;
    return mockEntityDirtyApi(route);
  });
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(name).toHaveValue(entity.name);
  await expect(description).toHaveValue(entity.free_description);
  await description.fill('Keep until Reset is confirmed');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Reset draft', exact: true }).click();
  await expect(description).toHaveValue('Keep until Reset is confirmed');
  await expect(name).toHaveValue(entity.name);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Reset draft', exact: true }).click();
  await expect(description).toHaveValue(entity.free_description);
  await expect(name).toHaveValue(entity.name);
  await expect(page.getByRole('button', { name: 'Save character', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create character', exact: true })).toHaveCount(0);
  expect(writes).toBe(0);
});

test('キャラ保存が失敗した場合に入力を保持して再編集と切替Cancelができる', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockEntityDirtyApi(route, async (pendingRoute) => {
    await pendingRoute.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'Temporary test failure' } } });
  }));
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(description).toHaveValue(entity.free_description);
  await description.fill('Failed save keeps this character');
  const response = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/entities/' + entity.id);
  await page.getByRole('button', { name: 'Save character', exact: true }).click();
  await (await response).finished();
  await expect(page.locator('.notice.error')).toBeVisible();
  await expect(description).toHaveValue('Failed save keeps this character');
  await description.fill('Editing again after the failure');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: /^Rin\b/u }).click();
  await expect(description).toHaveValue('Editing again after the failure');
});

test('キャラ保存を連打しても保存中は要求を一回だけ送る', async ({ page }) => {
  let puts = 0;
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockEntityDirtyApi(route, async (r) => {
    puts += 1;
    await pending;
    await r.fulfill({ json: { ...entity, updated_at: '2026-04-26T00:00:02.000Z' } });
  }));
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(entity.name);
  const request = page.waitForRequest((r) => r.method() === 'PUT' && new URL(r.url()).pathname === '/api/entities/' + entity.id);
  const response = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/entities/' + entity.id);
  const save = page.getByRole('button', { name: 'Save character', exact: true });
  await save.evaluate((button) => {
    if (!(button instanceof HTMLButtonElement)) throw new Error('Expected the character save button');
    button.click();
    button.click();
  });
  await request;
  const disabledDuringSave = await save.isDisabled();
  release?.();
  await (await response).finished();
  await expect(page.locator('.notice.success')).toBeVisible();
  expect(disabledDuringSave).toBe(true);
  expect(puts).toBe(1);
  await expect(save).toBeEnabled();
});

test('キャラ作成待機中の追加入力は作成成功後も新しいキャラの下書きに残す', async ({ page }) => {
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let created: typeof entity | undefined;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (pathname === '/api/works/' + work.id + '/entities' && request.method() === 'POST') {
      const payload = request.postDataJSON() as { name: string; free_description: string };
      await pending;
      created = { ...entity, id: 'entity-created', name: payload.name, free_description: payload.free_description, updated_at: '2026-04-26T00:00:02.000Z' };
      await route.fulfill({ json: created });
      return;
    }
    if (pathname === '/api/works/' + work.id + '/entities' && request.method() === 'GET') {
      await route.fulfill({ json: { entities: created === undefined ? [entity, secondEntity] : [created, entity, secondEntity] } });
      return;
    }
    await mockEntityDirtyApi(route);
  });
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(entity.name);
  await page.getByRole('button', { name: 'New character', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Created test character');
  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await description.fill('Submitted description');
  const request = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/works/' + work.id + '/entities');
  const response = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/works/' + work.id + '/entities');
  await page.getByRole('button', { name: 'Create character', exact: true }).click();
  await request;
  await description.fill('New text typed while creating');
  release?.();
  await (await response).finished();
  await expect(page.locator('.notice.success')).toBeVisible();
  await expect(description).toHaveValue('New text typed while creating');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Created test character');
  await expect(page.getByRole('button', { name: 'Save character', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create character', exact: true })).toHaveCount(0);
});

test('キャラ保存済みの入力を変えず切替える場合は確認せず保存内容を表示する', async ({ page }) => {
  let saved = entity;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (pathname === '/api/works/' + work.id + '/entities' && request.method() === 'GET') {
      await route.fulfill({ json: { entities: [saved, secondEntity] } });return;
    }
    await mockEntityDirtyApi(route, async (r) => {
      const payload = r.request().postDataJSON() as { free_description: string };
      saved = { ...entity, free_description: payload.free_description, updated_at: '2026-04-26T00:00:02.000Z' };
      await r.fulfill({ json: saved });
    });
  });
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(description).toHaveValue(entity.free_description);
  await description.fill('Clean saved character');
  const response = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/entities/' + entity.id);
  await page.getByRole('button', { name: 'Save character', exact: true }).click();
  await (await response).finished();
  await expect(page.locator('.notice.success')).toBeVisible();
  page.on('dialog', () => { throw new Error('A clean saved character must not trigger discard confirmation'); });
  await page.getByRole('button', { name: /^Rin\b/u }).click();
  await expect(description).toHaveValue(secondEntity.free_description);
  await page.getByRole('button', { name: /^Mizuki\b/u }).click();
  await expect(description).toHaveValue('Clean saved character');
});

test('workspace UIを隠しても別作品の切替Cancelは未保存キャラ入力を保持する', async ({ page }) => {
  const fixtures = storyNavigationFixtures();
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/works/' + work.id + '/entities' || pathname.startsWith('/api/entities/')) {
      await mockEntityDirtyApi(route);return;
    }
    await mockStoryNavigationWithOrganizationApi(route, fixtures);
  });
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(description).toHaveValue(entity.free_description);
  await description.fill('Keep character through context cancellation');
  await expect(page.getByRole('combobox', { name: 'Scope', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Workspace', exact: true })).toHaveCount(0);
  await expect(description).toHaveValue('Keep character through context cancellation');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: fixtures.works[1].title, exact: true }).click();
  await expect(description).toHaveValue('Keep character through context cancellation');
});

test('キャラの未保存入力がある場合にブラウザ再読込をCancelすると入力を保持する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockEntityDirtyApi(route));
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  const description = page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(description).toHaveValue(entity.free_description);
  await description.fill('Keep character through reload cancellation');
  let navigations = 0;
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigations += 1; });
  const warning = page.waitForEvent('dialog');
  const requested = page.evaluate(() => window.location.reload());
  const dialog = await warning;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await requested;
  expect(navigations).toBe(0);
  await expect(description).toHaveValue('Keep character through reload cancellation');
});

test('Mobileが保存した開始状態を旧Webの話とbaseキャラ保存で消さない', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockApi(route));

  await page.goto('/');

  const episodeSection = page
    .getByRole('heading', { name: 'Episode draft', exact: true })
    .locator('xpath=ancestor::section[1]');
  const episodeRequestPromise = page.waitForRequest((request) =>
    request.method() === 'PUT' &&
    new URL(request.url()).pathname === `/api/episodes/${episode.id}`
  );
  const episodeResponsePromise = page.waitForResponse((response) =>
    response.request().method() === 'PUT' &&
    new URL(response.url()).pathname === `/api/episodes/${episode.id}`
  );
  await episodeSection.locator('.episode-save-desktop').click();
  const episodePayload = (await episodeRequestPromise).postDataJSON() as Record<string, unknown>;
  await (await episodeResponsePromise).finished();

  expect(episodePayload).not.toHaveProperty('starting_entity_states');

  await openMangaStep(page, '2. Characters');
  const characterEditor = page
    .getByRole('heading', { name: 'Character editor', exact: true })
    .locator('xpath=ancestor::section[1]');
  const entityRequestPromise = page.waitForRequest((request) =>
    request.method() === 'PUT' &&
    new URL(request.url()).pathname === `/api/entities/${entity.id}`
  );
  await characterEditor.getByRole('button', { name: 'Save character', exact: true }).click();
  const entityPayload = (await entityRequestPromise).postDataJSON() as Record<string, unknown>;

  expect(Object.keys(entityPayload).sort()).toEqual([
    'entity_type',
    'free_description',
    'name',
    'prompt_supplement',
    'speech_profile',
    'structured_fields',
  ]);
});

test('キャラ編集では画像取り込みを自由記述の前に置き不要な詳細入力を隠す', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockApi(route));

  await page.goto('/');
  await openMangaStep(page, '2. Characters');

  const editorSection = page
    .getByRole('heading', { name: 'Character editor', exact: true })
    .locator('xpath=ancestor::section[1]');

  await expect(editorSection.getByText('Upload an image to add a character', { exact: true })).toBeVisible();
  await expect(editorSection.locator('input[type="file"]')).toHaveAttribute(
    'accept',
    '.jpg,.jpeg,.jfif,.png,.webp,.heic,.heif,.gif,.bmp,.avif,.tif,.tiff',
  );

  const importPrecedesFreeDescription = await editorSection.evaluate((section) => {
    const importControl = section.querySelector('.entity-reference-import');
    const freeDescriptionLabel = Array.from(section.querySelectorAll('label.field')).find(
      (label) => label.querySelector('span')?.textContent === 'Free description',
    );
    if (importControl === null || freeDescriptionLabel === undefined) {
      return false;
    }
    return Boolean(importControl.compareDocumentPosition(freeDescriptionLabel) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(importPrecedesFreeDescription).toBe(true);

  await expect(editorSection.getByRole('textbox', { name: 'Prompt supplement', exact: true })).toHaveCount(0);
  await expect(editorSection.getByText('Anchors', { exact: true })).toHaveCount(0);

  const clothingDetails = editorSection.getByRole('textbox', { name: 'Clothing details', exact: true });
  await expect(clothingDetails).toBeVisible();
  await expect(clothingDetails).toHaveAttribute('placeholder', 'Describe the outfit in natural language');
  await expect(editorSection.getByRole('combobox', { name: 'Clothing details', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja');
  await page.keyboard.press('Escape');

  const localizedEditorSection = page.locator('.character-editor-section');
  await expect(localizedEditorSection.getByText('画像をアップロードしてキャラクターを追加', { exact: true })).toBeVisible();
  await expect(localizedEditorSection.getByRole('textbox', { name: '自由記述', exact: true })).toBeVisible();
  await expect(localizedEditorSection.getByRole('textbox', { name: '服装の詳細', exact: true })).toHaveAttribute(
    'placeholder',
    '服装を自然な文章で入力してください。',
  );
  await expect(localizedEditorSection.getByText('補足プロンプト', { exact: true })).toHaveCount(0);
  await expect(localizedEditorSection.getByText('再現アンカー', { exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('初心者向け案内とページ編集の情報境界を明確にする', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === `/api/pages/${pageRecord.id}/panels`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          panels: [
            {
              ...panel,
              entities: [
                {
                  entity_id: entity.id,
                  role: 'primary',
                  expression: 'neutral',
                  custom_expression: null,
                  action: 'standing',
                  custom_action: null,
                  position: 'center',
                  facing_direction: 'front',
                  effect_note: null,
                  state_id: null,
                },
              ],
              dialogue: [
                {
                  entity_id: entity.id,
                  text: 'We should go.',
                  type: 'speech',
                  position: 'top',
                },
              ],
            },
          ],
        }),
      });
    }
    return mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '2. Characters');

  const characterEditor = page.locator('.character-editor-section');
  await expect(characterEditor.getByText('Upload an image to add a character', { exact: true })).toBeVisible();
  await expect(
    characterEditor.getByText(
      'Use this box for details not covered by the choices, or for special instructions you want Lyra to follow.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Current episode selection', exact: true })).toHaveCount(0);

  await openMangaStep(page, '3. Pages');
  await expect(page.getByRole('heading', { name: 'Current episode selection', exact: true })).toHaveCount(0);

  const pageStack = page.locator('.page-sections-stack');
  const artDirection = pageStack.locator('.page-section-style-constraints');
  await expect(artDirection.getByRole('heading', { name: 'Page art direction', exact: true })).toBeVisible();
  await expect(
    artDirection.getByText(
      'Keep generated pages visually consistent by adding an art reference and the desired linework, color, or mood.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(artDirection.getByRole('textbox', { name: 'Art style reference', exact: true })).toBeVisible();
  await expect(artDirection.getByRole('textbox', { name: 'Visual direction notes', exact: true })).toBeVisible();
  expect(
    await pageStack.evaluate((stack) => {
      const planningSection = stack.querySelector('.page-section-planning');
      const artSection = stack.querySelector('.page-section-style-constraints');
      if (planningSection === null || artSection === null) {
        return false;
      }
      return Boolean(artSection.compareDocumentPosition(planningSection) & Node.DOCUMENT_POSITION_FOLLOWING);
    }),
  ).toBe(true);

  await page.getByText('Advanced frame geometry', { exact: true }).click();
  await expect(
    page.getByText(
      'You can leave this unchanged. Adjust it only when you want precise control over panel shapes and placement.',
      { exact: true },
    ),
  ).toBeVisible();

  const characterGroup = page.locator('.panel-editor-group.character-assignment-editor');
  await expect(characterGroup).toBeVisible();
  await expect(characterGroup.locator('.character-assignment-card')).toContainText('Appearing character');
  await expect(characterGroup.locator('.character-assignment-card')).toContainText('Mizuki');

  const dialogueGroup = page.locator('.panel-editor-group.dialogue-editor');
  await expect(dialogueGroup).toBeVisible();
  await expect(dialogueGroup.locator('.dialogue-line-card')).toContainText('Dialogue 1');
  await expect(dialogueGroup.locator('.dialogue-line-card')).toContainText('Mizuki');
  const addDialogueButton = dialogueGroup.getByRole('button', { name: 'Add dialogue', exact: true });
  await expect(addDialogueButton).toBeVisible();
  await expect(dialogueGroup.getByRole('button', { name: 'Add line', exact: true })).toHaveCount(0);
  expect(
    await dialogueGroup.evaluate((group) => {
      const lastDialogue = group.querySelector('.dialogue-line-card:last-of-type');
      const addButton = group.querySelector('.dialogue-add-button');
      if (lastDialogue === null || addButton === null) {
        return false;
      }
      return Boolean(lastDialogue.compareDocumentPosition(addButton) & Node.DOCUMENT_POSITION_FOLLOWING);
    }),
  ).toBe(true);

  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja');
  await page.keyboard.press('Escape');

  await page.getByRole('navigation', { name: '漫画の制作工程' }).getByRole('button', { name: '2. キャラクター', exact: true }).click();
  await expect(page.getByText('画像をアップロードしてキャラクターを追加', { exact: true })).toBeVisible();
  await expect(
    page.getByText('選択肢にない特徴や、特別に反映したい設定があればここに書いてください。', {
      exact: true,
    }),
  ).toBeVisible();
  const localizedEntityCard = page.getByRole('group', { name: 'キャラの写真一覧' })
    .getByRole('button', { name: 'Mizuki キャラクター', exact: true });
  await expect(localizedEntityCard).toContainText('キャラクター');
  await expect(localizedEntityCard.getByText('character', { exact: true })).toHaveCount(0);
  for (const group of ['基本', '目', '顔', '髪', '服装']) {
    await expect(page.getByText(group, { exact: true })).toBeVisible();
  }
  await expect(page.getByRole('textbox', { name: '服装の詳細', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '通常時の口元', exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '服装カテゴリ', exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('navigation', { name: '漫画の制作工程' }).getByRole('button', { name: '3. ページ', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ページの絵柄・雰囲気', exact: true })).toBeVisible();
  await expect(page.locator('.character-assignment-card')).toBeVisible();
  await expect(page.locator('.dialogue-line-card')).toBeVisible();
  await expect(page.getByRole('button', { name: 'セリフを追加', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '行を追加', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('セリフ本文', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('ストーリー画面ではStory AIとシーンUIを非表示にし、閲覧だけでは書き込まない', async ({ page }) => {
  let writes = 0;
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => {
    if (route.request().method() !== 'GET') writes += 1;
    return mockApi(route);
  });

  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Page planning', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Story AI', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Scenes', exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Location', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja');

  await expect(page.getByRole('heading', { name: 'ページ設計', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'ストーリーAI', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'シーン', exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '場所', exact: true })).toHaveCount(0);
  expect(writes).toBe(0);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('ページ設計とページ生成の操作をページ編集の保存導線に並べる', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockApi(route));

  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Page planning', exact: true })).toHaveCount(0);

  await openMangaStep(page, '3. Pages');

  const pagePlanningSection = page
    .getByRole('heading', { name: 'Page planning', exact: true })
    .locator('xpath=ancestor::section[1]');
  await expect(pagePlanningSection.getByRole('button', { name: 'Autofill manga settings', exact: true })).toBeVisible();
  await expect(pagePlanningSection.getByRole('button', { name: 'Regenerate page plan', exact: true })).toHaveCount(0);
  await expect(pagePlanningSection.getByRole('button', { name: 'Autofill page settings from story', exact: true })).toHaveCount(0);

  const pageStack = page.locator('.page-sections-stack');
  await expect(pageStack.locator('.page-section-style-constraints + .page-section-planning')).toHaveCount(1);
  const artDirection = pageStack.locator('.page-section-style-constraints');
  expect((await artDirection.boundingBox())!.y).toBeLessThan((await pagePlanningSection.boundingBox())!.y);
  await expect(pageStack.locator('.page-section-frames-panels + .page-section-generate')).toHaveCount(1);
  await expect(pageStack.locator('.page-section-generate').getByRole('button', { name: 'Generate this page only (recommended)', exact: true })).toBeVisible();
  await expect(pageStack.locator('.page-section-generate .generated-image')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'More flexible generation', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja');
  await expect(page.getByRole('heading', { name: 'ページ設計', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '漫画の設定を自動入力', exact: true })).toBeVisible();
  await expect(pageStack.locator('.page-section-generate').getByRole('button', { name: 'このページのみ生成（推奨）', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'より自由な生成', exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await expect(pageStack.locator('.page-section-generate').getByRole('button', { name: 'このページのみ生成（推奨）', exact: true })).toBeVisible();
});

for (const inlineCommands of [false, true]) {
test(`単一のページ設計操作は骨格完了後にだけ自動入力を一度開始し生成画像を保護する（本文コマンド=${inlineCommands}）`, async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  const skeletonJobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const autofillJobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  let skeletonRequests = 0;
  let autofillRequests = 0;
  let pageGenerationRequests = 0;
  let skeletonPayload: Record<string, unknown> | null = null;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (inlineCommands && pathname === '/api/story/production-notes-capabilities') {
      await route.fulfill({ json: { enabled: true } });
      return;
    }
    if (inlineCommands && pathname === `/api/chapters/${chapter.id}/episodes`) {
      await route.fulfill({ json: { episodes: [{ ...episode, story_input_mode: 'full', story_full_draft: '前のコマ\n---\n今回のシーン\n---\n次のコマ', production_notes_enabled: false, production_notes: [] }] } });
      return;
    }
    if (inlineCommands && pathname === `/api/episodes/${episode.id}` && request.method() === 'PUT') {
      const saved = request.postDataJSON() as Record<string, unknown>;
      expect(saved.production_notes_enabled).toBe(false);
      await route.fulfill({ json: { ...episode, ...saved } });
      return;
    }
    if (pathname === `/api/episodes/${episode.id}/generate-page-skeleton` && request.method() === 'POST') {
      skeletonRequests += 1;
      skeletonPayload = request.postDataJSON() as Record<string, unknown>;
      await route.fulfill({ json: { job_id: skeletonJobId, queued: true, story_plan_applied: false } });
      return;
    }
    if (pathname === `/api/jobs/${skeletonJobId}`) {
      await route.fulfill({ json: {
        id: skeletonJobId, job_type: 'episode_page_skeleton', status: 'completed', generation_mode: null,
        credit_cost: 0, params: { episode_id: episode.id, language: 'en' }, result: {}, error_message: null,
        retry_count: 0, created_at: '2026-10-27T00:00:00.000Z', started_at: '2026-10-27T00:00:01.000Z',
        completed_at: '2026-10-27T00:00:02.000Z', expires_at: null, cancel_requested_at: null,
        cancelled_at: null, commit_started_at: null,
      } });
      return;
    }
    if (pathname === `/api/episodes/${episode.id}/autofill-pages-from-story` && request.method() === 'POST') {
      autofillRequests += 1;
      expect(request.postDataJSON()).toEqual({ language: 'en', ...(inlineCommands ? { production_notes_version: 'v1' } : {}) });
      await route.fulfill({ json: { job_id: autofillJobId } });
      return;
    }
    if (pathname === `/api/jobs/${autofillJobId}`) {
      await route.fulfill({ json: {
        id: autofillJobId, job_type: 'episode_story_autofill', status: 'queued', generation_mode: null,
        credit_cost: 0, params: { episode_id: episode.id, language: 'en' }, result: {}, error_message: null,
        retry_count: 0, created_at: '2026-10-27T00:00:03.000Z', started_at: null, completed_at: null,
        expires_at: null, cancel_requested_at: null, cancelled_at: null, commit_started_at: null,
      } });
      return;
    }
    if (pathname === `/api/pages/${pageRecord.id}/generate` && request.method() === 'POST') pageGenerationRequests += 1;
    await mockApi(route);
  });

  await page.goto('/');
  if (inlineCommands) {
    await openMangaStep(page, '1. Story');
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await expect(page.getByText('Use === for page breaks and --- for panel breaks. Wrap a specific request in # characters, for example #request#.', { exact: true })).toBeVisible();
  }
  await openMangaStep(page, '3. Pages');
  page.once('dialog', (dialog) => dialog.accept());
  const designPages = page.getByRole('button', { name: 'Autofill manga settings', exact: true });
  await designPages.evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });

  await expect.poll(() => skeletonRequests).toBe(1);
  await expect.poll(() => autofillRequests).toBe(1);
  expect(skeletonPayload).toEqual({
    overwrite_existing: true,
    preserve_generated_images: true,
    apply_story_plan: false,
    language: 'en',
    ...(inlineCommands ? { production_notes_version: 'v1' } : {}),
  });
  expect(pageGenerationRequests).toBe(0);
});
}

test('漫画設定の自動入力は保存した画風を骨格後に復元してからautofillへ渡す', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  const operations: string[] = [];
  const pageWrites: Record<string, unknown>[] = [];
  let storedPage = {
    ...pageRecord,
    layout_config: { ...pageRecord.layout_config } as Record<string, unknown>,
  };
  let storedPages = [storedPage];
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === `/api/episodes/${episode.id}/pages` && request.method() === 'GET') {
      await route.fulfill({ json: { pages: storedPages } });
      return;
    }
    const pageUpdateId = /^\/api\/pages\/([^/]+)$/u.exec(pathname)?.[1];
    if (pageUpdateId !== undefined && request.method() === 'PUT') {
      const payload = request.postDataJSON() as Record<string, unknown>;
      operations.push(pageWrites.length === 0 ? 'save-style' : pageUpdateId === pageRecord.id ? 'restore-style' : 'style-new-page');
      pageWrites.push({ page_id: pageUpdateId, ...payload });
      const current = storedPages.find((candidate) => candidate.id === pageUpdateId)!;
      const updated = {
        ...current,
        layout_config: { ...current.layout_config, style_reference: payload.style_reference },
        updated_at: `2026-12-07T00:00:0${pageWrites.length}.000Z`,
      };
      storedPages = storedPages.map((candidate) => candidate.id === pageUpdateId ? updated : candidate);
      storedPage = pageUpdateId === pageRecord.id ? updated : storedPage;
      await route.fulfill({ json: updated });
      return;
    }
    if (pathname === `/api/episodes/${episode.id}/generate-page-skeleton` && request.method() === 'POST') {
      operations.push('skeleton');
      storedPage = {
        ...storedPage,
        layout_config: { type: 'template', template_id: '3-panel-standard' },
        updated_at: '2026-12-07T00:00:01.500Z',
      };
      storedPages = [storedPage, {
        ...storedPage,
        id: 'new-style-page',
        page_number: 2,
        layout_config: { type: 'template', template_id: '3-panel-standard' },
      }];
      await route.fulfill({ json: { pages_created: 2, panels_created: 4 } });
      return;
    }
    if (pathname === `/api/episodes/${episode.id}/autofill-pages-from-story` && request.method() === 'POST') {
      operations.push('autofill');
      await route.fulfill({ json: { job_id: 'style-autofill-job' } });
      return;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '3. Pages');
  const style = page.getByRole('textbox', { name: 'Art style reference', exact: true });
  const notes = page.getByRole('textbox', { name: 'Visual direction notes', exact: true });
  await style.fill('  Preserved sumi-e direction  ');
  await notes.fill('  Keep dry-brush line texture  ');
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Autofill manga settings', exact: true }).click();

  await expect.poll(() => operations).toEqual(['save-style', 'skeleton', 'restore-style', 'style-new-page', 'autofill']);
  expect(pageWrites).toEqual([
    expect.objectContaining({ page_id: pageRecord.id, style_reference: { title: 'Preserved sumi-e direction', notes: 'Keep dry-brush line texture' } }),
    expect.objectContaining({ page_id: pageRecord.id, style_reference: { title: 'Preserved sumi-e direction', notes: 'Keep dry-brush line texture' } }),
    expect.objectContaining({ page_id: 'new-style-page', style_reference: { title: 'Preserved sumi-e direction', notes: 'Keep dry-brush line texture' } }),
  ]);
  await expect(style).toHaveValue('Preserved sumi-e direction');
  await expect(notes).toHaveValue('Keep dry-brush line texture');
});

test('PDF画像取得が応答しない場合は待機を解除して再試行可能なエラーを表示する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.addInitScript(() => {
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
      nativeSetTimeout(handler, timeout === 30_000 ? 20 : timeout, ...args)) as typeof window.setTimeout;
  });
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === `/api/pages/${pageRecord.id}/export-image`) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await route.abort();
      return;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '3. Pages');
  const exportSection = page.getByRole('heading', { name: 'Export', exact: true }).locator('xpath=ancestor::section[1]');
  await exportSection.getByRole('button', { name: 'Export all', exact: true }).click();

  await expect(page.locator('.notice.error')).toContainText(
    'Page export took too long. Check your connection and try exporting again.',
  );
  await expect(exportSection.getByRole('button', { name: 'Export all', exact: true })).toBeEnabled();
});

test('骨格jobが失敗した場合は自動入力せず単一操作から再試行できる', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  const failedSkeletonJobId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let skeletonRequests = 0;
  let skeletonJobReads = 0;
  let autofillRequests = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === `/api/episodes/${episode.id}/generate-page-skeleton` && request.method() === 'POST') {
      skeletonRequests += 1;
      await route.fulfill({ json: { job_id: failedSkeletonJobId, queued: true, story_plan_applied: false } });
      return;
    }
    if (pathname === `/api/jobs/${failedSkeletonJobId}`) {
      skeletonJobReads += 1;
      await route.fulfill({ json: {
        id: failedSkeletonJobId, job_type: 'episode_page_skeleton', status: 'failed', generation_mode: null,
        credit_cost: 0, params: { episode_id: episode.id, language: 'en' }, result: {}, error_message: 'Skeleton failed',
        retry_count: 0, created_at: '2026-10-27T00:00:00.000Z', started_at: '2026-10-27T00:00:01.000Z',
        completed_at: '2026-10-27T00:00:02.000Z', expires_at: null, cancel_requested_at: null,
        cancelled_at: null, commit_started_at: null,
      } });
      return;
    }
    if (pathname === `/api/episodes/${episode.id}/autofill-pages-from-story` && request.method() === 'POST') {
      autofillRequests += 1;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '3. Pages');
  page.on('dialog', (dialog) => dialog.accept());
  const designPages = page.getByRole('button', { name: 'Autofill manga settings', exact: true });
  await designPages.click();
  await expect.poll(() => skeletonRequests).toBe(1);
  await expect.poll(() => skeletonJobReads).toBeGreaterThanOrEqual(1);
  await expect(designPages).toBeEnabled();
  expect(autofillRequests).toBe(0);

  await designPages.click();
  await expect.poll(() => skeletonRequests).toBe(2);
  expect(autofillRequests).toBe(0);
});

test('既存画像を保護できない環境ではページ再設計を開始しない', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  let skeletonRequests = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/story/page-skeleton-capabilities') {
      await route.fulfill({ json: { preserve_generated_images: false } });
      return;
    }
    if (pathname === `/api/episodes/${episode.id}/generate-page-skeleton` && request.method() === 'POST') {
      skeletonRequests += 1;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '3. Pages');

  await expect(page.getByRole('button', { name: 'Autofill manga settings', exact: true })).toBeDisabled();
  expect(skeletonRequests).toBe(0);
});

test('キャラ画面ではHy4 Previewを非表示にして通常生成だけを案内する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  let providerOrAdmissionPosts = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() === 'POST' && (pathname.includes('hy4') || pathname.includes('generate-reference') || pathname.includes('generation-quotes'))) {
      providerOrAdmissionPosts += 1;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '2. Characters');

  await expect(page.getByRole('region', { name: 'More flexible generation', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Check the character appearance', exact: true })).toBeVisible();
  expect(providerOrAdmissionPosts).toBe(0);

  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja');
  await expect(page.getByRole('region', { name: 'より自由な生成', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'キャラクターの姿を確かめる', exact: true })).toBeVisible();
});

test('Hy4確定キャラを使うページ生成は通常CTAを止め、キャラ設定へ案内する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  let generationRequests = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === `/api/pages/${pageRecord.id}/generation-readiness`) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ready: false,
          blockers: [{
            code: 'CHARACTER_REFERENCE_MODEL_INCOMPATIBLE',
            entity_id: entity.id,
            field: 'entities',
            action: 'open_characters',
            message_key: 'page.blocker.characterReferenceModelIncompatible',
          }],
          warnings: [],
          estimated_credit_cost: 3,
          page_revision: pageRecord.updated_at,
        }),
      });
      return;
    }
    if (request.method() === 'POST' && pathname === `/api/pages/${pageRecord.id}/generate`) {
      generationRequests += 1;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '3. Pages');

  await expect(page.getByRole('button', { name: 'Generate this page only (recommended)', exact: true })).toBeDisabled();
  await expect(page.getByText('Characters confirmed with flexible generation cannot be used for standard page generation. Generate and confirm a standard preview to use standard page generation again.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open characters', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Character editor', exact: true })).toBeVisible();
  expect(generationRequests).toBe(0);
});

test('Hy4確定レファレンスはWeb限定バッジを表示し、通常画像URLを要求しない', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  let regularReferenceImageRequests = 0;
  let rawCdnRequests = 0;
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === `/api/entities/${entity.id}/reference-set`) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          entity_id: entity.id,
          primary_ref_id: 'hy4-ref-1',
          status: 'ready',
          updated_at: entity.updated_at,
          reference_images: [{
            ref_id: 'hy4-ref-1',
            image_model: 'hy4-preview',
            provider_model_id: 'hy4-preview',
            provider: 'tencent',
            mobile_access: 'web_only',
            source: 'generated',
            created_at: entity.updated_at,
          }],
        }),
      });
      return;
    }
    if (pathname.includes('/reference/') && pathname.endsWith('/image')) {
      regularReferenceImageRequests += 1;
    }
    await mockApi(route);
  });
  await page.route('https://cdn.example.test/**', async (route) => {
    rawCdnRequests += 1;
    await route.abort();
  });

  await page.goto('/');
  await openMangaStep(page, '2. Characters');

  await expect(page.getByText('Hy4 Preview · Web only', { exact: true })).toBeVisible();
  await expect(page.getByText('https://cdn.example.test/ref-1.png', { exact: true })).toHaveCount(0);
  expect(regularReferenceImageRequests).toBe(0);
  expect(rawCdnRequests).toBe(0);
});

test('Hy4生成候補はWeb配信権限なしでは通常候補画像口とCDNを使わない', async ({ page }) => {
  const jobId = '99999999-9999-4999-8999-999999999999';
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await seedTrackedJobs(page, [jobId]);
  let regularCandidateImageRequests = 0;
  let rawCdnRequests = 0;
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === `/api/jobs/${jobId}`) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: jobId,
          job_type: 'entity_generate',
          status: 'completed',
          generation_mode: null,
          credit_cost: 1,
          params: { entity_id: entity.id },
          result: {
            image_model: 'hy4-preview',
            provider_model_id: 'hy4-preview',
            provider: 'tencent',
            candidates: [{ candidate_token: 'hy4-candidate', cdn_url: 'https://cdn.example.test/hy4-candidate.png' }],
          },
          error_message: null,
          retry_count: 0,
          created_at: entity.updated_at,
          started_at: entity.updated_at,
          completed_at: entity.updated_at,
          expires_at: null,
          cancel_requested_at: null,
          cancel_requested_by: null,
          cancelled_at: null,
          commit_started_at: null,
        }),
      });
      return;
    }
    if (pathname.includes('/reference-candidate-image')) {
      regularCandidateImageRequests += 1;
    }
    await mockApi(route);
  });
  await page.route('https://cdn.example.test/**', async (route) => {
    rawCdnRequests += 1;
    await route.abort();
  });

  await page.goto('/');
  await openMangaStep(page, '2. Characters');

  await expect(page.getByText('This image cannot be viewed or saved in this session. You can continue editing the work and page.', { exact: true })).toBeVisible();
  expect(regularCandidateImageRequests).toBe(0);
  expect(rawCdnRequests).toBe(0);
});

test('単一ページは見積内で白黒を選び直し、旧見積をacceptせず新見積確認後にだけ生成する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  const quoteStyles: unknown[] = [];
  const acceptedStyles: unknown[] = [];
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/generation-quotes' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      quoteStyles.push(body.render_style);
      const style = body.render_style === 'monochrome' ? 'monochrome' : 'color';
      return route.fulfill({ json: {
        quote_id: `${style}-quote`, quote_token: `${style}-token`, operation: body.operation, target_id: body.target_id,
        billing_scope: { kind: 'personal', organization_id: null }, amount_credits: 3, image_model: body.image_model,
        quality: 'medium', render_style: style, reference_count: 0, pricing_version: 'v1', input_revision: 'a'.repeat(64),
        expires_at: '2099-01-01T00:00:00.000Z', blockers: [],
      } });
    }
    if (pathname.endsWith('-quote/accept')) {
      acceptedStyles.push(pathname.includes('monochrome') ? 'monochrome' : 'color');
      return route.fulfill({ json: { quote_id: pathname.includes('monochrome') ? 'monochrome-quote' : 'color-quote', job_id: 'job-1', status: 'queued', amount_credits: 3,
        charged_credits: 3, refunded_credits: 0, accepted_at: '2026-12-07T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z' } });
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '3. Pages');
  await page.getByRole('button', { name: 'Generate this page only (recommended)', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm image generation', exact: true });
  await expect(dialog).toContainText('Page 1');
  await expect(dialog).toContainText('Images 1');
  await expect(dialog).toContainText('3 credits');
  await expect(dialog).toContainText('Generation may take a few minutes.');
  await expect(dialog.getByRole('button', { name: 'Generate in color', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Generate in black and white', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Generate in black and white', exact: true }).click();
  await expect.poll(() => quoteStyles).toEqual(['color', 'monochrome']);
  expect(acceptedStyles).toEqual([]);
  await expect(dialog.getByRole('button', { name: 'Generate in black and white', exact: true })).toHaveClass(/primary-button/);
  await dialog.getByRole('button', { name: 'Generate in black and white', exact: true }).click();
  await expect.poll(() => acceptedStyles).toEqual(['monochrome']);
});

test('未生成ページ一括生成も色選択の変更では課金せず、新見積確認後にだけacceptする', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  const quoteStyles: string[] = [];
  const acceptedStyles: string[] = [];
  const acceptRequestKeys: string[] = [];
  let balanceRequests = 0;
  let failFirstAccept = true;
  const makeBatch = (style: 'color' | 'monochrome', status: 'quoted' | 'running') => ({
    batch_id: style === 'color' ? '41111111-1111-4111-8111-111111111111' : '51111111-1111-4111-8111-111111111111',
    work_id: work.id, kind: 'pages', episode_id: episode.id, status, selection: 'missing_only', render_style: style,
    image_model: 'gpt-image-2.5-sunburst', pricing_version: 'v1', maximum_credits: 3, auto_confirm: true,
    expires_at: '2099-01-01T00:10:00.000Z', accepted_at: status === 'running' ? '2026-12-07T00:01:00.000Z' : null,
    created_at: '2026-12-07T00:00:00.000Z', updated_at: '2026-12-07T00:00:00.000Z',
    progress: { total: 1, completed: 0, skipped: 0, failed: 0, active: status === 'running' ? 1 : 0, pending: status === 'running' ? 0 : 1 },
    items: [{ item_id: '61111111-1111-4111-8111-111111111111', kind: 'page', label: 'Page 1', status: status === 'running' ? 'active' : 'pending',
      target_id: pageRecord.id, entity_id: null, depends_on_item_id: null, job_id: null, input_revision: 'revision-1', operation: 'page_generate',
      image_model: 'gpt-image-2.5-sunburst', provider_model_id: 'gpt-image-2.5-sunburst', render_style: style, amount_credits: 3, pricing_version: 'v1' }],
    blockers: [], active_job_ids: [],
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/generation-batch-capabilities') return route.fulfill({ json: {
      enabled: true, image_model: 'gpt-image-2.5-sunburst', selections: ['missing_only'], render_styles: ['color', 'monochrome'], max_items: 20, quote_ttl_seconds: 600,
    } });
    if (pathname === '/api/generation-batches' && request.method() === 'GET') return route.fulfill({ json: { batches: [] } });
    if (pathname === '/api/generation-batch-quotes' && request.method() === 'POST') {
      const style = (request.postDataJSON() as { render_style: 'color' | 'monochrome' }).render_style;
      quoteStyles.push(style);
      return route.fulfill({ json: makeBatch(style, 'quoted') });
    }
    if (pathname === '/api/billing/balance') balanceRequests += 1;
    if (pathname.endsWith('/accept') && pathname.includes('/api/generation-batches/')) {
      const style = pathname.includes('51111111') ? 'monochrome' : 'color';
      acceptedStyles.push(style);
      acceptRequestKeys.push((request.postDataJSON() as { request_key: string }).request_key);
      if (failFirstAccept) {
        failFirstAccept = false;
        return route.fulfill({ status: 503, json: { error: { code: 'GENERATION_UNAVAILABLE', message: 'Admission result is unknown.' } } });
      }
      return route.fulfill({ json: makeBatch(style, 'running') });
    }
    if (pathname.includes('/api/generation-batches/') && request.method() === 'GET') {
      return route.fulfill({ status: 503, json: { error: { code: 'GENERATION_UNAVAILABLE', message: 'Admission result is unknown.' } } });
    }
    await mockApi(route);
  });

  await page.goto('/');
  await openMangaStep(page, '3. Pages');
  const balanceRequestsBeforeQuote = balanceRequests;
  await page.getByRole('button', { name: 'Generate all missing images', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm batch image generation', exact: true });
  await expect(dialog).toContainText('Page 1');
  await expect(dialog).toContainText('Images 1');
  await dialog.getByRole('button', { name: 'Generate in black and white', exact: true }).click();
  await expect.poll(() => quoteStyles).toEqual(['color', 'monochrome']);
  await expect.poll(() => balanceRequests - balanceRequestsBeforeQuote).toBe(2);
  expect(acceptedStyles).toEqual([]);
  await expect(dialog.getByRole('button', { name: 'Generate in black and white', exact: true })).toHaveClass(/primary-button/);
  await dialog.getByRole('button', { name: 'Generate in black and white', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Admission result is unknown.');
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  const persistedRequestKey = await page.evaluate(() => window.localStorage.getItem('lyra:web:generation-batch:51111111-1111-4111-8111-111111111111:request-key'));
  expect(persistedRequestKey).not.toBeNull();
  await page.locator('.batch-quote-overlay').click({ position: { x: 2, y: 2 } });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Check start result again', exact: true }).click();
  await expect.poll(() => acceptedStyles).toEqual(['monochrome', 'monochrome']);
  expect(acceptRequestKeys).toHaveLength(2);
  expect(acceptRequestKeys[1]).toBe(acceptRequestKeys[0]);
});

test('サイドバーからシリーズを作る場合に作品設定画面を経由しない', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);

  let createPayload: Record<string, unknown> | null = null;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/work-bootstraps' && request.method() === 'POST') {
      createPayload = request.postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ work, chapter, episode, mode: 'series' }),
      });
    }
    return mockApi(route);
  });

  await page.goto('/');

  const sidebar = page.locator('aside.sidebar');
  await sidebar.getByRole('button', { name: 'Create series', exact: true }).click();
  const newWorkTitle = sidebar.getByRole('textbox', { name: 'Title', exact: true });
  await expect(newWorkTitle).toBeVisible();
  await expect(sidebar.getByRole('textbox', { name: 'Genre', exact: true })).toHaveCount(0);
  await expect(page.locator('main').getByText('New work', { exact: true })).toHaveCount(0);

  await newWorkTitle.fill('Sidebar work');
  await sidebar.getByRole('button', { name: 'Create', exact: true }).click();
  await expect.poll(() => createPayload).toMatchObject({ title: 'Sidebar work', mode: 'series' });

  await expect(page.locator('main').getByText('Work overview', { exact: true })).toHaveCount(0);
  await expect(page.locator('.work-overview-section')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Genre', exact: true })).toHaveCount(0);
});

test('スマホWebの初回表示は3ナビとストーリー編集から安全に始まる', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page, { fresh: true });
  let writeRequests = 0;
  await page.route('**/api/**', async (route) => {
    if (route.request().method() !== 'GET') {
      writeRequests += 1;
    }
    await mockApi(route);
  });

  await page.goto('/');

  const mobileNavigation = page.getByRole('navigation', { name: 'Mobile navigation' });
  await expect(mobileNavigation.getByRole('button')).toHaveCount(3);
  await expect(mobileNavigation.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(mobileNavigation.getByRole('button', { name: 'Assets', exact: true })).toBeVisible();
  await expect(mobileNavigation.getByRole('button', { name: 'My Page', exact: true })).toBeVisible();
  await expect(mobileNavigation.getByRole('button', { name: 'Guide', exact: true })).toHaveCount(0);
  await expect(page.locator('.manga-library')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Whole story draft', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Welcome to Lyra', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'View tutorial', exact: true })).toHaveCount(0);
  expect(writeRequests).toBe(0);
});

test('制作工程と主要ナビを往復しても未保存ストーリーを保持し書込まない', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  let writeRequests = 0;
  await page.route('**/api/**', async (route) => {
    if (route.request().method() !== 'GET') writeRequests += 1;
    await mockApi(route);
  });

  await page.goto('/');

  const steps = mangaCreationSteps(page);
  await expect(steps.getByRole('button')).toHaveCount(3);
  await expect(steps.getByRole('button', { name: '1. Story', exact: true })).toHaveAttribute('aria-current', 'step');
  const draft = page.getByRole('textbox', { name: 'Whole story draft', exact: true });
  await draft.fill('Keep this draft across the unified navigation');
  await page.getByRole('button', { name: 'Next: Characters', exact: true }).click();
  await expect(steps.getByRole('button', { name: '2. Characters', exact: true })).toHaveAttribute('aria-current', 'step');
  await page.getByRole('button', { name: 'Previous step', exact: true }).click();
  await expect(draft).toHaveValue('Keep this draft across the unified navigation');

  const primaryNavigation = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(primaryNavigation.getByRole('button', { name: 'Guide', exact: true })).toHaveCount(0);
  await primaryNavigation.getByRole('button', { name: 'My Page', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible();
  await primaryNavigation.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(draft).toHaveValue('Keep this draft across the unified navigation');
  expect(writeRequests).toBe(0);
});

test('アセットは現在の話の生成済みページを認証済み経路で表示する', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  let authenticatedImageRequests = 0;
  let rawCdnRequests = 0;
  await page.route('https://cdn.example.test/**', async (route) => {
    rawCdnRequests += 1;
    await route.abort();
  });
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname === `/api/pages/${pageRecord.id}/export-image`) {
      authenticatedImageRequests += 1;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Assets', exact: true }).click();

  await expect(page.getByRole('region', { name: 'Manga reader', exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Page 1', exact: true })).toBeVisible();
  expect(authenticatedImageRequests).toBe(1);
  expect(rawCdnRequests).toBe(0);
});

test('アセットに生成済み画像がない場合は空状態からページ編集へ戻れる', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname === `/api/episodes/${episode.id}/pages`) {
      await route.fulfill({ json: { pages: [{ ...pageRecord, generated_image: null, status: 'draft' }] } });
      return;
    }
    await mockApi(route);
  });

  await page.goto('/');
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Assets', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'No generated pages yet', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(mangaCreationSteps(page).getByRole('button', { name: '3. Pages', exact: true })).toHaveAttribute('aria-current', 'step');
});

test('320px幅でも主要3ナビとストーリー編集が横にはみ出さない', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockApi(route));

  await page.goto('/');
  await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Whole story draft', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('作品閲覧権限がない組織ではマイページだけを表示する', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.addInitScript((organizationId) => {
    window.localStorage.setItem('lyra:web:selected-organization:email:session', organizationId);
  }, organizationWorkspace.organization.id);
  const billingWorkspace: OrganizationWorkspaceRecord = {
    ...organizationWorkspace,
    membership: { ...organizationWorkspace.membership, role: 'billing' },
  };
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/organizations') {
      await route.fulfill({ json: { organizations: [billingWorkspace] } });
      return;
    }
    await mockApi(route);
  });

  await page.goto('/');

  const primaryNavigation = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(primaryNavigation.getByRole('button')).toHaveCount(1);
  await expect(primaryNavigation.getByRole('button', { name: 'My Page', exact: true })).toBeVisible();
  await expect(primaryNavigation.getByRole('button', { name: 'Guide', exact: true })).toHaveCount(0);
  await expect(primaryNavigation.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(primaryNavigation.getByRole('button', { name: 'Assets', exact: true })).toHaveCount(0);
});

test('PCヘッダーで制作ナビと設定メニューを階層分離する', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockApi(route));

  await page.goto('/');

  const primaryNavigation = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(primaryNavigation).toBeVisible();
  await expect(primaryNavigation.getByRole('button')).toHaveCount(3);
  await expect(primaryNavigation.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(primaryNavigation.getByRole('button', { name: 'Assets', exact: true })).toBeVisible();
  await expect(primaryNavigation.getByRole('button', { name: 'My Page', exact: true })).toBeVisible();
  await expect(primaryNavigation.getByRole('button', { name: 'Guide', exact: true })).toHaveCount(0);
  await expect(primaryNavigation.getByRole('button', { name: 'Workspace', exact: true })).toHaveCount(0);

  const sidebar = page.locator('aside.sidebar');
  await expect(sidebar.locator('.sidebar-workspace-switcher')).toBeHidden();

  const accountMenuButton = page.getByRole('button', { name: 'Account menu', exact: true });
  await expect(accountMenuButton).toBeVisible();
  await accountMenuButton.click();

  const accountMenu = page.locator('.account-menu-popover');
  await expect(accountMenu).toBeVisible();
  await expect(accountMenu.getByRole('button', { name: 'Workspace settings', exact: true })).toHaveCount(0);
  const languageSelect = accountMenu.getByRole('combobox', { name: 'Language', exact: true });
  await expect(languageSelect).toBeVisible();
  await expect(accountMenu.getByRole('button', { name: 'Log out', exact: true })).toBeVisible();

  await languageSelect.selectOption('ja');
  await expect(page.getByRole('navigation', { name: '制作ナビゲーション' })).toBeVisible();
  const localizedAccountMenuButton = page.getByRole('button', { name: 'アカウントメニュー', exact: true });
  await expect(localizedAccountMenuButton).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(accountMenu).toBeHidden();
  await expect(localizedAccountMenuButton).toBeFocused();
});

test('keeps the story hierarchy usable on a mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockApi(route));

  await page.goto('/');

  const sidebar = page.locator('aside.sidebar');
  await expect(sidebar).toBeHidden();
  const openSelection = page.getByRole('button', { name: 'Select work, chapter and episode', exact: true });
  await expect(openSelection).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Select work, chapter and episode', exact: true })).toHaveCount(0);
  await openSelection.click();
  const hierarchyDialog = page.getByRole('dialog', { name: 'Select work, chapter and episode', exact: true });
  await expect(hierarchyDialog).toBeVisible();
  await expect(hierarchyDialog.getByRole('button', { name: 'Create series', exact: true })).toBeVisible();
  await hierarchyDialog.getByRole('button', { name: 'Create series', exact: true }).click();
  await expect(hierarchyDialog.getByRole('textbox', { name: 'Title', exact: true })).toBeVisible();
  const expandWorks = hierarchyDialog.getByRole('button', { name: 'Expand works', exact: true });
  if (await expandWorks.isVisible()) await expandWorks.click();

  await expect(hierarchyDialog.getByRole('button', { name: 'Moonlit Regiment', exact: true })).toBeVisible();
  await expect(hierarchyDialog.getByRole('button', { name: '1 First movement', exact: true })).toBeVisible();
  await expect(hierarchyDialog.getByRole('button', { name: '1 Arrival', exact: true })).toBeVisible();

  await expect(page.getByRole('menuitem', { name: 'Rename chapter', exact: true })).toHaveCount(0);
  const workMenuTrigger = hierarchyDialog.getByRole('button', { name: 'Actions for work “Moonlit Regiment”', exact: true });
  await workMenuTrigger.click();
  await expect(page.getByRole('menuitem', { name: 'Rename work', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Add chapter', exact: true })).toBeVisible();
  await workMenuTrigger.focus();
  await expect(workMenuTrigger).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Actions for work “Moonlit Regiment”', exact: true })).toHaveCount(0);
  await expect(workMenuTrigger).toBeFocused();

  const episodeMenuTrigger = hierarchyDialog.getByRole('button', { name: 'Actions for episode “Arrival”', exact: true });
  await expect(episodeMenuTrigger).toBeVisible();

  const titleAndTriggerDoNotOverlap = await page.evaluate(() => {
    const title = document.querySelector<HTMLButtonElement>('.story-hierarchy-episode-row .story-hierarchy-title');
    const trigger = document.querySelector<HTMLButtonElement>('.story-hierarchy-episode-row .story-hierarchy-menu-trigger');
    if (title === null || trigger === null) {
      return false;
    }
    const titleRect = title.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    return titleRect.width >= 100 && titleRect.right <= triggerRect.left;
  });
  expect(titleAndTriggerDoNotOverlap).toBe(true);

  await episodeMenuTrigger.focus();
  await page.keyboard.press('ArrowDown');
  await expect(episodeMenuTrigger).toHaveAttribute('aria-expanded', 'true');
  const episodeMenu = page.getByRole('menu', { name: 'Actions for episode “Arrival”', exact: true });
  await expect(episodeMenu).toBeVisible();
  await expect(episodeMenu.getByRole('menuitem', { name: 'Move episode up', exact: true })).toBeDisabled();
  await expect(episodeMenu.getByRole('menuitem', { name: 'Move episode down', exact: true })).toBeDisabled();
  const renameEpisode = episodeMenu.getByRole('menuitem', { name: 'Rename episode', exact: true });
  const deleteEpisode = episodeMenu.getByRole('menuitem', { name: 'Delete episode', exact: true });
  await expect(renameEpisode).toBeFocused();
  await page.keyboard.press('End');
  await expect(deleteEpisode).toBeFocused();
  await page.keyboard.press('Home');
  await expect(renameEpisode).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(episodeMenu).toHaveCount(0);
  await expect(episodeMenuTrigger).toBeFocused();
  await expect(episodeMenuTrigger).toHaveAttribute('aria-expanded', 'false');

  await page.setViewportSize({ width: 761, height: 844 });
  await expect(hierarchyDialog).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await openSelection.click();

  await episodeMenuTrigger.click();
  await page.getByRole('menuitem', { name: 'Rename episode', exact: true }).click();
  const episodeTitleInput = page.getByRole('textbox', { name: 'Episode title', exact: true });
  await expect(episodeTitleInput).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '1 Arrival', exact: true })).toBeVisible();

  const chapterMenuTrigger = page.getByRole('button', { name: 'Actions for chapter “First movement”', exact: true });
  await chapterMenuTrigger.click();
  await expect(page.getByRole('menuitem', { name: 'Rename chapter', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Add episode', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Move chapter up', exact: true })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: 'Move chapter down', exact: true })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: 'Delete chapter', exact: true })).toBeVisible();
  await hierarchyDialog.getByRole('button', { name: 'Close selection', exact: true }).click();
  await expect(hierarchyDialog).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Add episode', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('スマホWebで作品一覧と編集操作を作業導線に合わせて配置する', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockApi(route));

  await page.goto('/');

  const sidebar = page.locator('aside.sidebar');
  await expect(sidebar).toBeHidden();
  const openSelection = page.getByRole('button', { name: 'Select work, chapter and episode', exact: true });
  await openSelection.click();
  const hierarchyDialog = page.getByRole('dialog', { name: 'Select work, chapter and episode', exact: true });
  await expect(hierarchyDialog).toBeVisible();
  await hierarchyDialog.getByRole('button', { name: 'Close selection', exact: true }).click();
  await expect(hierarchyDialog).toHaveCount(0);

  const mobileNavigation = page.getByRole('navigation', { name: 'Mobile navigation' });
  await mobileNavigation.getByRole('button', { name: 'My Page', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible();
  await expect(page.getByText('fixture@example.test', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Credits', exact: true })).toBeVisible();
  await expect(page.getByText('Current plan', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Manage billing', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: '日本語', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'English', exact: true })).toBeVisible();
  await expect(page.getByText('Buy and manage credits', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Personal use', { exact: true })).toHaveCount(0);
  await expect(page.getByText('No renewal', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Character preview / import: 1 credit', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Workspace', exact: true })).toHaveCount(0);

  await mobileNavigation.getByRole('button', { name: 'Edit', exact: true }).click();
  await openMangaStep(page, '1. Story');
  const episodeSection = page
    .getByRole('heading', { name: 'Episode draft', exact: true })
    .locator('xpath=ancestor::section[1]');
  const mobileEpisodeSave = episodeSection.locator('.episode-save-mobile');
  await expect(page.getByRole('heading', { name: 'Story AI', exact: true })).toHaveCount(0);
  await expect(episodeSection.locator('.episode-save-desktop')).toBeHidden();
  await expect(mobileEpisodeSave).toBeVisible();

  await openMangaStep(page, '2. Characters');
  const characterList = page
    .getByRole('heading', { name: 'Character list', exact: true })
    .locator('xpath=ancestor::section[1]');
  const characterEditor = page
    .getByRole('heading', { name: 'Character editor', exact: true })
    .locator('xpath=ancestor::section[1]');
  await expect(characterList.locator('.desktop-character-list-new-action')).toBeHidden();
  await expect(characterEditor.locator('.mobile-character-editor-new-action').getByText('New character', { exact: true })).toBeVisible();
  await expect(characterEditor.getByRole('button', { name: 'Reset draft', exact: true })).toBeVisible();
  await expect(characterEditor.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(sidebar.locator('.sidebar-workspace-switcher')).toBeHidden();
  await expect(sidebar.locator('.mobile-works-toggle')).toBeHidden();
  await expect(characterList.locator('.desktop-character-list-new-action')).toBeVisible();
  await expect(characterEditor.locator('.mobile-character-editor-new-action')).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(mobileNavigation.getByRole('button', { name: 'Guide', exact: true })).toHaveCount(0);
});

test('stops a queued story apply job and removes it from local history', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await seedTrackedJobs(page, [cancellableStoryJobId]);
  await page.route('**/api/**', (route) => mockApi(route));

  await page.goto('/');

  const stopButton = page.getByRole('button', { name: 'Stop', exact: true });
  await expect(stopButton).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await stopButton.click();

  await expect(page.getByText('cancelled', { exact: true })).toBeVisible();
  const removeButton = page.getByRole('button', { name: 'Remove from job history' });
  await expect(removeButton).toBeVisible();
  await removeButton.click();
  await expect(page.getByText('No recent jobs.')).toBeVisible();
});

test('keeps stop available when a rolling API response omits cancellation fields', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await seedTrackedJobs(page, [cancellableStoryJobId], legacyTrackedJobsStorageKey);
  await page.route('**/api/**', (route) =>
    mockApi(route, { legacyJobCancellationFields: true }),
  );

  await page.goto('/');

  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled();
  await expect(page.getByText('Saving has started, so this job can no longer be stopped.')).toHaveCount(0);
});

test('keeps the console usable with a legacy billing response', async ({ page }) => {
  await seedEnglishUi(page);
  await seedAuthenticatedSession(page);
  await page.route('**/api/**', (route) => mockApi(route, { legacyBilling: true }));

  await page.goto('/');

  await expect(page.getByRole('button', { name: 'Moonlit Regiment', exact: true })).toBeVisible();
  await expect(mangaCreationSteps(page).getByRole('button', { name: '1. Story', exact: true })).toBeVisible();
});

for (const [caseName, session] of [
  ['user omitted', {}],
  ['user null', { ...currentSession, user: null }],
] as const) {
  test(`keeps editing available and Google linking hidden with ${caseName} in the session response`, async ({ page }) => {
    await seedEnglishUi(page);
    await seedAuthenticatedSession(page);
    await page.route('**/api/**', (route) => {
      if (new URL(route.request().url()).pathname === '/api/me') {
        return route.fulfill({ json: session });
      }
      return mockApi(route);
    });

    const sessionResponse = page.waitForResponse('**/api/me');
    await page.goto('/?account=google-link');
    await (await sessionResponse).finished();

    await expect(page.getByRole('button', { name: 'Moonlit Regiment', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Verify existing login and link Google' })).toHaveCount(0);
    await openMangaStep(page, '3. Pages');
    await expect(page.getByRole('textbox', { name: 'Situation' })).toHaveValue('Mizuki enters the fort.');
    await expect(page.getByRole('heading', { name: 'The screen could not be displayed' })).toHaveCount(0);
  });
}

for (const width of [1440, 390]) {
  test(`画面下部の生成が拒否された場合にエラー案内が見える (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await seedEnglishUi(page);
    await seedAuthenticatedSession(page);
    let generationRequests = 0;
    await page.route('**/api/**', async (route) => {
      if (new URL(route.request().url()).pathname === '/api/generation-quotes/generic-quote/accept') {
        expect((route.request().postDataJSON() as Record<string, unknown>).quote_token).toBe('generic-token');
        generationRequests += 1;
        await route.fulfill({ status: 429, contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded for generation. Retry after 30 seconds' } }) });
        return;
      }
      await mockApi(route);
    });
    await page.goto('/');
    await openMangaStep(page, '3. Pages');
    const generate = page.getByRole('button', { name: 'Generate this page only (recommended)', exact: true });
    await generate.scrollIntoViewIfNeeded();
    await generate.click();
    await page.getByRole('button', { name: 'Generate in color', exact: true }).click();
    const errorNotice = page.locator('.notice.error');
    await expect(errorNotice).toBeVisible();
    await expect.poll(() => errorNotice.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.y >= 0 && rect.y + rect.height <= window.innerHeight && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })).toBe(true);
    await expect(errorNotice).toHaveAttribute('role', 'alert');
    await expect(generate).toBeEnabled();
    expect(generationRequests).toBe(1);
  });
}

test('jaではページ骨格生成の待機中と処理中を自動入力と混同せず表示する', async ({ page }) => {
  await seedAuthenticatedSession(page);
  await seedTrackedJobs(page, [skeletonProgressJobId]);
  await page.route('**/api/**', (route) => mockApi(route, { skeletonJobStatus: 'queued' }));

  await page.goto('/');
  await page.getByRole('button', { name: '1 Arrival', exact: true }).click();
  await page.getByRole('navigation', { name: '漫画の制作工程' }).getByRole('button', { name: '3. ページ', exact: true }).click();

  await expect(page.getByText('ページ骨格生成', { exact: true })).toBeVisible();
  await expect(page.getByText('ページ骨格生成を待機しています。この処理は20分程度かかる場合があります。', { exact: true })).toBeVisible();
  await expect(page.getByText('ストーリーからページとコマの設定を自動入力しています。この処理は20分程度かかる場合があります。', { exact: true })).toHaveCount(0);
});

test('jaではページ骨格生成の処理中fallbackを表示する', async ({ page }) => {
  await seedAuthenticatedSession(page);
  await seedTrackedJobs(page, [skeletonProgressJobId]);
  await page.route('**/api/**', (route) => mockApi(route, { skeletonJobStatus: 'processing' }));

  await page.goto('/');
  await page.getByRole('button', { name: '1 Arrival', exact: true }).click();
  await page.getByRole('navigation', { name: '漫画の制作工程' }).getByRole('button', { name: '3. ページ', exact: true }).click();

  await expect(page.getByText('ページ骨格を生成しています。この処理は20分程度かかる場合があります。', { exact: true })).toBeVisible();
  await expect(page.getByText('ストーリーからページとコマの設定を自動入力しています。この処理は20分程度かかる場合があります。', { exact: true })).toHaveCount(0);
});


// Automatic list changes must not discard a local draft or treat it as a new record.
test('外部更新で選択中キャラが消えた場合に未保存入力を保持し新規作成へ変えない', async ({ page }) => {
  let removed = false;
  await seedEnglishUi(page); await seedAuthenticatedSession(page);
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/works/' + work.id + '/entities' && route.request().method() === 'GET') {
      await route.fulfill({ json: { entities: removed ? [secondEntity] : [entity, secondEntity] } }); return;
    }
    await mockEntityDirtyApi(route);
  });
  await page.goto('/'); await openMangaStep(page, '2. Characters');
  const draft=page.getByRole('textbox', { name: 'Free description', exact: true });
  await expect(draft).toHaveValue(entity.free_description); await draft.fill('Keep externally removed character draft');
  removed=true; await page.waitForTimeout(5100);
  const fetched=page.waitForResponse(r=>r.request().method()==='GET' && new URL(r.url()).pathname==='/api/works/'+work.id+'/entities');
  await page.context().setOffline(true); await page.context().setOffline(false); await (await fetched).finished();
  await expect(draft).toHaveValue('Keep externally removed character draft');
  await expect(page.getByRole('button',{name:'Create character',exact:true})).toHaveCount(0);
  page.once('dialog',d=>d.dismiss()); await page.getByRole('button',{name:'Rin Character',exact:true}).click();
  await expect(draft).toHaveValue('Keep externally removed character draft');
});

test('外部更新で選択中作品が消えた場合に未保存キャラを別作品へ移さない', async ({ page }) => {
  const fixtures=storyNavigationFixtures(); let removed=false;
  await seedEnglishUi(page); await seedAuthenticatedSession(page);
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/works' && route.request().method()==='GET') {await route.fulfill({json:{works:removed?fixtures.works.slice(1):fixtures.works}});return;}
    if(path==='/api/works/'+work.id+'/entities') {await mockEntityDirtyApi(route);return;}
    await mockStoryNavigationApi(route,fixtures);
  });
  await page.goto('/'); await openMangaStep(page, '2. Characters');
  const draft=page.getByRole('textbox',{name:'Free description',exact:true});
  await expect(draft).toHaveValue(entity.free_description);await draft.fill('Keep missing work local draft');
  removed=true;await page.waitForTimeout(5100);
  const fetched=page.waitForResponse(r=>r.request().method()==='GET' && new URL(r.url()).pathname==='/api/works');
  await page.context().setOffline(true);await page.context().setOffline(false);await(await fetched).finished();
  await expect(draft).toHaveValue('Keep missing work local draft');
  page.once('dialog',d=>d.dismiss());await page.getByRole('button',{name:'Sunward Company',exact:true}).click();
  await expect(draft).toHaveValue('Keep missing work local draft');
});

test('外部更新で法人参加権限が消えた場合に未保存キャラをpersonalへ移さない',async({page})=>{
  let removed=false;const fixtures=storyNavigationFixtures();
  await page.setViewportSize({width:1440,height:900});
  await seedEnglishUi(page);await seedAuthenticatedSession(page);
  await page.addInitScript((organizationId) => {
    window.localStorage.setItem('lyra:web:selected-organization:email:session', organizationId);
  }, organizationWorkspace.organization.id);
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/organizations') {await route.fulfill({json:{organizations:removed?[]:[organizationWorkspace]}});return;}
    if(path==='/api/works/'+work.id+'/entities') {await mockEntityDirtyApi(route);return;}
    await mockStoryNavigationApi(route,fixtures);
  });
  await page.goto('/');
  await openMangaStep(page, '2. Characters');
  const draft=page.getByRole('textbox',{name:'Free description',exact:true});
  await expect(draft).toHaveValue(entity.free_description);await draft.fill('Keep revoked workspace local draft');
  removed=true;await page.waitForTimeout(5100);
  const fetched=page.waitForResponse(r=>r.request().method()==='GET' && new URL(r.url()).pathname==='/api/organizations');
  await page.context().setOffline(true);await page.context().setOffline(false);await(await fetched).finished();
  await expect(draft).toHaveValue('Keep revoked workspace local draft');
});

test('外部更新より古いキャラ保存応答はbaselineとquery cacheを巻き戻さない',async({page})=>{
  let remote=entity;let release:()=>void=()=>{throw new Error('save not pending');};
  const pending=new Promise<void>(resolve=>{release=resolve;});
  await seedEnglishUi(page);await seedAuthenticatedSession(page);
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();
    if(path==='/api/works/'+work.id+'/entities' && method==='GET'){await route.fulfill({json:{entities:[remote,secondEntity]}});return;}
    if(path==='/api/entities/'+entity.id && method==='PUT'){await pending;await route.fulfill({json:{...entity,free_description:'Submitted stale save',updated_at:'2026-04-26T00:00:02.000Z'}});return;}
    await mockEntityDirtyApi(route);
  });
  await page.goto('/');await openMangaStep(page, '2. Characters');
  const draft=page.getByRole('textbox',{name:'Free description',exact:true});
  await expect(draft).toHaveValue(entity.free_description);await draft.fill('Submitted stale save');
  const put=page.waitForRequest(r=>r.method()==='PUT'&&new URL(r.url()).pathname==='/api/entities/'+entity.id);
  await page.getByRole('button',{name:'Save character',exact:true}).click();await put;
  remote={...entity,free_description:'Newer server revision',updated_at:'2026-04-26T00:00:03.000Z'};
  await page.waitForTimeout(5100);
  const fetched=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/works/'+work.id+'/entities');
  await page.context().setOffline(true);await page.context().setOffline(false);await(await fetched).finished();
  await expect(draft).toHaveValue('Submitted stale save');
  const finished=page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/entities/'+entity.id);
  release();await(await finished).finished();await expect(page.getByRole('button',{name:'Save character',exact:true})).toBeEnabled();
  await expect(draft).toHaveValue('Submitted stale save');
  page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Reset draft',exact:true}).click();
  await expect(draft).toHaveValue('Newer server revision');
});
