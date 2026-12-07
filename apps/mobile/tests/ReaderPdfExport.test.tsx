import React from 'react';
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ReaderPdfExport } from '@/components/ReaderPdfExport';
import { downloadAuthenticatedFile } from '@/lib/download';

const test = vi.hoisted(() => ({
  createEpisodeExport: vi.fn(),
  getPages: vi.fn(),
  job: undefined as Record<string, unknown> | undefined,
  requestKeys: [] as string[],
}));

vi.mock('react-native', () => ({ StyleSheet: { create: <T,>(value: T): T => value }, Text: 'text', View: 'view' }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (input: { enabled?: boolean }) => ({ data: input.enabled ? test.job : undefined, isError: false, refetch: vi.fn() }),
}));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn(() => test.requestKeys.shift() ?? 'request-key') }));
vi.mock('@/components/PrimaryButton', () => ({ PrimaryButton: (props: Record<string, unknown>) => React.createElement('button', props) }));
vi.mock('@/state/appState', () => ({ useAppState: () => ({
  api: { createEpisodeExport: test.createEpisodeExport, getExportJob: vi.fn(), getPages: test.getPages },
  language: 'ja', selection: { organizationId: null }, sessionKey: 'session', tokens: null,
}) }));
vi.mock('@/lib/download', () => ({ downloadAuthenticatedFile: vi.fn() }));

const pages = { pages: [{ id: 'page-1', page_number: 1, generated_image: { s3_key: 'opaque' } }] };

function exportButton(renderer: ReturnType<typeof create>): { props: { onPress: () => void } } {
  return renderer.root.findByProps({ testID: 'reader-save-pdf' }) as never;
}

