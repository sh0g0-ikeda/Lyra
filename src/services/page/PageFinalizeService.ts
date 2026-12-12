import { assertImageDeliveryAllowed } from '../../domain/generation/ImageAccessPolicy.js';
import { ConflictError, ConfigurationError, NotFoundError, ResourceStaleError, ValidationError } from '../../domain/errors/index.js';
import type { GeneratedPageImage, PageGenerationContext } from '../../domain/types/page.js';
import type { BalloonRepository } from '../../repositories/BalloonRepository.js';
import type { PageRepository } from '../../repositories/PageRepository.js';
import type { FinalPageImageStoragePort } from '../../infrastructure/aws/S3FinalPageImageStorage.js';
import type { StoredImageLoaderPort } from '../../infrastructure/aws/S3StoredImageLoader.js';
import type { PageBalloonComposerPort } from './PageBalloonComposer.js';
import {
  authorizePageImageSource,
  type PageImageSourceAccessPort,
} from '../storage/PageImageSourceAccess.js';
import { canonicalHash } from '../../domain/agent/AgentPolicy.js';

export interface PageFinalizeServicePort {
  confirmPage(userId: string, pageId: string, organizationId?: string | null): Promise<void>;
  reopenPage(userId: string, pageId: string, organizationId?: string | null): Promise<void>;
}

export interface PreparedPageConfirmation {
  version: 'v1';
  userId: string;
  pageId: string;
  organizationId: string | null;
  sourceFingerprint: string;
  generationMode: PageGenerationContext['generationMode'];
  finalizedImage: GeneratedPageImage;
}

export class PageFinalizeService implements PageFinalizeServicePort {
  public constructor(
    private readonly pageRepository: PageRepository,
    private readonly balloonRepository: BalloonRepository,
    private readonly storedImageLoader: StoredImageLoaderPort,
    private readonly pageBalloonComposer: PageBalloonComposerPort,
    private readonly finalPageImageStorage: FinalPageImageStoragePort,
    private readonly pageImageSourceAccess?: PageImageSourceAccessPort,
  ) {}

  public async confirmPage(userId: string, pageId: string, organizationId: string | null = null): Promise<void> {
    const prepared = await this.prepareConfirmPage(userId, pageId, organizationId);
    await this.applyPreparedConfirmPage(prepared);
  }

  /** Performs S3/image composition before the caller opens its receipt transaction. */
  public async prepareConfirmPage(
    userId: string,
    pageId: string,
    organizationId: string | null = null,
  ): Promise<PreparedPageConfirmation> {
    const page = await this.pageRepository.findGenerationContextByIdAndUserId(pageId, userId, organizationId);
    if (page === null) {
      throw new NotFoundError('Page not found');
    }

    this.ensurePageCanConfirm(page);

    const generatedImage = requireGeneratedImage(page);
    assertImageDeliveryAllowed(generatedImage);
    const adoptedSourceProof = await authorizePageImageSource({
      userId,
      pageId,
      organizationId,
      s3Key: generatedImage.s3Key,
      workId: page.workId,
    }, this.pageImageSourceAccess);
    const balloons = await this.balloonRepository.findBalloonsByPageIdAndUserId(pageId, userId, organizationId);
    const sourceFingerprint = confirmationSourceFingerprint(page, balloons);
    const finalizedImage = balloons.length === 0
      ? await this.finalPageImageStorage.finalizePageImage({
          userId,
          pageId,
          sourceS3Key: generatedImage.s3Key,
          generatedImage,
          ...(adoptedSourceProof === undefined ? {} : { adoptedSourceProof }),
        })
      : await this.composeAndStoreFinalImage(userId, pageId, generatedImage, balloons);

    return {
      version: 'v1', userId, pageId, organizationId, sourceFingerprint,
      generationMode: page.generationMode, finalizedImage,
    };
  }

