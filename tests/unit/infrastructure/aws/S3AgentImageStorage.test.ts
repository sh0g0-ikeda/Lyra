import { randomUUID } from 'node:crypto';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { S3AgentImageStorage } from '../../../../src/infrastructure/aws/S3AgentImageStorage.js';

describe('agent画像の永続保存', () => {
  it('同じartifactの再送では同じ保存先と実サムネイルを作り期限付きURLを再取得する', async () => {
    const send = vi.fn(async (_command: PutObjectCommand, _options?: {abortSignal: AbortSignal}) => ({}));
    const sign = vi.fn(async () => 'https://private.invalid/image?signature=fresh');
    const storage = new S3AgentImageStorage({send},{bucketName:'test-private'}, {sign});
    const data = await sharp({create:{width:640,height:960,channels:3,background:'#ff0000'}}).png().toBuffer();
    const input = {artifactId:randomUUID(),userId:randomUUID(),workId:randomUUID(),data,mimeType:'image/png' as const,ingestTrust:'user_upload' as const};
    const first = await storage.store(input); const second = await storage.store(input);
    expect(first).toEqual(second);
    expect(first.s3Key).toContain(`saved/${input.userId}/agent/${input.workId}/${input.artifactId}/`);
    expect(send).toHaveBeenCalledTimes(4);
    const thumbnail = send.mock.calls[1]![0].input;
    expect(thumbnail).toMatchObject({ContentType:'image/webp',ServerSideEncryption:'AES256'});
    const metadata = await sharp(thumbnail.Body as Buffer).metadata();
    expect(metadata).toMatchObject({format:'webp',width:320,height:480});
    expect(send.mock.calls[0]![1]?.abortSignal).toBeInstanceOf(AbortSignal);
    expect(await storage.signedUrl(first.s3Key)).toBe('https://private.invalid/image?signature=fresh');
    expect(sign).toHaveBeenCalledWith({s3Key:first.s3Key});
  });
  it('保存先IDの改ざんや画像の実体破損はS3書込み前に拒否する', async () => {
    const send = vi.fn(async (_command: PutObjectCommand) => ({}));
    const storage = new S3AgentImageStorage({send},{bucketName:'test-private'}, {sign:async () => null});
    const input = {artifactId:randomUUID(),userId:randomUUID(),workId:randomUUID(),data:Buffer.from('not an image'),mimeType:'image/png' as const,ingestTrust:'user_upload' as const};
    await expect(storage.store(input)).rejects.toMatchObject({code:'VALIDATION_ERROR'});
    await expect(storage.store({...input,artifactId:'../other'})).rejects.toMatchObject({code:'VALIDATION_ERROR'});
    expect(send).not.toHaveBeenCalled();
  });
  it('user uploadは5MBのまま、trusted saved imageだけ20MBまで保存する', async () => {
    const send = vi.fn(async () => ({}));
    const thumbnail = { render: vi.fn(async () => ({ imageData: Buffer.from('thumbnail'), mimeType: 'image/webp' as const })) };
    const storage = new S3AgentImageStorage({send},{bucketName:'test-private'}, {sign:async () => null}, thumbnail as never);
    const data = Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(5*1024*1024)]);
    const base = {artifactId:randomUUID(),userId:randomUUID(),workId:randomUUID(),data,mimeType:'image/png' as const};
    await expect(storage.store(base)).rejects.toMatchObject({code:'VALIDATION_ERROR'});
    await expect(storage.store({...base,ingestTrust:'user_upload'})).rejects.toMatchObject({code:'VALIDATION_ERROR'});
    await expect(storage.store({...base,ingestTrust:'trusted_saved'})).resolves.toBeDefined();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('ストレージ失敗の内部情報や署名不能なURLを利用者に露出しない', async () => {
    const send = vi.fn(async () => { throw new Error('secret storage credential'); });
    const storage = new S3AgentImageStorage({send},{bucketName:'test-private'}, {sign:async () => null});
    const data = await sharp({create:{width:2,height:2,channels:3,background:'#ffffff'}}).png().toBuffer();
    await expect(storage.store({artifactId:randomUUID(),userId:randomUUID(),workId:randomUUID(),data,mimeType:'image/png',ingestTrust:'user_upload'}))
      .rejects.toThrow('Agent image storage is unavailable');
    await expect(storage.signedUrl('saved/known/image.png')).rejects.toThrow('Agent image URL is unavailable');
  });
});
