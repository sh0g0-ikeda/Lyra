import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { OPENAI_INPUT_IMAGE_MAX_BYTES } from '../../../../src/domain/constants/imageInput.js';
import { ConfigurationError } from '../../../../src/domain/errors/index.js';
import type { CreditBalanceSnapshot } from '../../../../src/domain/types/credit.js';
import type { GenerationJob } from '../../../../src/domain/types/job.js';
import type {
  PageGenerationInputImage,
  PageGenerationInputSnapshot,
} from '../../../../src/domain/types/pageGeneration.js';
import type {
  CompletePageGenerationInput,
  FailPageGenerationInput,
  PageGenerationExecutionRepository,
  SavePageGenerationInputSnapshotInput,
  TouchPageGenerationProgressInput,
} from '../../../../src/repositories/PageGenerationExecutionRepository.js';
import type {
  GenerationJobCancellationControlRepository,
} from '../../../../src/repositories/GenerationJobRepository.js';
import type {
  ConsumeCreditsParams,
  CreditServicePort,
  RefundCreditsParams,
} from '../../../../src/services/credit/CreditService.js';
import type {
  OrganizationServicePort,
  RecordOrganizationGenerationRequest,
  GrantOrganizationCreditsRequest,
} from '../../../../src/services/organization/OrganizationService.js';
import type {
  PageGenerationInputImageBuilderPort,
  PageGenerationPlanInput,
  PageGenerationPlannerPort,
  PageImageRendererPort,
  PageImageStoragePort,
  RenderPageImageInput,
  RenderPageImageResult,
  StorePageImageInput,
} from '../../../../src/services/page/PageGenerationWorkerService.js';
import { PageGenerationWorkerService } from '../../../../src/services/page/PageGenerationWorkerService.js';
import type { BuiltPagePrompt, BuildPagePromptInput, PromptBuilderPort } from '../../../../src/services/page/PromptBuilder.js';
import type { PagePromptCompilerPort } from '../../../../src/services/page/PagePromptCompiler.js';
import type {
  PagePreRenderSceneAuditInput,
  PagePreRenderSceneAuditResult,
  PagePreRenderSceneAuditorPort,
} from '../../../../src/services/page/PagePreRenderSceneAudit.js';

class FakeExecutionRepository implements PageGenerationExecutionRepository {
  public claimedJob: GenerationJob | null = buildJob();
  public existingJob: GenerationJob | null = null;
  public completionInput: CompletePageGenerationInput | null = null;
  public failureInput: FailPageGenerationInput | null = null;
  public progressInputs: TouchPageGenerationProgressInput[] = [];
  public snapshotInputs: SavePageGenerationInputSnapshotInput[] = [];
  public snapshotFailure: 'reject' | 'throw' | null = null;
  public snapshotFailureWrite = 1;
  public onSnapshotSave: (input: SavePageGenerationInputSnapshotInput) => void = () => undefined;
  public shouldFailCompletion = false;
  public failureResult = true;
  public claimError: Error | null = null;

  public async claimQueuedPageGenerationJob(_jobId: string): Promise<GenerationJob | null> {
    if (this.claimError !== null) throw this.claimError;
    return this.claimedJob;
  }

  public async findPageGenerationJob(_jobId: string): Promise<GenerationJob | null> {
    return this.existingJob;
  }

  public async touchPageGenerationProgress(input: TouchPageGenerationProgressInput): Promise<boolean> {
    this.progressInputs.push(input);
    return true;
  }

  public async savePageGenerationInputSnapshot(input: SavePageGenerationInputSnapshotInput): Promise<boolean> {
    this.snapshotInputs.push(input);
    this.onSnapshotSave(input);
    if (this.snapshotInputs.length === this.snapshotFailureWrite) {
      if (this.snapshotFailure === 'throw') throw new Error('postgres://user:private-password@db.invalid/lyra');
      if (this.snapshotFailure === 'reject') return false;
    }
    return true;
  }

  public async completePageGeneration(input: CompletePageGenerationInput): Promise<boolean> {
    this.completionInput = input;
    return !this.shouldFailCompletion;
  }

  public async failPageGeneration(input: FailPageGenerationInput): Promise<boolean> {
    this.failureInput = input;
    return this.failureResult;
  }
}

class FakePlanner implements PageGenerationPlannerPort {
  public calls = 0;
  public output = 'planner-output';
  public inputs: PageGenerationPlanInput[] = [];

  public async buildPlan(input: PageGenerationPlanInput): Promise<string> {
    this.calls += 1;
    this.inputs.push(input);
    return this.output;
  }
}

class FakeSceneAuditor implements PagePreRenderSceneAuditorPort {
  public inputs: PagePreRenderSceneAuditInput[] = [];
  public result: PagePreRenderSceneAuditResult = {
    verdict: 'guidance',
    directives: [{ panelOrder: 1, kind: 'anatomy_motion', entityIds: ['entity-1'] }],
  };
  public onAudit: () => void = () => undefined;
  public shouldFail = false;

  public async audit(input: PagePreRenderSceneAuditInput): Promise<PagePreRenderSceneAuditResult> {
    this.inputs.push(input);
    this.onAudit();
    if (this.shouldFail) throw new ConfigurationError('Pre-render scene audit unavailable');
    return this.result;
  }
}

class FakePromptBuilder implements PromptBuilderPort {
  public calls: BuildPagePromptInput[] = [];
  public builtPrompt: BuiltPagePrompt = {
    workId: 'work-1',
    draftPrompt: 'page-prompt-draft',
    compilerBrief: '[TASK]\npage compiler brief',
    inputSnapshot: buildInputSnapshot(),
  };

  public async buildPagePrompt(input: BuildPagePromptInput): Promise<BuiltPagePrompt> {
    this.calls.push(input);
    return this.builtPrompt;
  }
}

class FakePromptCompiler implements PagePromptCompilerPort {
  public calls = 0;
  public shouldFail = false;
  public failWithConfigurationError = false;
  public configurationErrorMessage = 'compiler unavailable';
  public compiledPromptText = 'page-prompt-compiled';

  public async compilePrompt(
    _input: { draftPrompt: string; compilerBrief: string },
  ) {
    this.calls += 1;
    if (this.shouldFail) {
      if (this.failWithConfigurationError) {
        throw new ConfigurationError(this.configurationErrorMessage);
      }

      throw new Error('compiler unavailable');
    }

    return {
      prompt: this.compiledPromptText,
      compilerProvider: 'openai' as const,
      compilerModel: 'gpt-5.4-mini',
      compilerPromptVersion: 'page_prompt_v2',
    };
  }
}

class FakeInputImageBuilder implements PageGenerationInputImageBuilderPort {
  public calls = 0;
  public preflightCalls = 0;
  public rejectState = false;
  public images: PageGenerationInputImage[] = [
    { role: 'entity_reference', label: 'Aoi', dataUrl: 'data:image/png;base64,cmVm' },
  ];

  public async assertRenderableState(): Promise<void> {
    this.preflightCalls += 1;
    if (this.rejectState) {
      throw new Error('Assigned character state requires a confirmed reference image before page generation');
    }
  }

  public async buildInputImages(_input: { userId: string; pageId: string }): Promise<PageGenerationInputImage[]> {
    this.calls += 1;
    return this.images;
  }
}

class FakeRenderer implements PageImageRendererPort {
  public calls: RenderPageImageInput[] = [];
  public shouldFail = false;
  public failuresRemaining = 0;
  public imageData = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  public mimeType = 'image/png';
  public onRender: () => void = () => undefined;
  public providerPromptSha256: string | undefined;
  public providerPromptBytes: number | undefined;
  public imageModel: string | undefined;
  public providerModelId: string | undefined;
  public provider: string | undefined;

  public async render(input: RenderPageImageInput): Promise<RenderPageImageResult> {
    this.calls.push(input);
    this.onRender();
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      throw new Error('renderer temporarily unavailable');
    }
    if (this.shouldFail) {
      throw new Error('renderer unavailable');
    }

    return {
      imageData: this.imageData,
      mimeType: this.mimeType,
      openaiRequestId: 'openai-1',
      costUsd: 0.07,
      ...(this.imageModel === undefined ? {} : { imageModel: this.imageModel }),
      ...(this.providerModelId === undefined ? {} : { providerModelId: this.providerModelId }),
      ...(this.provider === undefined ? {} : { provider: this.provider }),
      ...(this.providerPromptSha256 === undefined || this.providerPromptBytes === undefined
        ? {}
        : { providerPromptSha256: this.providerPromptSha256, providerPromptBytes: this.providerPromptBytes }),
    };
  }
}

