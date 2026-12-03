/**
 * ACP (Agent Client Protocol) transport for opencode.
 *
 * Uses @agentclientprotocol/sdk for JSON-RPC framing and schema types. The
 * child process is kept alive between turns; a fingerprint check prevents
 * reusing it under a different cwd/model, and an idle timer reaps it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import {
  client,
  ndJsonStream,
  type ClientConnection,
  type ClientContext,
  type PermissionOptionId,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import { resolveSpawnForm, type SpawnForm } from './spawn.js';
import type { TurnHandle, TurnResult, UnifiedEvent } from './types.js';

const IDLE_TTL_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return String(value);
  }
}

/** v1.15 is the first opencode release whose `acp` subcommand is usable here. */
export function acpSupportedVersion(version: string | null | undefined): boolean {
  const match = /(\d+)\.(\d+)/.exec(version ?? '');
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 1 || (major === 1 && minor >= 15);
}

/**
 * Pure ACP `session/update` → UnifiedEvent mapper. Unknown update kinds are
 * deliberately ignored: ACP adds protocol updates faster than this adapter can
 * render them, and an unknown frame must never fail a turn.
 */
export function mapAcpUpdate(update: unknown): UnifiedEvent[] {
  if (!isRecord(update)) return [];
  const kind = update.sessionUpdate;
  if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
    const content = update.content;
    if (!isRecord(content) || content.type !== 'text' || typeof content.text !== 'string') return [];
    return [{ type: kind === 'agent_thought_chunk' ? 'thinking' : 'text', delta: content.text }];
  }
  if (kind === 'tool_call') {
    return [{
      type: 'tool',
      name: typeof update.name === 'string' && update.name !== '' ? update.name : 'tool',
      input: stringify(update.rawInput),
      call_id: typeof update.toolCallId === 'string' ? update.toolCallId : null,
      phase: 'call',
    }];
  }
  if (kind === 'tool_call_update') {
    const status = update.status;
    if (status !== 'completed' && status !== 'failed') return [];
    const output = update.rawOutput ?? update.content ?? '';
    return [{
      type: 'tool',
      name: typeof update.name === 'string' && update.name !== '' ? update.name : 'tool',
      input: '',
      call_id: typeof update.toolCallId === 'string' ? update.toolCallId : null,
      phase: 'result',
      output: status === 'failed' && (output === '' || output === null) ? 'failed' : stringify(output),
    }];
  }
  return [];
}

interface AcpListener {
  sessionId: string;
  emit: (event: UnifiedEvent) => void;
}

interface AcpAskWaiter {
  resolve: (choice: { optionId?: string; cancelled: boolean }) => void;
  optionIds: string[];
  labels: string[];
}

export interface AcpEntry {
  key: string;
  child: ChildProcess;
  connection: ClientConnection;
  context: ClientContext;
  listeners: Set<AcpListener>;
  askWaiters: Map<string, AcpAskWaiter>;
  active: number;
  idleTimer?: NodeJS.Timeout;
  disposed: boolean;
}

const pool = new Map<string, AcpEntry>();

function fingerprint(form: SpawnForm, cwd: string, model: string | undefined): string {
  return JSON.stringify([form.cmd, form.prefix, cwd, model ?? null]);
}

function closeEntry(entry: AcpEntry): void {
  if (entry.disposed) return;
  entry.disposed = true;
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  pool.delete(entry.key);
  for (const waiter of entry.askWaiters.values()) waiter.resolve({ cancelled: true });
  entry.askWaiters.clear();
  try { entry.connection.close(); } catch { /* already closed */ }
  entry.child.kill();
}

function releaseEntry(entry: AcpEntry): void {
  entry.active = Math.max(0, entry.active - 1);
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
  if (entry.disposed || entry.active > 0) return;
  entry.idleTimer = setTimeout(() => closeEntry(entry), IDLE_TTL_MS);
  entry.idleTimer.unref?.();
}

