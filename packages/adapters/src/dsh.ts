import type { ModelInfo } from '@agentboard/shared';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { resolveSpawnForm, resolveWindowsSpawnForm, spawnLineChild, whereCommand, type LineChild, type SpawnForm } from './spawn.js';
import type { AgentAdapter, RunTurnOptions, TurnHandle, UnifiedEvent } from './types.js';
import { createTurnRunner } from './turnRunner.js';
import { assertImageInputSupported } from './imageInput.js';

export const DSH_CMD = 'dsh';
/** 已适配的主次版本系列；runTurn 前校验，不符首轮明确报错。 */
export const DSH_SUPPORTED_SERIES: readonly string[] = ['0.2', '0.3'];
export const DSH_DESKTOP_CLI_RELATIVE = join('resources', 'runtime', 'cli', 'bin', 'dsh.cmd');

/** DSH Desktop 自带的 CLI 不在 PATH；Windows 上按安装目录探测。 */
export function dshDesktopCliCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform !== 'win32') return [];
  const roots = [
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness') : null,
    env.ProgramFiles ? join(env.ProgramFiles, 'DeepSeek Harness') : null,
    env['ProgramFiles(x86)'] ? join(env['ProgramFiles(x86)'], 'DeepSeek Harness') : null,
  ].filter((root): root is string => root !== null);
  return roots.map((root) => join(root, DSH_DESKTOP_CLI_RELATIVE));
}

export function resolveDshDesktopCli(
  candidates: string[],
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  return candidates.find((candidate) => exists(candidate));
}

export interface DshCommand {
  form: SpawnForm;
  env?: Record<string, string>;
}

