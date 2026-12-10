import { describe, expect, it, vi } from 'vitest';
import { AgentProposalContextRepository } from '../../../../src/repositories/AgentProposalContextRepository.js';
import type { DatabaseClient, TransactionRunner } from '../../../../src/lib/db.js';
import type { AgentChatRecord } from '../../../../src/services/agent/AgentRepository.js';
import type { AgentCommand } from '../../../../src/domain/agent/AgentCommand.js';
import { snapshotKindForWorkAction } from '../../../../src/services/agent/AgentProposalService.js';

describe('Orihime制作操作の編集範囲', () => {
  it('参考画像操作のsnapshotをentity、ジョブ管理をworkとして解決する', () => {
    for (const action of ['analyze_reference_attachment', 'confirm_reference_attachment',
      'select_primary_entity_reference', 'apply_entity_appearance_review'] as const) {
      expect(snapshotKindForWorkAction(action)).toBe('entity');
    }
    for (const action of ['cancel_job', 'retry_job', 'hide_job'] as const) {
      expect(snapshotKindForWorkAction(action)).toBe('work');
    }
  });
  const workId = '11111111-1111-4111-8111-111111111111', episodeId = '22222222-2222-4222-8222-222222222222';
  const scope = { workId, actorUserId: '33333333-3333-4333-8333-333333333333', organizationId: null };
  const chat = { id: '44444444-4444-4444-8444-444444444444', scope: { type: 'episode', id: episodeId } } as AgentChatRecord;
  function repository(): AgentProposalContextRepository {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('SELECT to_jsonb(w)')) return { rows: [{ data: { id: workId } }], rowCount: 1 };
      if (sql.includes('SELECT e.chapter_id')) return { rows: [{ chapter_id: 'chapter' }], rowCount: 1 };
      throw new Error('Episode/work action must not look up a page');
    });
    return new AgentProposalContextRepository({ query, transaction: vi.fn() } as unknown as DatabaseClient & TransactionRunner);
  }
  it.each<AgentCommand>([
    { operation: 'generate_episode_page_skeleton', target_id: episodeId, payload: { language: 'ja', overwrite_existing: false, preserve_generated_images: true, apply_production_notes: true } },
    { operation: 'autofill_episode_pages_from_story', target_id: episodeId, payload: { language: 'ja' } },
    { operation: 'execute_work_action', target_id: episodeId, payload: { action: 'export_episode', input: { format: 'pdf', page_ids: [workId] } } },
  ])('話を対象とする操作をpage IDと誤認せず現在の話の範囲と判定する', async (command) => {
    await expect(repository().isOutsideScope({ scope, chat, command })).resolves.toBe(false);
  });
  it('作品削除・一括生成は話から作品へ範囲が広がると判定する', async () => {
    await expect(repository().isOutsideScope({ scope, chat, command: { operation: 'execute_work_action', target_id: workId, payload: { action: 'delete_work' } } })).resolves.toBe(true);
  });
});
