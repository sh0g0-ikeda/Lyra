import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  classifyFileTransferFailure,
  downloadAuthenticatedFile,
  downloadExternalFile,
  normalizeDownloadFilename
} from '@/lib/download';

const {
  createFileAsyncMock,
  randomUUIDMock,
  savePdfToDownloadsMock,
  requireOptionalNativeModuleMock,
  downloadAsyncMock,
  cancelDownloadMock,
  deleteAsyncMock,
  fileDeleteMock,
  fileCopyMock,
  isAvailableAsyncMock,
  mediaLibraryCreateAssetMock,
  platformMock,
  requestMediaLibraryPermissionsAsyncMock,
  requestDirectoryPermissionsAsyncMock,
  shareAsyncMock
} = vi.hoisted(() => ({
  createFileAsyncMock: vi.fn(),
  randomUUIDMock: vi.fn(),
  savePdfToDownloadsMock: vi.fn(),
  requireOptionalNativeModuleMock: vi.fn(),
  downloadAsyncMock: vi.fn(),
  cancelDownloadMock: vi.fn().mockResolvedValue(undefined),
  deleteAsyncMock: vi.fn(),
  fileDeleteMock: vi.fn(),
  fileCopyMock: vi.fn(),
  isAvailableAsyncMock: vi.fn(),
  mediaLibraryCreateAssetMock: vi.fn(),
  platformMock: { OS: 'ios', Version: 34 },
  requestMediaLibraryPermissionsAsyncMock: vi.fn(),
  requestDirectoryPermissionsAsyncMock: vi.fn(),
  shareAsyncMock: vi.fn()
}));

vi.mock('react-native', () => ({ Platform: platformMock }));
vi.mock('expo', () => ({ requireOptionalNativeModule: requireOptionalNativeModuleMock }));
vi.mock('expo-crypto', () => ({ randomUUID: randomUUIDMock }));

vi.mock('expo-file-system/legacy', () => ({
  StorageAccessFramework: {
    createFileAsync: createFileAsyncMock,
    requestDirectoryPermissionsAsync: requestDirectoryPermissionsAsyncMock
  },
  cacheDirectory: 'file:///cache/',
  documentDirectory: 'file:///documents/',
  downloadAsync: downloadAsyncMock,
  createDownloadResumable: (url: string, fileUri: string, options: unknown) => ({ downloadAsync: () => downloadAsyncMock(url, fileUri, options), cancelAsync: cancelDownloadMock }),
  deleteAsync: deleteAsyncMock
}));

vi.mock('expo-file-system', () => ({
  File: class MockFile {
    public constructor(public readonly uri: string) {}

    public delete(): void {
      fileDeleteMock(this.uri);
    }

    public copy(destination: MockFile, options: { overwrite: boolean }): Promise<void> {
      return fileCopyMock(this.uri, destination.uri, options);
    }
  }
}));

vi.mock('expo-sharing', () => ({
  isAvailableAsync: isAvailableAsyncMock,
  shareAsync: shareAsyncMock
}));

vi.mock('expo-media-library', () => ({
  Asset: { create: mediaLibraryCreateAssetMock },
  requestPermissionsAsync: requestMediaLibraryPermissionsAsyncMock,
}));

vi.mock('@/lib/config', () => ({
  config: { apiBaseUrl: 'https://api.example.test' }
}));

beforeEach(() => {
  platformMock.OS = 'ios';
  platformMock.Version = 34;
  vi.resetAllMocks();
  deleteAsyncMock.mockResolvedValue(undefined);
  randomUUIDMock.mockReturnValue('00000000-0000-4000-8000-000000000001');
  requireOptionalNativeModuleMock.mockReturnValue({ savePdfToDownloads: savePdfToDownloadsMock });
  savePdfToDownloadsMock.mockResolvedValue('content://media/external/downloads/1');
  requestMediaLibraryPermissionsAsyncMock.mockResolvedValue({ status: 'granted' });
  mediaLibraryCreateAssetMock.mockResolvedValue({ id: 'asset-1' });
});