/** 从垫片行提取 `"<路径>.exe" --expose-internals "<路径>.js"` 形态；非该形态返回 null。 */
function extractElectronNodeInvocation(content: string): { exe: string; script: string } | null {
  const m = /"([^"]+\.exe)"\s+--expose-internals\s+"([^"]+\.js)"/i.exec(content);
  if (m === null) return null;
  return { exe: m[1]!, script: m[2]! };
}

/** `%~dp0` 是「垫片所在目录（带尾分隔符）」：替换成 shimDir + 分隔符，而不是剥掉后直接 resolve（会丢一层目录）。 */
function expandShimPath(value: string, shimDir: string): string {
  const expanded = value.replace(/%~dp0/gi, `${shimDir}${sep}`);
  return resolve(expanded.replace(/\\/g, '/'));
}

function resolveDshShimForm(shimPath: string): DshCommand | null {
  let content: string;
  try {
    content = readFileSync(shimPath, 'utf8');
  } catch {
    return null;
  }
  // 用户级转发垫片（call "<另一处>\dsh.cmd" %*）：跟随一跳再解析；目标缺失/自引用即失败，绝不回到坏垫片本身。
  const delegate = /^\s*(?:call\s+)?"([^"]+\.(?:cmd|bat))"/im.exec(content)?.[1];
  if (delegate !== undefined) {
    const target = resolve(delegate);
    if (target.toLowerCase() === resolve(shimPath).toLowerCase()) return null;
    return resolveDshShimForm(target);
  }
  const invocation = extractElectronNodeInvocation(content);
  if (invocation === null) return null;
  const dir = dirname(shimPath);
  const exe = expandShimPath(invocation.exe, dir);
  const script = expandShimPath(invocation.script, dir);
  // app.asar 内部路径不会暴露为普通文件；Electron 原生加载器可直接读取。
  if (!existsSync(exe) || !/\.asar[/\\]/i.test(script)) return null;
  return {
    form: { cmd: exe, prefix: ['--expose-internals', script] },
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

/** 官方 runtime 垫片形态（Electron exe + --expose-internals + asar 内 js）解析成功才算可用命令。 */
function isDshShimResolvable(shimPath: string): boolean {
  return resolveDshShimForm(shimPath) !== null;
}

async function resolveDshCli(): Promise<DshCommand | null> {
  const whereLines = await whereCommand(DSH_CMD);
  // PATH 命中的 .cmd/.bat 先走 dsh 专用解析：官方 runtime 垫片是 Electron 直跑形态（不是 node 垫片），
  // 通用 resolveWindowsSpawnForm 会把它包进 cmd.exe call——转发垫片指向失效路径时整条链路报废。
  const shim = whereLines.find((line) => /\.(cmd|bat)$/i.test(line));
  if (shim !== undefined) {
    const desktop = resolveDshShimForm(shim);
    if (desktop !== null) return desktop;
  }
  const exe = whereLines.find((line) => line.toLowerCase().endsWith('.exe'));
  if (exe !== undefined) return { form: { cmd: exe, prefix: [] } };
  if (process.platform === 'win32') {
    // PATH 垫片坏了（如转发目标已卸载）不判死：安装目录里的官方 CLI 仍可能完好，按候选目录兜底。
    const desktopCli = dshDesktopCliCandidates().find((candidate) => isDshShimResolvable(candidate));
    if (desktopCli !== undefined) return resolveDshShimForm(desktopCli);
  }
  if (whereLines.length > 0) {
    const form = resolveWindowsSpawnForm(whereLines, DSH_CMD);
    if (form !== null) return { form };
    return { form: { cmd: DSH_CMD, prefix: [] } };
  }
  if (process.platform !== 'win32') return null;
  const desktopCli = resolveDshDesktopCli(dshDesktopCliCandidates());
  if (desktopCli === undefined) return null;
  return resolveDshShimForm(desktopCli)
    ?? { form: resolveWindowsSpawnForm([desktopCli], DSH_CMD) ?? { cmd: desktopCli, prefix: [] } };
}

function collectDshOutput(command: DshCommand, args: string[], cwd: string = process.cwd()): Promise<{ code: number | null; lines: string[] }> {
  const child: LineChild = spawnLineChild(command.form.cmd, [...command.form.prefix, ...args], cwd, {
    ...(command.env === undefined ? {} : { env: command.env }),
  });
  const lines: string[] = [];
  child.onLine((_source, line) => lines.push(line));
  return Promise.race([child.exit, child.failure]).then((settled) => {
    if (settled instanceof Error) throw settled;
    return { code: settled, lines };
  });
}

/** 计划钉死的静态模型清单（模型无 CLI flag，由 profile 配置决定）。 */
export const DSH_STATIC_MODELS: ModelInfo[] = [
  { id: 'deepseek-v4-flash', source: 'static' },
  { id: 'deepseek-v4-pro', source: 'static' },
];

export interface DshParseState {
  sessionId: string | null;
  sawTextDelta: boolean;
}

export function createDshParseState(): DshParseState {
  return { sessionId: null, sawTextDelta: false };
}

function stringifyInput(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value ?? null);
}

/**
 * 逐行解析 `dsh --profile headless <prompt> --json` 的 NDJSON 事件流
 * （接口契约：session / text / thinking / tool_call / tool_result / final）：
 * - `session` 的 `session_id` / `final` 的 `sessionId`（dsh 0.2.2 为 camelCase，兼容两种字段名）
 *   即会话 id，首次取到即存，后续不覆盖；
 * - `text` 增量 → {type:'text', delta}；
 * - `thinking` 增量 → {type:'thinking', delta}（思考内容，服务端聚合为折叠块，不进聊天正文）；
 * - `tool_call` → {type:'tool', name, input, call_id}（input 对象 JSON 化）；
 * - `tool_result` → {type:'tool', phase:'result', name, call_id, output}（与 tool_call 同 callId 配对成一步）；
 * - 非法 JSON / 空行 / 非对象 / 未知类型返回空数组（忽略）。
 */
