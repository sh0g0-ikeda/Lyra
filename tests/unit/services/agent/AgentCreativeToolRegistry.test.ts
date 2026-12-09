import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentCommandApproval } from '../../../../src/services/agent/AgentCreativeToolRegistry.js';

describe('agentCommandApproval', () => {
  it('通常編集は自動、破壊・重要・有料操作は個別確認に分類する', () => {
    expect(agentCommandApproval({ operation: 'update_entity', target_id: randomUUID(), payload: { name: '新名' } })).toBe('automatic');
    expect(agentCommandApproval({ operation: 'execute_work_action', target_id: randomUUID(), payload: { action: 'delete_episode' } })).toBe('destructive');
    expect(agentCommandApproval({ operation: 'execute_work_action', target_id: randomUUID(), payload: { action: 'create_episode',
      input: { order: 1, estimated_pages: 16, story_input_mode: 'structured' } } })).toBe('important');
    expect(agentCommandApproval({ operation: 'generate_page', target_id: randomUUID(),
      payload: { instructions: '', source_artifact_ids: [], render_style: 'color', source_candidate_items: [] } })).toBe('paid');
    expect(agentCommandApproval({ operation: 'execute_work_action', target_id: randomUUID(),
      payload: { action: 'analyze_reference_attachment', artifact_id: randomUUID() } })).toBe('paid');
    expect(agentCommandApproval({ operation: 'execute_work_action', target_id: randomUUID(),
      payload: { action: 'confirm_reference_attachment', artifact_id: randomUUID(), artifact_revision: 1,
        keep_ref_ids: [], primary: { source: 'attachment' } } })).toBe('important');
  });
});
