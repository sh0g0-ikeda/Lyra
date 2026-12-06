import { STORY_SPEAKER_POLICY, STORY_DIALOGUE_FLOW_POLICY, STORY_SOURCE_POLICY, STORY_TEXT_POLICY, STORY_PANEL_POLICY } from '../../../../src/infrastructure/openai/StoryEditorialPrompts.js';
import { describe, expect, it } from 'vitest';
import { OpenAIPageAutofillCompiler } from '../../../../src/infrastructure/openai/OpenAIPageAutofillCompiler.js';
import { OpenAIClient } from '../../../../src/infrastructure/openai/OpenAIClient.js';

describe('OpenAIPageAutofillCompiler', () => {
  it('scene brief を panel suggestion JSON にコンパイルする', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const client = {
      postJson: async (_path: string, payload: Record<string, unknown>) => {
        requests.push(payload);
        expect(JSON.stringify(payload.input)).toContain(STORY_SPEAKER_POLICY);
        expect(JSON.stringify(payload.input)).toContain(STORY_DIALOGUE_FLOW_POLICY);

        return {
          body: {
            output_text: JSON.stringify({
              panels: [
                {
                  order: 1,
                  panel_role: 'establish',
                  panel_size: 'large',
                  situation_text: 'Moonlit rooftop confrontation.',
                  composition: {
                    source: 'custom',
                    shot_type: 'wide',
                    angle: 'front',
                    composition_prompt: 'Show both rivals with rooftop space around them.',
                  },
                  entities: [
                    {
                      entity_id: '11111111-1111-4111-8111-111111111111',
                      role: 'primary',
                      expression: 'calm',
                      action: 'standing_firm',
                      position: 'center',
                    },
                  ],
                },
              ],
            }),
          },
          requestId: 'req-1',
        };
      },
    } as unknown as OpenAIClient;
    const compiler = new OpenAIPageAutofillCompiler(client);

    const result = await compiler.compileSuggestions({
      compilerBrief: '[TASK]\nFill page 1 of 3\n\n[SCENES]\nScene 1 | location=Rooftop',
      language: 'ja',
    });

    expect(result).toEqual({
      suggestion: {
        panels: [
          {
            order: 1,
            panelRole: 'establish',
            panelSize: 'large',
            situationText: 'Moonlit rooftop confrontation.',
            composition: {
              source: 'custom',
              galleryItemId: null,
              compositionPrompt: 'Show both rivals with rooftop space around them.',
              shotType: 'wide',
              angle: 'front',
              customNote: null,
            },
            entities: [
              {
                entityId: '11111111-1111-4111-8111-111111111111',
                role: 'primary',
                expression: 'calm',
                customExpression: null,
                action: 'standing_firm',
                customAction: null,
                position: 'center',
                facingDirection: null,
                effectNote: null,
                stateId: null,
              },
            ],
          },
        ],
      },
      compilerProvider: 'openai',
      compilerModel: 'gpt-4o-2024-08-06',
      compilerPromptVersion: 'page_autofill_v14',
    });

    const request = requests[0];
    expect(request.text).toMatchObject({
      format: {
        type: 'json_schema',
        name: 'page_autofill',
        strict: true,
        schema: {
          properties: {
            panels: {
              maxItems: 20,
              items: {
                properties: {
                  dialogue: {
                    anyOf: [
                      expect.objectContaining({ maxItems: 4 }),
                      expect.any(Object),
                    ],
                  },
                  entities: {
                    anyOf: [
                      expect.objectContaining({ maxItems: 20 }),
                      expect.any(Object),
                    ],
                  },
                },
              },
            },
          },
        },
      },
    });
    const input = request.input as Array<{ content: Array<{ text: string }> }>;
    const systemPrompt = input[0].content[0].text;
    expect(systemPrompt).toMatch(/unregistered voice-only.{0,150}type=narration.{0,40}entity_id=null/i);
    const userPrompt = input[1].content[0].text;
    for (const policy of [STORY_SOURCE_POLICY,STORY_TEXT_POLICY,STORY_SPEAKER_POLICY,STORY_DIALOGUE_FLOW_POLICY,STORY_PANEL_POLICY]) expect(systemPrompt).toContain(policy);
    expect(systemPrompt).toContain('for EACH spoken turn, in array order');
    expect(systemPrompt).toContain('for overlay lettering reserve blank space only');
    // The editable composition must also guide a silent panel, without adding fields or lettering.
    expect(systemPrompt).toMatch(/composition_prompt.{0,100}first catches the eye/i);
    expect(systemPrompt).toMatch(/reader knows before the character/i);
    expect(systemPrompt).toMatch(/single focus.{0,100}hold/i);
    expect(systemPrompt).toMatch(/visible to the camera.{0,100}hidden from the character/i);
    expect(systemPrompt).toContain('each authored line verbatim, including punctuation');
    expect(systemPrompt).toMatch(/short replies.{0,60}repeated/i);
    expect(userPrompt).toMatch(/compare.{0,100}dialogue arrays.{0,100}count.{0,60}speaker/i);
    expect(userPrompt).toMatch(/scripted side in entities and composition_prompt/i);
    expect(userPrompt).toMatch(/balloon side is independent of body position/i);
    expect(userPrompt).toMatch(/upper right.{0,80}below.{0,60}first balloon/i);
    expect(userPrompt).toMatch(/check each visible side against the source.{0,100}entities.{0,80}composition_prompt/i);
    expect(userPrompt).toMatch(/tip.{0,60}speaker.{0,30}listener/i);
    expect(systemPrompt).toMatch(/question.{0,80}upper right.{0,100}reply.{0,60}below/i);
    expect(userPrompt).toMatch(/before and after.{0,100}count.{0,80}location/i);
    expect(userPrompt).toMatch(/acknowledgement by a returning speaker/i);
    expect(systemPrompt).toMatch(/future state.{0,120}earlier panel/i);
    expect(systemPrompt).toMatch(/whole page at thumbnail size/i);
    expect(systemPrompt).toMatch(/tail tip.{0,120}grille/i);
    expect(systemPrompt).toMatch(/tall.{0,75}vertical Japanese.{0,110}foreign.language/i);
    expect(systemPrompt).not.toContain('provide at least one short speech or thought line');


    expect(userPrompt).toContain('[TASK]');
    expect(userPrompt).toContain('Return the final JSON now.');
  });
});