export function parseDshLine(line: string, state: DshParseState): UnifiedEvent[] {
  const trimmed = line.trim();
  if (trimmed === '') return [];
  let obj: unknown;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return [];
  const rec = obj as Record<string, unknown>;
  const sid = rec.session_id ?? rec.sessionId;
  if (state.sessionId === null && typeof sid === 'string' && sid !== '') {
    state.sessionId = sid;
  }

  const events: UnifiedEvent[] = [];
  if (rec.type === 'text' && typeof rec.text === 'string' && rec.text !== '') {
    state.sawTextDelta = true;
    events.push({ type: 'text', delta: rec.text });
  } else if (rec.type === 'thinking' && typeof rec.text === 'string' && rec.text !== '') {
    events.push({ type: 'thinking', delta: rec.text });
  } else if (rec.type === 'tool_call') {
    // dsh 0.2.x 的 NDJSON 字段：tool=工具名，callId=调用 ID（compat 旧版 name）
    const name = typeof rec.tool === 'string' && rec.tool !== ''
      ? rec.tool
      : typeof rec.name === 'string' && rec.name !== '' ? rec.name : 'tool';
    const callId = typeof rec.callId === 'string' && rec.callId !== '' ? rec.callId : null;
    events.push({ type: 'tool', name, input: stringifyInput(rec.input), call_id: callId, phase: 'call' });
  } else if (rec.type === 'tool_result') {
    // 结果事件不带工具名，靠 callId 与 tool_call 配对；失败时错误文本优先
    const callId = typeof rec.callId === 'string' && rec.callId !== '' ? rec.callId : null;
    const errorText = typeof rec.error === 'string' ? rec.error : '';
    const resultText = typeof rec.result === 'string' ? rec.result : '';
    events.push({
      type: 'tool', name: typeof rec.tool === 'string' ? rec.tool : '', input: '',
      call_id: callId, phase: 'result', output: errorText !== '' ? errorText : resultText,
    });
  } else if (rec.type === 'final' && typeof rec.text === 'string' && rec.text !== '' && !state.sawTextDelta) {
    state.sawTextDelta = true;
    events.push({ type: 'text', delta: rec.text });
  }
  return events;
}

/** 从 `dsh --version` 输出解析语义化版本号：行首 `dsh`/`v` 前缀可选的 X.Y.Z 段；无命中返回 null。 */
export function parseDshVersion(lines: string[]): string | null {
  for (const line of lines) {
    const m = line.trim().match(/^(?:dsh\s+)?v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/);
    if (m) return m[1]!;
  }
  return null;
}

/** 主次版本是否在任一已适配系列（0.2.x / 0.3.x）内。 */
export function isSupportedDshVersion(version: string): boolean {
  return DSH_SUPPORTED_SERIES.some((series) => version.startsWith(`${series}.`));
}

/** 不可用原因里的输出片段上限（避免把整段 loader 堆栈灌进 UI/日志） */
export const DSH_DETECT_REASON_LIMIT = 120;
/** 原因里回显命令的长度上限：Electron 直跑形态的 asar 脚本路径极长，截断防撑爆 UI。 */
export const DSH_DETECT_COMMAND_LIMIT = 120;

async function detectDsh(): Promise<{ installed: boolean; version: string | null; message?: string }> {
  const resolved = await resolveDshCli();
  if (resolved === null) {
    return { installed: false, version: null, message: '未找到 dsh 命令（where/which 与 DeepSeek Harness 安装目录均无结果）' };
  }
  const { code, lines } = await collectDshOutput(resolved, ['--version']);
  // 形状校验：只认 `dsh 0.2.x` 这类版本行；loader 报错/空输出一律判不可用，绝不把报错当版本回传
  const version = parseDshVersion(lines);
  if (version) return { installed: true, version };
  const raw = lines.map((l) => l.trim()).filter((l) => l !== '').join(' ').slice(0, DSH_DETECT_REASON_LIMIT);
  const exit = code === null ? '无退出码' : `exit ${code}`;
  const detail = raw === '' ? '无输出' : `输出异常（${raw}）`;
  const command = [resolved.form.cmd, ...resolved.form.prefix, '--version'].join(' ');
  const shownCommand = command.length > DSH_DETECT_COMMAND_LIMIT ? `${command.slice(0, DSH_DETECT_COMMAND_LIMIT)}…` : command;
  return {
    installed: false,
    version: null,
    message: `dsh CLI 不可用：${detail}，${exit}；命令 ${shownCommand}`,
  };
}

