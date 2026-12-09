import { describe, expect, it, vi } from 'vitest';
import { Hono, type MiddlewareHandler } from 'hono';
import { createAgentRoutes } from '../../../src/routes/agent.js';
import { errorHandler } from '../../../src/middleware/errorHandler.js';
import { ForbiddenError, UnauthorizedError } from '../../../src/domain/errors/index.js';
import type { AppEnv } from '../../../src/types/app.js';

const id = '11111111-1111-4111-8111-111111111111';
const balance = { balance_percent: 50, carry_percent: 0, auto_charge_enabled: true,
  available_lyra_credits: 30, credits_per_full_charge: 10, percent_per_credit: 10,
  can_manage_settings: true, can_charge: true };
const auth: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set('user', { id, supabaseId: id, email: 'test@example.test', displayName: null, planCode: 'free' });
  await next();
};
function app(options: { orihime?: unknown; organizationService?: unknown; authenticated?: boolean } = {}): Hono<AppEnv> {
  const routes = new Hono<AppEnv>(); routes.onError(errorHandler);
  routes.route('/api/agent', createAgentRoutes({ authMiddleware: options.authenticated === false ? async () => { throw new UnauthorizedError(); } : auth,
    rateLimitMiddleware: async (_c, next) => next(),
    ...(options.orihime === undefined ? {} : { orihime: options.orihime as never }),
    ...(options.organizationService === undefined ? {} : { organizationService: options.organizationService as never }),
  }));
  return routes;
}
function post(body: unknown): RequestInit { return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }; }

describe('Orihime追加ルート', () => {
  it('新機能が無効の場合に旧capabilitiesの形を維持しv2だけ無効を返す', async () => {
    const routes = app();
    const old = await (await routes.request('/api/agent/capabilities')).json();
    expect(old).toEqual({ enabled: false, contract_version: 1, max_self_regenerations: 2, max_upload_bytes: 5242880 });
    const next = await (await routes.request('/api/agent/v2/capabilities')).json();
    expect(next).toEqual({ enabled: false, contract_version: 2, max_self_regenerations: 2, max_upload_bytes: 5242880 });
    expect((await routes.request('/api/agent/orihime/balance')).status).toBe(404);
  });

  it('未認証の場合に残量と設定とチャージへのアクセスを拒否する', async () => {
    const readBalance = vi.fn();
    const routes = app({ authenticated: false, orihime: { readBalance } });
    expect((await routes.request('/api/agent/orihime/balance')).status).toBe(401);
    expect((await routes.request('/api/agent/orihime/charge', post({ credits: 1, idempotency_key: id }))).status).toBe(401);
    expect(readBalance).not.toHaveBeenCalled();
  });

  it('残量取得の場合にactorと組織のscopeをサービスへ渡す', async () => {
    const readBalance = vi.fn().mockResolvedValue(balance); const requireMembership = vi.fn();
    const routes = app({ orihime: { readBalance }, organizationService: { requireMembership } });
    const result = await routes.request(`/api/agent/orihime/balance?organization_id=${id}`);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ balance });
    expect(readBalance).toHaveBeenCalledWith({ actorUserId: id, organizationId: id });
    expect(requireMembership).toHaveBeenCalledWith(id, id, 'edit_work');
  });

  it('チャージ時に金額と冪等キーを検証しgenerate権限を確認する', async () => {
    const charge = vi.fn().mockResolvedValue(balance); const requireMembership = vi.fn();
    const routes = app({ orihime: { charge }, organizationService: { requireMembership } });
    expect((await routes.request(`/api/agent/orihime/charge?organization_id=${id}`, post({ credits: 1, idempotency_key: id }))).status).toBe(200);
    expect(requireMembership).toHaveBeenCalledWith(id, id, 'generate');
    expect(charge).toHaveBeenCalledWith({ actorUserId: id, organizationId: id }, { credits: 1, idempotency_key: id });
    for (const credits of [0, 11, 0.5]) expect((await routes.request('/api/agent/orihime/charge', post({ credits, idempotency_key: id }))).status).toBe(422);
    expect((await routes.request('/api/agent/orihime/charge', post({ credits: 1, idempotency_key: id, actorUserId: id }))).status).toBe(422);
    expect(charge).toHaveBeenCalledTimes(1);
  });

  it('組織設定変更の場合に編集権限だけで自動チャージ設定を変えられない', async () => {
    const updateSettings = vi.fn(); const requireMembership = vi.fn().mockRejectedValue(new ForbiddenError());
    const routes = app({ orihime: { updateSettings }, organizationService: { requireMembership } });
    const result = await routes.request(`/api/agent/orihime/settings?organization_id=${id}`, { ...post({ auto_charge_enabled: false, idempotency_key: id }), method: 'PUT' });
    expect(result.status).toBe(403);
    expect(requireMembership).toHaveBeenCalledWith(id, id, 'manage_billing');
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('v2チャット解決の場合に作品や章のチャット作成を受け付けない', async () => {
    const resolve = vi.fn(); const routes = app({ orihime: { resolve } });
    for (const type of ['work', 'chapter']) {
      expect((await routes.request('/api/agent/v2/chats/resolve', { ...post({ scope: { type, id } }), method: 'PUT' })).status).toBe(422);
    }
    expect(resolve).not.toHaveBeenCalled();
  });
});
