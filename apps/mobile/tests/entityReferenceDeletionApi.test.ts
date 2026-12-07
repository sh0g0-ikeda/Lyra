import { afterEach, describe, expect, it, vi } from 'vitest';

import { LyraMobileApiClient } from '@/lib/api';
import { entityReferenceSetSchema as releasedReferenceSetSchema } from '@/domain/mobileCompatibilitySchemas';

const entityId = '11111111-1111-4111-8111-111111111111';
const referenceSet = {
  entity_id: entityId,
  primary_ref_id: null,
  status: 'empty',
  updated_at: '2026-12-07T00:00:00.000Z',
  reference_images: [],
};

describe('entity reference deletion API', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('個人キャラの削除は最新確定参照だけを対象にするstrict queryを送る', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(referenceSet), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(new LyraMobileApiClient(() => 'token').deleteEntityReference(entityId, 'latest/ref')).resolves.toEqual(referenceSet);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = new URL(String(fetchMock.mock.calls[0]?.[0]), 'https://mobile.lyra.test');
    expect(request.pathname).toBe(`/api/entities/${entityId}/reference/latest%2Fref`);
    expect(request.searchParams.get('latest_confirmed_only')).toBe('true');
    expect(request.searchParams.has('organization_id')).toBe(false);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'DELETE' });
  });

  it('組織キャラの削除はorganization_idとエンコード済みrefIdをstrict queryと共に送る', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(referenceSet), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await new LyraMobileApiClient(() => 'token').deleteEntityReference(entityId, 'latest ref/日本?&', 'org a/b');

    const request = new URL(String(fetchMock.mock.calls[0]?.[0]), 'https://mobile.lyra.test');
    expect(request.pathname).toBe(`/api/entities/${entityId}/reference/${encodeURIComponent('latest ref/日本?&')}`);
    expect(request.searchParams.get('latest_confirmed_only')).toBe('true');
    expect(request.searchParams.get('organization_id')).toBe('org a/b');
  });

  it('削除の通信失敗は自動再試行しない', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('network down'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(new LyraMobileApiClient(() => 'token').deleteEntityReference(entityId, 'latest-ref')).rejects.toThrow('network down');

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  for (const organizationId of [null, '22222222-2222-4222-8222-222222222222']) {
    it(`${organizationId === null ? '個人' : '法人'}の参照取得で最新確定ルールを明示して既存応答を読む`, async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(referenceSet), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      await expect(new LyraMobileApiClient(() => 'token').getEntityReferenceSet(entityId, organizationId)).resolves.toEqual(referenceSet);
      const url = new URL(String(fetchMock.mock.calls[0][0]), 'https://mobile.lyra.test');
      expect(url.pathname).toBe(`/api/entities/${entityId}/reference-set`);
      expect(url.searchParams.getAll('latest_confirmed_only')).toEqual(['true']);
      expect(url.searchParams.get('organization_id')).toBe(organizationId);
      expect(fetchMock.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET');
    });
  }
  it('旧版互換schemaは参照未設定表示と履歴保持の両方を受理する', () => {
    expect(releasedReferenceSetSchema.safeParse(referenceSet).success).toBe(true);
    expect(releasedReferenceSetSchema.safeParse({
      ...referenceSet,
      status: 'partial',
      reference_images: [{
        ref_id: 'historical-ref',
        source: 'generated',
        created_at: '2026-07-30T00:00:00.000Z',
      }],
    }).success).toBe(true);
  });
});
