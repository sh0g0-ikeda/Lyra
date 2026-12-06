import React from 'react';
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ReaderPdfExport } from '@/components/ReaderPdfExport';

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
});
