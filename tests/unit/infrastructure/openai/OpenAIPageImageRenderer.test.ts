import { describe, expect, it, vi } from 'vitest';
import { ConfigurationError, ValidationError } from '../../../../src/domain/errors/index.js';
import { OPENAI_INPUT_IMAGE_MAX_BYTES } from '../../../../src/domain/constants/imageInput.js';
import { PAGE_IMAGE_PROMPT_MAX_CHARACTERS } from '../../../../src/domain/constants/generation.js';
import { OpenAIClient } from '../../../../src/infrastructure/openai/OpenAIClient.js';
import { resolvePageGenerationLayoutControl } from '../../../../src/services/page/PageGenerationLayoutControl.js';
import { OpenAIPageImageRenderer } from '../../../../src/infrastructure/openai/OpenAIPageImageRenderer.js';
import { PAGE_VISUAL_INTEGRITY_POLICY } from '../../../../src/services/page/PageVisualPolicy.js';
import { buildPersistedPromptDiagnostics } from '../../../../src/lib/promptDiagnostics.js';

describe('OpenAIPageImageRenderer', () => {
  it('2.5の見積もりでは既定モデルと共存し固定スナップショットを実行する', async () => {
    const postJson = vi.fn().mockResolvedValue({ body: { data: [{ b64_json: 'cG5n' }] }, requestId: 'req-1' });
    const renderer = new OpenAIPageImageRenderer({ postJson, postFormData: vi.fn() } as unknown as OpenAIClient);
    const input = {
      jobId: 'job', userId: 'user', pageId: 'page',
      requestKind: 'initial', generationMode: 'standard', quality: 'medium', prompt: 'authored scene',
      internalPlan: null, inputImages: [],
    } as const;
    await renderer.render({ ...input, inputImages: [] });
    const result = await renderer.render({
      ...input, inputImages: [], providerModelId: 'gpt-image-2.5-sunburst-2026-09-08',
    });
    expect(postJson.mock.calls.map((call) => call[1]?.model)).toEqual(['gpt-image-2', 'gpt-image-2.5-sunburst-2026-09-08']);
    expect(result).toMatchObject({ imageModel: 'gpt-image-2.5-sunburst', providerModelId: 'gpt-image-2.5-sunburst-2026-09-08' });
  });
  it('任意planが長すぎる場合にも生成前の場面指示を省略せず描画へ渡す', async () => {
    const postJson = vi.fn().mockResolvedValue({ body: { data: [{ b64_json: 'cG5n' }] }, requestId: 'req-1' });
    const client = {
      postJson,
      postFormData: vi.fn(),
    } as unknown as OpenAIClient;
    await new OpenAIPageImageRenderer(client).render({ jobId: 'job', userId: 'user', pageId: 'page',
      requestKind: 'initial', generationMode: 'standard', quality: 'medium', prompt: 'authored scene',
      internalPlan: 'optional '.repeat(5_000), sceneGuidance: 'Keep the selected state anatomy in panel 1.', inputImages: [] });
    const sent = postJson.mock.calls[0]?.[1] as { prompt: string } | undefined;
    expect(sent?.prompt).toContain('Pre-render scene guidance:');
    expect(sent?.prompt).toContain('Keep the selected state anatomy in panel 1.');
    expect(sent?.prompt).not.toContain('Internal generation plan:');
  });

  it('必須の場面指示だけで上限を超える場合に黙って削らずprovider前に拒否する', async () => {
    const client = { postJson: vi.fn(), postFormData: vi.fn() } as unknown as OpenAIClient;
    await expect(new OpenAIPageImageRenderer(client).render({ jobId: 'job', userId: 'user', pageId: 'page',
      requestKind: 'initial', generationMode: 'standard', quality: 'medium', prompt: 'authored scene',
      internalPlan: null, sceneGuidance: 'g'.repeat(32_000), inputImages: [] })).rejects.toBeInstanceOf(ValidationError);
    expect(client.postJson).not.toHaveBeenCalled();
  });

  it('binds saved geometry after compiler, planner and monochrome instructions', async () => {
    const postJson = vi.fn().mockResolvedValue({body:{data:[{b64_json:Buffer.from('png').toString('base64')}]},requestId:'fixture'});
    const control = resolvePageGenerationLayoutControl({type:'template',template_id:'splash_1'},1)!;
    const postFormData=vi.fn().mockImplementation(async (_path:string,build:()=>FormData)=>{const form=build();postJson('fixture',{prompt:form.get('prompt')});return {body:{data:[{b64_json:Buffer.from('png').toString('base64')}]},requestId:'fixture'};});
    const renderer = new OpenAIPageImageRenderer({postJson,postFormData} as unknown as OpenAIClient);
    const result = await renderer.render({jobId:'job',userId:'user',pageId:'page',requestKind:'initial',generationMode:'thinking',quality:'medium',prompt:'compiled',internalPlan:'mirror the page',inputImages:[{role:'layout_reference',label:'guide',dataUrl:'data:image/png;base64,cG5n'}],renderStyle:'monochrome',layoutControl:control,panelCount:1});
    const prompt = postJson.mock.calls[0]?.[1]?.prompt as string;
    expect(prompt.endsWith(control.finalSuffix)).toBe(true);
    expect(prompt.indexOf('black-and-white manga')).toBeLessThan(prompt.indexOf('FINAL AUTHORITATIVE'));
    expect(prompt.indexOf(PAGE_VISUAL_INTEGRITY_POLICY)).toBeGreaterThan(prompt.indexOf('Internal generation plan:'));
    expect(prompt.indexOf(PAGE_VISUAL_INTEGRITY_POLICY)).toBeLessThan(prompt.indexOf('black-and-white manga'));
    // Check the actual image request, including paths where dialogue locks bypass compilation.
    expect(prompt).toMatch(/tail tip.{0,80}mouth/i);
    expect(prompt).toMatch(/upright.{0,65}top to bottom.{0,50}right to left/i);
    expect(prompt).toMatch(/short replies.{0,75}digits.{0,50}Latin/i);
    expect(prompt).toMatch(/horizontal.{0,65}foreign.language.{0,70}alone/i);
    expect(prompt).toMatch(/radio.{0,80}grille.{0,80}listener/i);
    expect(prompt).toMatch(/thumbnail.{0,100}first panel/i);
    expect(prompt).toMatch(/late reveal.{0,100}contrast/i);
    expect(prompt).toMatch(/required count per panel.{0,60}short replies/i);
    expect(prompt).toMatch(/trace each tip.{0,120}empty space/i);
    expect(prompt).toMatch(/titles.{0,90}inventory/i);
    expect(prompt).toMatch(/midtone.{0,140}texture/i);
    expect(prompt).toMatch(/one tail per spoken balloon.{0,100}smooth/i);
    expect(prompt).toMatch(/reply.{0,80}below.{0,60}question/i);
    expect(prompt).toMatch(/hide the tails.{0,130}reading order/i);
    expect(prompt).toMatch(/broad highlights.{0,90}screentone/i);
    expect(result).toMatchObject({
      providerPromptSha256: buildPersistedPromptDiagnostics(prompt).sha256,
      providerPromptBytes: buildPersistedPromptDiagnostics(prompt).bytes,
    });
  });
  it('白黒生成の場合にplannerの後へ白黒制約を付けてproviderへ渡す', async () => {
    const postJson = vi.fn().mockResolvedValue({
      body: { data: [{ b64_json: Buffer.from('png-bytes').toString('base64') }] },
      requestId: 'req-mono',
    });
    const renderer = new OpenAIPageImageRenderer({ postJson, postFormData: vi.fn() } as unknown as OpenAIClient);

    await renderer.render({
      jobId: 'job-1', userId: 'user-1', pageId: 'page-1',
      requestKind: 'initial', generationMode: 'thinking', quality: 'medium',
      prompt: 'compiled prompt', internalPlan: 'use bright colors',
      inputImages: [], renderStyle: 'monochrome',
    });

    const prompt = postJson.mock.calls[0]?.[1]?.prompt as string;
    expect(prompt).toContain('Internal generation plan:\nuse bright colors');
    expect(prompt.indexOf('Internal generation plan:')).toBeLessThan(prompt.lastIndexOf('black-and-white manga'));
    expect(prompt).toMatch(/no colored fills\.$/u);
  });
  it('input image がない場合は /images/generations の base64 を Buffer に変換する', async () => {
    const postJson = vi.fn().mockResolvedValue({
      body: {
        data: [
          {
            b64_json: Buffer.from('png-bytes').toString('base64'),
          },
        ],
      },
      requestId: 'req-1',
    });
    const client = {
      postJson,
      postFormData: vi.fn(),
    } as unknown as OpenAIClient;
    const renderer = new OpenAIPageImageRenderer(client);

    const result = await renderer.render({
      jobId: 'job-1',
      userId: 'user-1',
      pageId: 'page-1',
      requestKind: 'initial',
      generationMode: 'standard',
      prompt: 'page prompt',
      quality: 'medium',
      internalPlan: 'keep panel 1 wide',
      inputImages: [],
    });

    const sentPrompt = postJson.mock.calls[0][1].prompt as string;
    expect(sentPrompt).toContain(`page prompt\n\nInternal generation plan:\nkeep panel 1 wide\n\n${PAGE_VISUAL_INTEGRITY_POLICY}`);
    const diagnostics = buildPersistedPromptDiagnostics(sentPrompt);
    expect(result).toEqual({
      imageData: Buffer.from('png-bytes'),
      mimeType: 'image/png',
      openaiRequestId: 'req-1',
      costUsd: null,
      imageModel: 'gpt-image-2',
      providerModelId: 'gpt-image-2',
      provider: 'openai',
      providerPromptSha256: diagnostics.sha256,
      providerPromptBytes: diagnostics.bytes,
    });
    expect(postJson).toHaveBeenCalledWith(
      '/images/generations',
      expect.objectContaining({
        model: 'gpt-image-2',
      }),
    );
  });

  it('計画だけが上限を超える場合はlayoutと白黒制約を保って計画を外す', async () => {
    const postJson = vi.fn().mockResolvedValue({body:{data:[{b64_json:Buffer.from('png').toString('base64')}]},requestId:'fixture'});
    const control = resolvePageGenerationLayoutControl({type:'template',template_id:'splash_1'},1)!;
    const postFormData = vi.fn().mockImplementation(async (_path:string,build:()=>FormData)=>{
      const form = build();
      postJson('fixture',{prompt:form.get('prompt')});
      return {body:{data:[{b64_json:Buffer.from('png').toString('base64')}]},requestId:'fixture'};
    });
    const renderer = new OpenAIPageImageRenderer({postJson,postFormData} as unknown as OpenAIClient);
    await renderer.render({jobId:'job',userId:'user',pageId:'page',requestKind:'initial',generationMode:'thinking',quality:'medium',prompt:'compiled',internalPlan:'p'.repeat(PAGE_IMAGE_PROMPT_MAX_CHARACTERS),inputImages:[{role:'layout_reference',label:'guide',dataUrl:'data:image/png;base64,cG5n'}],renderStyle:'monochrome',layoutControl:control,panelCount:1});
    const prompt = postJson.mock.calls[0]?.[1]?.prompt as string;
    expect(prompt).not.toContain('Internal generation plan:');
    expect(prompt).toContain(PAGE_VISUAL_INTEGRITY_POLICY);
    expect(prompt).toContain('black-and-white manga');
    expect(prompt.endsWith(control.finalSuffix)).toBe(true);
  });

  it('必須の本文と従来の描画制約が上限ちょうどの場合も本文を削らず生成できる', async () => {
    const postJson = vi.fn().mockResolvedValue({ body: { data: [{ b64_json: 'cG5n' }] }, requestId: 'req-1' });
    const renderer = new OpenAIPageImageRenderer({ postJson } as unknown as OpenAIClient);
    const suffix = `\n\n${PAGE_VISUAL_INTEGRITY_POLICY}`;
    const prompt = '字'.repeat(PAGE_IMAGE_PROMPT_MAX_CHARACTERS - Array.from(suffix).length);
    await renderer.render({
      jobId: 'job', userId: 'user', pageId: 'page', requestKind: 'initial', generationMode: 'standard',
      quality: 'medium', prompt, internalPlan: null, inputImages: [],
    });
    expect(postJson.mock.calls[0][1].prompt).toBe(prompt + suffix);
  });

  it('本文とポリシーが上限を超える edits は provider 呼出し前に拒否する', async () => {
    const postFormData = vi.fn();
    const renderer = new OpenAIPageImageRenderer({postJson:vi.fn(),postFormData} as unknown as OpenAIClient);
    const prompt = 'a'.repeat(PAGE_IMAGE_PROMPT_MAX_CHARACTERS - Array.from(PAGE_VISUAL_INTEGRITY_POLICY).length + 1);
    await expect(renderer.render({jobId:'job',userId:'user',pageId:'page',requestKind:'initial',generationMode:'standard',quality:'medium',prompt,internalPlan:null,inputImages:[{role:'entity_reference',label:'Aoi',dataUrl:'data:image/png;base64,cmVm'}]})).rejects.toEqual(new ValidationError('Page image prompt exceeds the provider character limit'));
    expect(postFormData).not.toHaveBeenCalled();
  });

  it('input image がある場合は /images/edits に multipart で送る', async () => {
    let capturedBody: RequestInit['body'] | undefined;
    const client = new OpenAIClient({
      apiKey: 'test',
      baseUrl: 'https://api.openai.test/v1',
      timeoutMs: 1000,
      fetchFn: async (_input, init) => {
        capturedBody = init?.body;

        return new Response(
          JSON.stringify({
            data: [
              {
                b64_json: Buffer.from('png-bytes').toString('base64'),
              },
            ],
          }),
          {
            status: 200,
            headers: { 'x-request-id': 'req-1', 'Content-Type': 'application/json' },
          },
        );
      },
      maxRetries: 1,
    });
    const renderer = new OpenAIPageImageRenderer(client);

    await renderer.render({
      jobId: 'job-1',
      userId: 'user-1',
      pageId: 'page-1',
      requestKind: 'initial',
      generationMode: 'standard',
      prompt: 'page prompt',
      quality: 'medium',
      internalPlan: null,
      inputImages: [{ role: 'entity_reference', label: 'Aoi', dataUrl: 'data:image/png;base64,cmVm' }],
    });

    expect(capturedBody).toBeInstanceOf(FormData);
    const formData = capturedBody as FormData;
    expect(formData.get('model')).toBe('gpt-image-2');
    expect(formData.getAll('image[]')).toHaveLength(1);
    const imageBlob = formData.getAll('image[]')[0];
    expect(imageBlob).toBeInstanceOf(File);
    expect((imageBlob as File).name).toBe('aoi.png');
  });

  it('unsupported input image MIME は OpenAI 呼び出し前に拒否する', async () => {
    const client = new OpenAIClient({
      apiKey: 'test',
      baseUrl: 'https://api.openai.test/v1',
      timeoutMs: 1000,
      fetchFn: async () => {
        throw new Error('fetch should not be called');
      },
      maxRetries: 1,
    });
    const renderer = new OpenAIPageImageRenderer(client);

    await expect(
      renderer.render({
        jobId: 'job-1',
        userId: 'user-1',
        pageId: 'page-1',
        requestKind: 'initial',
        generationMode: 'standard',
        prompt: 'page prompt',
        quality: 'medium',
        internalPlan: null,
        inputImages: [{ role: 'entity_reference', label: 'Aoi', dataUrl: 'data:text/plain;base64,cmVm' }],
      }),
    ).rejects.toEqual(new ConfigurationError('OpenAI image renderer received an unsupported image input type'));
  });

  it('empty input image は OpenAI 呼び出し前に拒否する', async () => {
    const client = new OpenAIClient({
      apiKey: 'test',
      baseUrl: 'https://api.openai.test/v1',
      timeoutMs: 1000,
      fetchFn: async () => {
        throw new Error('fetch should not be called');
      },
      maxRetries: 1,
    });
    const renderer = new OpenAIPageImageRenderer(client);

    await expect(
      renderer.render({
        jobId: 'job-1',
        userId: 'user-1',
        pageId: 'page-1',
        requestKind: 'initial',
        generationMode: 'standard',
        prompt: 'page prompt',
        quality: 'medium',
        internalPlan: null,
        inputImages: [{ role: 'entity_reference', label: 'Aoi', dataUrl: 'data:image/png;base64,====' }],
      }),
    ).rejects.toEqual(new ConfigurationError('OpenAI image renderer received an empty image input'));
  });

  it('too large input image は OpenAI 呼び出し前に拒否する', async () => {
    const client = new OpenAIClient({
      apiKey: 'test',
      baseUrl: 'https://api.openai.test/v1',
      timeoutMs: 1000,
      fetchFn: async () => {
        throw new Error('fetch should not be called');
      },
      maxRetries: 1,
    });
    const renderer = new OpenAIPageImageRenderer(client);
    const dataUrl = `data:image/png;base64,${Buffer.alloc(OPENAI_INPUT_IMAGE_MAX_BYTES + 1).toString('base64')}`;

    await expect(
      renderer.render({
        jobId: 'job-1',
        userId: 'user-1',
        pageId: 'page-1',
        requestKind: 'initial',
        generationMode: 'standard',
        prompt: 'page prompt',
        quality: 'medium',
        internalPlan: null,
        inputImages: [{ role: 'entity_reference', label: 'Aoi', dataUrl }],
      }),
    ).rejects.toEqual(new ConfigurationError('OpenAI image renderer received an input image that is too large'));
  });

  it('画像データが返らない場合は ConfigurationError を投げる', async () => {
    const client = {
      postJson: vi.fn().mockResolvedValue({
        body: { data: [] },
        requestId: 'req-1',
      }),
      postFormData: vi.fn(),
    } as unknown as OpenAIClient;
    const renderer = new OpenAIPageImageRenderer(client);

    await expect(
      renderer.render({
        jobId: 'job-1',
        userId: 'user-1',
        pageId: 'page-1',
        requestKind: 'initial',
        generationMode: 'standard',
        prompt: 'page prompt',
        quality: 'medium',
        internalPlan: null,
        inputImages: [],
      }),
    ).rejects.toEqual(new ConfigurationError('OpenAI image renderer returned no image data'));
  });

  it('画像データが base64 として空にしか decode できない場合は ConfigurationError を投げる', async () => {
    const client = {
      postJson: vi.fn().mockResolvedValue({
        body: { data: [{ b64_json: '====' }] },
        requestId: 'req-1',
      }),
      postFormData: vi.fn(),
    } as unknown as OpenAIClient;
    const renderer = new OpenAIPageImageRenderer(client);

    await expect(
      renderer.render({
        jobId: 'job-1',
        userId: 'user-1',
        pageId: 'page-1',
        requestKind: 'initial',
        generationMode: 'standard',
        prompt: 'page prompt',
        quality: 'medium',
        internalPlan: null,
        inputImages: [],
      }),
    ).rejects.toEqual(new ConfigurationError('OpenAI image renderer returned invalid image data'));
  });
});
