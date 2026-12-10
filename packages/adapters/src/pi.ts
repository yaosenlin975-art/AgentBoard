import type { ModelInfo } from '@agentboard/shared';
import { collectOutput, resolveSpawnForm, spawnLineChild, whereCommand } from './spawn.js';
import type { AgentAdapter, RunTurnOptions, TurnHandle } from './types.js';
import { createTurnRunner } from './turnRunner.js';
import { assertImageInputSupported } from './imageInput.js';

export const PI_CMD = 'pi';

/** 适配器 id 常量：types.ts 的 `AgentAdapter['id']` 联合已收录 'pi'；其余位置（index.ts / 测试）一律引用本常量。 */
export const PI_ADAPTER_ID: AgentAdapter['id'] = 'pi';

/**
 * pi（pi-mono 产物，全局命令 `pi`，Windows 上为 pi.cmd 垫片，由 resolveSpawnForm 解析）。
 *
 * 模式选择：non-interactive 走 `pi --print <prompt>` 的一次性文本输出（PI_TEXT_ONE_SHOT）。
 * 不选 json/ACP 的原因：pi 的 `--mode json` 事件 schema 与 ACP/RPC 支持在本机未实测
 * （没有可运行的 pi 探测入口），猜 schema 会把合法输出静默丢成空事件；一次性文本
 * 保证「消息能发、回复能收到」，等真实 pi 装好后可按 `pi --help` 实测再升级为流式解析。
 * 因此流式粒度声明为 'none'（一次 part 交付完整文本，同 opencode 的 part 语义）。
 */

/** 命令行拼装（纯函数，供单测）：prompt 作为单个 argv 直传（不经 shell，无引号注入面）。 */
export function buildPiArgs(opts: { prompt: string }): string[] {
  return ['--print', opts.prompt];
}

/** 从 `pi --version` 输出提取 semver；无版本号行返回 null（不把报错文本当版本回传）。 */
export function parsePiVersion(output: string): string | null {
  const match = /\b\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?\b/.exec(output);
  return match === null ? null : match[0];
}

/**
 * pi 的模型清单：模型由 pi 自身的 provider/profile 配置决定，本机无 CLI 可实测枚举命令，
 * 先返回静态空清单（listModels 不抛错，UI 显示「未发现可用模型」并允许不带模型创建）。
 * 实测出枚举命令后在此追加，或改为真实探测。
 */
export const PI_STATIC_MODELS: ModelInfo[] = [];

export async function detectPi(): Promise<{ installed: boolean; version: string | null; message?: string }> {
  const whereLines = await whereCommand(PI_CMD);
  if (whereLines.length === 0) {
    return {
      installed: false,
      version: null,
      message: `未在 PATH 找到 ${PI_CMD} 命令（npm 全局安装 pi-mono 后重试）`,
    };
  }
  const form = await resolveSpawnForm(PI_CMD);
  try {
    const { lines } = await collectOutput(form.cmd, [...form.prefix, '--version']);
    const raw = lines.map((line) => line.trim()).find((line) => line !== '') ?? '';
    const version = parsePiVersion(raw);
    if (version === null) {
      return { installed: false, version: null, message: `pi --version 输出不是版本号：${raw.slice(0, 120)}` };
    }
    return { installed: true, version };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { installed: false, version: null, message: `pi 探测失败：${reason}` };
  }
}

export const piAdapter: AgentAdapter = {
  id: PI_ADAPTER_ID,
  displayName: 'Pi',
  /**
   * false：pi 的模型选择 flag（如 --model）未实测，写死 true 会在 UI 放出选不动的开关；
   * opts.model 被忽略，由 pi 自身配置决定模型（与 dsh 同口径）。
   */
  supportsModelSelection: false,
  /** 一次性文本输出：整段回复在子进程退出后作为单个 part 交付 */
  streaming: 'none',
  /** 图片输入未验证（pi 的图片参数未知），一律不支持；带图请求在 runTurn 入口被拒 */
  supportsImageInput(): boolean {
    return false;
  },
  detect: detectPi,
  async listModels(): Promise<ModelInfo[]> {
    // 探测契约：CLI 未装/清单未知都不抛错，返回静态清单拷贝
    return PI_STATIC_MODELS.map((model) => ({ ...model }));
  },
  runTurn(opts: RunTurnOptions): TurnHandle {
    assertImageInputSupported(opts, this.supportsImageInput);
    // 行为钉死（一次性文本模式）：pi --print <prompt>
    // - 不续接会话：pi 的会话续接参数未实测，adapterSessionId 忽略，每轮独立进程（同一次性 runTurn 语义）；
    // - persona/toolPolicy 不传：对应 CLI flag 未实测，宁缺勿错（unknown flag 会让整轮直接失败）。
    const args = buildPiArgs({ prompt: opts.prompt });
    const runner = createTurnRunner({ sessionId: () => null });

    void (async () => {
      await Promise.resolve(); // 让调用方先注册 onEvent
      const form = await resolveSpawnForm(PI_CMD);
      if (runner.isKilled()) {
        runner.finish(-1);
        return;
      }
      const child = spawnLineChild(form.cmd, [...form.prefix, ...args], opts.cwd);
      runner.bindChild(child);
      const stdoutLines: string[] = [];
      child.onLine((source, line) => {
        // stderr 只进 turnRunner 的尾部环形缓冲（排障诊断），不混入回复正文
        if (source === 'stdout') stdoutLines.push(line);
      });
      child.onClose((code) => {
        const text = stdoutLines.join('\n').trim();
        if (text !== '') {
          runner.markEvent(); // 有结构化输出，抑制「exit 0 零事件」诊断
          runner.emit({ type: 'text', delta: text });
        }
        runner.finish(code);
      });
    })();

    return {
      onEvent: runner.onEvent,
      kill: () => runner.kill(),
      result: runner.result,
    };
  },
};