async function openEntry(form: SpawnForm, cwd: string, model: string | undefined): Promise<AcpEntry> {
  const key = fingerprint(form, cwd, model);
  const cached = pool.get(key);
  if (cached && !cached.disposed) {
    if (cached.idleTimer) {
      clearTimeout(cached.idleTimer);
      cached.idleTimer = undefined;
    }
    return cached;
  }

  const child = spawn(form.cmd, [...form.prefix, 'acp'], {
    cwd,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (!child.stdin || !child.stdout) {
    child.kill();
    throw new Error('opencode ACP 子进程的 stdio 不可用');
  }
  const output = Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>;
  const input = Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>;
  const stream = ndJsonStream(output, input);

  const entry: AcpEntry = {
    key,
    child,
    connection: undefined as unknown as ClientConnection,
    context: undefined as unknown as ClientContext,
    listeners: new Set(),
    askWaiters: new Map(),
    active: 0,
    disposed: false,
  };
  child.once('close', () => closeEntry(entry));

  const app = client({ name: 'agentboard-acp' })
    .onNotification('session/update', ({ params }: { params: SessionNotification }) => {
      for (const listener of entry.listeners) {
        if (listener.sessionId === params.sessionId) {
          for (const event of mapAcpUpdate(params.update)) listener.emit(event);
        }
      }
    })
    .onRequest('session/request_permission', async ({ params }: { params: RequestPermissionRequest }): Promise<RequestPermissionResponse> => {
      const requestId = `${params.sessionId}:${params.toolCall.toolCallId}`;
      for (const listener of entry.listeners) {
        if (listener.sessionId !== params.sessionId) continue;
        listener.emit({
          type: 'ask',
          request_id: requestId,
          question: params.toolCall.title ?? `是否允许执行工具 ${params.toolCall.name ?? 'tool'}？`,
          options: params.options.map((option) => ({ label: option.name, description: option.kind })),
          step_id: params.sessionId,
        });
      }
      const choice = await new Promise<{ optionId?: string; cancelled: boolean }>((resolve) => {
        entry.askWaiters.set(requestId, {
          resolve,
          optionIds: params.options.map((option) => option.optionId),
          labels: params.options.map((option) => option.name),
        });
      });
      if (choice.cancelled || !choice.optionId) return { outcome: { outcome: 'cancelled' } };
      return {
        outcome: {
          outcome: 'selected',
          optionId: choice.optionId as PermissionOptionId,
        },
      };
    });

  const connection = app.connect(stream);
  entry.connection = connection;
  entry.context = connection.agent;
  try {
    await entry.context.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: true },
      },
      clientInfo: { name: 'agentboard', version: '0.1.0' },
    });
  } catch (error) {
    closeEntry(entry);
    throw error;
  }
  pool.set(key, entry);
  return entry;
}

const probeCache = new Map<string, { ok: boolean; at: number }>();

/**
 * Check whether a usable ACP handshake exists without consuming a turn. A
 * cached negative result expires after the idle TTL so a temporarily broken
 * CLI can be retried; a positive result is backed by the shared entry pool.
 */
export async function probeAcp(
  version: string | null | undefined,
  form: SpawnForm,
  cwd: string,
  model?: string,
  open?: (form: SpawnForm, cwd: string, model: string | undefined) => Promise<AcpEntry>,
): Promise<boolean> {
  if (!acpSupportedVersion(version)) return false;
  const key = fingerprint(form, cwd, model);
  const cached = probeCache.get(key);
  if (cached && Date.now() - cached.at < IDLE_TTL_MS) return cached.ok;
  const openFn = open ?? openEntry;
  let entry: AcpEntry | null = null;
  try {
    entry = await openFn(form, cwd, model);
    entry.active++;
    releaseEntry(entry);
    probeCache.set(key, { ok: true, at: Date.now() });
    return true;
  } catch {
    if (entry) closeEntry(entry);
    probeCache.set(key, { ok: false, at: Date.now() });
    return false;
  }
}

