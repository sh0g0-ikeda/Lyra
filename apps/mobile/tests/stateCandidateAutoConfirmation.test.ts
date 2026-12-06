import { describe, expect, it } from 'vitest';

import { stateCandidateAutoConfirmationKey } from '@/domain/entityStateEditor';

describe('state candidate auto-confirmation', () => {
  it('直前に受け付けた完了jobの候補だけを一意に自動確定対象にする', () => {
    expect(stateCandidateAutoConfirmationKey({
      candidateToken: 'candidate-1', jobId: 'job-1', jobStatus: 'completed', localJobId: 'job-1',
      scope: 'scope', stateId: 'state-1', stateRevision: 'revision-1'
    })).toBe(JSON.stringify(['scope', 'state-1', 'revision-1', 'job-1', 'candidate-1']));
  });

  it('履歴から読んだ完了jobや未完了jobを自動確定しない', () => {
    const base = { candidateToken: 'candidate-1', jobId: 'job-1', scope: 'scope', stateId: 'state-1', stateRevision: 'revision-1' };
    expect(stateCandidateAutoConfirmationKey({ ...base, jobStatus: 'completed', localJobId: null })).toBeNull();
    expect(stateCandidateAutoConfirmationKey({ ...base, jobStatus: 'processing', localJobId: 'job-1' })).toBeNull();
  });
});