describe('mobile download filenames', () => {
  it('PDF取得が応答しない場合は3分で中断し保存処理を始めない', async () => {
    vi.useFakeTimers();
    try {
      cancelDownloadMock.mockResolvedValue(undefined);
      downloadAsyncMock.mockReturnValue(new Promise(() => undefined));
      const pending = downloadExternalFile({ url: 'https://downloads.example.test/file.pdf', filename: 'file.pdf', mimeType: 'application/pdf' });
      const settled = pending.catch(error => error);
      await vi.advanceTimersByTimeAsync(180000);
      expect(cancelDownloadMock).toHaveBeenCalledTimes(1);
      expect(await settled).toMatchObject({ code: 'NETWORK_UNAVAILABLE' });
      expect(savePdfToDownloadsMock).not.toHaveBeenCalled();
      expect(shareAsyncMock).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('ユーザー指定名からパストラバーサルと予約文字を除去しPNG拡張子を維持する', async () => {
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/my-story-.png' });
    isAvailableAsyncMock.mockResolvedValue(true);
    shareAsyncMock.mockResolvedValue(undefined);

    await downloadAuthenticatedFile({
      path: '/api/pages/page-1/export-image',
      filename: '../../my:story?.zip',
      mimeType: 'image/png',
      tokens: null
    });

    expect(normalizeDownloadFilename('../../my:story?.zip', 'png', 'lyra-page')).toBe('my-story-.png');
    expect(downloadAsyncMock).toHaveBeenCalledWith(
      'https://api.example.test/api/pages/page-1/export-image',
      'file:///cache/my-story-.png',
      { headers: undefined }
    );
  });

  it('法人利用履歴CSVを.csv拡張子で保存して共有する', async () => {
    downloadAsyncMock.mockResolvedValue({
      status: 200,
      uri: 'file:///cache/lyra-organization-usage.csv'
    });
    isAvailableAsyncMock.mockResolvedValue(true);
    shareAsyncMock.mockResolvedValue(undefined);

    await downloadAuthenticatedFile({
      path: '/api/organizations/org-1/usage.csv',
      filename: 'lyra-organization-usage',
      mimeType: 'text/csv',
      tokens: {
        accessToken: null,
        expiresAt: null,
        idToken: 'id-token',
        refreshToken: null,
        tokenType: null
      }
    });

    expect(downloadAsyncMock).toHaveBeenCalledWith(
      'https://api.example.test/api/organizations/org-1/usage.csv',
      'file:///cache/lyra-organization-usage.csv',
      { headers: { Authorization: 'Bearer id-token' } }
    );
    expect(shareAsyncMock).toHaveBeenCalledWith(
      'file:///cache/lyra-organization-usage.csv',
      { mimeType: 'text/csv' }
    );
  });

  it('Android画像は選択フォルダを開かずライブラリへ保存する', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/page.png' });
    await expect(downloadAuthenticatedFile({
      path: '/api/pages/page-1/export-image',
      filename: 'page.png',
      mimeType: 'image/png',
      tokens: null
    })).resolves.toBe('file:///cache/page.png');
    expect(mediaLibraryCreateAssetMock).toHaveBeenCalledWith('file:///cache/page.png');
    expect(requestDirectoryPermissionsAsyncMock).not.toHaveBeenCalled();
    expect(shareAsyncMock).not.toHaveBeenCalled();
  });

  it('画像はフォルダ選択や共有を開かず画像ライブラリへ直接保存する', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/page.png' });
    requestMediaLibraryPermissionsAsyncMock.mockResolvedValue({ status: 'granted' });
    await expect(downloadAuthenticatedFile({
      path: '/api/pages/page-1/export-image',
      filename: 'page.png',
      mimeType: 'image/png',
      tokens: null
    })).resolves.toBe('file:///cache/page.png');

    expect(requestMediaLibraryPermissionsAsyncMock).toHaveBeenCalledOnce();
    expect(requestMediaLibraryPermissionsAsyncMock).toHaveBeenCalledWith(true, ['photo']);
    expect(mediaLibraryCreateAssetMock).toHaveBeenCalledWith('file:///cache/page.png');
    expect(requestDirectoryPermissionsAsyncMock).not.toHaveBeenCalled();
    expect(shareAsyncMock).not.toHaveBeenCalled();
  });

  it('Android画像ライブラリへの書込みが失敗した場合は既存の共有経路へフォールバックする', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/page.png' });
    mediaLibraryCreateAssetMock.mockRejectedValue(new Error('Media store is unavailable'));
    isAvailableAsyncMock.mockResolvedValue(true);
    shareAsyncMock.mockResolvedValue(undefined);

    await expect(downloadAuthenticatedFile({
      path: '/api/pages/page-1/export-image', filename: 'page.png', mimeType: 'image/png', tokens: null
    })).resolves.toBe('file:///cache/page.png');

    expect(shareAsyncMock).toHaveBeenCalledWith('file:///cache/page.png', { mimeType: 'image/png' });
  });

  // expo-media-library on web cannot grant write access; preserve the established share fallback.
  it('Web画像はMediaLibrary権限を要求せず共有経路へ渡す', async () => {
    platformMock.OS = 'web';
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/page.png' });
    isAvailableAsyncMock.mockResolvedValue(true);
    shareAsyncMock.mockResolvedValue(undefined);

    await expect(downloadAuthenticatedFile({
      path: '/api/pages/page-1/export-image',
      filename: 'page.png',
      mimeType: 'image/png',
      tokens: null
    })).resolves.toBe('file:///cache/page.png');

    expect(requestMediaLibraryPermissionsAsyncMock).not.toHaveBeenCalled();
    expect(mediaLibraryCreateAssetMock).not.toHaveBeenCalled();
    expect(shareAsyncMock).toHaveBeenCalledWith('file:///cache/page.png', { mimeType: 'image/png' });
  });

  // Spec export/security contract: keep the existing authorized download, then publish the
  // PDF into Android public Downloads without a picker. Native failures remain stable errors.
  it('AndroidのPDFはフォルダ選択や共有を開かずDownloadsへ直接保存する', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/chapter.pdf' });
    await expect(downloadAuthenticatedFile({
      path: '/api/exports/export-job-1/download', filename: '../../chapter.pdf',
      mimeType: 'application/pdf', tokens: null
    })).resolves.toBe('content://media/external/downloads/1');
    expect(savePdfToDownloadsMock).toHaveBeenCalledWith('file:///cache/chapter.pdf', 'chapter.pdf');
    expect(requestDirectoryPermissionsAsyncMock).not.toHaveBeenCalled();
    expect(shareAsyncMock).not.toHaveBeenCalled();
    expect(mediaLibraryCreateAssetMock).not.toHaveBeenCalled();
  });

  it('Androidの署名付きURLのPDFもDownloadsへ直接保存する', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/export.pdf' });
    await expect(downloadExternalFile({
      url: 'https://cdn.example.test/export.pdf', filename: 'export.pdf', mimeType: 'application/pdf'
    })).resolves.toBe('content://media/external/downloads/1');
    expect(savePdfToDownloadsMock).toHaveBeenCalledWith('file:///cache/export.pdf', 'export.pdf');
    expect(requestDirectoryPermissionsAsyncMock).not.toHaveBeenCalled();
    expect(shareAsyncMock).not.toHaveBeenCalled();
  });

  it.each(['STORAGE_FULL', 'DOWNLOAD_INTERRUPTED'] as const)(
    'AndroidのPDF保存失敗%sは共有へ逃がさず安定したエラーを返す', async (code) => {
      platformMock.OS = 'android';
      downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/chapter.pdf' });
      savePdfToDownloadsMock.mockRejectedValueOnce({ code, message: 'native private details' });
      await expect(downloadAuthenticatedFile({
        path: '/api/exports/export-job-1/download', filename: 'chapter.pdf',
        mimeType: 'application/pdf', tokens: null
      })).rejects.toMatchObject({ code, message: code });
      expect(requestDirectoryPermissionsAsyncMock).not.toHaveBeenCalled();
      expect(shareAsyncMock).not.toHaveBeenCalled();
    }
  );

  it('AndroidでネイティブPDF保存がない場合はアプリ全体を落とさず保存失敗を返す', async () => {
    platformMock.OS = 'android';
    requireOptionalNativeModuleMock.mockReturnValueOnce(null);
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/chapter.pdf' });
    await expect(downloadAuthenticatedFile({
      path: '/api/exports/export-job-1/download', filename: 'chapter.pdf',
      mimeType: 'application/pdf', tokens: null
    })).rejects.toMatchObject({ code: 'DOWNLOAD_INTERRUPTED' });
    expect(requestDirectoryPermissionsAsyncMock).not.toHaveBeenCalled();
    expect(shareAsyncMock).not.toHaveBeenCalled();
  });

  it('AndroidのPDF保存失敗時も取得用の一時ファイルを削除する', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockRejectedValueOnce(new Error('Network request failed'));
    await expect(downloadExternalFile({
      url: 'https://cdn.example.test/export.pdf', filename: 'export.pdf', mimeType: 'application/pdf'
    })).rejects.toMatchObject({ code: 'NETWORK_UNAVAILABLE' });
    expect(deleteAsyncMock).toHaveBeenCalledWith(
      'file:///cache/lyra-pdf-00000000-0000-4000-8000-000000000001.pdf', { idempotent: true }
    );
    expect(savePdfToDownloadsMock).not.toHaveBeenCalled();
  });

  it('一時ファイル削除に失敗してもDownloadsへの保存成功は維持する', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/export.pdf' });
    deleteAsyncMock.mockRejectedValueOnce(new Error('cache removal failed'));
    await expect(downloadExternalFile({
      url: 'https://cdn.example.test/export.pdf', filename: 'export.pdf', mimeType: 'application/pdf'
    })).resolves.toBe('content://media/external/downloads/1');
    expect(deleteAsyncMock).toHaveBeenCalledOnce();
  });

  it('同名PDFを同時保存しても取得用ファイルを共有しない', async () => {
    platformMock.OS = 'android';
    randomUUIDMock.mockReturnValueOnce('first').mockReturnValueOnce('second');
    downloadAsyncMock.mockImplementation(async (_url: string, uri: string) => ({ status: 200, uri }));
    await Promise.all([1, 2].map(() => downloadExternalFile({
      url: 'https://cdn.example.test/export.pdf', filename: 'export.pdf', mimeType: 'application/pdf'
    })));
    expect(savePdfToDownloadsMock.mock.calls).toEqual([
      ['file:///cache/lyra-pdf-first.pdf', 'export.pdf'],
      ['file:///cache/lyra-pdf-second.pdf', 'export.pdf']
    ]);
    expect(deleteAsyncMock).toHaveBeenCalledTimes(2);
  });

  it('Android9以前のPDFは既存の保存先選択を維持する', async () => {
    platformMock.OS = 'android';
    platformMock.Version = 28;
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/chapter.pdf' });
    requestDirectoryPermissionsAsyncMock.mockResolvedValue({
      directoryUri: 'content://downloads/tree', granted: true
    });
    createFileAsyncMock.mockResolvedValue('content://downloads/chapter.pdf');
    fileCopyMock.mockResolvedValue(undefined);
    await expect(downloadAuthenticatedFile({
      path: '/api/exports/export-job-1/download', filename: 'chapter.pdf',
      mimeType: 'application/pdf', tokens: null
    })).resolves.toBe('content://downloads/chapter.pdf');
    expect(savePdfToDownloadsMock).not.toHaveBeenCalled();
    expect(deleteAsyncMock).not.toHaveBeenCalled();
  });

  it('AndroidのZIPは従来の保存先選択を維持する', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/chapter.zip' });
    requestDirectoryPermissionsAsyncMock.mockResolvedValue({
      directoryUri: 'content://downloads/tree', granted: true
    });
    createFileAsyncMock.mockResolvedValue('content://downloads/chapter.zip');
    fileCopyMock.mockResolvedValue(undefined);
    await expect(downloadAuthenticatedFile({
      path: '/api/exports/export-job-1/download', filename: 'chapter.zip',
      mimeType: 'application/zip', tokens: null
    })).resolves.toBe('content://downloads/chapter.zip');
    expect(fileCopyMock).toHaveBeenCalledWith(
      'file:///cache/chapter.zip', 'content://downloads/chapter.zip', { overwrite: true }
    );
    expect(savePdfToDownloadsMock).not.toHaveBeenCalled();
  });

  it('AndroidではAPIが返した実際の画像MIMEをライブラリへ保存する', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockResolvedValue({
      status: 200,
      uri: 'file:///cache/page.png',
      mimeType: 'image/jpeg'
    });
    await downloadAuthenticatedFile({
      path: '/api/pages/page-1/export-image',
      filename: 'page',
      mimeType: 'image/png',
      tokens: null
    });

    expect(mediaLibraryCreateAssetMock).toHaveBeenCalledWith('file:///cache/page.png');
    expect(requestDirectoryPermissionsAsyncMock).not.toHaveBeenCalled();
  });

  it('Androidのフォルダ選択が取消例外を返した場合も共有画面を開かない', async () => {
    platformMock.OS = 'android';
    downloadAsyncMock.mockResolvedValue({ status: 200, uri: 'file:///cache/chapter.zip' });
    requestDirectoryPermissionsAsyncMock.mockRejectedValue(
      new Error('User cancelled directory picker')
    );
    isAvailableAsyncMock.mockResolvedValue(true);

    await expect(downloadAuthenticatedFile({
      path: '/api/exports/export-job-1/download',
      filename: 'chapter.zip',
      mimeType: 'application/zip',
      tokens: null
    })).rejects.toMatchObject({ code: 'DOWNLOAD_CANCELED' });

    expect(shareAsyncMock).not.toHaveBeenCalled();
  });
});

