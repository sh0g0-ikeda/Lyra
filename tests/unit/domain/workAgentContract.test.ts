import { describe, expect, it } from 'vitest';
import {
  agentCapabilitiesSchema,
  agentResolveChatSchema,
  agentSendMessageSchema,
  agentProposalDecisionSchema,
  agentSettingsRequestSchema,
} from '../../../packages/api-contract/src/workAgent.js';

const id = '11111111-1111-4111-8111-111111111111';

describe('作品チャットの追加契約', () => {
  it('作品・章・話のいずれかを選択した場合に対象を解決できる', () => {
    for (const type of ['work', 'chapter', 'episode']) {
      expect(agentResolveChatSchema.parse({ scope: { type, id } })).toEqual({ scope: { type, id } });
    }
    expect(agentResolveChatSchema.safeParse({ scope: { type: 'page', id } }).success).toBe(false);
  });
  it('送信の再送識別子または本文と画像がない場合に拒否する', () => {
    expect(agentSendMessageSchema.safeParse({ text: '相談' }).success).toBe(false);
    expect(agentSendMessageSchema.safeParse({ client_request_id: id, text: '', attachment_ids: [] }).success).toBe(false);
    expect(agentSendMessageSchema.parse({ client_request_id: id, text: '', attachment_ids: [id] }).attachment_ids).toEqual([id]);
    expect(agentSendMessageSchema.safeParse({ client_request_id: id, text: 'a'.repeat(8001), attachment_ids: [] }).success).toBe(false);
  });
  it('承認に提案の版とdigestがない場合に実行を許可しない', () => {
    const valid = { decision: 'approve', expected_version: 1, proposal_digest: 'a'.repeat(64), idempotency_key: id };
    expect(agentProposalDecisionSchema.safeParse(valid).success).toBe(true);
    expect(agentProposalDecisionSchema.safeParse({ ...valid, proposal_digest: '' }).success).toBe(false);
    expect(agentProposalDecisionSchema.safeParse({ ...valid, expected_version: 0 }).success).toBe(false);
    expect(agentProposalDecisionSchema.safeParse({ ...valid, actor_id: id }).success).toBe(false);
  });
  it('再生成設定がサーバー上限を超える場合に拒否する', () => {
    expect(agentSettingsRequestSchema.safeParse({ max_self_regenerations: 2, client_request_id: id }).success).toBe(true);
    expect(agentSettingsRequestSchema.safeParse({ max_self_regenerations: 6, client_request_id: id }).success).toBe(false);
  });
  it('未対応機能の場合に既存モバイル契約と独立したcapabilityを返せる', () => {
    expect(agentCapabilitiesSchema.parse({ enabled: false, contract_version: 1, max_self_regenerations: 5, max_upload_bytes: 5242880 })).toMatchObject({ enabled: false });
  });
});
