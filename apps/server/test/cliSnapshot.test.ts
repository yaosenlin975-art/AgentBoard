import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { AgentAdapter } from '@agentboard/adapters';
import type { CliInfo } from '@agentboard/shared';
import { createCliSnapshotReader, CLI_SNAPSHOT_TTL_MS } from '../src/services/cliSnapshot.js';
import { getCachedClis, invalidateClis, refreshClis } from '../src/services/cliDetect.js';
import { createApp } from '../src/index.js';
import * as serverLog from '../src/services/serverLog.js';
import { createTestDb } from './helpers.js';

const detected = (installed: boolean) => ({ installed, version: installed ? '0.2.2-rc.5' : null });
function adapter() {
  return {
    id: 'dsh', displayName: 'DSH', supportsModelSelection: false, supportsImageInput: () => false, streaming: 'block',
    detect: vi.fn(async () => detected(false)),
    listModels: vi.fn(async () => []),
    runTurn: () => { throw new Error('unused'); },
  } satisfies AgentAdapter;
}

beforeEach(() => invalidateClis());
afterEach(() => { invalidateClis(); vi.restoreAllMocks(); });

describe('CLI 快照 TTL 对账（844855fd）', () => {
  it.each([false, true])('保留启动快照，TTL前零额外探测；到期 installed 从 %s 翻转才广播', async (installed) => {
    const a = adapter();
    a.detect.mockResolvedValue(detected(installed));
    await refreshClis([a]);
    let now = 0;
    const onChange = vi.fn();
    const read = createCliSnapshotReader({ adapters: [a], now: () => now, onChange, onError: vi.fn() });
    a.detect.mockResolvedValue(detected(!installed));
    now = CLI_SNAPSHOT_TTL_MS - 1;
    expect((await read()).clis[0]?.installed).toBe(installed);
    expect(a.detect).toHaveBeenCalledTimes(1);
    now++;
    const next = await read();
    expect(next.clis[0]?.installed).toBe(!installed);
    expect(next.stale).toBe(false);
    expect(a.detect).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(next.clis);
  });

  it('过期并发共享同一个 Promise 与 detect，未完成期间不返回旧值', async () => {
    const a = adapter();
    await refreshClis([a]);
    let now = 0;
    const read = createCliSnapshotReader({ adapters: [a], now: () => now, onChange: vi.fn(), onError: vi.fn() });
    let finish!: (value: ReturnType<typeof detected>) => void;
    a.detect.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    now = CLI_SNAPSHOT_TTL_MS;
    const first = read();
    const second = read();
    expect(second).toBe(first);
    expect(a.detect).toHaveBeenCalledTimes(2); // 启动+单次对账
    finish(detected(true));
    const [one, two] = await Promise.all([first, second]);
    expect(one).toBe(two);
    expect(one.clis[0]?.installed).toBe(true);
  });

  it('内容未变不广播，即使反复到期也只按周期探测', async () => {
    const a = adapter();
    await refreshClis([a]);
    let now = 0;
    const onChange = vi.fn();
    const read = createCliSnapshotReader({ adapters: [a], now: () => now, onChange, onError: vi.fn() });
    for (let i = 1; i <= 3; i++) {
      now = i * CLI_SNAPSHOT_TTL_MS;
      await Promise.all([read(), read(), read()]);
    }
    expect(a.detect).toHaveBeenCalledTimes(4);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('失败原子保留旧快照、显式stale并退避；下一周期恢复且单次广播', async () => {
    const a = adapter();
    await refreshClis([a]);
    const old = getCachedClis();
    let now = 0;
    const onChange = vi.fn();
    const onError = vi.fn();
    const read = createCliSnapshotReader({ adapters: [a], now: () => now, onChange, onError });
    const error = new Error('adapter defect');
    a.detect.mockRejectedValueOnce(error);
    now = CLI_SNAPSHOT_TTL_MS;
    expect(await read()).toEqual({ clis: old, stale: true });
    expect(getCachedClis()).toBe(old);
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(onChange).not.toHaveBeenCalled();
    now++;
    expect((await read()).stale).toBe(true);
    expect(a.detect).toHaveBeenCalledTimes(2);
    a.detect.mockResolvedValue(detected(true));
    now += CLI_SNAPSHOT_TTL_MS;
    const recovered = await read();
    expect(recovered.stale).toBe(false);
    expect(recovered.clis[0]?.installed).toBe(true);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(recovered.clis);
  });

  it('真实createApp HTTP接线：TTL触发重探测、变化广播、失败200保数组与stale/error头', async () => {
    const t = createTestDb();
    const a = adapter();
    a.detect.mockResolvedValue(detected(true));
    const clock = vi.spyOn(Date, 'now');
    let now = Date.now();
    clock.mockImplementation(() => now);
    const log = vi.spyOn(serverLog, 'appendServerLog').mockImplementation(() => {});
    try {
      const created = await createApp({ db: t.db, adapters: [a], refreshClisOnBoot: true });
      const broadcast = vi.spyOn(created.hub, 'broadcast');
      const initial = await request(created.app).get('/api/clis');
      expect(initial.status).toBe(200);
      expect(initial.body[0]).toMatchObject({ id: 'dsh', installed: true, version: '0.2.2-rc.5' });
      expect(initial.headers['x-agentboard-clis-stale']).toBe('false');
      expect(a.detect).toHaveBeenCalledTimes(1);
      a.detect.mockResolvedValue(detected(false));
      now += CLI_SNAPSHOT_TTL_MS;
      const changed = await request(created.app).get('/api/clis');
      expect(changed.body[0].installed).toBe(false);
      expect(broadcast).toHaveBeenCalledExactlyOnceWith({ type: 'clis.changed', clis: changed.body });
      broadcast.mockClear();
      now += CLI_SNAPSHOT_TTL_MS;
      await request(created.app).get('/api/clis');
      expect(broadcast).not.toHaveBeenCalled();
      a.detect.mockRejectedValueOnce(new Error('broken adapter'));
      now += CLI_SNAPSHOT_TTL_MS;
      const failed = await request(created.app).get('/api/clis');
      expect(failed.status).toBe(200);
      expect(failed.body as CliInfo[]).toEqual(changed.body);
      expect(failed.headers['x-agentboard-clis-stale']).toBe('true');
      expect(failed.headers['x-agentboard-clis-error']).toBe('CLI_DETECT_FAILED');
      expect(log).toHaveBeenCalledWith(expect.stringContaining('broken adapter'));
      const attempts = a.detect.mock.calls.length;
      const backoff = await request(created.app).get('/api/clis');
      expect(backoff.headers['x-agentboard-clis-stale']).toBe('true');
      expect(a.detect).toHaveBeenCalledTimes(attempts);
      expect(broadcast).not.toHaveBeenCalled();
      a.detect.mockResolvedValue(detected(true));
      now += CLI_SNAPSHOT_TTL_MS;
      const recovered = await request(created.app).get('/api/clis');
      expect(recovered.headers['x-agentboard-clis-stale']).toBe('false');
      expect(recovered.headers['x-agentboard-clis-error']).toBeUndefined();
      expect(recovered.body[0].installed).toBe(true);
      expect(broadcast).toHaveBeenCalledExactlyOnceWith({ type: 'clis.changed', clis: recovered.body });
    } finally {
      t.cleanup();
    }
  });
});
