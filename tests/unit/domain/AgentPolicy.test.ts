import { describe, expect, it } from 'vitest';
import { canonicalHash, requireRegenerationApproval, validateCommandDependencies } from '../../../src/domain/agent/AgentPolicy.js';
describe('エージェント実行ポリシー', () => {
  it('オブジェクトのキー順が異なる場合に同一の承認digestになる', () => {
    expect(canonicalHash({ b: [1, 2], a: '赤' })).toBe(canonicalHash({ a: '赤', b: [1, 2] }));
    expect(canonicalHash({ a: [1, 2] })).not.toBe(canonicalHash({ a: [2, 1] }));
  });
  it('未定義値や過大なJSONを承認対象に含む場合に拒否する', () => {
    expect(() => canonicalHash({ unsafe: undefined })).toThrow();
    expect(() => canonicalHash({ text: 'a'.repeat(2_000_001) })).toThrow();
  });
  it('再生成回数が残っていても追加費用が未承認の場合に実行しない', () => {
    expect(requireRegenerationApproval({ completedRegenerations: 0, maxRegenerations: 2, approved: false })).toBe('approval_required');
    expect(requireRegenerationApproval({ completedRegenerations: 1, maxRegenerations: 2, approved: true })).toBe('allowed');
    expect(requireRegenerationApproval({ completedRegenerations: 2, maxRegenerations: 2, approved: true })).toBe('limit_reached');
  });
  it('依存先が未来や未知または循環の場合に提案を拒否する', () => {
    expect(() => validateCommandDependencies([{ id: 'one', dependsOn: [] }, { id: 'two', dependsOn: ['one'] }])).not.toThrow();
    expect(() => validateCommandDependencies([{ id: 'one', dependsOn: ['two'] }, { id: 'two', dependsOn: ['one'] }])).toThrow();
    expect(() => validateCommandDependencies([{ id: 'one', dependsOn: ['unknown'] }])).toThrow();
  });
});
