import { afterEach, describe, expect, it, vi } from 'vitest';

interface ReferenceDeletionClient {
  getEntityReferenceSet(entityId: string, organizationId?: string | null): Promise<unknown>;
  deleteEntityReference(entityId: string, refId: string, organizationId?: string | null): Promise<unknown>;
}

async function makeClient(): Promise<ReferenceDeletionClient> {
  // Runtime import follows the existing Web API tests without compiling browser import.meta.env in NodeNext.
  const modulePath = '../../../apps/web/src/lib/api.js';
  const { LyraApiClient } = await import(modulePath) as {
    LyraApiClient: new (tokenProvider: () => string) => ReferenceDeletionClient;
  };
  return new LyraApiClient(() => 'token');
}

const referenceSet = {
  entity_id: '11111111-1111-4111-8111-111111111111',
  primary_ref_id: null, status: 'partial', prompt_supplement: null,
  reference_images: [], updated_at: '2026-12-07T00:00:00.000Z',
};

describe('Web参照画像削除の後方互換契約', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  // Spec §6: legacy callers keep their original behavior; this client explicitly opts into latest-only deletion.
  for (const organizationId of [null, '22222222-2222-4222-8222-222222222222']) {
    it(`${organizationId === null ? '個人' : '法人'}で削除する場合に最新確定ルールを明示してscopeを保持する`, async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(referenceSet), { status: 200 }));
      globalThis.fetch = fetchMock as typeof fetch;
      const client = await makeClient();
      await expect(client.deleteEntityReference(referenceSet.entity_id, 'reference-1', organizationId)).resolves.toEqual(referenceSet);
      const [requestUrl, init] = fetchMock.mock.calls[0];
      const url = new URL(String(requestUrl), 'https://example.test');
      expect(url.pathname).toBe(`/api/entities/${referenceSet.entity_id}/reference/reference-1`);
      expect(url.searchParams.getAll('latest_confirmed_only')).toEqual(['true']);
      expect(url.searchParams.get('organization_id')).toBe(organizationId);
      expect(init).toMatchObject({ method: 'DELETE' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  }

  it('参照IDにURL区切りがある場合に削除対象とqueryを混同しない', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(referenceSet), { status: 200 }));
    globalThis.fetch = fetchMock as typeof fetch;
    const client = await makeClient();
    await client.deleteEntityReference(referenceSet.entity_id, 'reference /?latest_confirmed_only=false');
    const url = new URL(String(fetchMock.mock.calls[0][0]), 'https://example.test');
    expect(decodeURIComponent(url.pathname.split('/reference/')[1])).toBe('reference /?latest_confirmed_only=false');
    expect(url.searchParams.getAll('latest_confirmed_only')).toEqual(['true']);
  });

  it('通信結果が不明な場合に削除を自動再試行しない', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('network'));
    globalThis.fetch = fetchMock as typeof fetch;
    const client = await makeClient();
    await expect(client.deleteEntityReference(referenceSet.entity_id, 'reference-1')).rejects.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  for (const organizationId of [null, '22222222-2222-4222-8222-222222222222']) {
    it(`${organizationId === null ? '個人' : '法人'}の参照取得で新しい履歴表示を明示しscopeを保持する`, async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(referenceSet), { status: 200 }));
      globalThis.fetch = fetchMock as typeof fetch;
      const client = await makeClient();
      await expect(client.getEntityReferenceSet(referenceSet.entity_id, organizationId)).resolves.toEqual(referenceSet);
      const url = new URL(String(fetchMock.mock.calls[0][0]), 'https://example.test');
      expect(url.pathname).toBe(`/api/entities/${referenceSet.entity_id}/reference-set`);
      expect(url.searchParams.getAll('latest_confirmed_only')).toEqual(['true']);
      expect(url.searchParams.get('organization_id')).toBe(organizationId);
      expect(fetchMock.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET');
    });
  }
});