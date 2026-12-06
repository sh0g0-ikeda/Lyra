import { assemblePageRenderPrompt } from '../../services/page/PageGenerationLayoutControl.js';
import type {
  PageImageRendererPort,
  RenderPageImageInput,
  RenderPageImageResult,
} from '../../services/page/PageGenerationWorkerService.js';
import { OPENAI_INPUT_IMAGE_MAX_BYTES } from '../../domain/constants/imageInput.js';
import { displayOpenAIImageModel } from '../../domain/constants/openAIImageModel.js';
import { PAGE_IMAGE_PROMPT_MAX_CHARACTERS } from '../../domain/constants/generation.js';
import { ConfigurationError, ValidationError } from '../../domain/errors/index.js';
import { buildPersistedPromptDiagnostics } from '../../lib/promptDiagnostics.js';
import { PAGE_VISUAL_INTEGRITY_POLICY } from '../../services/page/PageVisualPolicy.js';
import { OpenAIClient } from './OpenAIClient.js';

// Keep final drawing instructions out of the editable brief, including on pages with dialogue locks.
const PAGE_READING_GUIDANCE = [
  'Draw each panel at its own instant. Titles and summaries are context, never an inventory for every frame. Respect exact amounts and locations. Keep later evidence out of earlier scenery and reflections. An existing item stays where it was until moved. When another is added, frame both the original and the addition in their distinct places so the change can be counted.',
  'At thumbnail size the first panel in saved order gets the sharpest silhouette and strongest edge. For a late reveal compress contrast across the whole revealing frame. Keep broad highlights in light gray screentone in monochrome, even on white surfaces. Let the mass read as one midtone shape from a distance, then resolve into fine texture close up. Lead in along an existing edge. Keep the full discovery legible and preserve the authored light and colors.',
  'Reserve space for every numbered dialogue entry before drawing faces. Match the required count per panel, including short replies. Each dialogue lock requires visible lettering even if a conflicting composition note asks to leave space blank. Follow the locked wording, speaker and reading order. Do not repeat a line just because it also appears in a description.',
  'Exactly one tail per spoken balloon. Keep the rest of its outline smooth, with no second point. Draw a clear tapered wedge from the rim nearest its assigned source. Stop the tail tip beside that speaking mouth or actual sound outlet. For radio aim at the device grille, never the listener. If unseen use the source-side frame edge. Give quiet replies a visible wedge too. Thoughts, narration and effects have no speech tails.',
  'For numbered balloon slots, draw a descending staircase from upper right to lower left. Line 1 alone occupies the top tier. Start the reply BELOW the bottom of the question with a visible gap. Never put a later balloon farther right or level with the first. Stack same-side turns vertically. Keep explicit custom placements.',
  'Balloon positions locate text, speaker positions locate tips. For opposing slots keep both profiles close to the center gap and the balloons vertically aligned there, the upper one slightly farther right. Hide the tails mentally: the shapes alone must give the numbered reading order. Trace each tip to its one source. If it points at another face or empty space, shift the balloon within its slot. Never cross or fork tails. Do not print routing instructions.',
].join(' ');

const LETTERING_GUIDANCE = [
  'Only for required speech, thoughts and narration: set Japanese vertically in tall balloons or captions, with upright glyphs top to bottom and columns right to left. Never rotate a horizontal row.',
  'Keep short replies and Japanese with digits or Latin letters vertical. Allow horizontal type only for a foreign-language utterance that calls for it, in that entry alone. Preserve all wording and punctuation. Leave sound effects independent.',
].join(' ');

interface OpenAIImageGenerationResponse {
  data?: Array<{
    b64_json?: unknown;
  }>;
}

export class OpenAIPageImageRenderer implements PageImageRendererPort {
  public constructor(
    private readonly client: OpenAIClient,
    private readonly model: string = 'gpt-image-2',
  ) {}

  public async render(input: RenderPageImageInput): Promise<RenderPageImageResult> {
    const providerModel = input.providerModelId ?? this.model;
    if (input.layoutControl != null && input.inputImages.at(-1)?.role !== 'layout_reference') {
      throw new ConfigurationError('Resolved layout requires its guide as the last image input');
    }
    // This is the provider boundary: integrity constraints are made final here,
    // then monochrome and saved-layout instructions retain the final authority.
    const prompt = buildProviderPrompt(input);
    const providerPromptDiagnostics = buildPersistedPromptDiagnostics(prompt);

    const response = input.inputImages.length === 0
      ? await this.client.postJson<OpenAIImageGenerationResponse>('/images/generations', {
          model: providerModel,
          prompt,
          size: '1024x1536',
          quality: input.quality,
        })
      : await this.client.postFormData<OpenAIImageGenerationResponse>('/images/edits', () =>
          buildImageEditFormData({
            model: providerModel,
            prompt,
            size: '1024x1536',
            quality: input.quality,
            inputImages: input.inputImages,
          }),
        );

    const base64Image = response.body.data?.[0]?.b64_json;
    if (typeof base64Image !== 'string' || base64Image.length === 0) {
      throw new ConfigurationError('OpenAI image renderer returned no image data');
    }

    const imageData = Buffer.from(base64Image, 'base64');
    if (imageData.length === 0) {
      throw new ConfigurationError('OpenAI image renderer returned invalid image data');
    }

    return {
      imageData,
      mimeType: 'image/png',
      openaiRequestId: response.requestId,
      costUsd: null,
      imageModel: displayOpenAIImageModel(providerModel),
      providerModelId: providerModel,
      provider: 'openai',
      providerPromptSha256: providerPromptDiagnostics.sha256,
      providerPromptBytes: providerPromptDiagnostics.bytes,
    };
  }
}

