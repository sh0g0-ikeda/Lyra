import { ensureOwnedPageImageKey, ensurePageImageKeyForPage } from './StoredImageKeyPolicy.js';
import { ConfigurationError } from '../../domain/errors/index.js';
export interface PageImageSourceScope { userId: string; pageId: string; organizationId: string | null; s3Key: string; workId?: string }
export interface AdoptedPageImageProof { readonly kind: 'adopted_page_image' }
export interface PageImageSourceAccessPort { authorize(input: PageImageSourceScope): Promise<AdoptedPageImageProof | undefined> }
export interface AdoptedPageImageRepositoryPort { isCurrentAdoptedPageImage(input: PageImageSourceScope): Promise<boolean> }
const proofs = new WeakMap<object, Readonly<PageImageSourceScope>>();
export class PostgresPageImageSourceAccess implements PageImageSourceAccessPort {
  public constructor(private readonly repository: AdoptedPageImageRepositoryPort, private readonly schemaAvailable: boolean) {}
  public async authorize(input: PageImageSourceScope): Promise<AdoptedPageImageProof> {
    if (!this.schemaAvailable || !isAgentImageKey(input.s3Key)
      || !(await this.repository.isCurrentAdoptedPageImage(input))) throw invalidSource();
    const proof: AdoptedPageImageProof = Object.freeze({ kind: 'adopted_page_image' });
    proofs.set(proof, Object.freeze({ ...input }));
    return proof;
  }
}
export async function authorizePageImageSource(input: PageImageSourceScope, access?: PageImageSourceAccessPort): Promise<AdoptedPageImageProof | undefined> {
  if (isAgentImageKey(input.s3Key)) {
    if (access === undefined) throw invalidSource();
    const proof = await access.authorize(input);
    if (!matchesAdoptedPageImageProof(proof, input)) throw invalidSource();
    return proof;
  }
  if (input.organizationId === null) ensureOwnedPageImageKey(input.s3Key, input.userId, input.pageId);
  else ensurePageImageKeyForPage(input.s3Key, input.pageId);
  return undefined;
}
/** The proof is process-local and cannot be reconstructed from a request or a serialized receipt. */
export function matchesAdoptedPageImageProof(proof: unknown,
  input: Pick<PageImageSourceScope, 'userId' | 'pageId' | 's3Key'> & Partial<Pick<PageImageSourceScope, 'organizationId' | 'workId'>>,
): boolean {
  if (typeof proof !== 'object' || proof === null) return false;
  const scope = proofs.get(proof);
  return scope !== undefined && scope.userId === input.userId && scope.pageId === input.pageId
    && scope.s3Key === input.s3Key && (input.organizationId === undefined || scope.organizationId === input.organizationId)
    && (input.workId === undefined || scope.workId === input.workId);
}
function isAgentImageKey(key: string): boolean {
  return /^saved\/[^/\\\u0000]+\/agent\/[^/\\\u0000]+\/[^/\\\u0000]+\/reference\.(?:png|jpe?g|webp)$/u.test(key)
    && !key.split('/').some((part) => part === '.' || part === '..');
}
function invalidSource(): ConfigurationError { return new ConfigurationError('Page image source is not authorized'); }
