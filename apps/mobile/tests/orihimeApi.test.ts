import { describe, expect, it, vi } from 'vitest';

import { OrihimeApi } from '@/lib/orihimeApi';

const id = '11111111-1111-4111-8111-111111111111';
const balance = { balance_percent: 50, carry_percent: 0, auto_charge_enabled: true, available_lyra_credits: 12, credits_per_full_charge: 10, percent_per_credit: 10, can_manage_settings: true, can_charge: true };

describe('OrihimeApi', () => {
  it('未導入の残高APIはnullとして扱い、仮の残高を作らない', async () => {
    const request = vi.fn().mockRejectedValue({ status: 404 });
    await expect(new OrihimeApi(request, null).getBalance()).resolves.toBeNull();
  });

  it('組織スコープで設定と充電を厳格な入力として送る', async () => {
    const request = vi.fn().mockResolvedValue({ balance });
    const api = new OrihimeApi(request, 'org id');
    await api.updateSettings({ auto_charge_enabled: false, idempotency_key: id });
    await api.charge({ credits: 1, idempotency_key: id });
    expect(request.mock.calls[0]).toMatchObject({ 0: '/api/agent/orihime/settings?budget_policy=2&organization_id=org+id', 2: { method: 'PUT', body: { auto_charge_enabled: false, idempotency_key: id } } });
    expect(request.mock.calls[1]).toMatchObject({ 0: '/api/agent/orihime/charge?budget_policy=2&organization_id=org+id', 2: { method: 'POST', body: { credits: 1, idempotency_key: id } } });
  });
});
