import { describe, expect, it } from 'vitest';
import { parseAgentGenerationInput } from '../../../../src/domain/agent/AgentGenerationInput.js';

describe('AgentGenerationInput', () => {
  it('trusted artifact referenceは20MBまで許可するが超過は拒否する', () => {
    const reference = {
      artifact_id: '00000000-0000-4000-8000-000000000001', purpose: 'result', s3_key: 'saved/image.png',
      mime_type: 'image/png', size_bytes: 20 * 1024 * 1024, subject_entity_id: null,
      image_model: null, provider_model_id: null, provider: null,
    };
    expect(parseAgentGenerationInput({ version: 1, instructions: '', references: [reference] }).references[0]?.size_bytes)
      .toBe(20 * 1024 * 1024);
    expect(() => parseAgentGenerationInput({ version: 1, instructions: '', references: [
      { ...reference, size_bytes: 20 * 1024 * 1024 + 1 },
    ] })).toThrow('Invalid agent generation image inputs');
  });
});
