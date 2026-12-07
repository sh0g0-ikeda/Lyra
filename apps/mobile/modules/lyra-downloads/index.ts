import { requireOptionalNativeModule } from 'expo';

interface LyraDownloadsModule {
  savePdfToDownloads(sourceUri: string, filename: string): Promise<string>;
}

export async function savePdfToDownloads(sourceUri: string, filename: string): Promise<string> {
  // Resolve only when used: an older binary/Expo Go must not crash the whole app.
  const module = requireOptionalNativeModule<LyraDownloadsModule>('LyraDownloads');
  if (module === null) {
    throw Object.assign(new Error('DOWNLOAD_INTERRUPTED'), { code: 'DOWNLOAD_INTERRUPTED' });
  }
  return module.savePdfToDownloads(sourceUri, filename);
}