class FakeCancellationControl implements GenerationJobCancellationControlRepository {
  public cancellationRequested = false;
  public finalizeCalls = 0;
  public beginCommitCalls = 0;

  public async requestCancellation(): Promise<GenerationJob | null> {
    throw new Error('not used');
  }

  public async finalizeCancellation(): Promise<boolean> {
    this.finalizeCalls += 1;
    return this.cancellationRequested;
  }

  public async beginCommit(): Promise<boolean> {
    this.beginCommitCalls += 1;
    return !this.cancellationRequested;
  }
}

class FakeStorage implements PageImageStoragePort {
  public calls: StorePageImageInput[] = [];

  public async store(input: StorePageImageInput) {
    this.calls.push(input);
    return {
      s3Key: `session/${input.userId}/pages/${input.pageId}/result.png`,
      cdnUrl: `https://cdn.lyra.test/${input.pageId}.png`,
    };
  }
}

class FakeCreditService implements CreditServicePort {
  public refunds: RefundCreditsParams[] = [];
  public shouldFailRefund = false;

  public async getBalance(_userId: string): Promise<CreditBalanceSnapshot> {
    return { monthlyCredits: 0, purchasedCredits: 0, totalCredits: 0, monthlyExpiresAt: null };
  }

  public async grantSignupBonus(userId: string): Promise<CreditBalanceSnapshot> {
    return this.getBalance(userId);
  }

  public async consumeCredits(params: ConsumeCreditsParams): Promise<CreditBalanceSnapshot> {
    return this.getBalance(params.userId);
  }

  public async refundCredits(params: RefundCreditsParams): Promise<CreditBalanceSnapshot> {
    this.refunds.push(params);
    if (this.shouldFailRefund) {
      throw new Error('refund unavailable');
    }

    return this.getBalance(params.userId);
  }
}

class FakeOrganizationService {
  public completedGenerations: RecordOrganizationGenerationRequest[] = [];
  public failedGenerations: Array<RecordOrganizationGenerationRequest & { errorMessage?: string | null }> = [];
  public refunds: Array<GrantOrganizationCreditsRequest & { jobId?: string | null }> = [];

  public async recordGenerationCompleted(input: RecordOrganizationGenerationRequest): Promise<void> {
    this.completedGenerations.push(input);
  }

  public async recordGenerationFailed(
    input: RecordOrganizationGenerationRequest & { errorMessage?: string | null },
  ): Promise<void> {
    this.failedGenerations.push(input);
  }

  public async refundCredits(
    input: GrantOrganizationCreditsRequest & { jobId?: string | null },
  ): Promise<unknown> {
    this.refunds.push(input);
    return { monthlyCredits: 0, purchasedCredits: 0, totalCredits: 0, monthlyExpiresAt: null };
  }
}