  /** Applies only the database state change. The repository may be transaction-bound. */
  public async applyPreparedConfirmPage(preparedInput: unknown): Promise<void> {
    const prepared = parsePreparedPageConfirmation(preparedInput);
    const page = await this.pageRepository.findGenerationContextByIdAndUserId(
      prepared.pageId, prepared.userId, prepared.organizationId,
    );
    if (page === null) throw new NotFoundError('Page not found');
    this.ensurePageCanConfirm(page);
    const balloons = await this.balloonRepository.findBalloonsByPageIdAndUserId(
      prepared.pageId, prepared.userId, prepared.organizationId,
    );
    if (confirmationSourceFingerprint(page, balloons) !== prepared.sourceFingerprint) {
      throw new ResourceStaleError();
    }
    const updated = await this.pageRepository.updateGeneratedImageAndState(
      prepared.pageId,
      prepared.userId,
      {
        status: 'confirmed',
        generationMode: prepared.generationMode,
        generatedImage: prepared.finalizedImage,
      },
      prepared.organizationId,
    );
    if (!updated) {
      throw new ConfigurationError('Failed to confirm page');
    }
  }

  private async composeAndStoreFinalImage(
    userId: string,
    pageId: string,
    generatedImage: GeneratedPageImage & { s3Key: string },
    balloons: Awaited<ReturnType<BalloonRepository['findBalloonsByPageIdAndUserId']>>,
  ): Promise<GeneratedPageImage> {
    const sourceImage = await this.storedImageLoader.loadByS3Key(generatedImage.s3Key);
    const composedImage = await this.pageBalloonComposer.compose({
      pageImage: sourceImage.imageData,
      balloons,
    });

    return this.finalPageImageStorage.storeFinalPageImage({
      userId,
      pageId,
      imageData: composedImage.imageData,
      mimeType: composedImage.mimeType,
      generatedImage,
    });
  }

  public async reopenPage(userId: string, pageId: string, organizationId: string | null = null): Promise<void> {
    const page = await this.pageRepository.findGenerationContextByIdAndUserId(pageId, userId, organizationId);
    if (page === null) {
      throw new NotFoundError('Page not found');
    }

    if (page.status !== 'confirmed') {
      throw new ConflictError('Only confirmed pages can be reopened');
    }

    const updated = await this.pageRepository.updateGenerationState(
      pageId,
      userId,
      {
        status: 'editing',
        generationMode: page.generationMode,
      },
      organizationId,
    );
    if (!updated) {
      throw new ConfigurationError('Failed to reopen page');
    }
  }

  private ensurePageCanConfirm(page: PageGenerationContext): void {
    if (page.status === 'confirmed') {
      throw new ConflictError('Page is already confirmed');
    }

    if (page.status === 'generating') {
      throw new ConflictError('Page is still generating');
    }
  }
}

function confirmationSourceFingerprint(
  page: PageGenerationContext,
  balloons: Awaited<ReturnType<BalloonRepository['findBalloonsByPageIdAndUserId']>>,
): string {
  return canonicalHash({
    pageId: page.pageId,
    workId: page.workId,
    organizationId: page.organizationId ?? null,
    status: page.status,
    generationMode: page.generationMode,
    generatedImage: page.generatedImage,
    balloons,
  });
}

function parsePreparedPageConfirmation(input: unknown): PreparedPageConfirmation {
  if (typeof input !== 'object' || input === null) throw new ValidationError('Prepared page confirmation is invalid');
  const value = input as Record<string, unknown>;
  if (value.version !== 'v1' || typeof value.userId !== 'string' || typeof value.pageId !== 'string'
    || !(value.organizationId === null || typeof value.organizationId === 'string')
    || typeof value.sourceFingerprint !== 'string'
    || !(value.generationMode === null || value.generationMode === 'standard' || value.generationMode === 'thinking')
    || typeof value.finalizedImage !== 'object' || value.finalizedImage === null) {
    throw new ValidationError('Prepared page confirmation is invalid');
  }
  return value as unknown as PreparedPageConfirmation;
}

function requireGeneratedImage(page: PageGenerationContext): GeneratedPageImage & { s3Key: string } {
  if (page.generatedImage === null || page.generatedImage.s3Key === null) {
    throw new ValidationError('Page must have a generated image before confirmation');
  }

  return {
    ...page.generatedImage,
    s3Key: page.generatedImage.s3Key,
  };
}
