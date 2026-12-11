import { describe, expect, it } from 'vitest';

import { restorePrependOffset } from '@/components/agent/chatScrollAnchor';

describe('restorePrependOffset', () => {
  it('履歴prependで増えた高さだけ現在の閲覧位置を戻す', () => {
    expect(restorePrependOffset(240, 1000, 1360)).toBe(600);
  });

  it('画像などの非同期縮小で閲覧位置を上へ戻さない', () => {
    expect(restorePrependOffset(240, 1000, 900)).toBe(240);
  });
});
