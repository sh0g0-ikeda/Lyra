import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PushNotificationCoordinator } from '@/components/PushNotificationCoordinator';

const state = vi.hoisted(() => ({
  api: {} as { agentRequest: ReturnType<typeof vi.fn>; getJob: ReturnType<typeof vi.fn>; registerPushToken: ReturnType<typeof vi.fn> },
  appState: null as ((state: string) => void) | null,
  tokenListeners: new Set<(token: { data: string }) => void>(),
  updateSelection: vi.fn(),
}));
vi.mock('expo-crypto', () => ({ randomUUID: () => '11111111-1111-4111-8111-111111111111' }));
vi.mock('expo-device', () => ({ isDevice: true }));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  setNotificationChannelAsync: vi.fn().mockResolvedValue(undefined),
  getPermissionsAsync: vi.fn().mockResolvedValue({ granted: true }),
  getDevicePushTokenAsync: vi.fn().mockResolvedValue({ data: 'native-device-token' }),
  addNotificationResponseReceivedListener: () => ({ remove: vi.fn() }),
  addPushTokenListener: (listener: (token: { data: string }) => void) => {
    state.tokenListeners.add(listener);
    return { remove: () => state.tokenListeners.delete(listener) };
  },
  clearLastNotificationResponseAsync: vi.fn(),
  getLastNotificationResponseAsync: vi.fn().mockResolvedValue(null),
  setNotificationHandler: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, AppState: {
  addEventListener: (_: string, listener: (value: string) => void) => {
    state.appState = listener;
    return { remove: () => { if (state.appState === listener) state.appState = null; } };
  },
} }));
vi.mock('@/lib/storage', () => ({ loadPushInstallationId: vi.fn().mockResolvedValue('11111111-1111-4111-8111-111111111111'), savePushInstallationId: vi.fn() }));
vi.mock('@/lib/pushNavigation', () => ({ handlePushNavigation: vi.fn().mockResolvedValue(false) }));
vi.mock('@/navigation/navigationRef', () => ({ navigateToPushTarget: vi.fn() }));
vi.mock('@/state/appState', () => ({ useAppState: () => ({ api: state.api, language: 'ja', updateSelection: state.updateSelection }) }));

const capability = (enabled: boolean, drain = false) => ({ enabled, drain_enabled: drain, contract_version: 1, max_self_regenerations: 5, max_upload_bytes: 5 * 1024 * 1024 });
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>((done) => { resolve = done; }), resolve: (value) => resolve(value) };
}
const flush = async (): Promise<void> => { await act(async () => { await new Promise((done) => setTimeout(done, 0)); }); };
let renderer: ReactTestRenderer | undefined;
async function mount(): Promise<void> { await act(async () => { renderer = create(<PushNotificationCoordinator />); }); await flush(); }
async function resume(): Promise<void> { await act(async () => { state.appState?.('active'); }); await flush(); }
function flags(): boolean[] { return state.api.registerPushToken.mock.calls.map(([payload]) => payload.work_chat_agent_v1 === true); }

describe('通知capabilityのライフサイクル', () => {
  beforeEach(() => {
    state.tokenListeners.clear(); state.appState = null;
    state.api = { getJob: vi.fn(), agentRequest: vi.fn(), registerPushToken: vi.fn().mockResolvedValue({ status: 'registered' }) };
  });
  afterEach(async () => { await act(async () => { renderer?.unmount(); }); renderer = undefined; });
  it('復帰で0→1→0を確認した場合にnative tokenを最新の値で再登録する', async () => {
    state.api.agentRequest.mockResolvedValueOnce(capability(false)).mockResolvedValueOnce(capability(true)).mockResolvedValueOnce(capability(false));
    await mount(); expect(flags().at(-1)).toBe(false);
    await resume(); expect(flags().at(-1)).toBe(true);
    await resume(); expect(flags().at(-1)).toBe(false);
  });
  it('drain中の場合に受付済みrunの完了通知を有効に保つ', async () => {
    state.api.agentRequest.mockResolvedValue(capability(false, true));
    await mount(); expect(flags().at(-1)).toBe(true);
  });
  it('復帰の問い合わせ順が逆転した場合に古いtrueを捨てる', async () => {
    const old = deferred<ReturnType<typeof capability>>();
    state.api.agentRequest.mockReturnValueOnce(old.promise).mockResolvedValueOnce(capability(false));
    await mount(); await resume(); old.resolve(capability(true)); await flush();
    expect(flags()).not.toContain(true);
  });
  it('sessionが切り替わった場合に旧sessionのtrueを引き継がない', async () => {
    state.api.agentRequest.mockResolvedValue(capability(true)); await mount(); expect(flags().at(-1)).toBe(true);
    const next = deferred<ReturnType<typeof capability>>();
    state.api = { getJob: vi.fn(), agentRequest: vi.fn().mockReturnValue(next.promise), registerPushToken: vi.fn().mockResolvedValue({ status: 'registered' }) };
    await act(async () => { renderer!.update(<PushNotificationCoordinator />); }); await flush();
    expect(flags()).not.toContain(true);
    next.resolve(capability(false)); await flush(); expect(flags()).not.toContain(true);
  });
  it('native tokenが更新された場合に最新capabilityだけを使用する', async () => {
    state.api.agentRequest.mockResolvedValueOnce(capability(false)).mockResolvedValueOnce(capability(true));
    await mount(); await resume();
    expect(state.tokenListeners.size).toBe(1);
    for (const listener of state.tokenListeners) listener({ data: 'rotated-native-token' });
    await flush();
    expect(state.api.registerPushToken).toHaveBeenLastCalledWith(expect.objectContaining({ device_token: 'rotated-native-token', work_chat_agent_v1: true }));
  });
  it('古いtoken登録の応答が遅い場合に新しいcapabilityの登録が最後に確定する', async () => {
    const oldRegistration = deferred<{ status: string }>();
    const persisted: boolean[] = [];
    state.api.agentRequest.mockResolvedValueOnce(capability(false)).mockResolvedValueOnce(capability(true));
    state.api.registerPushToken.mockImplementationOnce(async (payload: { work_chat_agent_v1?: boolean }) => {
      await oldRegistration.promise; persisted.push(payload.work_chat_agent_v1 === true); return { status: 'registered' };
    }).mockImplementation(async (payload: { work_chat_agent_v1?: boolean }) => { persisted.push(payload.work_chat_agent_v1 === true); return { status: 'registered' }; });
    await mount(); await resume(); oldRegistration.resolve({ status: 'registered' }); await flush();
    expect(persisted.at(-1)).toBe(true);
    expect(state.tokenListeners.size).toBe(1);
  });
});
