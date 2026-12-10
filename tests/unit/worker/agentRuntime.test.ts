import { describe, expect, it, vi } from 'vitest';
import { AgentWorkerLoop } from '../../../worker/agentRuntime.js';

function pending(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const workers = [0, 1].map(() => ({ runOnce: vi.fn().mockResolvedValue({ outcome: 'idle' }), stop: vi.fn().mockResolvedValue(undefined) }));
  const dispatcher = { dispatchPending: vi.fn().mockResolvedValue(0) };
  const notifications = { dispatchPending: vi.fn().mockResolvedValue({ sent: 0 }) };
  const protection = { protect: vi.fn().mockResolvedValue(undefined), unprotect: vi.fn().mockResolvedValue(undefined) };
  return { workers, dispatcher, notifications, protection,
    loop: new AgentWorkerLoop(workers, dispatcher, notifications, protection) };
}

describe('AgentWorkerLoop', () => {
  it('別チャット用のclaimを並行実行し重複tickでは二重claimしない', async () => {
    const f = fixture();
    const held = pending();
    const parallelStarted = pending();
    f.workers[0]!.runOnce.mockReturnValue(held.promise);
    f.workers[1]!.runOnce.mockImplementation(async () => { parallelStarted.resolve(); return { outcome: 'idle' }; });
    const one = f.loop.runOnce();
    const duplicate = f.loop.runOnce();
    await parallelStarted.promise;
    expect(f.workers[1]!.runOnce).toHaveBeenCalledTimes(1);
    expect(f.protection.unprotect).not.toHaveBeenCalled();
    held.resolve();
    await Promise.all([one, duplicate]);
    expect(f.workers[0]!.runOnce).toHaveBeenCalledTimes(1);
    expect(f.dispatcher.dispatchPending).toHaveBeenCalledTimes(1);
    expect(f.notifications.dispatchPending).toHaveBeenCalledTimes(1);
    expect(f.protection.unprotect).toHaveBeenCalledTimes(1);
  });

  it('dispatch障害でも他chat処理と通知を進め次のtickでdispatchを再試行する', async () => {
    const f = fixture();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    f.dispatcher.dispatchPending.mockRejectedValueOnce(new Error('provider secret must not be logged'));
    expect(await f.loop.runOnce()).toEqual({ failedTasks: ['generation_dispatch'] });
    expect(f.workers[0]!.runOnce).toHaveBeenCalledOnce();
    expect(f.notifications.dispatchPending).toHaveBeenCalledOnce();
    expect(JSON.stringify(warning.mock.calls)).not.toContain('provider secret');
    await f.loop.runOnce();
    expect(f.dispatcher.dispatchPending).toHaveBeenCalledTimes(2);
    warning.mockRestore();
  });

  it('停止時に実行中処理を待ち新しいclaimを開始しない', async () => {
    const f = fixture();
    const held = pending();
    const started = pending();
    f.workers[0]!.runOnce.mockImplementation(() => { started.resolve(); return held.promise; });
    const tick = f.loop.runOnce();
    await started.promise;
    expect(f.workers[0]!.runOnce).toHaveBeenCalledOnce();
    let stopped = false;
    const stopping = f.loop.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    held.resolve();
    await Promise.all([tick, stopping]);
    await f.loop.runOnce();
    expect(f.workers[0]!.runOnce).toHaveBeenCalledOnce();
    expect(f.workers[1]!.stop).toHaveBeenCalledOnce();
    expect(f.protection.unprotect).toHaveBeenCalledOnce();
  });

  it('task保護に失敗した場合にjobと外部送信を開始しない', async () => {
    const f = fixture();
    f.protection.protect.mockRejectedValue(new Error('protect unavailable'));
    await expect(f.loop.runOnce()).rejects.toThrow('protect unavailable');
    expect(f.workers[0]!.runOnce).not.toHaveBeenCalled();
    expect(f.dispatcher.dispatchPending).not.toHaveBeenCalled();
    expect(f.notifications.dispatchPending).not.toHaveBeenCalled();
  });
});