function buildProviderPrompt(input: RenderPageImageInput): string {
  const promptWithPlan = assembleStyledPagePrompt(input, true);
  if (countPromptCharacters(promptWithPlan) <= PAGE_IMAGE_PROMPT_MAX_CHARACTERS) {
    return promptWithPlan;
  }

  const promptWithoutPlan = assembleStyledPagePrompt(input, false);
  if (input.internalPlan !== null && countPromptCharacters(promptWithoutPlan) <= PAGE_IMAGE_PROMPT_MAX_CHARACTERS) {
    return promptWithoutPlan;
  }

  throw new ValidationError('Page image prompt exceeds the provider character limit');
}

function assembleStyledPagePrompt(input: RenderPageImageInput, includePlan: boolean): string {
  const promptWithPlan = includePlan && input.internalPlan !== null
    ? `${input.prompt}\n\nInternal generation plan:\n${input.internalPlan}`
    : input.prompt;
  const scenePrompt = input.sceneGuidance == null || input.sceneGuidance.trim().length === 0
    ? promptWithPlan
    : `${promptWithPlan}\n\nPre-render scene guidance:\n${input.sceneGuidance}`;
  const integrityPrompt = appendVisualIntegrityPolicy(scenePrompt);
  const styledPrompt = input.renderStyle === 'monochrome'
    ? `${integrityPrompt}\n\nFinal rendering constraint: black-and-white manga ink with grayscale screentones only; no colored fills.`
    : integrityPrompt;

  const prompt = input.panelCount === undefined
    ? styledPrompt
    : assemblePageRenderPrompt(styledPrompt, null, input.layoutControl ?? null, input.panelCount);
  // Budget the optional reading cues after the saved dialogue, plan, style and final layout.
  const guidance = `\n\n${PAGE_READING_GUIDANCE}`;
  if (countPromptCharacters(prompt) + countPromptCharacters(guidance) > PAGE_IMAGE_PROMPT_MAX_CHARACTERS) {
    return prompt;
  }
  const lettering = countPromptCharacters(prompt + guidance + ' ' + LETTERING_GUIDANCE) <= PAGE_IMAGE_PROMPT_MAX_CHARACTERS
    ? ' ' + LETTERING_GUIDANCE : '';
  return prompt.replace(PAGE_VISUAL_INTEGRITY_POLICY, PAGE_VISUAL_INTEGRITY_POLICY + guidance + lettering);
}

function appendVisualIntegrityPolicy(prompt: string): string {
  const promptWithoutPolicy = prompt
    .split(PAGE_VISUAL_INTEGRITY_POLICY)
    .join('')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  return `${promptWithoutPolicy}\n\n${PAGE_VISUAL_INTEGRITY_POLICY}`;
}

function countPromptCharacters(prompt: string): number {
  return Array.from(prompt).length;
}

function buildImageEditFormData(input: {
  model: string;
  prompt: string;
  size: string;
  quality: string;
  inputImages: RenderPageImageInput['inputImages'];
}): FormData {
  const formData = new FormData();
  formData.append('model', input.model);
  formData.append('prompt', input.prompt);
  formData.append('size', input.size);
  formData.append('quality', input.quality);

  for (const image of input.inputImages) {
    formData.append('image[]', dataUrlToBlob(image.dataUrl), `${sanitizeFilename(image.label)}.png`);
  }

  return formData;
}

// Stable filenames are not required by the API, but giving each reference image
// a subject-derived name makes prompt/debug traces easier to inspect.
function sanitizeFilename(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff._-]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^-|-$/gu, '');

  return normalized.length === 0 ? 'reference-image' : normalized;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:(?<mimeType>[-\w.+/]+);base64,(?<base64>[A-Za-z0-9+/=]+)$/u.exec(dataUrl);
  if (match?.groups?.mimeType === undefined || match.groups.base64 === undefined) {
    throw new ConfigurationError('OpenAI image renderer received an invalid image input');
  }

  if (!isSupportedInputImageMimeType(match.groups.mimeType)) {
    throw new ConfigurationError('OpenAI image renderer received an unsupported image input type');
  }

  const imageData = Buffer.from(match.groups.base64, 'base64');
  if (imageData.length === 0) {
    throw new ConfigurationError('OpenAI image renderer received an empty image input');
  }
  if (imageData.length > OPENAI_INPUT_IMAGE_MAX_BYTES) {
    throw new ConfigurationError('OpenAI image renderer received an input image that is too large');
  }

  return new Blob([imageData], {
    type: match.groups.mimeType,
  });
}

function isSupportedInputImageMimeType(value: string): value is 'image/png' | 'image/jpeg' | 'image/webp' {
  return value === 'image/png' || value === 'image/jpeg' || value === 'image/webp';
}
