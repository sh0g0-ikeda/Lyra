import { randomUUID } from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import type { AuthTokens } from '@/domain/types';
import { config } from '@/lib/config';
import { MobileFileTransferError } from '@/lib/fileTransferError';

interface DownloadAuthenticatedFileParams {
  path: string;
  filename: string;
  tokens: AuthTokens | null;
  mimeType: string;
}

interface DownloadExternalFileParams {
  url: string;
  filename: string;
  mimeType: string;
  headers?: Record<string, string>;
}

const extensionFromMimeType = (mimeType: string): string => {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType === 'application/zip') return 'zip';
  if (mimeType === 'text/csv') return 'csv';
  return 'bin';
};

export const normalizeDownloadFilename = (
  filename: string,
  extension: string,
  fallbackStem: string
): string => {
  const safeExtension = extension.replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'bin';
  const basename = filename.trim().replace(/\\/g, '/').split('/').at(-1) ?? '';
  const stem = basename
    .replace(/\.[A-Za-z0-9]{1,10}$/u, '')
    .replace(/[<>:"/\\|?*\u0000-\u001F]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, Math.max(1, 80 - safeExtension.length - 1));
  const safeStem = stem === '.' || stem === '..' || stem.length === 0 ? fallbackStem : stem;
  return `${safeStem}.${safeExtension}`;
};

const assertSuccessfulDownload = (status: number): void => {
  if (status < 200 || status >= 300) {
    throw new Error(`File download failed with status ${status}.`);
  }
};

const storageAccessFrameworkDisplayName = (filename: string): string =>
  filename.replace(/\.[A-Za-z0-9]{1,10}$/u, '') || 'lyra-download';

const shareDownloadedFile = async (
  sourceUri: string,
  mimeType: string
): Promise<string> => {
  if (!(await Sharing.isAvailableAsync())) {
    throw new MobileFileTransferError('SHARING_UNAVAILABLE');
  }
  await Sharing.shareAsync(sourceUri, { mimeType });
  return sourceUri;
};

const downloadedMimeType = (
  requestedMimeType: string,
  responseMimeType: string | null | undefined
): string => {
  if (
    requestedMimeType.startsWith('image/') &&
    (responseMimeType === 'image/png' ||
      responseMimeType === 'image/jpeg' ||
      responseMimeType === 'image/webp')
  ) {
    return responseMimeType;
  }
  return requestedMimeType;
};

const isImageMimeType = (mimeType: string): boolean => mimeType.startsWith('image/');

const usesAndroidDownloads = (mimeType: string): boolean =>
  Platform.OS === 'android' && Number(Platform.Version) >= 29 && mimeType === 'application/pdf';

const PDF_DOWNLOAD_TIMEOUT_MS = 180000;

async function downloadToCache(url: string, uri: string, headers: Record<string, string> | undefined, mimeType: string): Promise<FileSystem.FileSystemDownloadResult> {
  if (mimeType !== 'application/pdf') return FileSystem.downloadAsync(url, uri, { headers });
  const transfer = FileSystem.createDownloadResumable(url, uri, { headers });
  const operation = transfer.downloadAsync();
  let expired = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          expired = true;
          // Cancellation is best effort, but UI recovery must not wait for a stalled native task.
          try { void transfer.cancelAsync().catch(() => undefined); } catch { /* already completed */ }
          reject(new MobileFileTransferError('NETWORK_UNAVAILABLE'));
        }, PDF_DOWNLOAD_TIMEOUT_MS);
      })
    ]);
    if (result === undefined) throw new MobileFileTransferError('DOWNLOAD_INTERRUPTED');
    return result;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    if (expired && usesAndroidDownloads(mimeType)) {
      // Modern Android PDF cache paths are unique per attempt. A late completion
      // may clean up only that attempt, and can never publish a second Downloads file.
      void operation.then(result => removeTemporaryPdf(result?.uri ?? uri), () => removeTemporaryPdf(uri));
    }
  }
}

const removeTemporaryPdf = async (uri: string): Promise<void> => {
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    // Cache cleanup must not turn a published Downloads file into a reported failure.
  }
};

const saveImageToLibrary = async (sourceUri: string, mimeType: string): Promise<string> => {
  const permission = await requestPermissionsAsync(true, ['photo']);
  if (permission.status !== 'granted') {
    throw new MobileFileTransferError('DOWNLOAD_CANCELED');
  }
  try {
    await Asset.create(sourceUri);
    return sourceUri;
  } catch (error) {
    const classified = classifyFileTransferFailure(error);
    if (classified.code === 'DOWNLOAD_CANCELED') throw classified;
    return shareDownloadedFile(sourceUri, mimeType);
  }
};

