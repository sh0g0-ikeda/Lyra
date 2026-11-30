import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createReceiptHandler, type ReceiptRecord, type ReceiptStore, type FunctionUrlEvent, type FunctionUrlResponse } from './relay.js';

const bucket = required('RECEIPT_BUCKET');
const apiOrigin = required('API_ORIGIN');
const publicOrigin = required('PUBLIC_ORIGIN');
const trustedExportHosts = required('TRUSTED_EXPORT_HOSTS').split(',').map(value => value.trim()).filter(Boolean);
const client = new S3Client({});

class S3ReceiptStore implements ReceiptStore {
  public async put(token: string, record: ReceiptRecord): Promise<boolean> {
    const body = JSON.stringify({ download_url: record.downloadUrl, expires_at: record.expiresAt });
    if (new TextEncoder().encode(body).byteLength > 8192) throw new Error('receipt record exceeds limit');
    try { await client.send(new PutObjectCommand({ Bucket: bucket, Key: key(token), Body: body, ContentType: 'application/json', CacheControl: 'no-store', ServerSideEncryption: 'AES256', IfNoneMatch: '*' })); return true; }
    catch (error) { if (isPreconditionFailure(error)) return false; throw error; }
  }
  public async get(token: string): Promise<ReceiptRecord | null> {
    try { const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key(token) })); const text = await boundedBody(result.Body, result.ContentLength); if (text === null) throw new Error('invalid receipt'); const value: unknown = JSON.parse(text); if (!isRecord(value)) throw new Error('invalid receipt'); return { downloadUrl: value.download_url, expiresAt: value.expires_at }; }
    catch (error) { if (isNotFound(error)) return null; throw error; }
  }
}
const relayHandler = createReceiptHandler({ store: new S3ReceiptStore(), fetch, trustedExportHosts, apiOrigin, publicOrigin });
/** AWS Lambda entrypoint: configure the Function handler as `lambda.handler`. */
export async function handler(event: FunctionUrlEvent): Promise<FunctionUrlResponse> { return relayHandler(event); }
export const lambdaHandler = handler;
export default handler;
function key(token: string): string { return `receipts/${token}.json`; }
function required(name: string): string { const value = process.env[name]; if (value === undefined || value.trim() === '') throw new Error(`${name} is required`); return value; }
function isNotFound(error: unknown): boolean { return typeof error === 'object' && error !== null && 'name' in error && (error.name === 'NoSuchKey' || error.name === 'NotFound' || error.name === 'AccessDenied'); }
function isPreconditionFailure(error: unknown): boolean { return typeof error === 'object' && error !== null && 'name' in error && (error.name === 'PreconditionFailed' || error.name === 'ConditionalRequestConflict'); }
function isRecord(value: unknown): value is { download_url: string; expires_at: string } { return typeof value === 'object' && value !== null && 'download_url' in value && typeof value.download_url === 'string' && 'expires_at' in value && typeof value.expires_at === 'string'; }
async function boundedBody(body: unknown, contentLength: number | undefined): Promise<string | null> { if (contentLength !== undefined && (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > 8192)) return null; if (body === undefined || body === null || typeof body !== 'object' || !('transformToByteArray' in body) || typeof body.transformToByteArray !== 'function') return null; const bytes = await (body.transformToByteArray as () => Promise<Uint8Array>)(); return bytes.byteLength <= 8192 ? new TextDecoder().decode(bytes) : null; }
