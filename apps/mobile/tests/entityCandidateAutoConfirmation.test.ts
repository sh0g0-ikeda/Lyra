import { describe, expect, it } from 'vitest';
import { mayAutoConfirmEntityCandidate } from '@/domain/entityReferencePolicy';

describe('キャラ画像の自動確定対象', () => {
  const input = { localJob: { id: 'new-job', resourceId: 'entity', scopeKey: 'scope', revision: 'draft' }, job: { id: 'new-job', status: 'completed' }, entityId: 'entity', scopeKey: 'scope', revision: 'draft' };
  it('今の画面で受け付けた生成の完了だけを確定する', () => {
    expect(mayAutoConfirmEntityCandidate(input)).toBe(true);
  });
  it('以前の完了履歴を表示した場合に再確定しない', () => {
    expect(mayAutoConfirmEntityCandidate({ ...input, localJob: null })).toBe(false);
    expect(mayAutoConfirmEntityCandidate({ ...input, job: { id: 'old-job', status: 'completed' } })).toBe(false);
  });
  it('画面かキャラが変わった場合に前の候補を確定しない', () => {
    expect(mayAutoConfirmEntityCandidate({ ...input, scopeKey: 'other-scope' })).toBe(false);
    expect(mayAutoConfirmEntityCandidate({ ...input, entityId: 'other-entity' })).toBe(false);
    expect(mayAutoConfirmEntityCandidate({ ...input, revision: 'edited-draft' })).toBe(false);
  });
});
