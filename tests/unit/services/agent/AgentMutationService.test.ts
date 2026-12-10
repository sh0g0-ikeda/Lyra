import { describe, expect, it, vi } from 'vitest';
import { parseAgentCommand } from '../../../../src/domain/agent/AgentCommand.js';
import { AgentMutationService } from '../../../../src/services/agent/AgentMutationService.js';
import type { StyleReferenceCompilerPort } from '../../../../src/services/style/StyleReferenceCompiler.js';

describe('AgentMutationServiceのロック前準備', () => {
  it('スタイル指定がある場合に外部コンパイル結果をcommand digestへ結び付ける', async () => {
    const compileStyleReference = vi.fn<StyleReferenceCompilerPort['compileStyleReference']>(async (input) => ({
      title: input.title,
      notes: input.notes,
      compiledBrief: '淡い水彩の描画規則',
      anchors: {
        lineQuality: null, shapeLanguage: null, faceRendering: null, eyeRendering: null,
        hairRendering: null, clothingRendering: null, backgroundRendering: null,
        shadingRendering: null, textureFinish: null, motionTreatment: null,
        dialogueBalloonTreatment: null, atmosphere: null,
      },
      compilerProvider: 'openai', compilerModel: 'test-model',
      compilerPromptVersion: 'test-v1', compiledAt: '2026-12-09T00:00:00.000Z',
    }));
    const command = parseAgentCommand({
      operation: 'update_page', target_id: '00000000-0000-4000-8000-000000000001',
      payload: { style_reference: { title: '水彩', notes: '淡い色' } },
    });
    const prepared = await new AgentMutationService({ compileStyleReference }).prepare(command);
    expect(prepared.commandDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(prepared.styleCompilation?.input).toEqual({ title: '水彩', notes: '淡い色', target: 'manga_page' });
    expect(compileStyleReference).toHaveBeenCalledOnce();
  });

  it('生成commandをcontent mutationとして準備しない', async () => {
    const command = parseAgentCommand({
      operation: 'generate_page', target_id: '00000000-0000-4000-8000-000000000001',
      payload: { instructions: '夕景にする', source_artifact_ids: [], render_style: 'color', source_candidate_items: [] },
    });
    await expect(new AgentMutationService().prepare(command)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