const saveDownloadedFile = async (
  sourceUri: string,
  filename: string,
  mimeType: string
): Promise<string> => {
  if (Platform.OS !== 'web' && isImageMimeType(mimeType)) {
    return saveImageToLibrary(sourceUri, mimeType);
  }
  if (usesAndroidDownloads(mimeType)) {
    // Android 10+ publishes PDFs directly in public Downloads. Keep old Android SAF,
    // iOS sharing, and image-library contracts; export authorization remains upstream.
    const { savePdfToDownloads } = await import('../../modules/lyra-downloads');
    return savePdfToDownloads(sourceUri, filename);
  }
  if (Platform.OS === 'android') {
    let permission: FileSystem.FileSystemRequestDirectoryPermissionsResult;
    try {
      permission = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    } catch (error) {
      const classified = classifyFileTransferFailure(error);
      if (classified.code === 'DOWNLOAD_CANCELED') {
        throw classified;
      }
      return shareDownloadedFile(sourceUri, mimeType);
    }
    if (!permission.granted || permission.directoryUri.length === 0) {
      throw new MobileFileTransferError('DOWNLOAD_CANCELED');
    }
    let destination: InstanceType<typeof import('expo-file-system').File> | null = null;
    try {
      const destinationUri = await FileSystem.StorageAccessFramework.createFileAsync(
        permission.directoryUri,
        storageAccessFrameworkDisplayName(filename),
        mimeType
      );
      const { File } = await import('expo-file-system');
      const source = new File(sourceUri);
      destination = new File(destinationUri);
      await source.copy(destination, { overwrite: true });
      return destinationUri;
    } catch {
      try {
        destination?.delete();
      } catch {
        // The provider may already have removed or invalidated the empty destination.
      }
      return shareDownloadedFile(sourceUri, mimeType);
    }
  }
  return shareDownloadedFile(sourceUri, mimeType);
};

export const classifyFileTransferFailure = (error: unknown): MobileFileTransferError => {
  if (error instanceof MobileFileTransferError) {
    return error;
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    if (error.code === 'STORAGE_FULL' || error.code === 'DOWNLOAD_INTERRUPTED') {
      return new MobileFileTransferError(error.code);
    }
  }
  const name = error instanceof Error ? error.name.toLowerCase() : '';
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  const detail = `${name} ${message}`;
  if (/(cancelled|canceled|user cancel|aborterror)/u.test(detail)) {
    return new MobileFileTransferError('DOWNLOAD_CANCELED');
  }
  if (/(no space|storage full|disk full|enospc|out of storage)/u.test(detail)) {
    return new MobileFileTransferError('STORAGE_FULL');
  }
  if (/(sharing.*unavailable|share.*unavailable|sharing is not available)/u.test(detail)) {
    return new MobileFileTransferError('SHARING_UNAVAILABLE');
  }
  if (/(network|offline|failed to fetch|connection|timed out|timeout|dns|unreachable)/u.test(detail)) {
    return new MobileFileTransferError('NETWORK_UNAVAILABLE');
  }
  return new MobileFileTransferError('DOWNLOAD_INTERRUPTED');
};

export async function downloadAuthenticatedFile({
  path,
  filename,
  tokens,
  mimeType
}: DownloadAuthenticatedFileParams): Promise<string> {
  const directory = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
  if (directory === null) {
    throw new MobileFileTransferError('STORAGE_FULL');
  }

  const cacheFilename = normalizeDownloadFilename(filename, extensionFromMimeType(mimeType), 'lyra-download');
  const temporaryPdf = usesAndroidDownloads(mimeType);
  const fileUri = `${directory}${temporaryPdf ? `lyra-pdf-${randomUUID()}.pdf` : cacheFilename}`;
  const baseUrl = config.apiBaseUrl.replace(/\/+$/, '');
  const headers = tokens === null ? undefined : { Authorization: `Bearer ${tokens.idToken}` };
  try {
    const result = await downloadToCache(`${baseUrl}${path}`, fileUri, headers, mimeType);
    assertSuccessfulDownload(result.status);
    const effectiveMimeType = downloadedMimeType(mimeType, result.mimeType);
    const savedFilename = normalizeDownloadFilename(
      filename,
      extensionFromMimeType(effectiveMimeType),
      'lyra-download'
    );
    return await saveDownloadedFile(result.uri, savedFilename, effectiveMimeType);
  } catch (error) {
    throw classifyFileTransferFailure(error);
  } finally {
    if (temporaryPdf) await removeTemporaryPdf(fileUri);
  }
}

export async function downloadExternalFile({
  url,
  filename,
  mimeType,
  headers
}: DownloadExternalFileParams): Promise<string> {
  if (!url.startsWith('https://')) {
    throw new MobileFileTransferError('DOWNLOAD_INTERRUPTED');
  }
  const directory = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
  if (directory === null) {
    throw new MobileFileTransferError('STORAGE_FULL');
  }

  const safeFilename = normalizeDownloadFilename(filename, extensionFromMimeType(mimeType), 'lyra-export');
  const temporaryPdf = usesAndroidDownloads(mimeType);
  const fileUri = `${directory}${temporaryPdf ? `lyra-pdf-${randomUUID()}.pdf` : safeFilename}`;
  try {
    const result = await downloadToCache(url, fileUri, headers, mimeType);
    assertSuccessfulDownload(result.status);
    return await saveDownloadedFile(result.uri, safeFilename, mimeType);
  } catch (error) {
    throw classifyFileTransferFailure(error);
  } finally {
    if (temporaryPdf) await removeTemporaryPdf(fileUri);
  }
}

export const appendOrganizationQuery = (path: string, organizationId: string | null): string => {
  if (organizationId === null || organizationId.trim().length === 0) {
    return path;
  }
  return `${path}${path.includes('?') ? '&' : '?'}organization_id=${encodeURIComponent(organizationId)}`;
};