describe('mobile download failure classification', () => {
  it.each([
    ['User cancelled the share sheet', 'DOWNLOAD_CANCELED'],
    ['The transfer was interrupted', 'DOWNLOAD_INTERRUPTED'],
    ['Network request failed', 'NETWORK_UNAVAILABLE'],
    ['ENOSPC: no space left on device', 'STORAGE_FULL'],
    ['Sharing is unavailable', 'SHARING_UNAVAILABLE']
  ] as const)('%s を安全な区分に変換する', (message, expectedCode) => {
    expect(classifyFileTransferFailure(new Error(message)).code).toBe(expectedCode);
  });

  it.each([
    ['Network request failed', 'NETWORK_UNAVAILABLE'],
    ['ENOSPC: no space left on device', 'STORAGE_FULL'],
    ['The transfer was interrupted', 'DOWNLOAD_INTERRUPTED']
  ] as const)('署名付きURLの取得失敗 %s を %s として返す', async (message, expectedCode) => {
    downloadAsyncMock.mockRejectedValueOnce(new Error(message));

    await expect(
      downloadExternalFile({
        filename: 'export.pdf',
        mimeType: 'application/pdf',
        url: 'https://downloads.example.test/export.pdf?signature=safe'
      })
    ).rejects.toMatchObject({ code: expectedCode });
    expect(downloadAsyncMock).toHaveBeenCalledWith(
      'https://downloads.example.test/export.pdf?signature=safe',
      'file:///cache/export.pdf',
      { headers: undefined }
    );
  });

  it('共有先がない端末を共有不可として返す', async () => {
    downloadAsyncMock.mockResolvedValueOnce({ status: 200, uri: 'file:///cache/export.pdf' });
    isAvailableAsyncMock.mockResolvedValueOnce(false);

    await expect(
      downloadExternalFile({
        filename: 'export.pdf',
        mimeType: 'application/pdf',
        url: 'https://downloads.example.test/export.pdf?signature=safe'
      })
    ).rejects.toMatchObject({ code: 'SHARING_UNAVAILABLE' });
  });

  it('共有シートの取消をダウンロード取消として返す', async () => {
    downloadAsyncMock.mockResolvedValueOnce({ status: 200, uri: 'file:///cache/export.pdf' });
    isAvailableAsyncMock.mockResolvedValueOnce(true);
    shareAsyncMock.mockRejectedValueOnce(new Error('User cancelled the share sheet'));

    await expect(
      downloadExternalFile({
        filename: 'export.pdf',
        mimeType: 'application/pdf',
        url: 'https://downloads.example.test/export.pdf?signature=safe'
      })
    ).rejects.toMatchObject({ code: 'DOWNLOAD_CANCELED' });
  });
});
