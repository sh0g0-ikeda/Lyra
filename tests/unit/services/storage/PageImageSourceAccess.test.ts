import { describe, expect, it, vi } from 'vitest';
import { authorizePageImageSource, PostgresPageImageSourceAccess, matchesAdoptedPageImageProof } from '../../../../src/services/storage/PageImageSourceAccess.js';

const input = { userId: 'user-1', pageId: 'page-1', organizationId: null,
  s3Key: 'saved/user-1/agent/work-1/artifact-1/reference.png' };
describe('採用済みページ画像の読み出し', () => {
  // Spec: official images survive chat reset; never authorize an arbitrary agent key by its prefix.
  it('旧ページ画像の場合に追加の採用照合をしない', async () => {
    const authorize = vi.fn();
    await expect(authorizePageImageSource({ ...input, s3Key: 'session/user-1/pages/page-1/job.png' }, { authorize })).resolves.toBeUndefined();
    expect(authorize).not.toHaveBeenCalled();
  });
  it('採用済み画像の場合にDB照合の証明を発行する', async () => {
    const repository = { isCurrentAdoptedPageImage: vi.fn().mockResolvedValue(true) };
    const proof = await authorizePageImageSource(input, new PostgresPageImageSourceAccess(repository, true));
    expect(repository.isCurrentAdoptedPageImage).toHaveBeenCalledWith(input);
    expect(matchesAdoptedPageImageProof(proof, input)).toBe(true);
    expect(matchesAdoptedPageImageProof(proof, { ...input, pageId: 'other' })).toBe(false);
    expect(matchesAdoptedPageImageProof(proof, { ...input, s3Key: input.s3Key.replace('artifact-1', 'other') })).toBe(false);
    expect(matchesAdoptedPageImageProof(JSON.parse(JSON.stringify(proof)), input)).toBe(false);
  });
  it.each([false, true])('schemaが無効またはDB照合が不一致の場合に拒否する (%s)', async (schemaAvailable) => {
    const repository = { isCurrentAdoptedPageImage: vi.fn().mockResolvedValue(false) };
    await expect(authorizePageImageSource(input, new PostgresPageImageSourceAccess(repository, schemaAvailable))).rejects.toThrow();
    expect(repository.isCurrentAdoptedPageImage).toHaveBeenCalledTimes(schemaAvailable ? 1 : 0);
  });
  it('検証器が未設定または不正な保存先の場合に拒否する', async () => {
    await expect(authorizePageImageSource(input)).rejects.toThrow();
    const authorize = vi.fn();
    await expect(authorizePageImageSource({ ...input, s3Key: 'saved/user-1/agent/../reference.png' }, { authorize })).rejects.toThrow();
    expect(authorize).not.toHaveBeenCalled();
  });
});