describe('PageGenerationWorkerService', () => {
  it('claim前のtransport障害ではrendererを呼ばず短縮retryに分類しない', async () => {
    const repository = new FakeExecutionRepository();
    repository.claimError = Object.assign(new Error('private transport detail'), { code: 'ECONNRESET' });
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(repository, new FakePromptBuilder(), new FakePromptCompiler(), new FakeInputImageBuilder(), new FakePlanner(), renderer, new FakeStorage(), new FakeCreditService());
    await expect(service.processJob('job-1')).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(renderer.calls).toHaveLength(0);
  });
  it('明示Hy4 jobはOpenAI rendererを呼ばずfailedにして一度返金する', async () => {
    const repository = new FakeExecutionRepository();
    repository.claimedJob = buildJob({ params: {
      ...buildJob().params,
      image_model: 'hy4-preview',
      provider_model_id: 'hy4-preview',
      provider: 'tencent',
    } });
    const renderer = new FakeRenderer();
    const storage = new FakeStorage();
    const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      repository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      storage,
      credits,
      true,
      undefined,
      undefined,
      undefined,
      'gpt-image-2',
    );

    expect(await service.processJob('job-1')).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(renderer.calls).toEqual([]);
    expect(storage.calls).toEqual([]);
    expect(credits.refunds).toHaveLength(1);
    expect(repository.failureInput?.errorMessage).toContain('confirmed character reference');
  });

  it('2.5 cutoverの旧Web jobは固定snapshot以外の出力を保存せず返金する', async () => {
    const repository = new FakeExecutionRepository();
    const renderer = new FakeRenderer();
    renderer.imageModel = 'gpt-image-2';
    renderer.providerModelId = 'gpt-image-2';
    renderer.provider = 'openai';
    const storage = new FakeStorage();
    const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      repository, new FakePromptBuilder(), new FakePromptCompiler(), new FakeInputImageBuilder(), new FakePlanner(),
      renderer, storage, credits, true, undefined, undefined, undefined, 'gpt-image-2.5-sunburst-2026-09-08',
    );
    expect(await service.processJob('job-1')).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(renderer.calls).toHaveLength(1);
    expect(storage.calls).toEqual([]);
    expect(credits.refunds).toHaveLength(1);
  });

  it('quote対応workerがない場合はproviderを呼ばず失敗・返金する', async () => {
    const repository = new FakeExecutionRepository();
    repository.claimedJob!.params.quote_id = 'quote-1';
    const renderer = new FakeRenderer();
    const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(repository, new FakePromptBuilder(), new FakePromptCompiler(),
      new FakeInputImageBuilder(), new FakePlanner(), renderer, new FakeStorage(), credits);
    expect(await service.processJob('job-1')).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(renderer.calls).toHaveLength(0);
    expect(credits.refunds).toHaveLength(1);
  });

  it('quoteの固定promptと参照を使い現在の可変入力を再読込しない', async () => {
    const repository = new FakeExecutionRepository();
    repository.claimedJob!.params.quote_id = 'quote-1';
    const prompt = new FakePromptBuilder();
    const images = new FakeInputImageBuilder();
    const renderer = new FakeRenderer();
    const fixed = { ...prompt.builtPrompt, draftPrompt: 'approved quote prompt' };
    const service = new PageGenerationWorkerService(repository, prompt, new FakePromptCompiler(), images,
      new FakePlanner(), renderer, new FakeStorage(), new FakeCreditService(), true, undefined, undefined, {
        page: async () => ({ prompt: fixed, inputImages: [] }),
        entity: async () => { throw new Error('Wrong operation'); },
      });
    expect(await service.processJob('job-1')).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(prompt.calls).toHaveLength(0);
    expect(images.calls).toBe(0);
    expect(repository.completionInput?.promptMetadata.draftPrompt).toBe('approved quote prompt');
    expect(renderer.calls[0]?.inputImages).toEqual([]);
  });

  it.each(['reject', 'throw'] as const)('入力snapshot保存が%sの場合はproviderを呼ばずfailedにして一度返金する', async (failure) => {
    const repository = new FakeExecutionRepository();
    repository.snapshotFailure = failure;
    const compiler = new FakePromptCompiler();
    const planner = new FakePlanner();
    const renderer = new FakeRenderer();
    const storage = new FakeStorage();
    const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(repository, new FakePromptBuilder(), compiler,
      new FakeInputImageBuilder(), planner, renderer, storage, credits);

    expect(await service.processJob('job-1')).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(compiler.calls).toBe(0);
    expect(planner.calls).toBe(0);
    expect(renderer.calls).toEqual([]);
    expect(storage.calls).toEqual([]);
    expect(repository.completionInput).toBeNull();
    expect(repository.failureInput?.errorMessage).toBe('Page generation input snapshot could not be persisted');
    expect(credits.refunds).toHaveLength(1);
  });

  it('実画像snapshotの二回目の保存に失敗した場合も画像providerを呼ばず返金する', async () => {
    const repository = new FakeExecutionRepository();
    repository.snapshotFailure = 'reject';
    repository.snapshotFailureWrite = 2;
    const renderer = new FakeRenderer();
    const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(repository, new FakePromptBuilder(), new FakePromptCompiler(),
      new FakeInputImageBuilder(), new FakePlanner(), renderer, new FakeStorage(), credits);
    expect(await service.processJob('job-1')).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(renderer.calls).toEqual([]);
    expect(repository.completionInput).toBeNull();
    expect(credits.refunds).toHaveLength(1);
  });
  it('状態参照がpromptとrendererで一致する場合に実画像の参照情報をsnapshotへ固定する', async () => {
    const executionRepository = new FakeExecutionRepository();
    const promptBuilder = new FakePromptBuilder();
    const reference = {
      entityId: 'entity-1', stateId: 'state-1', refId: 'state-ref-1',
      s3Key: 'saved/user-1/entities/entity-1/states/state-1/state-ref-1.png',
      imageModel: 'gpt-image-2', subjectLabel: 'Aoi / 外傷', modelInputOrder: 1,
    };
    promptBuilder.builtPrompt.inputSnapshot.references = [reference];
    const inputImageBuilder = new FakeInputImageBuilder();
    inputImageBuilder.images = [{
      role: 'entity_reference', label: 'Aoi / 外傷', dataUrl: 'data:image/png;base64,cmVm',
      reference: { ...reference },
    }];
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(
      executionRepository, promptBuilder, new FakePromptCompiler(), inputImageBuilder,
      new FakePlanner(), renderer, new FakeStorage(), new FakeCreditService(),
    );

    await expect(service.processJob('job-1')).resolves.toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(executionRepository.snapshotInputs[1]?.snapshot.references).toEqual([reference]);
    expect(renderer.calls).toHaveLength(1);
  });

  it('状態参照がprompt後に変わった場合にrenderer前に失敗して返金する', async () => {
    const executionRepository = new FakeExecutionRepository();
    const promptBuilder = new FakePromptBuilder();
    promptBuilder.builtPrompt.inputSnapshot.references = [{
      entityId: 'entity-1', stateId: 'state-1', refId: 'state-ref-1',
      s3Key: 'saved/user-1/entities/entity-1/states/state-1/old.png',
      imageModel: 'gpt-image-2', subjectLabel: 'Aoi / 外傷', modelInputOrder: 1,
    }];
    const inputImageBuilder = new FakeInputImageBuilder();
    inputImageBuilder.images = [{
      role: 'entity_reference', label: 'Aoi / 外傷', dataUrl: 'data:image/png;base64,cmVm',
      reference: {
        entityId: 'entity-1', stateId: 'state-1', refId: 'state-ref-2',
        s3Key: 'saved/user-1/entities/entity-1/states/state-1/new.png',
        imageModel: 'gpt-image-2', subjectLabel: 'Aoi / 外傷',
      },
    }];
    const renderer = new FakeRenderer();
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository, promptBuilder, new FakePromptCompiler(), inputImageBuilder,
      new FakePlanner(), renderer, new FakeStorage(), creditService,
    );

    await expect(service.processJob('job-1')).resolves.toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(renderer.calls).toEqual([]);
    expect(creditService.refunds).toHaveLength(1);
  });

  it('受付後に派生状態が割り当てられた場合はpromptと画像生成前に失敗・返金する', async () => {
    const executionRepository = new FakeExecutionRepository();
    const promptBuilder = new FakePromptBuilder();
    const promptCompiler = new FakePromptCompiler();
    const inputImageBuilder = new FakeInputImageBuilder();
    inputImageBuilder.rejectState = true;
    const renderer = new FakeRenderer();
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository,
      promptBuilder,
      promptCompiler,
      inputImageBuilder,
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      creditService,
    );

    await expect(service.processJob('job-1')).resolves.toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(inputImageBuilder.preflightCalls).toBe(1);
    expect(promptBuilder.calls).toEqual([]);
    expect(promptCompiler.calls).toBe(0);
    expect(renderer.calls).toEqual([]);
    expect(executionRepository.failureInput).toMatchObject({ jobId: 'job-1' });
    expect(creditService.refunds).toHaveLength(1);
  });

  it('白黒jobの場合に保存画像の全画素を無彩色にする', async () => {
    const repository = new FakeExecutionRepository();
    repository.claimedJob = buildJob({ params: { ...buildJob().params, render_style: 'monochrome' } });
    const renderer = new FakeRenderer();
    renderer.imageData = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
      raw: { width: 2, height: 1, channels: 3 },
    }).png().toBuffer();
    const storage = new FakeStorage();
    const builder = new FakePromptBuilder();
    const service = new PageGenerationWorkerService(
      repository, builder, new FakePromptCompiler(), new FakeInputImageBuilder(),
      new FakePlanner(), renderer, storage, new FakeCreditService(),
    );

    const result = await service.processJob('job-1');
    const pixels = await sharp(storage.calls[0]?.imageData).raw().toBuffer({ resolveWithObject: true });

    expect(result).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(builder.calls[0]).toMatchObject({ renderStyle: 'monochrome' });
    expect(storage.calls[0]?.mimeType).toBe('image/png');
    for (let offset = 0; offset < pixels.data.length; offset += pixels.info.channels) {
      expect(pixels.data[offset]).toBe(pixels.data[offset + 1]);
      expect(pixels.data[offset + 1]).toBe(pixels.data[offset + 2]);
    }
  });

  it('未知の白黒styleのjobの場合に保存せず失敗・返金する', async () => {
    const repository = new FakeExecutionRepository();
    repository.claimedJob = buildJob({ params: { ...buildJob().params, render_style: 'sepia' } });
    const storage = new FakeStorage();
    const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      repository, new FakePromptBuilder(), new FakePromptCompiler(), new FakeInputImageBuilder(),
      new FakePlanner(), new FakeRenderer(), storage, credits,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(storage.calls).toEqual([]);
    expect(credits.refunds).toHaveLength(1);
  });

  it('白黒変換に失敗した場合に画像を保存せず返金する', async () => {
    const repository = new FakeExecutionRepository();
    repository.claimedJob = buildJob({ params: { ...buildJob().params, render_style: 'monochrome' } });
    const renderer = new FakeRenderer();
    renderer.imageData = Buffer.from('invalid-image-data');
    const storage = new FakeStorage();
    const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      repository, new FakePromptBuilder(), new FakePromptCompiler(), new FakeInputImageBuilder(),
      new FakePlanner(), renderer, storage, credits,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(storage.calls).toEqual([]);
    expect(repository.completionInput).toBeNull();
    expect(credits.refunds).toHaveLength(1);
  });
  it('queued job を processing から completed まで進めて generated_image を保存する', async () => {
    const executionRepository = new FakeExecutionRepository();
    const planner = new FakePlanner();
    const promptBuilder = new FakePromptBuilder();
    const promptCompiler = new FakePromptCompiler();
    const inputImageBuilder = new FakeInputImageBuilder();
    const renderer = new FakeRenderer();
    renderer.providerPromptSha256 = 'provider-prompt-sha';
    renderer.providerPromptBytes = 321;
    const storage = new FakeStorage();
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository,
      promptBuilder,
      promptCompiler,
      inputImageBuilder,
      planner,
      renderer,
      storage,
      creditService,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(planner.calls).toBe(0);
    expect(inputImageBuilder.calls).toBe(1);
    expect(promptBuilder.calls[0]).toMatchObject({
      userId: 'user-1',
      pageId: 'page-1',
      renderStyle: 'color',
    });
    expect(executionRepository.snapshotInputs).toHaveLength(2);
    expect(executionRepository.snapshotInputs[0]).toMatchObject({
      jobId: 'job-1',
      userId: 'user-1',
      snapshot: {
        pageId: 'page-1',
        panelCount: 1,
        panels: [
          {
            order: 1,
            entityNames: ['Aoi'],
            dialogue: [
              {
                speakerName: 'Aoi',
                text: 'Go outside.',
              },
            ],
          },
        ],
      },
    });
    expect(executionRepository.snapshotInputs[1]).toMatchObject({
      jobId: 'job-1',
      userId: 'user-1',
      snapshot: {
        pageId: 'page-1',
        inputImages: [{ role: 'entity_reference', label: 'Aoi' }],
      },
    });
    expect(promptCompiler.calls).toBe(1);
    expect(renderer.calls[0]).toMatchObject({
      pageId: 'page-1',
      requestKind: 'initial',
      generationMode: 'standard',
      prompt: 'page-prompt-compiled',
      quality: 'medium',
      internalPlan: null,
      inputImages: [{ role: 'entity_reference', label: 'Aoi', dataUrl: 'data:image/png;base64,cmVm' }],
    });
    expect(storage.calls[0]?.pageId).toBe('page-1');
    expect(storage.calls[0]?.imageData).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(executionRepository.completionInput).toMatchObject({
      jobId: 'job-1',
      userId: 'user-1',
      pageId: 'page-1',
      generationMode: 'standard',
      requestKind: 'initial',
      providerPromptSha256: 'provider-prompt-sha',
      providerPromptBytes: 321,
      promptMetadata: {
        draftPrompt: 'page-prompt-draft',
        compilerBrief: '[TASK]\npage compiler brief',
        compiledPrompt: 'page-prompt-compiled',
        compiledPromptUsed: true,
        promptCompilerProvider: 'openai',
        compilerModel: 'gpt-5.4-mini',
        compilerPromptVersion: 'page_prompt_v2',
        compilerError: null,
      },
    });
    expect(creditService.refunds).toEqual([]);
  });

  it('thinking job では planner 出力を render に渡す', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = buildJob({
      generationMode: 'thinking',
      params: {
        ...buildJob().params,
        generation_mode: 'thinking',
        requires_planner: true,
      },
    });
    const planner = new FakePlanner();
    const renderer = new FakeRenderer();
    const promptCompiler = new FakePromptCompiler();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      promptCompiler,
      new FakeInputImageBuilder(),
      planner,
      renderer,
      new FakeStorage(),
      new FakeCreditService(),
    );

    await service.processJob('job-1');

    expect(planner.calls).toBe(1);
    expect(renderer.calls[0]?.internalPlan).toBe('planner-output');
    expect(renderer.calls[0]?.prompt).toBe('page-prompt-compiled');
  });

  it('compiler が named style lock を省略した場合は planner と provider の最終 prompt に一度だけ復元する', async () => {
    const requiredStyleLock = 'Named style reference constraint: "AKIRA". Exact required style block.';
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = buildJob({
      generationMode: 'thinking',
      params: {
        ...buildJob().params,
        generation_mode: 'thinking',
        requires_planner: true,
      },
    });
    const promptBuilder = new FakePromptBuilder();
    promptBuilder.builtPrompt = {
      ...promptBuilder.builtPrompt,
      draftPrompt: `page-prompt-draft\n\n${requiredStyleLock}`,
      compilerBrief: `[TASK]\npage compiler brief\n\n[GLOBAL STYLE]\n${requiredStyleLock}\n\n[REFERENCE IMAGE ROLES]\nNo image reference is attached.`,
    };
    const promptCompiler = new FakePromptCompiler();
    promptCompiler.compiledPromptText = 'page-prompt-compiled without named style';
    const planner = new FakePlanner();
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(
      executionRepository,
      promptBuilder,
      promptCompiler,
      new FakeInputImageBuilder(),
      planner,
      renderer,
      new FakeStorage(),
      new FakeCreditService(),
    );

    await service.processJob('job-1');

    const providerPrompt = renderer.calls[0]?.prompt ?? '';
    expect(promptCompiler.calls).toBe(1);
    expect(planner.calls).toBe(1);
    expect(renderer.calls).toHaveLength(1);
    expect(providerPrompt).toBe(`page-prompt-compiled without named style\n\n${requiredStyleLock}`);
    expect(providerPrompt.split(requiredStyleLock).length - 1).toBe(1);
    expect(planner.inputs[0]?.prompt).toBe(providerPrompt);
    expect(executionRepository.completionInput?.promptMetadata.compiledPrompt).toBe(providerPrompt);
    expect(executionRepository.completionInput?.promptMetadata).not.toHaveProperty('requiredStyleLock');
  });

  it('compiler が完全な named style lock を保持した場合は provider prompt に重複させない', async () => {
    const requiredStyleLock = 'Named style reference constraint: "AKIRA". Exact required style block.';
    const executionRepository = new FakeExecutionRepository();
    const promptBuilder = new FakePromptBuilder();
    promptBuilder.builtPrompt = {
      ...promptBuilder.builtPrompt,
      draftPrompt: `page-prompt-draft\n\n${requiredStyleLock}`,
      compilerBrief: `[TASK]\npage compiler brief\n\n[GLOBAL STYLE]\n${requiredStyleLock}\n\n[REFERENCE IMAGE ROLES]\nNo image reference is attached.`,
    };
    const promptCompiler = new FakePromptCompiler();
    promptCompiler.compiledPromptText = `page-prompt-compiled\n\n${requiredStyleLock}`;
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(
      executionRepository,
      promptBuilder,
      promptCompiler,
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      new FakeCreditService(),
    );

    await service.processJob('job-1');

    const providerPrompt = renderer.calls[0]?.prompt ?? '';
    expect(promptCompiler.calls).toBe(1);
    expect(renderer.calls).toHaveLength(1);
    expect(providerPrompt).toBe(`page-prompt-compiled\n\n${requiredStyleLock}`);
    expect(providerPrompt.split(requiredStyleLock).length - 1).toBe(1);
  });

  it('planner 出力が長すぎる場合は短くして render に渡す', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = buildJob({
      generationMode: 'thinking',
      params: {
        ...buildJob().params,
        generation_mode: 'thinking',
        requires_planner: true,
      },
    });
    const planner = new FakePlanner();
    planner.output = 'planner-overflow '.repeat(400).trim();
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      planner,
      renderer,
      new FakeStorage(),
      new FakeCreditService(),
    );

    await service.processJob('job-1');

    expect(renderer.calls[0]?.internalPlan?.length).toBeLessThanOrEqual(1200);
    expect(renderer.calls[0]?.internalPlan).toContain('...');
  });

  it('claim できない job は skip する', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = null;
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      new FakeRenderer(),
      new FakeStorage(),
      new FakeCreditService(),
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'skipped', reason: 'Page generation job no longer exists' });
  });

  it('claim できないが processing の page job は SQS 再試行にする', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = null;
    executionRepository.existingJob = buildJob({ status: 'processing' });
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      new FakeRenderer(),
      new FakeStorage(),
      new FakeCreditService(),
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({
      status: 'retry',
      reason: 'Page generation job is already processing',
    });
    expect(executionRepository.completionInput).toBeNull();
    expect(executionRepository.failureInput).toBeNull();
  });

  it('page generation の進捗 heartbeat を processing job に保存する', async () => {
    const executionRepository = new FakeExecutionRepository();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      new FakeRenderer(),
      new FakeStorage(),
      new FakeCreditService(),
    );

    await service.processJob('job-1');

    expect(executionRepository.progressInputs.map((input) => input.message)).toEqual([
      'Building page prompt.',
      'Compiling page prompt.',
      'Preparing reference images.',
      'Checking page scene consistency before generation.',
      'Requesting page image from image model.',
      'Storing generated page image.',
      'Saving generated page result.',
    ]);
    expect(executionRepository.progressInputs[0]).toMatchObject({
      jobId: 'job-1',
      userId: 'user-1',
    });
  });

  it('params が壊れている時は復旧情報付きで failed にして refund する', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = buildJob({
      params: {
        page_id: 'page-1',
        request_kind: 'broken',
        generation_mode: 'standard',
        quality: 'medium',
        requires_planner: false,
        previous_page_status: 'editing',
        previous_generation_mode: null,
      } as GenerationJob['params'],
    });
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      new FakeRenderer(),
      new FakeStorage(),
      creditService,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(executionRepository.failureInput).toMatchObject({
      pageId: 'page-1',
      previousStatus: 'editing',
      previousGenerationMode: null,
      errorMessage: 'Page generation job params are invalid',
    });
    expect(creditService.refunds).toHaveLength(1);
  });

  it('agent marker が壊れている時は provider を呼ばず failed にして refund する', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = buildJob({
      params: { ...buildJob().params, agent_candidate: { target_type: 'page' } },
    });
    const renderer = new FakeRenderer();
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository,new FakePromptBuilder(),new FakePromptCompiler(),new FakeInputImageBuilder(),new FakePlanner(),renderer,new FakeStorage(),creditService,
    );

    await expect(service.processJob('job-1')).resolves.toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(renderer.calls).toEqual([]);
    expect(executionRepository.failureInput?.errorMessage).toBe('Invalid agent candidate marker');
    expect(creditService.refunds).toHaveLength(1);
  });

  it('agentの20MB保存referenceはpage provider投入時だけ5MB以下のMIME一致画像へ正規化する', async () => {
    const repository = new FakeExecutionRepository();
    const pageId='00000000-0000-4000-8000-000000000001';
    const referenceId='00000000-0000-4000-8000-000000000002';
    const raster=await sharp({create:{width:64,height:64,channels:3,background:'#0f0'}}).png().toBuffer();
    const original=Buffer.concat([raster,Buffer.alloc(OPENAI_INPUT_IMAGE_MAX_BYTES)]);
    repository.claimedJob=buildJob({params:{...buildJob().params,page_id:pageId,
      agent_candidate:{artifact_id:'00000000-0000-4000-8000-000000000003',chat_id:'00000000-0000-4000-8000-000000000004',
        run_id:'00000000-0000-4000-8000-000000000005',step_id:'00000000-0000-4000-8000-000000000006',
        work_id:'00000000-0000-4000-8000-000000000007',target_type:'page',target_id:pageId,target_revision:'1',
        source_artifact_ids:[referenceId],regeneration_count:0},
      agent_generation_input:{version:1,instructions:'approved',references:[{artifact_id:referenceId,purpose:'result',
        s3_key:'saved/reference.png',mime_type:'image/png',size_bytes:original.length,subject_entity_id:null,
        image_model:null,provider_model_id:null,provider:null}]}}});
    const renderer=new FakeRenderer();
    const loader={loadByS3Key:async()=>({imageData:original,mimeType:'image/png' as const})};
    const service=new PageGenerationWorkerService(repository,new FakePromptBuilder(),new FakePromptCompiler(),
      new FakeInputImageBuilder(),new FakePlanner(),renderer,new FakeStorage(),new FakeCreditService(),true,
      undefined,undefined,undefined,undefined,undefined,loader);

    await expect(service.processJob('job-1')).resolves.toEqual({status:'processed',jobStatus:'failed'});
    const dataUrl=renderer.calls[0]?.inputImages.find((image)=>image.label.startsWith('Agent '))?.dataUrl;
    expect(dataUrl).toMatch(/^data:image\/webp;base64,/);
    expect(Buffer.from(dataUrl!.split(',')[1]!,'base64').length).toBeLessThanOrEqual(OPENAI_INPUT_IMAGE_MAX_BYTES);
  });

  // Regression design: the provider contract gives the generated layout guide
  // final authority by position. Agent references may replace official entity
  // references, but must never follow or data-URL-deduplicate away that guide.
  it('agent参照を合流しても保持対象の公式参照・agent参照・layout guide最終の順にし同一画像ではguideを残す', async () => {
    const repository = new FakeExecutionRepository();
    const pageId='00000000-0000-4000-8000-000000000101';
    const replacedEntityId='00000000-0000-4000-8000-000000000102';
    const retainedEntityId='00000000-0000-4000-8000-000000000103';
    const explicitId='00000000-0000-4000-8000-000000000104';
    const duplicateId='00000000-0000-4000-8000-000000000105';
    const guide=await sharp({create:{width:16,height:16,channels:3,background:'#fff'}}).png().toBuffer();
    const explicit=await sharp({create:{width:16,height:16,channels:3,background:'#f00'}}).png().toBuffer();
    const guideUrl=`data:image/png;base64,${guide.toString('base64')}`;
    repository.claimedJob=buildJob({params:{...buildJob().params,page_id:pageId,
      agent_candidate:{artifact_id:'00000000-0000-4000-8000-000000000106',chat_id:'00000000-0000-4000-8000-000000000107',
        run_id:'00000000-0000-4000-8000-000000000108',step_id:'00000000-0000-4000-8000-000000000109',
        work_id:'00000000-0000-4000-8000-000000000110',target_type:'page',target_id:pageId,target_revision:'1',
        source_artifact_ids:[explicitId,duplicateId],regeneration_count:0},
      agent_generation_input:{version:1,instructions:'approved',references:[
        {artifact_id:explicitId,purpose:'character',s3_key:'saved/explicit.png',mime_type:'image/png',size_bytes:explicit.length,
          subject_entity_id:replacedEntityId,image_model:null,provider_model_id:null,provider:null},
        {artifact_id:duplicateId,purpose:'composition',s3_key:'saved/guide-copy.png',mime_type:'image/png',size_bytes:guide.length,
          subject_entity_id:null,image_model:null,provider_model_id:null,provider:null},
      ]}}});
    const imageBuilder=new FakeInputImageBuilder();
    const replacedOfficial={entityId:replacedEntityId,stateId:null,refId:'00000000-0000-4000-8000-000000000111',
      s3Key:'saved/replaced.png',imageModel:null,subjectLabel:'replaced official',modelInputOrder:1};
    const retainedOfficial={entityId:retainedEntityId,stateId:null,refId:'00000000-0000-4000-8000-000000000112',
      s3Key:'saved/retained.png',imageModel:null,subjectLabel:'retained official',modelInputOrder:2};
    imageBuilder.images=[
      {role:'entity_reference',label:'replaced official',dataUrl:'data:image/png;base64,cmVwbGFjZWQ=',reference:replacedOfficial},
      {role:'entity_reference',label:'retained official',dataUrl:'data:image/png;base64,cmV0YWluZWQ=',reference:retainedOfficial},
      {role:'layout_reference',label:'page-layout-reference',dataUrl:guideUrl},
    ];
    const promptBuilder=new FakePromptBuilder();
    promptBuilder.builtPrompt={...promptBuilder.builtPrompt,layoutControl:{version:'page_layout_v1',source:'custom',templateId:null,
      frames:[],detailedInstruction:'one panel',finalSuffix:'preserve layout'},inputSnapshot:{
        ...promptBuilder.builtPrompt.inputSnapshot,references:[replacedOfficial,retainedOfficial],
      }};
    const renderer=new FakeRenderer();
    const auditor=new FakeSceneAuditor();
    const loader={loadByS3Key:async(key:string)=>key==='saved/explicit.png'
      ? {imageData:explicit,mimeType:'image/png' as const}:{imageData:guide,mimeType:'image/png' as const}};
    const candidateStorage={
      store:async()=>({s3Key:'saved/candidate.png',thumbnailS3Key:'saved/candidate-thumbnail.png'}),
      signedUrl:async()=> 'https://cdn.lyra.test/candidate.png',
    };
    const service=new PageGenerationWorkerService(repository,promptBuilder,new FakePromptCompiler(),imageBuilder,new FakePlanner(),renderer,
      new FakeStorage(),new FakeCreditService(),true,undefined,undefined,undefined,undefined,auditor,loader,candidateStorage);

    await expect(service.processJob('job-1')).resolves.toEqual({status:'processed',jobStatus:'completed'});
    expect(renderer.calls).toHaveLength(1);
    expect(renderer.calls[0]?.inputImages.map((image)=>({role:image.role,label:image.label}))).toEqual([
      {role:'entity_reference',label:'retained official'},
      {role:'entity_reference',label:'replaced official'},
      {role:'layout_reference',label:'page-layout-reference'},
    ]);
    expect(renderer.calls[0]?.inputImages.at(-1)?.dataUrl).toBe(guideUrl);
    expect(repository.snapshotInputs[1]?.snapshot.references).toEqual([
      {...retainedOfficial,modelInputOrder:1},
      {entityId:replacedEntityId,stateId:null,refId:explicitId,s3Key:'saved/explicit.png',imageModel:null,
        providerModelId:null,provider:null,subjectLabel:'replaced official',modelInputOrder:2},
    ]);
    expect(auditor.inputs[0]?.inputSnapshot).toEqual(repository.snapshotInputs[1]?.snapshot);
    expect(auditor.inputs[0]?.inputImages).toBe(renderer.calls[0]?.inputImages);
    expect(renderer.calls[0]?.prompt).toContain('Trusted effective input image roles');
    expect(renderer.calls[0]?.prompt).toContain('Image 2: "replaced official" [entity_reference]');
  });

  it('agent overlay前の公式参照がfrozen snapshotと違う場合はsource読込とproviderの前に失敗する', async () => {
    const repository=new FakeExecutionRepository();
    const pageId='00000000-0000-4000-8000-000000000121';
    const entityId='00000000-0000-4000-8000-000000000122';
    const artifactId='00000000-0000-4000-8000-000000000123';
    repository.claimedJob=buildJob({params:{...buildJob().params,page_id:pageId,
      agent_candidate:{artifact_id:'00000000-0000-4000-8000-000000000124',chat_id:'00000000-0000-4000-8000-000000000125',
        run_id:'00000000-0000-4000-8000-000000000126',step_id:'00000000-0000-4000-8000-000000000127',
        work_id:'00000000-0000-4000-8000-000000000128',target_type:'page',target_id:pageId,target_revision:'1',
        source_artifact_ids:[artifactId],regeneration_count:0},agent_generation_input:{version:1,instructions:'approved',references:[{
          artifact_id:artifactId,purpose:'character',s3_key:'saved/agent.png',mime_type:'image/png',size_bytes:8,
          subject_entity_id:entityId,image_model:null,provider_model_id:null,provider:null,
        }]}}});
    const frozen={entityId,stateId:null,refId:'00000000-0000-4000-8000-000000000129',s3Key:'saved/official-old.png',
      imageModel:null,subjectLabel:'Aoi',modelInputOrder:1};
    const promptBuilder=new FakePromptBuilder();
    promptBuilder.builtPrompt={...promptBuilder.builtPrompt,inputSnapshot:{...promptBuilder.builtPrompt.inputSnapshot,references:[frozen]}};
    const imageBuilder=new FakeInputImageBuilder();
    imageBuilder.images=[{role:'entity_reference',label:'Aoi',dataUrl:'data:image/png;base64,cmVm',reference:{
      ...frozen,s3Key:'saved/official-new.png',
    }}];
    const renderer=new FakeRenderer();
    const credits=new FakeCreditService();
    const loadByS3Key=vi.fn(async()=>({imageData:Buffer.from('unused'),mimeType:'image/png' as const}));
    const service=new PageGenerationWorkerService(repository,promptBuilder,new FakePromptCompiler(),imageBuilder,new FakePlanner(),renderer,
      new FakeStorage(),credits,true,undefined,undefined,undefined,undefined,undefined,{loadByS3Key});

    await expect(service.processJob('job-1')).resolves.toEqual({status:'processed',jobStatus:'failed'});
    expect(loadByS3Key).not.toHaveBeenCalled();
    expect(renderer.calls).toEqual([]);
    expect(credits.refunds).toHaveLength(1);
  });

  it('render 失敗時は job failed と page state restore にして refund する', async () => {
    const executionRepository = new FakeExecutionRepository();
    const renderer = new FakeRenderer();
    renderer.shouldFail = true;
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      creditService,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(executionRepository.failureInput).toMatchObject({
      jobId: 'job-1',
      userId: 'user-1',
      errorMessage: 'renderer unavailable',
      pageId: 'page-1',
      previousStatus: 'designing',
      previousGenerationMode: null,
    });
    expect(executionRepository.snapshotInputs).toHaveLength(2);
    expect(executionRepository.snapshotInputs[1]?.snapshot.inputImages).toEqual([
      { role: 'entity_reference', label: 'Aoi' },
    ]);
    expect(creditService.refunds[0]).toMatchObject({
      userId: 'user-1',
      amount: 10,
      description: 'Refund for failed page generation job',
      jobId: 'job-1',
    });
    expect(renderer.calls).toHaveLength(2);
  });

  it('最初の画像provider失敗だけを同じjob内で一度再試行して単一課金のまま完了する', async () => {
    const executionRepository = new FakeExecutionRepository();
    const renderer = new FakeRenderer();
    renderer.failuresRemaining = 1;
    const storage = new FakeStorage();
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository, new FakePromptBuilder(), new FakePromptCompiler(),
      new FakeInputImageBuilder(), new FakePlanner(), renderer, storage, creditService,
    );

    expect(await service.processJob('job-1')).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(renderer.calls).toHaveLength(2);
    expect(storage.calls).toHaveLength(1);
    expect(executionRepository.failureInput).toBeNull();
    expect(creditService.refunds).toEqual([]);
  });

  it('creditCost が 0 の failed job は refund を呼ばない', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = buildJob({ creditCost: 0 });
    const renderer = new FakeRenderer();
    renderer.shouldFail = true;
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      creditService,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(executionRepository.failureInput?.errorMessage).toBe('renderer unavailable');
    expect(creditService.refunds).toEqual([]);
  });

  it('completion 保存失敗時も failed に戻して refund する', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.shouldFailCompletion = true;
    const creditService = new FakeCreditService();
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      creditService,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(executionRepository.failureInput?.errorMessage).toBe('Failed to persist generated page image');
    expect(creditService.refunds).toHaveLength(1);
    expect(renderer.calls).toHaveLength(1);
  });

  it('compiler の設定系失敗時は draft prompt に fallback する', async () => {
    const executionRepository = new FakeExecutionRepository();
    const requiredStyleLock = 'Named style reference constraint: "AKIRA". Exact required style block.';
    const promptBuilder = new FakePromptBuilder();
    promptBuilder.builtPrompt = {
      ...promptBuilder.builtPrompt,
      draftPrompt: `page-prompt-draft\n\n${requiredStyleLock}`,
      compilerBrief: `[TASK]\npage compiler brief\n\n[GLOBAL STYLE]\n${requiredStyleLock}\n\n[REFERENCE IMAGE ROLES]\nNo image reference is attached.`,
    };
    const promptCompiler = new FakePromptCompiler();
    promptCompiler.shouldFail = true;
    promptCompiler.failWithConfigurationError = true;
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(
      executionRepository,
      promptBuilder,
      promptCompiler,
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      new FakeCreditService(),
    );

    await service.processJob('job-1');

    expect(renderer.calls[0]?.prompt).toBe(`page-prompt-draft\n\n${requiredStyleLock}`);
    expect((renderer.calls[0]?.prompt ?? '').split(requiredStyleLock).length - 1).toBe(1);
    expect(executionRepository.completionInput?.promptMetadata).toMatchObject({
      compiledPrompt: `page-prompt-draft\n\n${requiredStyleLock}`,
      compiledPromptUsed: false,
      promptCompilerProvider: 'none',
      compilerModel: null,
      compilerPromptVersion: null,
      compilerError: 'compiler unavailable',
    });
  });

  it('compiler の予期しない失敗は fallback せず job failed にする', async () => {
    const executionRepository = new FakeExecutionRepository();
    const promptCompiler = new FakePromptCompiler();
    promptCompiler.shouldFail = true;
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      promptCompiler,
      new FakeInputImageBuilder(),
      new FakePlanner(),
      new FakeRenderer(),
      new FakeStorage(),
      new FakeCreditService(),
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(executionRepository.failureInput?.errorMessage).toBe('compiler unavailable');
    expect(executionRepository.completionInput).toBeNull();
  });

  it('required dialogue lock がある場合は prompt compiler を呼ばず draft prompt を使う', async () => {
    const executionRepository = new FakeExecutionRepository();
    const promptBuilder = new FakePromptBuilder();
    promptBuilder.builtPrompt = {
      workId: 'work-1',
      draftPrompt: 'page-prompt-draft with Emil: "外に出よう。"',
      compilerBrief: [
        '[TASK]',
        'page compiler brief',
        '[PANEL INSTRUCTIONS]',
        '- Dialogue lock: Dialogue lock for panel 4: line 1 must stay assigned to Emil exactly as written: "外に出よう。". Do not omit, paraphrase, merge, split, or reassign these lines.',
      ].join('\n'),
      inputSnapshot: buildInputSnapshot(),
    };
    const promptCompiler = new FakePromptCompiler();
    promptCompiler.compiledPromptText = 'page-prompt-compiled without the authored line';
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(
      executionRepository,
      promptBuilder,
      promptCompiler,
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      new FakeCreditService(),
    );

    await service.processJob('job-1');

    expect(promptCompiler.calls).toBe(0);
    expect(renderer.calls[0]?.prompt).toBe('page-prompt-draft with Emil: "外に出よう。"');
    expect(executionRepository.completionInput?.promptMetadata).toMatchObject({
      compiledPrompt: 'page-prompt-draft with Emil: "外に出よう。"',
      compiledPromptUsed: false,
      promptCompilerProvider: 'none',
      compilerModel: null,
      compilerPromptVersion: null,
    });
    expect(executionRepository.completionInput?.promptMetadata.compilerError).toContain(
      'Page prompt compiler skipped because deterministic panel locks are present',
    );
  });

  it('required visual lock がある場合は prompt compiler を呼ばず draft prompt を使う', async () => {
    const executionRepository = new FakeExecutionRepository();
    const requiredStyleLock = 'Named style reference constraint: "AKIRA". Exact required style block.';
    const promptBuilder = new FakePromptBuilder();
    promptBuilder.builtPrompt = {
      workId: 'work-1',
      draftPrompt: `page-prompt-draft with Aki and Rin on the rooftop in a wide front shot\n\n${requiredStyleLock}`,
      compilerBrief: [
        '[TASK]',
        'page compiler brief',
        '',
        '[GLOBAL STYLE]',
        requiredStyleLock,
        '',
        '[REFERENCE IMAGE ROLES]',
        'No image reference is attached.',
        '',
        '[PANEL INSTRUCTIONS]',
        '- Visual lock: Visual lock for panel 1: subjects=Aki|Rin; shot=wide; angle=front; background cue="school rooftop at night".',
      ].join('\n'),
      inputSnapshot: buildInputSnapshot(),
    };
    const promptCompiler = new FakePromptCompiler();
    promptCompiler.compiledPromptText = 'page-prompt-compiled focusing on Aki only in close-up';
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(
      executionRepository,
      promptBuilder,
      promptCompiler,
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      new FakeCreditService(),
    );

    await service.processJob('job-1');

    expect(promptCompiler.calls).toBe(0);
    expect(renderer.calls[0]?.prompt).toBe(
      `page-prompt-draft with Aki and Rin on the rooftop in a wide front shot\n\n${requiredStyleLock}`,
    );
    expect((renderer.calls[0]?.prompt ?? '').split(requiredStyleLock).length - 1).toBe(1);
    expect(executionRepository.completionInput?.promptMetadata).toMatchObject({
      compiledPrompt: `page-prompt-draft with Aki and Rin on the rooftop in a wide front shot\n\n${requiredStyleLock}`,
      compiledPromptUsed: false,
      promptCompilerProvider: 'none',
      compilerModel: null,
      compilerPromptVersion: null,
    });
    expect(executionRepository.completionInput?.promptMetadata.compilerError).toContain(
      'Page prompt compiler skipped because deterministic panel locks are present',
    );
  });

  it('prompt compiler の設定エラーを保存するときは機密値を伏せる', async () => {
    const executionRepository = new FakeExecutionRepository();
    const promptCompiler = new FakePromptCompiler();
    promptCompiler.shouldFail = true;
    promptCompiler.failWithConfigurationError = true;
    const fakeApiKey = ['sk', 'test-secret'].join('-');
    promptCompiler.configurationErrorMessage = `compiler failed Authorization: Bearer ${fakeApiKey} ${'x'.repeat(600)}`;
    const renderer = new FakeRenderer();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      promptCompiler,
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      new FakeCreditService(),
    );

    await service.processJob('job-1');

    expect(renderer.calls[0]?.prompt).toBe('page-prompt-draft');
    const compilerError = executionRepository.completionInput?.promptMetadata.compilerError;
    expect(compilerError).toContain('Bearer [redacted]');
    expect(compilerError).not.toContain(fakeApiKey);
    expect(compilerError?.length).toBeLessThanOrEqual(300);
  });

  it('返金が失敗した場合でもpage generation jobはfailedへ進めてSQS再試行にしない', async () => {
    const executionRepository = new FakeExecutionRepository();
    const renderer = new FakeRenderer();
    renderer.shouldFail = true;
    const creditService = new FakeCreditService();
    creditService.shouldFailRefund = true;
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      creditService,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(creditService.refunds[0]).toMatchObject({
      userId: 'user-1',
      amount: 10,
      jobId: 'job-1',
    });
    expect(executionRepository.failureInput).toMatchObject({
      jobId: 'job-1',
      userId: 'user-1',
      errorMessage: 'renderer unavailable',
    });
  });

  it('failed 更新が0件なら既にterminal化されたjobとしてrefundせずSQS再試行を要求しない', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.failureResult = false;
    const renderer = new FakeRenderer();
    renderer.shouldFail = true;
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      creditService,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(creditService.refunds).toEqual([]);
    expect(executionRepository.failureInput).toMatchObject({
      jobId: 'job-1',
      userId: 'user-1',
      errorMessage: 'renderer unavailable',
    });
  });

  it('renderer returns empty image data then job fails before storage and refunds', async () => {
    const executionRepository = new FakeExecutionRepository();
    const renderer = new FakeRenderer();
    renderer.imageData = Buffer.alloc(0);
    const storage = new FakeStorage();
    const creditService = new FakeCreditService();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      storage,
      creditService,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(storage.calls).toEqual([]);
    expect(executionRepository.completionInput).toBeNull();
    expect(executionRepository.failureInput).toMatchObject({
      jobId: 'job-1',
      userId: 'user-1',
      errorMessage: 'Page image renderer returned empty image data',
      pageId: 'page-1',
      previousStatus: 'designing',
      previousGenerationMode: null,
    });
    expect(creditService.refunds[0]).toMatchObject({
      userId: 'user-1',
      amount: 10,
      description: 'Refund for failed page generation job',
      jobId: 'job-1',
    });
  });

  it('法人ページ生成の完了を組織利用履歴へ記録する', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = buildJob({ organizationId: 'org-1' });
    const organizationService = new FakeOrganizationService();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      new FakeRenderer(),
      new FakeStorage(),
      new FakeCreditService(),
      true,
      organizationService as unknown as OrganizationServicePort,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'completed' });
    expect(organizationService.completedGenerations).toEqual([
      expect.objectContaining({
        organizationId: 'org-1',
        userId: 'user-1',
        workId: 'work-1',
        jobId: 'job-1',
        generationType: 'page_generate',
        metadata: expect.objectContaining({
          page_id: 'page-1',
          request_kind: 'initial',
          generation_mode: 'standard',
          quality: 'medium',
          openai_request_id: 'openai-1',
          cost_usd: 0.07,
        }),
      }),
    ]);
  });

  it('法人ページ生成の失敗は個人残高ではなく組織残高へ返金して監査する', async () => {
    const executionRepository = new FakeExecutionRepository();
    executionRepository.claimedJob = buildJob({ organizationId: 'org-1' });
    const renderer = new FakeRenderer();
    renderer.shouldFail = true;
    const creditService = new FakeCreditService();
    const organizationService = new FakeOrganizationService();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      new FakeStorage(),
      creditService,
      true,
      organizationService as unknown as OrganizationServicePort,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'failed' });
    expect(creditService.refunds).toEqual([]);
    expect(organizationService.refunds).toEqual([
      expect.objectContaining({
        organizationId: 'org-1',
        actorUserId: 'user-1',
        amount: 10,
        jobId: 'job-1',
      }),
    ]);
    expect(organizationService.failedGenerations).toEqual([
      expect.objectContaining({
        organizationId: 'org-1',
        userId: 'user-1',
        workId: 'work-1',
        jobId: 'job-1',
        generationType: 'page_generate',
        errorMessage: 'renderer unavailable',
        metadata: expect.objectContaining({
          page_id: 'page-1',
          work_id: 'work-1',
        }),
      }),
    ]);
  });

  it('render中の停止要求はstorage前にcancelledへ確定し、failed/refundを重ねない', async () => {
    const executionRepository = new FakeExecutionRepository();
    const renderer = new FakeRenderer();
    const storage = new FakeStorage();
    const creditService = new FakeCreditService();
    const cancellationControl = new FakeCancellationControl();
    renderer.onRender = () => {
      cancellationControl.cancellationRequested = true;
    };
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      renderer,
      storage,
      creditService,
      true,
      undefined,
      cancellationControl,
    );

    const result = await service.processJob('job-1');

    expect(result).toEqual({ status: 'processed', jobStatus: 'cancelled' });
    expect(renderer.calls).toHaveLength(1);
    expect(storage.calls).toEqual([]);
    expect(executionRepository.failureInput).toBeNull();
    expect(creditService.refunds).toEqual([]);
  });

  it('停止要求なしではcommit gateを先に確定してからstorageと完了保存を行う', async () => {
    const cancellationControl = new FakeCancellationControl();
    const storage = new FakeStorage();
    const executionRepository = new FakeExecutionRepository();
    const service = new PageGenerationWorkerService(
      executionRepository,
      new FakePromptBuilder(),
      new FakePromptCompiler(),
      new FakeInputImageBuilder(),
      new FakePlanner(),
      new FakeRenderer(),
      storage,
      new FakeCreditService(),
      true,
      undefined,
      cancellationControl,
    );

    const result = await service.processJob('job-1');

    expect(result.jobStatus).toBe('completed');
    expect(cancellationControl.beginCommitCalls).toBe(1);
    expect(storage.calls).toHaveLength(1);
    expect(executionRepository.completionInput).not.toBeNull();
  });
});

