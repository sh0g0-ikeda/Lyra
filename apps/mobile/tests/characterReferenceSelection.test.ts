import { describe, expect, it } from 'vitest';

import { selectConfirmedPrimaryReference } from '@/domain/entityReferencePolicy';

describe('character reference selection', () => {
  it('primaryが削除済みの場合は古い画像へ戻らず画像を選ばない', () => {
    expect(selectConfirmedPrimaryReference({
      primaryRefId: 'deleted-primary',
      references: [
        { ref_id: 'old', created_at: '2026-12-01T00:00:00.000Z' },
        { ref_id: 'latest', created_at: '2026-12-02T00:00:00.000Z' }
      ]
    })).toBeNull();
  });

  it('現在のprimaryが確認済み集合にある場合はそれを優先する', () => {
    expect(selectConfirmedPrimaryReference({
      primaryRefId: 'current',
      references: [
        { ref_id: 'old', created_at: '2026-12-01T00:00:00.000Z' },
        { ref_id: 'current', created_at: '2026-12-02T00:00:00.000Z' }
      ]
    })).toMatchObject({ ref_id: 'current' });
  });
});
