import { PutObjectCommand } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { ConfigurationError, ValidationError } from '../../domain/errors/index.js';
import type { AgentImageStoragePort } from '../../services/agent/AgentArtifactService.js';
import { AGENT_TRUSTED_SAVED_IMAGE_MAX_BYTES, AGENT_USER_UPLOAD_MAX_BYTES } from '../../services/agent/AgentArtifactService.js';
import type { AsyncImageUrlSigner } from './CloudFrontImageUrlSigner.js';
import { SharpPageThumbnailRenderer } from '../image/SharpPageThumbnailRenderer.js';

const STORAGE_TIMEOUT_MS = 15_000;
const identity = z.object({artifactId:z.string().uuid(),userId:z.string().uuid(),workId:z.string().uuid(),
  ingestTrust:z.enum(['user_upload','trusted_saved'])});
interface AgentImageS3Client { send(command: PutObjectCommand, options?: {abortSignal: AbortSignal}): Promise<unknown> }

/** Durable upload identity gives uncertain writes the same exact destination on
 * retry. Authoritative artifact authorization happens before this storage port;
 * image URLs are issued afresh and never persisted as the artifact identity. */
export class S3AgentImageStorage implements AgentImageStoragePort {
  public constructor(
    private readonly client: AgentImageS3Client,
    private readonly options: {bucketName: string},
    private readonly signer: AsyncImageUrlSigner,
    private readonly thumbnail = new SharpPageThumbnailRenderer(),
  ) {}

  public async store(input: Parameters<AgentImageStoragePort['store']>[0]): Promise<{s3Key:string;thumbnailS3Key:string}> {
    const ingestTrust = input.ingestTrust ?? 'user_upload';
    const limit = ingestTrust === 'trusted_saved'
      ? AGENT_TRUSTED_SAVED_IMAGE_MAX_BYTES : AGENT_USER_UPLOAD_MAX_BYTES;
    if (!identity.safeParse({...input,ingestTrust}).success || input.data.length === 0 || input.data.length > limit) {
      throw new ValidationError('Invalid agent image upload');
    }
    let thumbnail: Awaited<ReturnType<SharpPageThumbnailRenderer['render']>>;
    try { thumbnail = await this.thumbnail.render({imageData:input.data,mimeType:input.mimeType}); }
    catch { throw new ValidationError('Invalid agent image data'); }
    const extension = input.mimeType === 'image/jpeg' ? 'jpeg' : input.mimeType === 'image/png' ? 'png' : 'webp';
    const prefix = `saved/${input.userId}/agent/${input.workId}/${input.artifactId}`;
    const s3Key = `${prefix}/reference.${extension}`;
    const thumbnailS3Key = `${prefix}/thumbnail.webp`;
    try {
      await this.put(s3Key,input.data,input.mimeType);
      await this.put(thumbnailS3Key,thumbnail.imageData,thumbnail.mimeType);
    } catch { throw new ConfigurationError('Agent image storage is unavailable'); }
    return {s3Key,thumbnailS3Key};
  }

  public async signedUrl(key: string): Promise<string> {
    const url = await this.signer.sign({s3Key:key});
    if (url === null) throw new ConfigurationError('Agent image URL is unavailable');
    return url;
  }

  private async put(key:string,data:Buffer,mimeType:string): Promise<void> {
    await this.client.send(new PutObjectCommand({Bucket:this.options.bucketName,Key:key,Body:data,
      ContentType:mimeType,CacheControl:'private, max-age=31536000, immutable',ServerSideEncryption:'AES256'}),
    {abortSignal:AbortSignal.timeout(STORAGE_TIMEOUT_MS)});
  }
}
