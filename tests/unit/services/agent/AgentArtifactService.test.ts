import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AgentArtifactService } from '../../../../src/services/agent/AgentArtifactService.js';
import type { AgentArtifactRecord, AgentArtifactScope } from '../../../../src/repositories/AgentArtifactRepository.js';

const scope: AgentArtifactScope = {
  actorUserId: '00000000-0000-4000-8000-000000000001',
  organizationId: null,
  workId: '00000000-0000-4000-8000-000000000002',
  chatId: '00000000-0000-4000-8000-000000000003',
};
const clientRequestId = '00000000-0000-4000-8000-000000000004';
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

describe('AgentArtifactService', () => {
  it('user uploadは5MB超を拒否しtrusted saved imageだけ20MBまで許可する', async () => {
    const repository = repositoryStub();
    const storage = storageStub();
    const service = new AgentArtifactService(repository as never, storage);
    const saved = artifact({ uploadState: 'ready', sizeBytes: 5 * 1024 * 1024 + 1 });
    repository.reserveUpload.mockResolvedValue({ artifact: saved, shouldStore: false });
    const large = Buffer.concat([png.subarray(0, 8), Buffer.alloc(5 * 1024 * 1024)]);

    await expect(service.upload(scope, {
      clientRequestId, data: large, mimeType: 'image/png', purpose: 'character',
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(service.saveTrustedImage(scope, {
      clientRequestId, data: large, mimeType: 'image/png', purpose: 'result',
    })).resolves.toMatchObject({ id: saved.id });
    expect(repository.reserveUpload).toHaveBeenCalledWith(expect.objectContaining({ ingestTrust: 'trusted_saved' }));
  });

  it('宣言 MIME と実バイトが違うアップロードを保存前に拒否する', async () => {
    const repository = repositoryStub();
    const storage = storageStub();
    const service = new AgentArtifactService(repository as never, storage);

    await expect(service.upload(scope, {
      clientRequestId,
      data: Buffer.from([0xff, 0xd8, 0xff, 1]),
      mimeType: 'image/png',
      purpose: 'character',
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    expect(repository.reserveUpload).not.toHaveBeenCalled();
    expect(storage.store).not.toHaveBeenCalled();
  });

  it('同じ client request は同じ artifact を返し storage を二重作成しない', async () => {
    const ready = artifact({ uploadState: 'ready', contentSha256: sha256(png) });
    const repository = repositoryStub();
    repository.reserveUpload.mockResolvedValue({ artifact: ready, shouldStore: false });
    const storage = storageStub();
    const service = new AgentArtifactService(repository as never, storage);

    await expect(service.upload(scope, {
      clientRequestId,
      data: png,
      mimeType: 'image/png',
      purpose: 'character',
    })).resolves.toEqual({...ready,imageUrl:'signed',thumbnailUrl:null});

    expect(repository.reserveUpload).toHaveBeenCalledWith(expect.objectContaining({
      clientRequestId,
      contentSha256: sha256(png),
    }));
    expect(storage.store).not.toHaveBeenCalled();
  });

  it('S3成功後にDB確定が失敗した場合はdurable operationをunresolvedにする', async () => {
    const pending = artifact({ uploadState: 'pending', s3Key: null, thumbnailS3Key: null });
    const repository = repositoryStub();
    repository.reserveUpload.mockResolvedValue({ artifact: pending, shouldStore: true });
    repository.finalizeUpload.mockRejectedValue(new Error('injected db failure'));
    repository.markUploadUnresolved.mockResolvedValue(undefined);
    const storage = storageStub();
    storage.store.mockResolvedValue({ s3Key: 'saved/reference.png', thumbnailS3Key: 'saved/thumbnail.webp' });
    const service = new AgentArtifactService(repository as never, storage);

    await expect(service.upload(scope, {
      clientRequestId, data: png, mimeType: 'image/png', purpose: 'character',
    })).rejects.toThrow('injected db failure');

    expect(repository.markUploadUnresolved).toHaveBeenCalledWith({ artifactId: pending.id, workId: scope.workId });
  });
});

function repositoryStub() {
  return {
    reserveUpload: vi.fn(),
    finalizeUpload: vi.fn(),
    markUploadUnresolved: vi.fn(),
    findScoped: vi.fn(),
    listByRun: vi.fn(),
    listByIds: vi.fn(),
    transaction: vi.fn(),
  };
}

function storageStub() {
  return {
    store: vi.fn(),
    signedUrl: vi.fn().mockResolvedValue('signed'),
  };
}

function artifact(overrides: Partial<AgentArtifactRecord> = {}): AgentArtifactRecord {
  return {
    ...scope,
    id: clientRequestId,
    runId: null,
    stepId: null,
    generationJobId: null,
    kind: 'reference',
    status: 'available',
    purpose: 'character',
    revision: 1,
    targetType: null,
    targetId: null,
    targetRevision: null,
    generationInputRevision: null,
    sourceArtifactIds: [],
    regenerationCount: 0,
    provenance: {},
    review: null,
    s3Key: 'agent/upload.png',
    thumbnailS3Key: null,
    mimeType: 'image/png',
    sizeBytes: png.length,
    uploadState: 'ready',
    clientRequestId,
    contentSha256: sha256(png),
    adoptionKey: null,
    createdAt: new Date('2026-12-09T00:00:00Z'),
    retainedUntil: null,
    ...overrides,
  };
}

function sha256(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
