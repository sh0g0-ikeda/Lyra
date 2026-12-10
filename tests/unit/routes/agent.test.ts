import { describe, expect, it, vi } from 'vitest';
import { Hono, type MiddlewareHandler } from 'hono';
import { errorHandler } from '../../../src/middleware/errorHandler.js';
import { UnauthorizedError } from '../../../src/domain/errors/index.js';
import { createAgentRoutes } from '../../../src/routes/agent.js';
import type { AppEnv } from '../../../src/types/app.js';

const id = '11111111-1111-4111-8111-111111111111';
const auth: MiddlewareHandler<AppEnv> = async (c, next) => { c.set('user', { id, supabaseId: id, email: 'agent@example.test', displayName: null, planCode: 'free' }); await next(); };
const noOp: MiddlewareHandler<AppEnv> = async (_c, next) => next();
function app(options: { service?: unknown; organizationService?: unknown } = {}): Hono<AppEnv> { const result = new Hono<AppEnv>(); result.onError(errorHandler); result.route('/api/agent', createAgentRoutes({ authMiddleware: auth, rateLimitMiddleware: noOp, ...(options.service === undefined ? {} : { service: options.service as never }), ...(options.organizationService === undefined ? {} : { organizationService: options.organizationService as never }) })); return result; }

describe('createAgentRoutes', () => {
  it('service未設定時も認証済みcapabilitiesだけは既定OFFを返し、他endpointは404にする', async () => {
    const routes = app();
    await expect((await routes.request('/api/agent/capabilities')).json()).resolves.toMatchObject({ enabled: false, contract_version: 1 });
    expect((await routes.request(`/api/agent/runs/${id}`)).status).toBe(404);
  });

  it('service未設定はorganization照会より先に404となり、未認証は常に拒否する', async () => {
    const requireMembership = vi.fn();
    const routes = app({ organizationService: { requireMembership } });
    expect((await routes.request(`/api/agent/runs/${id}?organization_id=${id}`)).status).toBe(404);
    expect(requireMembership).not.toHaveBeenCalled();
    const unauthenticated = new Hono<AppEnv>();
    unauthenticated.onError(errorHandler);
    unauthenticated.route('/api/agent', createAgentRoutes({ authMiddleware: async () => { throw new UnauthorizedError(); }, rateLimitMiddleware: noOp }));
    expect((await unauthenticated.request('/api/agent/capabilities')).status).toBe(401);
  });

  it('UUID・cursor・厳格bodyをservice呼出前に検証する', async () => {
    const getRun = vi.fn();
    const routes = app({ service: { capabilities: () => ({ enabled: true, contract_version: 1, max_self_regenerations: 5, max_upload_bytes: 5 * 1024 * 1024 }), getRun } });
    expect((await routes.request('/api/agent/runs/not-a-uuid')).status).toBe(422);
    expect((await routes.request(`/api/agent/chats/${id}/messages?limit=101`)).status).toBe(422);
    expect((await routes.request(`/api/agent/chats/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_request_id: id, text: '', attachment_ids: [], unexpected: true }) })).status).toBe(422);
    expect(getRun).not.toHaveBeenCalled();
  });

  it('organization queryではedit_workを確認してactor scopeへ渡す', async () => {
    const requireMembership = vi.fn();
    const getRun = vi.fn().mockResolvedValue({});
    const routes = app({ organizationService: { requireMembership }, service: { getRun, capabilities: () => ({ enabled: true, contract_version: 1, max_self_regenerations: 5, max_upload_bytes: 5 * 1024 * 1024 }) } });
    await routes.request(`/api/agent/runs/${id}?organization_id=${id}`);
    expect(requireMembership).toHaveBeenCalledWith(id, id, 'edit_work');
    expect(getRun).toHaveBeenCalledWith({ actorUserId: id, organizationId: id }, id);
  });

  it('5MiB以下の画像data URLはserviceへ渡し、8MiB超はservice前に拒否する', async () => {
    const upload = vi.fn().mockResolvedValue({ id, chat_id: id, run_id: null, kind: 'reference', status: 'available', purpose: 'style', mime_type: 'image/png', size_bytes: 1, image_url: null, thumbnail_url: null, revision: 1, target_type: null, target_id: null, target_revision: null, source_artifact_ids: [], regeneration_count: 0, review: null, created_at: '2026-12-09T00:00:00.000Z', retained_until: null });
    const routes = app({ service: { upload, capabilities: () => ({ enabled: true, contract_version: 1, max_self_regenerations: 5, max_upload_bytes: 5 * 1024 * 1024 }) } });
    const accepted = await routes.request(`/api/agent/chats/${id}/attachments`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_request_id: id, data_url: `data:image/png;base64,${'A'.repeat(400_000)}`, purpose: 'style' }) });
    expect(accepted.status).toBe(200); expect(upload).toHaveBeenCalledOnce();
    const rejected = await routes.request(`/api/agent/chats/${id}/attachments`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_request_id: id, data_url: `data:image/png;base64,${'A'.repeat(8 * 1024 * 1024)}`, purpose: 'style' }) });
    expect(rejected.status).toBe(413); expect(upload).toHaveBeenCalledOnce();
  });
});
