import { ConfigurationError } from '../../domain/errors/index.js';
import { matchesAdoptedPageImageProof } from '../../services/storage/PageImageSourceAccess.js';
import { createHash } from 'node:crypto';
import type { GeneratedPageImage } from '../../domain/types/page.js';
import type {
  FinalPageImageStoragePort,
  FinalizePageImageInput,
} from '../aws/S3FinalPageImageStorage.js';
import {
  buildLocalAssetUrl,
  copyLocalAsset,
  inferImageExtensionFromKey,
  type LocalAssetConfig,
  writeLocalAsset,
} from './LocalAssetFiles.js';

export class LocalFileFinalPageImageStorage implements FinalPageImageStoragePort {
  public constructor(private readonly config: LocalAssetConfig) {}

  public async finalizePageImage(input: FinalizePageImageInput): Promise<GeneratedPageImage> {
    const extension = inferImageExtensionFromKey(input.sourceS3Key);
    const destinationKey = immutableFinalKey(input.userId, input.pageId, digest(input.sourceS3Key), extension);
    if (!matchesAdoptedPageImageProof(input.adoptedSourceProof, { ...input, s3Key: input.sourceS3Key })) {
      ensureAllowedFinalPageSourceKey(input.sourceS3Key, input.userId, input.pageId, destinationKey);
    }
    if (isOwnedFinalPageKey(input.sourceS3Key, input.userId, input.pageId)) {
      return input.generatedImage;
    }

    await copyLocalAsset(this.config.rootDir, input.sourceS3Key, destinationKey);

    return {
      ...input.generatedImage,
      s3Key: destinationKey,
      cdnUrl: buildLocalAssetUrl(this.config, destinationKey),
    };
  }

  public async storeFinalPageImage(input: {
    userId: string;
    pageId: string;
    imageData: Buffer;
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
    generatedImage: GeneratedPageImage;
  }): Promise<GeneratedPageImage> {
    const extension = mimeTypeToExtension(input.mimeType);
    const destinationKey = immutableFinalKey(input.userId, input.pageId, digest(input.imageData), extension);
    await writeLocalAsset(this.config.rootDir, destinationKey, input.imageData);

    return {
      ...input.generatedImage,
      s3Key: destinationKey,
      cdnUrl: buildLocalAssetUrl(this.config, destinationKey),
    };
  }
}

function ensureAllowedFinalPageSourceKey(
  sourceS3Key: string,
  userId: string,
  pageId: string,
  destinationKey: string,
): void {
  if (sourceS3Key === destinationKey || isOwnedFinalPageKey(sourceS3Key, userId, pageId)) {
    return;
  }

  const sessionPrefix = `session/${userId}/pages/${pageId}/`;
  if (hasUnsafeImageKeySyntax(sourceS3Key) || !sourceS3Key.startsWith(sessionPrefix)) {
    throw new ConfigurationError('Final page source image key is outside the page owner scope');
  }
}

function immutableFinalKey(
  userId: string,
  pageId: string,
  contentDigest: string,
  extension: 'png' | 'jpeg' | 'webp',
): string {
  return `saved/${userId}/pages/${pageId}_final/${contentDigest}.${extension}`;
}

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function isOwnedFinalPageKey(s3Key: string, userId: string, pageId: string): boolean {
  const legacy = new RegExp(`^saved/${escapeRegExp(userId)}/pages/${escapeRegExp(pageId)}_final\\.(?:png|jpe?g|webp)$`, 'iu');
  const immutable = new RegExp(`^saved/${escapeRegExp(userId)}/pages/${escapeRegExp(pageId)}_final/[0-9a-f]{64}\\.(?:png|jpeg|webp)$`, 'u');
  return legacy.test(s3Key) || immutable.test(s3Key);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function hasUnsafeImageKeySyntax(s3Key: string): boolean {
  if (s3Key.includes('\\') || s3Key.includes('\0')) {
    return true;
  }

  return s3Key.split('/').some((segment) => (
    segment.length === 0 ||
    segment === '.' ||
    segment === '..'
  ));
}

function mimeTypeToExtension(mimeType: 'image/png' | 'image/jpeg' | 'image/webp'): 'png' | 'jpeg' | 'webp' {
  if (mimeType === 'image/jpeg') {
    return 'jpeg';
  }

  if (mimeType === 'image/webp') {
    return 'webp';
  }

  return 'png';
}

