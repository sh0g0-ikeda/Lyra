import { describe, expect, it } from 'vitest';
import { publicOrihimeDownloads } from '../../../../src/services/agent/AgentApplicationService.js';
import type { AgentStepRecord } from '../../../../src/services/agent/AgentRepository.js';
const id = '11111111-1111-4111-8111-111111111111';
function step(overrides: Record<string, unknown> = {}): AgentStepRecord {
  return { id, status: 'completed', result: { workflow: 'export_episode', status: 'completed', job_id: id,
    filename: '第1話.pdf', format: 'pdf', download_url: 'https://private.invalid/signed-secret' }, ...overrides } as AgentStepRecord;
}
describe('Orihime書き出しの公開カード', () => {
  it('完成した書き出しだけを公開し保存された署名URLや内部receiptを露出しない', () => {
    expect(publicOrihimeDownloads(id, [step()])).toEqual([{ id, run_id: id, job_id: id, filename: '第1話.pdf', format: 'pdf' }]);
    expect(publicOrihimeDownloads(id, [step({ status: 'waiting_job' })])).toEqual([]);
  });
  it('不正なjob識別子や未完成receiptの場合にリンクを表示しない', () => {
    expect(publicOrihimeDownloads(id, [step({ result: { workflow: 'export_episode', status: 'completed', job_id: '../other', filename: 'x', format: 'pdf' } })])).toEqual([]);
  });
});