function buildInputSnapshot(): PageGenerationInputSnapshot {
  return {
    pageId: 'page-1',
    requestKind: 'initial',
    generationMode: 'standard',
    panelCount: 1,
    panels: [
      {
        panelId: 'panel-1',
        order: 1,
        entityIds: ['entity-1'],
        entityNames: ['Aoi'],
        dialogue: [
          {
            entityId: 'entity-1',
            speakerName: 'Aoi',
            type: 'speech',
            position: 'top',
            text: 'Go outside.',
          },
        ],
      },
    ],
  };
}

describe('生成前の場面整合性監査', () => {
  it.each([false, true])('監査出力不正の後に再監査し描画が失敗=%sでも合計2試行を超えない', async (imageFails) => {
    const auditor = new FakeSceneAuditor();
    auditor.onAudit = () => {
      auditor.result = auditor.inputs.length === 1
        ? { verdict: 'guidance', directives: [{ panelOrder: 1, kind: 'appearance', entityIds: ['foreign-entity'] }] }
        : { verdict: 'pass', directives: [] };
    };
    const renderer = new FakeRenderer();
    renderer.failuresRemaining = imageFails ? 1 : 0;
    const credits = new FakeCreditService();
    const storage = new FakeStorage();
    const service = new PageGenerationWorkerService(new FakeExecutionRepository(), new FakePromptBuilder(), new FakePromptCompiler(),
      new FakeInputImageBuilder(), new FakePlanner(), renderer, storage, credits, true,
      undefined, undefined, undefined, undefined, auditor);
    expect((await service.processJob('job-1')).jobStatus).toBe(imageFails ? 'failed' : 'completed');
    expect(auditor.inputs).toHaveLength(2);
    expect(renderer.calls).toHaveLength(1);
    expect(storage.calls).toHaveLength(imageFails ? 0 : 1);
    expect(credits.refunds).toHaveLength(imageFails ? 1 : 0);
  });

  it('描画だけ失敗した場合は成功済み監査を再実行せず2回目の描画へ使う', async () => {
    const auditor = new FakeSceneAuditor();
    const renderer = new FakeRenderer(); renderer.failuresRemaining = 1;
    const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(new FakeExecutionRepository(), new FakePromptBuilder(), new FakePromptCompiler(),
      new FakeInputImageBuilder(), new FakePlanner(), renderer, new FakeStorage(), credits, true,
      undefined, undefined, undefined, undefined, auditor);
    expect((await service.processJob('job-1')).jobStatus).toBe('completed');
    expect(auditor.inputs).toHaveLength(1);
    expect(renderer.calls).toHaveLength(2);
    expect(credits.refunds).toHaveLength(0);
  });
  it.each([false, true])('planner指定が%sの場合にも描画前に一度だけ監査し完成画像を渡さない', async (requiresPlanner) => {
    const repository = new FakeExecutionRepository();
    repository.claimedJob = buildJob({ params: { ...buildJob().params, requires_planner: requiresPlanner } });
    if (requiresPlanner) {
      repository.claimedJob.generationMode = 'thinking';
      repository.claimedJob.params.generation_mode = 'thinking';
    }
    const auditor = new FakeSceneAuditor();
    const renderer = new FakeRenderer();
    const images = new FakeInputImageBuilder();
    const planner = new FakePlanner();
    auditor.onAudit = () => { expect(renderer.calls).toHaveLength(0); };
    const service = new PageGenerationWorkerService(repository, new FakePromptBuilder(), new FakePromptCompiler(),
      images, planner, renderer, new FakeStorage(), new FakeCreditService(), true,
      undefined, undefined, undefined, undefined, auditor);

    expect((await service.processJob('job-1')).jobStatus).toBe('completed');
    expect(auditor.inputs).toHaveLength(1);
    expect(auditor.inputs[0]?.inputImages).toBe(images.images);
    expect(auditor.inputs[0]?.internalPlan).toBe(requiresPlanner ? 'planner-output' : null);
    expect(auditor.inputs[0]).not.toHaveProperty('imageData');
    expect(renderer.calls).toHaveLength(1);
    expect(renderer.calls[0]?.sceneGuidance).toMatch(/panel 1/iu);
    expect(renderer.calls[0]?.sceneGuidance).toContain('Aoi');
    expect(repository.snapshotInputs.at(-1)?.snapshot.sceneAudit?.verdict).toBe('guidance');
  });

  it('監査が完了できない場合に描画と画像保存をせず既存経路で返金する', async () => {
    const repository = new FakeExecutionRepository();
    const auditor = new FakeSceneAuditor(); auditor.shouldFail = true;
    const renderer = new FakeRenderer(); const storage = new FakeStorage(); const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(repository, new FakePromptBuilder(), new FakePromptCompiler(),
      new FakeInputImageBuilder(), new FakePlanner(), renderer, storage, credits, true,
      undefined, undefined, undefined, undefined, auditor);
    expect((await service.processJob('job-1')).jobStatus).toBe('failed');
    expect(renderer.calls).toHaveLength(0); expect(storage.calls).toHaveLength(0);
    expect(credits.refunds).toHaveLength(1);
  });

  it('監査が未割当の人物を対象に返した場合に描画前に拒否する', async () => {
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const auditor = new FakeSceneAuditor();
    auditor.result = { verdict: 'guidance', directives: [{ panelOrder: 1, kind: 'appearance', entityIds: ['foreign-entity'] }] };
    const renderer = new FakeRenderer(); const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(new FakeExecutionRepository(), new FakePromptBuilder(), new FakePromptCompiler(),
      new FakeInputImageBuilder(), new FakePlanner(), renderer, new FakeStorage(), credits, true,
      undefined, undefined, undefined, undefined, auditor);
    expect((await service.processJob('job-1')).jobStatus).toBe('failed');
    expect(renderer.calls).toHaveLength(0); expect(credits.refunds).toHaveLength(1);
    expect(diagnostic).toHaveBeenCalledWith('page_generation_failed', {
      jobId: 'job-1', stage: 'scene_audit', reason: 'scene_audit_unassigned_entity', errorType: 'validation',
    });
    diagnostic.mockRestore();
  });

  it('監査中に取消された場合に描画も二重返金もしない', async () => {
    const auditor = new FakeSceneAuditor(); const cancel = new FakeCancellationControl();
    auditor.onAudit = () => { cancel.cancellationRequested = true; };
    const renderer = new FakeRenderer(); const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(new FakeExecutionRepository(), new FakePromptBuilder(), new FakePromptCompiler(),
      new FakeInputImageBuilder(), new FakePlanner(), renderer, new FakeStorage(), credits, true,
      undefined, cancel, undefined, undefined, auditor);
    expect((await service.processJob('job-1')).jobStatus).toBe('cancelled');
    expect(renderer.calls).toHaveLength(0); expect(credits.refunds).toHaveLength(0);
  });

  it('凍結quoteの場合に保存後の下書きを再読込せず同じ参照配列を監査と描画へ渡す', async () => {
    const repository = new FakeExecutionRepository();
    repository.claimedJob = buildJob({ params: { ...buildJob().params, quote_id: 'quote-1' } });
    const builder = new FakePromptBuilder();
    const frozen = { ...builder.builtPrompt, draftPrompt: 'frozen authored scene' };
    const images = new FakeInputImageBuilder(); const frozenImages = [...images.images];
    const auditor = new FakeSceneAuditor(); const renderer = new FakeRenderer();
    const quoted = { page: async () => ({ prompt: frozen, inputImages: frozenImages }),
      entity: async (): Promise<never> => { throw new Error('not an entity job'); } };
    const service = new PageGenerationWorkerService(repository, builder, new FakePromptCompiler(), images,
      new FakePlanner(), renderer, new FakeStorage(), new FakeCreditService(), true,
      undefined, undefined, quoted, undefined, auditor);
    expect((await service.processJob('job-1')).jobStatus).toBe('completed');
    expect(builder.calls).toHaveLength(0); expect(images.calls).toBe(0);
    expect(auditor.inputs[0]?.inputImages).toBe(frozenImages);
    expect(auditor.inputs[0]?.compilerBrief).toBe(frozen.compilerBrief);
    expect(renderer.calls[0]?.inputImages).toBe(frozenImages);
    expect(frozen.draftPrompt).toBe('frozen authored scene');
  });

  it('監査結果の保存中に取消された場合にも画像生成へ進まず二重返金しない', async () => {
    const repository = new FakeExecutionRepository();
    const cancel = new FakeCancellationControl();
    repository.onSnapshotSave = (input) => {
      if (input.snapshot.sceneAudit !== undefined) cancel.cancellationRequested = true;
    };
    const auditor = new FakeSceneAuditor();
    const renderer = new FakeRenderer();
    const credits = new FakeCreditService();
    const service = new PageGenerationWorkerService(repository, new FakePromptBuilder(), new FakePromptCompiler(),
      new FakeInputImageBuilder(), new FakePlanner(), renderer, new FakeStorage(), credits, true,
      undefined, cancel, undefined, undefined, auditor);
    expect((await service.processJob('job-1')).jobStatus).toBe('cancelled');
    expect(auditor.inputs).toHaveLength(1);
    expect(renderer.calls).toHaveLength(0);
    expect(credits.refunds).toHaveLength(0);
  });
});

function buildJob(overrides: Partial<GenerationJob> = {}): GenerationJob {
  return {
    id: 'job-1',
    userId: 'user-1',
    jobType: 'page_generate',
    status: 'processing',
    generationMode: 'standard',
    creditCost: 10,
    params: {
      page_id: 'page-1',
      work_id: 'work-1',
      request_kind: 'initial',
      generation_mode: 'standard',
      quality: 'medium',
      requires_planner: false,
      previous_page_status: 'designing',
      previous_generation_mode: null,
    },
    result: null,
    sqsMessageId: null,
    openaiRequestId: null,
    errorMessage: null,
    retryCount: 0,
    createdAt: new Date('2026-04-24T00:00:00.000Z'),
    startedAt: new Date('2026-04-24T00:01:00.000Z'),
    completedAt: null,
    expiresAt: new Date('2026-05-01T00:00:00.000Z'),
    cancelRequestedAt: null,
    cancelRequestedBy: null,
    cancelledAt: null,
    commitStartedAt: null,
    ...overrides,
  };
}
