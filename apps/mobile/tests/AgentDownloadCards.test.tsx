import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentDownloadCards } from '@/components/agent/AgentDownloadCards';
const state = vi.hoisted(() => ({ download: vi.fn(), organizationId: null as string | null }));
vi.mock('react-native', () => ({ View: 'view', Text: 'text', StyleSheet: { create: <T,>(value: T): T => value } }));
vi.mock('@/components/PrimaryButton', () => ({ PrimaryButton: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) => <button disabled={disabled} onClick={onPress}>{label}</button> }));
vi.mock('@/lib/download', () => ({ downloadAuthenticatedFile: state.download }));
vi.mock('@/state/appState', () => ({ useAppState: () => ({ tokens: null, selection: { organizationId: state.organizationId } }) }));
const id = '11111111-1111-4111-8111-111111111111';
const card = { id, run_id: id, job_id: id, filename: '第1話.pdf', format: 'pdf' as const };
async function render(): Promise<ReactTestRenderer> { let result!: ReactTestRenderer; await act(async () => { result = create(<AgentDownloadCards downloads={[card]} />); }); return result; }
describe('チャットの書き出しボタン', () => {
  beforeEach(() => { state.download.mockReset(); state.download.mockResolvedValue(undefined); state.organizationId = null; });
  it('保存した期限付きURLを再使用せず認証付き既存download経路から保存する', async () => {
    state.organizationId = id; const view = await render();
    await act(async () => { view.root.findByType('button').props.onClick(); });
    expect(state.download).toHaveBeenCalledWith({ path: `/api/exports/${id}/download?organization_id=${id}`, filename: '第1話.pdf', mimeType: 'application/pdf', tokens: null });
  });
  it('連打した場合に同じファイル転送を並行開始しない', async () => {
    let finish!: () => void; state.download.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    const view = await render();
    await act(async () => { view.root.findByType('button').props.onClick(); view.root.findByType('button').props.onClick(); });
    expect(state.download).toHaveBeenCalledOnce();
    await act(async () => finish());
  });
  it('転送に失敗した場合にエラーと再試行可能なボタンを残す', async () => {
    state.download.mockRejectedValue(new Error('offline')); const view = await render();
    await act(async () => { view.root.findByType('button').props.onClick(); });
    expect(JSON.stringify(view.toJSON())).toContain('保存できませんでした');
    expect(view.root.findByType('button').props.disabled).toBe(false);
  });
});
