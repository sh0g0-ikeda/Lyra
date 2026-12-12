import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { describe, expect, it, afterEach } from 'vitest';
import { LocalFileEntityImageStorage } from '../../../../src/infrastructure/local/LocalFileEntityImageStorage.js';
import { LocalFileFinalPageImageStorage } from '../../../../src/infrastructure/local/LocalFileFinalPageImageStorage.js';
import { PostgresPageImageSourceAccess } from '../../../../src/services/storage/PageImageSourceAccess.js';
import { LocalFilePageImageStorage } from '../../../../src/infrastructure/local/LocalFilePageImageStorage.js';
import { LocalFileStoredImageLoader } from '../../../../src/infrastructure/local/LocalFileStoredImageLoader.js';
import {
  resolveLocalAssetPath,
  writeLocalAsset,
  type LocalAssetConfig,
} from '../../../../src/infrastructure/local/LocalAssetFiles.js';

const createdDirs: string[] = [];

afterEach(async () => {
  await Promise.all(createdDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Local file storage adapters', () => {
  it('採用済み画像を確定しても元画像を保持し、別ページへの証明の流用を拒否する', async () => {
    const config = await createConfig();
    const scope = { userId: 'user-1', pageId: 'page-1', organizationId: null, s3Key: 'saved/user-1/agent/work-1/artifact-1/reference.png' };
    const imageData = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1WQAAAAASUVORK5CYII=', 'base64');
    await writeLocalAsset(config.rootDir, scope.s3Key, imageData);
    const proof = await new PostgresPageImageSourceAccess({ isCurrentAdoptedPageImage: async () => true }, true).authorize(scope);
    const storage = new LocalFileFinalPageImageStorage(config);
    const generatedImage = { s3Key: scope.s3Key, cdnUrl: null, generationMode: 'standard' as const, generatedAt: '2026-12-12T00:00:00Z' };
    const result = await storage.finalizePageImage({ userId: scope.userId, pageId: scope.pageId, sourceS3Key: scope.s3Key, generatedImage, adoptedSourceProof: proof });
    const loader = new LocalFileStoredImageLoader(config);
    expect((await loader.loadByS3Key(result.s3Key!)).imageData).toEqual(imageData);
    expect((await loader.loadByS3Key(scope.s3Key)).imageData).toEqual(imageData);
    await expect(storage.finalizePageImage({ userId: scope.userId, pageId: 'other', sourceS3Key: scope.s3Key, generatedImage, adoptedSourceProof: proof })).rejects.toThrow();
  });
  it('page image を session 配下へ保存して読み戻せる', async () => {
    const config = await createConfig();
    const storage = new LocalFilePageImageStorage(config);
    const loader = new LocalFileStoredImageLoader(config);

    const stored = await storage.store({
      jobId: 'job-1',
      userId: 'user-1',
      pageId: 'page-1',
      imageData: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      mimeType: 'image/png',
    });
    const loaded = await loader.loadByS3Key(stored.s3Key);

    expect(stored.s3Key).toBe('session/user-1/pages/page-1/job-1.png');
    expect(stored.cdnUrl).toBe('http://127.0.0.1:3000/local-assets/session/user-1/pages/page-1/job-1.png');
    expect(loaded).toEqual({
      imageData: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      mimeType: 'image/png',
    });
  });

  it('entity import と finalize は tmp から saved へコピーする', async () => {
    const config = await createConfig();
    const storage = new LocalFileEntityImageStorage(config);
    const loader = new LocalFileStoredImageLoader(config);

    const imported = await storage.storeImportedImage({
      userId: 'user-1',
      imageData: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      mimeType: 'image/png',
    });
    const finalized = await storage.finalizeReferenceImage({
      userId: 'user-1',
      entityId: 'entity-1',
      refId: 'ref-1',
      sourceS3Key: imported.s3Key,
    });
    const loaded = await loader.loadByS3Key(finalized.s3Key);

    expect(imported.s3Key).toContain('tmp/user-1/entities/imports/');
    expect(finalized.s3Key).toBe('saved/user-1/entities/entity-1/ref-1.png');
    expect(loaded.imageData).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  });

  it('状態専用copyを完了してからsaved descriptorを返す', async () => {
    const config = await createConfig();
    const storage = new LocalFileEntityImageStorage(config);
    const source = 'session/user-1/entities/entity-1/job-1.png';
    await writeLocalAsset(config.rootDir, source, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const result = await storage.finalizeStateReferenceImage({
      userId: 'user-1', entityId: 'entity-1', stateId: 'state-1', refId: 'job-1', sourceS3Key: source,
    });
    expect(result.s3Key).toBe('saved/user-1/entities/entity-1/states/state-1/job-1.png');
    expect((await new LocalFileStoredImageLoader(config).loadByS3Key(result.s3Key)).imageData)
      .toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  });

  it('final page image を saved 配下へ保存する', async () => {
    const config = await createConfig();
    const storage = new LocalFileFinalPageImageStorage(config);

    const result = await storage.storeFinalPageImage({
      userId: 'user-1',
      pageId: 'page-1',
      imageData: Buffer.from('final-page'),
      mimeType: 'image/webp',
      generatedImage: {
        s3Key: 'session/user-1/pages/page-1/job-1.png',
        cdnUrl: 'http://127.0.0.1:3000/local-assets/session/user-1/pages/page-1/job-1.png',
        generationMode: 'standard',
        generatedAt: '2026-05-24T00:00:00.000Z',
      },
    });

    expect(result.s3Key).toMatch(/^saved\/user-1\/pages\/page-1_final\/[0-9a-f]{64}\.webp$/u);
    expect(result.cdnUrl).toMatch(/^http:\/\/127\.0\.0\.1:3000\/local-assets\/saved\/user-1\/pages\/page-1_final\/[0-9a-f]{64}\.webp$/u);
  });

  it('local loader は未対応拡張子を画像として読み込まない', async () => {
    const config = await createConfig();
    const loader = new LocalFileStoredImageLoader(config);
    await writeLocalAsset(config.rootDir, 'saved/user-1/pages/page-1.txt', Buffer.from('not-image'));

    await expect(loader.loadByS3Key('saved/user-1/pages/page-1.txt')).rejects.toMatchObject({
      code: 'CONFIGURATION_ERROR',
    });
  });

  it('entity finalize は未対応拡張子をコピー前に拒否する', async () => {
    const config = await createConfig();
    const storage = new LocalFileEntityImageStorage(config);
    await writeLocalAsset(config.rootDir, 'tmp/user-1/entities/imports/source.txt', Buffer.from('not-image'));

    await expect(
      storage.finalizeReferenceImage({
        userId: 'user-1',
        entityId: 'entity-1',
        refId: 'ref-1',
        sourceS3Key: 'tmp/user-1/entities/imports/source.txt',
      }),
    ).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' });
  });

  it('entity finalize は別ユーザーの source key を拒否する', async () => {
    const config = await createConfig();
    const storage = new LocalFileEntityImageStorage(config);
    await writeLocalAsset(config.rootDir, 'tmp/user-2/entities/imports/source.png', Buffer.from('foreign'));

    await expect(
      storage.finalizeReferenceImage({
        userId: 'user-1',
        entityId: 'entity-1',
        refId: 'ref-1',
        sourceS3Key: 'tmp/user-2/entities/imports/source.png',
      }),
    ).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' });
  });

  it('final page finalize は未対応拡張子をコピー前に拒否する', async () => {
    const config = await createConfig();
    const storage = new LocalFileFinalPageImageStorage(config);
    await writeLocalAsset(config.rootDir, 'session/user-1/pages/page-1/job-1.txt', Buffer.from('not-image'));

    await expect(
      storage.finalizePageImage({
        userId: 'user-1',
        pageId: 'page-1',
        sourceS3Key: 'session/user-1/pages/page-1/job-1.txt',
        generatedImage: {
          s3Key: 'session/user-1/pages/page-1/job-1.txt',
          cdnUrl: 'http://127.0.0.1:3000/local-assets/session/user-1/pages/page-1/job-1.txt',
          generationMode: 'standard',
          generatedAt: '2026-05-24T00:00:00.000Z',
        },
      }),
    ).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' });
  });

  it('final page finalize は保存済み final 画像なら自己コピーしない', async () => {
    const config = await createConfig();
    const storage = new LocalFileFinalPageImageStorage(config);
    const loader = new LocalFileStoredImageLoader(config);
    await writeLocalAsset(config.rootDir, 'saved/user-1/pages/page-1_final.png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    const result = await storage.finalizePageImage({
      userId: 'user-1',
      pageId: 'page-1',
      sourceS3Key: 'saved/user-1/pages/page-1_final.png',
      generatedImage: {
        s3Key: 'saved/user-1/pages/page-1_final.png',
        cdnUrl: 'http://127.0.0.1:3000/local-assets/saved/user-1/pages/page-1_final.png',
        generationMode: 'standard',
        generatedAt: '2026-05-24T00:00:00.000Z',
      },
    });

    const loaded = await loader.loadByS3Key(result.s3Key ?? '');
    expect(result.s3Key).toBe('saved/user-1/pages/page-1_final.png');
    expect(loaded.imageData).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  });

  it('final page finalize は別ユーザーの source key を拒否する', async () => {
    const config = await createConfig();
    const storage = new LocalFileFinalPageImageStorage(config);
    await writeLocalAsset(config.rootDir, 'session/user-2/pages/page-1/job-1.png', Buffer.from('foreign'));

    await expect(
      storage.finalizePageImage({
        userId: 'user-1',
        pageId: 'page-1',
        sourceS3Key: 'session/user-2/pages/page-1/job-1.png',
        generatedImage: {
          s3Key: 'session/user-2/pages/page-1/job-1.png',
          cdnUrl: 'http://127.0.0.1:3000/local-assets/session/user-2/pages/page-1/job-1.png',
          generationMode: 'standard',
          generatedAt: '2026-05-24T00:00:00.000Z',
        },
      }),
    ).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' });
  });

  it('local asset key は Windows path separator を拒否する', async () => {
    const config = await createConfig();

    expect(() => resolveLocalAssetPath(config.rootDir, 'saved\\user-1\\pages\\page-1.png')).toThrow(
      'Local asset key is invalid',
    );
  });

  it('local loader rejects empty image files', async () => {
    const config = await createConfig();
    const loader = new LocalFileStoredImageLoader(config);
    await writeLocalAsset(config.rootDir, 'saved/user-1/pages/page-1.png', Buffer.alloc(0));

    await expect(loader.loadByS3Key('saved/user-1/pages/page-1.png')).rejects.toMatchObject({
      code: 'CONFIGURATION_ERROR',
      message: 'Stored image body is empty',
    });
  });
});

async function createConfig(): Promise<LocalAssetConfig> {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'lyra-local-storage-'));
  createdDirs.push(rootDir);

  return {
    rootDir,
    baseUrl: 'http://127.0.0.1:3000/local-assets',
  };
}
