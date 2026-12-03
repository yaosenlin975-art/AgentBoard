import { describe, expect, it } from 'vitest';
import { mapAcpUpdate, probeAcp, runAcpTurn, type AcpEntry } from '../src/acp.js';
import type { UnifiedEvent } from '../src/types.js';

interface FakeEntryOptions {
  sessionId?: string;
  loadError?: string;
  ask?: boolean;
}

function createFakeEntry(options: FakeEntryOptions = {}): {
  entry: AcpEntry;
  requests: Array<{ method: string; params: unknown }>;
  choice: Promise<{ optionId?: string; cancelled: boolean }>;
} {
  const listeners: AcpEntry['listeners'] = new Set();
  const askWaiters: AcpEntry['askWaiters'] = new Map();
  const requests: Array<{ method: string; params: unknown }> = [];
  let resolveChoice!: (choice: { optionId?: string; cancelled: boolean }) => void;
  const choice = new Promise<{ optionId?: string; cancelled: boolean }>((resolve) => { resolveChoice = resolve; });
  const sessionId = options.sessionId ?? 'ses-acp-1';

  const context = {
    async request(method: string, params: unknown) {
      requests.push({ method, params });
      if (method === 'initialize') return { protocolVersion: 1 };
      if (method === 'session/new') return { sessionId };
      if (method === 'session/load') {
        if (options.loadError) throw new Error(options.loadError);
        return { configOptions: [] };
      }
      if (method === 'session/prompt') {
        if (options.ask) {
          const requestId = `${sessionId}:call-1`;
          for (const listener of listeners) {
            listener.emit({
              type: 'ask',
              request_id: requestId,
              question: '允许执行工具？',
              options: [{ label: '允许' }, { label: '拒绝' }],
              step_id: sessionId,
            });
          }
          askWaiters.set(requestId, {
            resolve: resolveChoice,
            optionIds: ['allow', 'deny'],
            labels: ['允许', '拒绝'],
          });
          await choice;
        }
        for (const listener of listeners) listener.emit({ type: 'text', delta: 'OK' });
        return { stopReason: 'end_turn' };
      }
      throw new Error(`unknown method ${method}`);
    },
  };

  const entry = {
    key: 'fake-acp-entry',
    child: {} as AcpEntry['child'],
    connection: { close() {} } as unknown as AcpEntry['connection'],
    context: context as unknown as AcpEntry['context'],
    listeners,
    askWaiters,
    active: 0,
    disposed: false,
  } as AcpEntry;
  return { entry, requests, choice };
}

describe('ACP session/update → UnifiedEvent 映射', () => {
  it('文本、思考、工具调用与结果逐类映射，未知类型忽略', () => {
    expect(mapAcpUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你好' } }))
      .toEqual([{ type: 'text', delta: '你好' }]);
    expect(mapAcpUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '推理' } }))
      .toEqual([{ type: 'thinking', delta: '推理' }]);
    expect(mapAcpUpdate({ sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'read', rawInput: { path: 'a' } }))
      .toEqual([{ type: 'tool', name: 'read', input: '{"path":"a"}', call_id: 'c1', phase: 'call' }]);
    expect(mapAcpUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', name: 'read', status: 'completed', rawOutput: 'done' }))
      .toEqual([{ type: 'tool', name: 'read', input: '', call_id: 'c1', phase: 'result', output: 'done' }]);
    expect(mapAcpUpdate({ sessionUpdate: 'usage_update', used: 1 })).toEqual([]);
    expect(mapAcpUpdate(null)).toEqual([]);
  });
});

describe('ACP turn：ask → answer、续接与探测缓存', () => {
  it('ask 事件经 answer 回填后继续 prompt，结果带回 adapterSessionId', async () => {
    const { entry, requests, choice } = createFakeEntry({ ask: true });
    const events: UnifiedEvent[] = [];
    const handle = runAcpTurn({
      cwd: 'D:\\w',
      prompt: '执行',
      form: { cmd: 'opencode', prefix: [] },
      openEntry: async () => entry,
    });
    handle.onEvent((event) => events.push(event));
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (events.some((event) => event.type === 'ask')) {
          clearInterval(timer);
          resolve();
        }
      }, 5);
    });
    const ask = events.find((event) => event.type === 'ask');
    expect(ask).toMatchObject({ request_id: 'ses-acp-1:call-1', question: '允许执行工具？' });
    await handle.answer('ses-acp-1:call-1', '允许');
    expect(await choice).toEqual({ optionId: 'allow', cancelled: false });
    expect(await handle.result).toMatchObject({ exitCode: 0, adapterSessionId: 'ses-acp-1' });
    expect(requests.map((r) => r.method)).toEqual(['session/new', 'session/prompt']);
    expect(events.some((event) => event.type === 'text' && event.delta === 'OK')).toBe(true);
  });

  it('session/load 被拒时发 resume failed 错误，供 taskQueue 降级', async () => {
    const { entry, requests } = createFakeEntry({ loadError: 'session not found' });
    const events: UnifiedEvent[] = [];
    const handle = runAcpTurn({
      cwd: 'D:\\w',
      prompt: '继续',
      sessionId: 'ses-old',
      form: { cmd: 'opencode', prefix: [] },
      openEntry: async () => entry,
    });
    handle.onEvent((event) => events.push(event));
    expect(await handle.result).toMatchObject({ exitCode: 1 });
    expect(events.some((event) => event.type === 'error' && event.message.startsWith('resume failed:'))).toBe(true);
    expect(requests.map((r) => r.method)).toEqual(['session/load']);
  });

  it('probeAcp 失败负缓存 60 秒内不重复起进程', async () => {
    let opens = 0;
    const form = { cmd: 'opencode-probe-negative', prefix: [] };
    const open = async (): Promise<AcpEntry> => {
      opens++;
      throw new Error('ACP unavailable');
    };
    expect(await probeAcp('2.4.4', form, 'D:\\probe-negative', undefined, open)).toBe(false);
    expect(await probeAcp('2.4.4', form, 'D:\\probe-negative', undefined, open)).toBe(false);
    expect(opens).toBe(1);
  });
});