describe('ReaderPdfExport', () => {
  beforeEach(() => {
    test.job = undefined;
    test.requestKeys = ['request-key', 'replacement-key'];
    test.getPages.mockReset().mockResolvedValue(pages);
    test.createEpisodeExport.mockReset();
    vi.mocked(downloadAuthenticatedFile).mockReset().mockResolvedValue('content://downloads/manga.pdf');
  });

  it('作成応答が不明でも同じidempotency keyで一度だけ再試行する', async () => {
    test.createEpisodeExport.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ job_id: 'export-1', status: 'queued' });
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(<ReaderPdfExport episodeId="episode-1" />); });
    await act(async () => { exportButton(renderer).props.onPress(); });
    await act(async () => { exportButton(renderer).props.onPress(); });

    expect(test.getPages).toHaveBeenCalledTimes(1);
    expect(test.createEpisodeExport).toHaveBeenCalledTimes(2);
    expect(test.createEpisodeExport.mock.calls[0]?.[2]).toBe('request-key');
    expect(test.createEpisodeExport.mock.calls[1]?.[2]).toBe('request-key');
  });

  it('failed jobを明示的に作り直す場合だけ新しいexport requestを作る', async () => {
    test.createEpisodeExport.mockResolvedValueOnce({ job_id: 'export-1', status: 'queued' }).mockResolvedValueOnce({ job_id: 'export-2', status: 'queued' });
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(<ReaderPdfExport episodeId="episode-1" />); });
    await act(async () => { exportButton(renderer).props.onPress(); });
    test.job = { job_id: 'export-1', status: 'failed', download_ready: false, expires_at: '2099-01-01T00:00:00.000Z' };
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-1" />); });
    await act(async () => { exportButton(renderer).props.onPress(); });

    expect(test.getPages).toHaveBeenCalledTimes(2);
    expect(test.createEpisodeExport.mock.calls[0]?.[2]).toBe('request-key');
    expect(test.createEpisodeExport.mock.calls[1]?.[2]).toBe('replacement-key');
  });

  // One explicit export intent owns preparation and one automatic save. Polling
  // must neither require a second tap nor start duplicate Downloads writes.
  it('PDF作成完了を受け取ると再押下せず一度だけ保存する', async () => {
    test.createEpisodeExport.mockResolvedValue({ job_id: 'export-1', status: 'queued' });
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(<ReaderPdfExport episodeId="episode-1" />); });
    await act(async () => { exportButton(renderer).props.onPress(); });
    expect(downloadAuthenticatedFile).not.toHaveBeenCalled();
    test.job = { job_id: 'export-1', status: 'completed', download_ready: true };
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-1" />); });
    expect(downloadAuthenticatedFile).toHaveBeenCalledTimes(1);
    expect(downloadAuthenticatedFile).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/exports/export-1/download', mimeType: 'application/pdf' }));
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-1" />); });
    expect(downloadAuthenticatedFile).toHaveBeenCalledTimes(1);
  });

  it('話を切り替えた後に前のPDFが完了しても保存を始めない', async () => {
    test.createEpisodeExport.mockResolvedValue({ job_id: 'export-1', status: 'queued' });
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(<ReaderPdfExport episodeId="episode-1" />); });
    await act(async () => { exportButton(renderer).props.onPress(); });
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-2" />); });
    test.job = { job_id: 'export-1', status: 'completed', download_ready: true };
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-2" />); });
    expect(downloadAuthenticatedFile).not.toHaveBeenCalled();
  });

  it('保存失敗後は自動再試行せず明示的な再押下で同じPDFを保存する', async () => {
    vi.mocked(downloadAuthenticatedFile).mockRejectedValueOnce(new Error('network')).mockResolvedValue('content://downloads/manga.pdf');
    test.createEpisodeExport.mockResolvedValue({ job_id: 'export-1', status: 'queued' });
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(<ReaderPdfExport episodeId="episode-1" />); });
    await act(async () => { exportButton(renderer).props.onPress(); });
    test.job = { job_id: 'export-1', status: 'completed', download_ready: true };
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-1" />); });
    expect(downloadAuthenticatedFile).toHaveBeenCalledTimes(1);
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-1" />); });
    expect(downloadAuthenticatedFile).toHaveBeenCalledTimes(1);
    await act(async () => { exportButton(renderer).props.onPress(); });
    expect(downloadAuthenticatedFile).toHaveBeenCalledTimes(2);
    expect(test.createEpisodeExport).toHaveBeenCalledTimes(1);
  });

  it('保存成功を端末に保存されたことだけとして通知する', async () => {
    test.createEpisodeExport.mockResolvedValue({ job_id: 'export-1', status: 'queued' });
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(<ReaderPdfExport episodeId="episode-1" />); });
    expect(JSON.stringify(renderer.toJSON())).not.toContain('PDFを保存しました。');
    await act(async () => { exportButton(renderer).props.onPress(); });
    test.job = { job_id: 'export-1', status: 'completed', download_ready: true };
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-1" />); });

    expect(JSON.stringify(renderer.toJSON())).toContain('PDFを保存しました。');
  });

  it('期限切れのPDFは準備中のままにせず作り直しを案内する', async () => {
    test.createEpisodeExport.mockResolvedValue({ job_id: 'export-1', status: 'queued' });
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(<ReaderPdfExport episodeId="episode-1" />); });
    await act(async () => { exportButton(renderer).props.onPress(); });
    test.job = { job_id: 'export-1', status: 'completed', download_ready: false };
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-1" />); });

    expect(JSON.stringify(renderer.toJSON())).toContain('PDFの有効期限が切れました。作り直してください。');
    expect(JSON.stringify(renderer.toJSON())).toContain('PDFを作り直す');
  });

  it('キュー中でも期限切れなら待機を止め作り直しを明示的に求める', async () => {
    test.createEpisodeExport.mockResolvedValue({ job_id: 'export-1', status: 'queued' });
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(<ReaderPdfExport episodeId="episode-1" />); });
    await act(async () => { exportButton(renderer).props.onPress(); });
    test.job = { job_id: 'export-1', status: 'queued', download_ready: false, expires_at: '1970-01-01T00:00:00.000Z' };
    await act(async () => { renderer.update(<ReaderPdfExport episodeId="episode-1" />); });

    expect(JSON.stringify(renderer.toJSON())).toContain('PDFの有効期限が切れました。作り直してください。');
    expect(JSON.stringify(renderer.toJSON())).toContain('PDFを作り直す');
  });
});
