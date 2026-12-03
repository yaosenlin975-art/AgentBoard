import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asChild, makeAutoChild, makeFakeChild } from './helpers.js';
import { setSpawnFn, type SpawnFn } from '../src/spawn.js';
import { probeAcp, runAcpTurn } from '../src/acp.js';
import { opencodeAdapter } from '../src/opencode.js';
import type { TurnResult, UnifiedEvent } from '../src/types.js';

vi.mock('../src/acp.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/acp.js')>();
  return {
    ...actual,
    probeAcp: vi.fn(),
    runAcpTurn: vi.fn(),
  };
});

const MOCK_EXE = 'C:\\mock\\bin\\opencode.exe';

beforeEach(() => {
  vi.mocked(probeAcp).mockReset();
  vi.mocked(runAcpTurn).mockReset();
  setSpawnFn(((cmd: string) => {
    if (cmd === 'where' || cmd === 'which') {
      return asChild(makeAutoChild([{ source: 'stdout', text: `${MOCK_EXE}\n` }], 0));
    }
    return asChild(makeFakeChild());
  }) as unknown as SpawnFn);
});

describe('opencode ACP 通道切换', () => {
  it('版本满足且探测成功时走 ACP，不再起 run 子进程', async () => {
    vi.mocked(probeAcp).mockResolvedValue(true);
    let finish!: (result: TurnResult) => void;
    const result = new Promise<TurnResult>((resolve) => { finish = resolve; });
    vi.mocked(runAcpTurn).mockImplementation(() => {
      const listeners: Array<(event: UnifiedEvent) => void> = [];
      queueMicrotask(() => {
        listeners.forEach((cb) => cb({ type: 'text', delta: 'ACP' }));
        finish({ exitCode: 0, adapterSessionId: 'ses-acp' });
      });
      return {
        onEvent(cb) { listeners.push(cb); },
        kill: async () => finish({ exitCode: -1, adapterSessionId: null }),
        result,
      };
    });

    const events: UnifiedEvent[] = [];
    const handle = opencodeAdapter.runTurn({
      cwd: '.',
      prompt: '你好',
      detectedCliVersion: 'opencode v2.4.4',
    });
    handle.onEvent((event) => events.push(event));
    expect(await handle.result).toMatchObject({ exitCode: 0, adapterSessionId: 'ses-acp' });
    expect(vi.mocked(probeAcp)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runAcpTurn)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runAcpTurn)).toHaveBeenCalledWith(expect.objectContaining({
      cwd: '.',
      prompt: '你好',
      sessionId: undefined,
    }));
    expect(events).toContainEqual({ type: 'text', delta: 'ACP' });
    expect(events).toContainEqual({ type: 'streaming', granularity: 'token' });
  });

  it('ACP 探测失败时回落既有 run 通道', async () => {
    vi.mocked(probeAcp).mockResolvedValue(false);
    const child = makeFakeChild();
    setSpawnFn(((cmd: string, args: string[]) => {
      if (cmd === 'where' || cmd === 'which') {
        return asChild(makeAutoChild([{ source: 'stdout', text: `${MOCK_EXE}\n` }], 0));
      }
      return args[0] === 'serve' ? asChild(makeAutoChild([], 1)) : asChild(child);
    }) as unknown as SpawnFn);
    const handle = opencodeAdapter.runTurn({
      cwd: '.',
      prompt: '你好',
      detectedCliVersion: 'opencode v2.4.4',
    });
    const done = handle.result;
    await vi.waitFor(() => expect(child.listenerCount('close')).toBeGreaterThan(0));
    child.stdout.emit('data', Buffer.from('{"type":"text","part":{"type":"text","text":"回退"}}\n'));
    child.emit('close', 0);
    expect(await done).toMatchObject({ exitCode: 0 });
    expect(vi.mocked(runAcpTurn)).not.toHaveBeenCalled();
  });
});
