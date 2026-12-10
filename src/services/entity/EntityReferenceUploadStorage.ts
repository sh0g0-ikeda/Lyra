import type { EntityReferenceUploadMimeType } from '../../domain/constants/entityReferenceUpload.js';

export interface LoadedEntityReferenceUploadImage {
  imageData: Buffer;
  mimeType: EntityReferenceUploadMimeType;
  eTag: string;
  cdnUrl: string;
}

export interface StabilizedEntityReferenceUploadImage {
  s3Key: string;
  cdnUrl: string;
}

export interface EntityReferenceUploadStoragePort {
  /** Server-only copy-in for an already authenticated chat artifact. */
  storeTrustedUpload?(input:{s3Key:string;imageData:Buffer;mimeType:EntityReferenceUploadMimeType}):Promise<{eTag:string}>;
  createPresignedPutUrl(input: {
    s3Key: string;
    mimeType: EntityReferenceUploadMimeType;
    sizeBytes: number;
    expiresInSeconds: number;
    signingDate?: Date;
  }): Promise<string>;
  loadUploadedImage(input: {
    s3Key: string;
    mimeType: EntityReferenceUploadMimeType;
    sizeBytes: number;
  }): Promise<LoadedEntityReferenceUploadImage | null>;
  stabilizeUploadedImage(input: {
    sourceS3Key: string;
    destinationS3Key: string;
    mimeType: EntityReferenceUploadMimeType;
    eTag: string;
  }): Promise<StabilizedEntityReferenceUploadImage>;
}