export const dshAdapter: AgentAdapter = {
  id: 'dsh',
  displayName: 'DSH',
  supportsModelSelection: false,
  /** NDJSON 有增量就推、无则 final 整段兜底，按块级处理 */
  streaming: 'block',
  /**
   * CHAT-IMG-ADAPTER：**保持 false**。本机 `dsh` 只有 asar 打包形态（入口在
   * `.../app.asar/dsh/lib/bin.js`，shim 指向的文件不存在），`--help` 拿不到稳定输出，
   * 无法实测是否存在图片入参；按「探测不到就当不支持」处理，等 dsh 提供可执行的 CLI 入口再开。
   */
  supportsImageInput(): boolean { return false; },
  detect: detectDsh,
  async listModels(): Promise<ModelInfo[]> {
    const det = await detectDsh();
    if (!det.installed) return [];
    return DSH_STATIC_MODELS.map((m) => ({ ...m }));
  },
  runTurn(opts: RunTurnOptions): TurnHandle {
    assertImageInputSupported(opts, this.supportsImageInput);
    // 行为钉死（接口契约）：dsh --profile headless <prompt> --json [--session-id <adapterSessionId>]；
    // 模型只读：model 参数被忽略，由 profile 配置决定（UI 已禁用选择，能力位 supportsModelSelection=false）；
    // 版本门禁：先探 `dsh --version`，主次版本 ≠ 0.2 时发 error 事件并以非零（1）结束，不 spawn 主进程。
    const args: string[] = ['--profile', 'headless', opts.prompt, '--json'];
    if (opts.adapterSessionId) args.push('--session-id', opts.adapterSessionId);

    const state = createDshParseState();
    const runner = createTurnRunner({ sessionId: () => state.sessionId });

    void (async () => {
      await Promise.resolve(); // 让调用方先注册 onEvent
      const resolved = await resolveDshCli();
      const form = resolved?.form ?? await resolveSpawnForm(DSH_CMD);
      const probeChild = spawnLineChild(form.cmd, [...form.prefix, '--version'], opts.cwd, {
        ...(resolved?.env === undefined ? {} : { env: resolved.env }),
      });
      runner.bindKillTarget(probeChild);
      const vlines: string[] = [];
      probeChild.onLine((_source, line) => {
        vlines.push(line);
      });
      await probeChild.exit;
      if (runner.isKilled()) {
        runner.finish(-1);
        return;
      }
      const version = parseDshVersion(vlines);
      if (version !== null && !isSupportedDshVersion(version)) {
        runner.emit({
          type: 'error',
          message: `dsh 版本 ${version} 不在已适配范围 ${DSH_SUPPORTED_SERIES.map((series) => `${series}.x`).join(' / ')}，接口可能已变更`,
        });
        runner.finish(1);
        return;
      }
      const child = spawnLineChild(form.cmd, [...form.prefix, ...args], opts.cwd, {
        ...(resolved?.env === undefined ? {} : { env: resolved.env }),
      });
      runner.bindChild(child);
      child.onLine((_source, line) => {
        for (const event of parseDshLine(line, state)) {
          runner.markEvent();
          runner.emit(event);
        }
      });
      child.onClose((code) => runner.finish(code));
    })();

    return {
      onEvent: runner.onEvent,
      kill: () => runner.kill(),
      result: runner.result,
    };
  },
};