export interface AcpTurnOptions {
  cwd: string;
  prompt: string;
  model?: string;
  sessionId?: string;
  form?: SpawnForm;
  /** Test seam: bypass `where`/spawn and drive a fake ACP connection. */
  openEntry?: (form: SpawnForm, cwd: string, model: string | undefined) => Promise<AcpEntry>;
}

/**
 * Run one ACP turn. A new session is created when `sessionId` is absent; an
 * existing session is replayed via `session/load`. A rejected load surfaces an
 * error containing `resume failed`, which is the signal taskQueue's
 * p0-resume downgrade path already recognizes.
 */
export function runAcpTurn(opts: AcpTurnOptions): TurnHandle {
  const callbacks: Array<(event: UnifiedEvent) => void> = [];
  let killed = false;
  let settled = false;
  let activeEntry: AcpEntry | null = null;
  let activeSessionId: string | null = null;
  let resolveResult!: (result: TurnResult) => void;
  const result = new Promise<TurnResult>((resolve) => { resolveResult = resolve; });

  const emit = (event: UnifiedEvent): void => {
    for (const cb of callbacks) cb(event);
  };
  const finish = (exitCode: number): void => {
    if (settled) return;
    settled = true;
    resolveResult({ exitCode, adapterSessionId: activeSessionId });
  };

  void (async () => {
    let listener: AcpListener | null = null;
    try {
      const form = opts.form ?? await resolveSpawnForm('opencode');
      const open = opts.openEntry ?? openEntry;
      const entry = await open(form, opts.cwd, opts.model);
      activeEntry = entry;
      entry.active++;
      if (killed) {
        releaseEntry(entry);
        finish(-1);
        return;
      }

      let sessionId: string;
      if (opts.sessionId) {
        try {
          await entry.context.request('session/load', {
            sessionId: opts.sessionId,
            cwd: opts.cwd,
            mcpServers: [],
          });
          sessionId = opts.sessionId;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          emit({ type: 'error', message: `resume failed: ${message}` });
          releaseEntry(entry);
          finish(1);
          return;
        }
      } else {
        const created = await entry.context.request('session/new', { cwd: opts.cwd, mcpServers: [] });
        sessionId = created.sessionId;
      }
      activeSessionId = sessionId;
      listener = { sessionId, emit };
      entry.listeners.add(listener);

      const response = await entry.context.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: opts.prompt }],
      });
      finish(response.stopReason === 'cancelled' ? -1 : 0);
    } catch (error) {
      if (!killed) emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      finish(-1);
    } finally {
      if (listener && activeEntry) activeEntry.listeners.delete(listener);
      const entry = activeEntry;
      activeEntry = null;
      if (entry) releaseEntry(entry);
    }
  })();

  return {
    onEvent(cb) { callbacks.push(cb); },
    async answer(requestId, answer) {
      const entry = activeEntry;
      if (!entry || settled) throw new Error('轮次已结束，无法回答提问');
      const waiter = entry.askWaiters.get(requestId);
      if (!waiter) throw new Error(`未知的提问 request_id：${requestId}`);
      entry.askWaiters.delete(requestId);
      const index = waiter.optionIds.indexOf(answer) >= 0
        ? waiter.optionIds.indexOf(answer)
        : waiter.labels.indexOf(answer);
      const chosen = index >= 0 ? waiter.optionIds[index] : waiter.optionIds[0];
      if (chosen === undefined) throw new Error('提问没有可回答的选项');
      waiter.resolve({ optionId: chosen, cancelled: false });
    },
    async supplement(text) {
      const entry = activeEntry;
      if (!entry || settled || activeSessionId === null) throw new Error('轮次已结束，无法追加输入');
      await entry.context.request('session/prompt', {
        sessionId: activeSessionId,
        prompt: [{ type: 'text', text }],
      });
    },
    async kill() {
      killed = true;
      if (activeEntry) {
        for (const waiter of activeEntry.askWaiters.values()) waiter.resolve({ cancelled: true });
        activeEntry.askWaiters.clear();
      }
      finish(-1);
    },
    result,
  };
}
