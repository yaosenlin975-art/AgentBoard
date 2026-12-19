#!/usr/bin/env node
// build:desktop:quick —— 单命令双产物快捷打包（80b5a670）
//
// 一条 `pnpm build:desktop:quick` 产出 Windows NSIS 安装器 + 便携 ZIP，并跑独立 verify-only 验收：
//   build-all : <pnpm> -r build                （web + 桌面壳 dist，NSIS/ZIP 共享这一次构建）
//   nsis      : node build-windows.mjs --bundles nsis（一次编译壳+NSIS；避免 build-all --nsis-only 内部先 --no-bundle 再 --bundles nsis 的重复壳编译）
//   zip       : node build-all.mjs --portable-only --skip-build --skip-shell-build（ZIP 复用 nsis 的壳）
//   verify    : node build-all.mjs --verify-only                        （独立只读进程验收）
// 与 build-all.mjs 全量重打的差别：nsis/zip 复用同一次 dist，ZIP 阶段不重编壳、不重签；
// 各阶段带有限超时，失败立即非零退出。
//
// 版本（只保证不回退，不承诺连续）：
//   候选 = max(当前时刻+1min, 既有同 base NSIS 最大后缀, 配置当前后缀)，冲突逐 1 递增。
//   候选与配置当前相同则不改配置；不同才临时写 version 行，结束（含失败）恢复原字节 + 原 mtime。
//
// 日志：.logs/quick-package/<version>-<uuid>.log。各阶段 [START]/[END]（stdout/stderr 行首带
// [stdout]/[stderr] 通道标签、退出码、耗时）与关键输出，末尾摘要。日志写失败 = 阶段失败：
// END 标记写失败保留原始 spawn/exit/timeout 错误为主因、日志失败为附加原因。子进程事件回调
// 内不得抛未处理异常（log.write 抛错在回调内 catch 并转成 reject）。
//
// 失败即非零退出并保留现场：不删产物；配置恢复动作在 finally 无条件执行（原字节 + mtime），
// 且清理/日志错误不覆盖原始构建错误；旧 ZIP 归档 .logs/archive/（保留不覆盖，无 --force）；
// 任一阶段超时（默认 10min）→ 杀整棵进程树 → 非零退出；未知 -- 选项/位置参数 → exit 2。
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import process from "node:process";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONF = path.join(REPO, "desktop", "src-tauri", "tauri.conf.json");
const BUILD_ALL = path.join(REPO, "scripts", "desktop", "build-all.mjs");
const NSIS_DIR = path.join(REPO, "desktop", "src-tauri", "target", "release", "bundle", "nsis");
const ARCHIVE_DIR = path.join(REPO, ".logs", "archive");
const LOG_DIR = path.join(REPO, ".logs", "quick-package");

// ─── 时间戳 / 版本（纯函数） ─────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, "0");
/** 本地 10 位 yyMMddHHmm */
export function generateTimestamp(d = new Date()) {
  return pad(d.getFullYear() % 100) + pad(d.getMonth() + 1) + pad(d.getDate()) + pad(d.getHours()) + pad(d.getMinutes());
}
/** 10 位 → 本地 Date */
export function parseTs(ts) {
  const s = String(ts);
  return new Date(2000 + Number(s.slice(0, 2)), Number(s.slice(2, 4)) - 1, Number(s.slice(4, 6)), Number(s.slice(6, 8)), Number(s.slice(8, 10)));
}
/** 下一分钟（日历进位：跨日/月/年、同分钟 +1） */
export function nextMinuteTs(ts) {
  return generateTimestamp(new Date(parseTs(ts).getTime() + 60000));
}
/** "0.1.0+2612190720" → "0.1.0" */
export function extractBaseVersion(v) {
  const s = String(v);
  const i = s.indexOf("+");
  return i === -1 ? s : s.slice(0, i);
}
/** version 相对 base 的 10 位时间戳后缀；version 不以 "base+" 开头返回 null */
export function extractSuffix(version, base) {
  const s = String(version);
  const b = String(base);
  if (!s.startsWith(b + "+")) return null;
  return s.slice(b.length + 1);
}
/** 读 tauri.conf.json 的 version 字段（JSON 解析，非整文本正则）；缺 version 或非法 → 抛错 */
export function readConfVersion(p = CONF) {
  let j;
  try {
    j = JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    throw new Error(`readConfVersion：无法解析 JSON ${p}：${e.message}`);
  }
  if (typeof j?.version !== "string") throw new Error(`readConfVersion：${p} 缺少有效的 version 字段`);
  return j.version;
}
/** 既有 NSIS 安装器里同 base 的 10 位时间戳集合（dir 不存在 → []） */
const NSIS_RE = /^AgentBoard_(\d+\.\d+\.\d+)\+(\d{10})_x64-setup\.exe$/;
export function readExistingNsisSuffixes(dir, base, re = NSIS_RE) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir)) {
    const m = f.match(re);
    if (m && m[1] === base) out.push(m[2]);
  }
  return out;
}
/** NSIS 安装器产物路径 */
export function nsisPathFor(version) {
  return path.join(NSIS_DIR, `AgentBoard_${version}_x64-setup.exe`);
}
/** 便携 ZIP 产物路径（仓库根，按 short HEAD 命名） */
export function zipPathFor(shortHead) {
  return path.join(REPO, `AgentBoard-win-x64-${shortHead}.zip`);
}
/** 版本候选（纯函数，既有后缀由调用方传入，不读目录）：
 *   candidate = generateTimestamp(now)（当前分钟）；
 *   若既有同 base 最大合法后缀 >= candidate（同分钟冲突或配置较未来）→ 取既有 max 的下一分钟（不回退）；
 *   否则用 candidate 本身（当前时刻晚于既有 → 不递增）。非法（非 10 位）后缀被过滤。
 */
export function resolveVersion(existingSuffixes, base, now = new Date()) {
  const valid = existingSuffixes.filter((s) => /^\d{10}$/.test(String(s)));
  const candidate = generateTimestamp(now);
  const maxExisting = valid.reduce((m, s) => (s > m ? s : m), "0");
  const n = valid.length === 0 || candidate > maxExisting ? candidate : nextMinuteTs(maxExisting);
  return `${base}+${n}`;
}

/** 候选基底 = 既有 NSIS 合法后缀 + 当前 tauri.conf 合法后缀（防新版本早于当前配置版本而回退）。
 *  currentVersion 由调用方传入（readConfVersion 结果）；extractSuffix 返回 null（无合法后缀）时不加。 */
export function existingSuffixesWithConf(nsisSuffixes, currentVersion, base) {
  const confSuffix = extractSuffix(currentVersion, base);
  return confSuffix ? [...nsisSuffixes, confSuffix] : [...nsisSuffixes];
}

// ─── 命令解析 ─────────────────────────────────────────────────────────────────
/** pnpm 入口：本机 spawn('pnpm') 实测 ENOENT（只有 .cmd/.ps1 垫片），返回 corepack 的 node 入口路径（字符串）；找不到返回 null（pnpmLaunchSpec 会抛前置错误，不再回退裸 pnpm）。 */
export function resolvePnpmEntry() {
  const corepackPnpm = path.join(path.dirname(process.execPath), "node_modules", "corepack", "dist", "pnpm.js");
  if (existsSync(corepackPnpm)) return corepackPnpm;
  return null;
}
/** 跑仓库内 node 脚本的 spec（node 绝对路径 + 脚本相对路径 + 透传参数；脚本相对 cwd=REPO 解析）。 */
export function nodeScriptSpec(scriptRelPath, extraArgs = []) {
  return { command: process.execPath, args: [scriptRelPath, ...extraArgs] };
}
/** 跑 pnpm 的 spec：`node <corepack pnpm.js> --config.verify-deps-before-run=false <子命令…>`。
 * --config.* 选项必须放在子命令之前；否则 pnpm 会把它当作子命令（build 脚本）的参数。
 * 禁止裸 pnpm 回退：本机 spawn('pnpm') 实测 ENOENT（只有 .cmd/.ps1 垫片）；entry 缺失时抛可操作前置错误。不设 CI=true。 */
export function pnpmLaunchSpec(...args) {
  const pnpmArgs = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  const entry = resolvePnpmEntry();
  if (!entry) {
    throw new Error(
      "pnpm 启动入口缺失：corepack 的 pnpm 入口不存在，且本机裸 pnpm 不可用（ENOENT）。"
      + "请先启用 corepack（corepack enable / corepack prepare pnpm@<version>）或将 pnpm CLI 装入 PATH，再重跑 build:desktop:quick。"
    );
  }
  // --config.* 选项必须在前：放在子命令前，pnpm 才把它当 pnpm 自身的 config 而非 build 脚本参数
  return { command: process.execPath, args: [entry, "--config.verify-deps-before-run=false", ...pnpmArgs], source: "corepack" };
}
/** 默认 4 阶段执行计划（每阶段 { name, spec, timeoutMs }；skipBuild 时跳过 build 阶段）。 */
export function buildPlan({ skipBuild = false } = {}) {
  const stages = [];
  if (!skipBuild) stages.push({ name: "build", spec: pnpmLaunchSpec("-r", "build"), timeoutMs: 15 * 60 * 1000 });
  stages.push({ name: "nsis", spec: nodeScriptSpec("scripts/desktop/build-windows.mjs", ["--bundles", "nsis"]), timeoutMs: 15 * 60 * 1000 });
  // build-all --nsis-only 会无条件先跑 build-windows --no-bundle（独立壳编译）再 --bundles nsis，重复编译壳；
  // 故 nsis 阶段直调 build-windows 一次出壳+NSIS，zip 阶段 build-all --skip-shell-build 复用该壳。
  stages.push({ name: "zip", spec: nodeScriptSpec("scripts/desktop/build-all.mjs", ["--portable-only", "--skip-build", "--skip-shell-build"]), timeoutMs: 10 * 60 * 1000 });
  stages.push({ name: "verify", spec: nodeScriptSpec("scripts/desktop/build-all.mjs", ["--verify-only"]), timeoutMs: 5 * 60 * 1000 });
  return stages;
}

// ─── 临时改 tauri.conf.json 的 version 行；结束（含失败）恢复原字节 + atime/mtime ──
export function changeConfig(cfgPath, version) {
  const buffer = readFileSync(cfgPath);
  const st = statSync(cfgPath);
  const text = buffer.toString("utf8");
  const next = text.replace(/"version"\s*:\s*"[^"]*"/, `"version": "${version}"`);
  const result = { buffer, atime: new Date(st.atimeMs), mtime: new Date(st.mtimeMs), changed: next !== text, cfgPath };
  if (result.changed) {
    const h = openSync(cfgPath, "w");
    try {
      writeSync(h, Buffer.from(next, "utf8"));
    } finally {
      closeSync(h);
    }
  }
  return result;
}

// Keep the original bytes even when restoring file times fails; the caller must surface that failure.
export function restoreConfig(cfg, utimes = utimesSync) {
  if (!cfg?.changed) return;
  const h = openSync(cfg.cfgPath, "w");
  try {
    writeSync(h, cfg.buffer);
  } finally {
    closeSync(h);
  }
  cfg.changed = false;
  try {
    utimes(cfg.cfgPath, cfg.atime, cfg.mtime);
  } catch (cause) {
    const err = new Error(`配置时间戳恢复失败（原字节已恢复）：${cause.message}`, { cause });
    throw err;
  }
}


// ─── 旧 ZIP 归档（保留不覆盖；同名冲突加 uuid8 后缀） ────────────────────────
export function archiveExistingZip(zipPath, archiveDir = ARCHIVE_DIR) {
  if (!existsSync(zipPath)) return null;
  mkdirSync(archiveDir, { recursive: true });
  let target = path.join(archiveDir, path.basename(zipPath));
  while (existsSync(target)) target = path.join(archiveDir, `${path.basename(zipPath, ".zip")}.${randomUUID().slice(0, 8)}.zip`);
  renameSync(zipPath, target);
  return target;
}

// ─── 有限超时的子进程执行（stdout/stderr 通道标签写 log；日志写失败=阶段失败） ──
function killTree(child) {
  if (child.pid == null) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    /* 子进程可能已退出 */
  }
}
// reject 错误挂 stage/elapsedMs：失败路径的总耗时统计也要含失败阶段自身耗时
function stageError(name, command, spec, msg, elapsedMs) {
  const err = new Error(msg);
  err.stage = name;
  err.elapsedMs = elapsedMs;
  return err;
}

export function runStage(name, spec, log, opts = {}) {
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 600000;
  const cwd = path.resolve(opts.cwd ?? REPO);
  const command = spec.command;
  const startAt = new Date().toISOString();
  const t0 = Date.now();
  const env = { ...process.env };
  // 继承父环境（含 CI）：子进程 CI 值 == 父进程。本工具在本地跑、不在 CI runner，故不删/不注入 CI。
  const box = { resolveP: null, rejectP: null, child: null };
  let settled = false;
  const done = (fn) => {
    if (settled) return;
    settled = true;
    fn();
  };
  const kill = () => {
    if (box.child) killTree(box.child);
  };
  // 回调内 log.write 抛错 → catch 后 kill + reject（不在事件回调抛未处理异常）
  const logWrite = (chunk, kind, failHead) => {
    if (!log) return;
    try {
      log.write(chunk);
    } catch (e) {
      kill();
      done(() => box.rejectP(stageError(name, command, spec, `${failHead ?? `阶段「${name}」日志写入失败（${kind}）`}: ${e.message}`, Date.now() - t0)));
    }
  };
  return new Promise((res, rej) => {
    box.resolveP = res;
    box.rejectP = rej;
    logWrite(`[START] ${name} ${startAt} :: ${command} ${spec.args.join(" ")}\n`, "START", `阶段「${name}」日志写入失败（START）`);
    if (settled) return;
    box.child = spawn(command, spec.args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env });
    const timer = setTimeout(() => {
      kill();
      logWrite(`[END] ${name} exit=TIMEOUT ${Math.round(timeoutMs / 1000)}s\n`, "END", `阶段「${name}」超时且 END 日志写入失败`);
      done(() => box.rejectP(stageError(name, command, spec, `阶段「${name}」超时（${Math.round(timeoutMs / 1000)}s）：${command} ${spec.args.join(" ")}`, Date.now() - t0)));
    }, timeoutMs);
    timer.unref?.();
     box.child.stdout.on("data", (d) => logWrite(Buffer.concat([Buffer.from("[stdout] "), d]), "stdout", `阶段「${name}」日志写入失败（stdout 通道）`));
     box.child.stderr.on("data", (d) => logWrite(Buffer.concat([Buffer.from("[stderr] "), d]), "stderr", `阶段「${name}」日志写入失败（stderr 通道）`));
    box.child.on("error", (e) => {
      clearTimeout(timer);
      try {
        log?.write(`[ERROR] ${name} spawn-error: ${e.message}\n`);
      } catch {
        /* 日志写失败不掩盖 spawn 错误本身 */
      }
      done(() => box.rejectP(stageError(name, command, spec, `阶段「${name}」spawn 失败：${e.message}`, Date.now() - t0)));
    });
    box.child.on("close", (code, signal) => {
      clearTimeout(timer);
      const elapsedMs = Date.now() - t0;
      let endErr = null;
      // END 标记写失败 → reject；成功退出保留 exit=0 信息、非零保留原 exit，日志失败为附加原因
      try {
        log?.write(`[END] ${name} exit=${code ?? signal} ${Math.round(elapsedMs / 1000)}s\n`);
      } catch (e) {
        endErr = e;
      }
       if (code === 0 && !endErr) done(() => box.resolveP({ elapsedMs, exitCode: 0 }));
       else if (code === 0 && endErr) done(() => box.rejectP(stageError(name, command, spec, `阶段「${name}」exit 0 但 END 标记日志写入失败：${endErr.message}`, elapsedMs)));
       else done(() => box.rejectP(stageError(name, command, spec, `阶段「${name}」退出码 ${code ?? signal}：${command} ${spec.args.join(" ")}${endErr ? `；日志写入失败：${endErr.message}` : ""}`, elapsedMs)));
    });
  });
}

// ─── git short HEAD（二进制缺失/退出非 0/输出为空 → 抛错，不回退 unknown） ───
export function getShortHead(gitBin = "git") {
  const r = spawnSync(gitBin, ["rev-parse", "--short", "HEAD"], { encoding: "utf8", timeout: 10000 });
  if (r.error) throw new Error(`git 启动失败：${r.error.message}`);
  if (r.status !== 0) throw new Error(`git 退出码 ${r.status}：${(r.stderr || "").trim()}`);
  const head = (r.stdout || "").trim();
  if (!head) throw new Error("git short HEAD 为空");
  return head;
}

// ─── 收尾清理（fix b）：无论日志/构建成败，都恢复配置原字节+mtime 并 close 日志句柄；
// ─── 各清理动作独立 try/catch，原构建错误（stageErr）不被清理/日志错误覆盖；恢复或
// ─── 关闭失败经 cfgRestoreErr / logCloseErr 上抛，由 main 的 finally 转 stderr + 非零退出
export function finalizeRun(log, cfg, utimes = utimesSync) {
  let logCloseErr = null;
  let cfgRestoreErr = null;
  try {
    restoreConfig(cfg, utimes);
  } catch (e) {
    cfgRestoreErr = e;
  }
  try {
    log?.close?.();
  } catch (e) {
    logCloseErr = e;
  }
  return { logCloseErr, cfgRestoreErr };
}

// ─── CLI 入口 ─────────────────────────────────────────────────────────────────
const HELP = `用法：node scripts/desktop/quick-package.mjs [--help|--dry-run]

选项：
  --help     打印本帮助（exit 0）
  --dry-run  只打印将生成版本与 NSIS/ZIP 目标、阶段计划，不执行、不改配置（exit 0）

无其它选项。未知 -- 选项或位置参数 → exit 2。
`;
async function main() {
  const raw = process.argv.slice(2);
  const flags = new Set();
  const positional = [];
  for (const a of raw) {
    if (a.startsWith("--")) flags.add(a);
    else positional.push(a);
  }
  if (flags.has("--help")) {
    process.stdout.write(HELP);
    return;
  }
  const unknown = [...flags].filter((f) => f !== "--dry-run" && f !== "--help");
  if (unknown.length) {
    process.stderr.write(`未知选项：${unknown.join(" ")}（本命令不支持 --force/--install/--timeout 等）\n`);
    process.exitCode = 2;
    return;
  }
  if (positional.length) {
    process.stderr.write(`位置参数：${positional.join(" ")}（不接受）\n`);
    process.exitCode = 2;
    return;
  }
  const dryRun = flags.has("--dry-run");

  const shortHead = getShortHead();
   const currentVersion = readConfVersion(CONF) ?? "0.1.0";
   const base = extractBaseVersion(currentVersion);
   // 当前 tauri.conf 的合法后缀并入候选基底：新版本须严格大于当前配置版本与 NSIS 最大者（不回退）
   const version = resolveVersion(
     existingSuffixesWithConf(readExistingNsisSuffixes(NSIS_DIR, base), currentVersion, base),
     base,
     new Date()
   );
  const nsisTarget = nsisPathFor(version);
  const zipTarget = zipPathFor(shortHead);
  const plan = buildPlan();

  if (dryRun) {
    process.stdout.write(`将生成版本 ${version}（当前配置 ${currentVersion}）\n`);
    process.stdout.write(`NSIS 目标 ${nsisTarget}\n`);
    process.stdout.write(`ZIP 目标 ${zipTarget}\n`);
     for (const s of plan) process.stdout.write(`阶段 ${s.name}: ${s.spec.command} ${s.spec.args.join(" ")}\n`);
    return;
  }

  // 真实执行：日志（append 新建 <version>-<uuid>.log，绝不覆盖）+ 旧 ZIP 归档 + 临时改配置 + 各阶段。
  mkdirSync(LOG_DIR, { recursive: true });
  const logFile = path.join(LOG_DIR, `${version}-${randomUUID()}.log`);
  const fd = openSync(logFile, "a");
  const log = {
    path: logFile,
    write: (c) => {
      writeSync(fd, c);
    },
    close: () => {
      try {
        closeSync(fd);
      } catch {
        /* 已关 */
      }
    },
  };

  let cfg = null;
  let stageErr = null;
  const durations = {};
  try {
    const archived = archiveExistingZip(zipTarget, ARCHIVE_DIR);
    if (archived) log.write(`已归档既有 ZIP → ${path.relative(REPO, archived)}\n`);
    cfg = changeConfig(CONF, version);
    log.write(`[config] version ${currentVersion} → ${version}（${cfg.changed ? "临时改" : "与当前相同，未改"}）\n`);
    for (const stage of plan) {
       const r = await runStage(stage.name, stage.spec, log, { timeoutMs: stage.timeoutMs });
      durations[stage.name] = r.elapsedMs;
      log.write(`[${stage.name}] 耗时 ${Math.round(r.elapsedMs / 1000)}s\n`);
    }
  } catch (e) {
    stageErr = e;
    if (typeof e.elapsedMs === "number" && e.stage) durations[e.stage] = e.elapsedMs;
    try {
      log.write(`FAILED: ${e.message}\n`);
    } catch {
      /* 日志写失败不掩盖原始错误 */
    }
  } finally {
    // fix b：成功路径摘要在日志句柄关闭前写；然后无条件恢复配置 + close 句柄；原构建错误不被清理/日志错误覆盖
    if (!stageErr) {
      const total = Object.values(durations).reduce((a, b) => a + b, 0);
      try {
        log.write(`# 完成 ${version}，共 ${Math.round(total / 1000)}s（${Object.entries(durations).map(([k, v]) => `${k}=${Math.round(v / 1000)}s`).join(", ")}）\n`);
      } catch {
        /* 摘要写失败不影响退出码 */
      }
    }
    const { logCloseErr, cfgRestoreErr } = finalizeRun(log, cfg);
    const total = Object.values(durations).reduce((a, b) => a + b, 0);
     if (stageErr || cfgRestoreErr || logCloseErr) {
       process.stderr.write(`\n=== quick-package 失败 ===\n${stageErr?.message ?? "（未知错误）"}\n`);
       process.stderr.write(`日志：${path.relative(REPO, logFile)}\n`);
       if (stageErr?.stage) process.stderr.write(`失败阶段「${stageErr.stage}」耗时 ${Math.round(stageErr.elapsedMs / 1000)}s\n`);
       process.stderr.write(`总耗时 ${Math.round(total / 1000)}s\n`);
       if (cfgRestoreErr) process.stderr.write(`配置恢复失败：${cfgRestoreErr.message}\n`);
       if (logCloseErr) process.stderr.write(`日志句柄关闭失败：${logCloseErr.message}\n`);
       process.exitCode = 1;
     } else {
       process.stdout.write(`\n=== quick-package 完成 ${version}，共 ${Math.round(total / 1000)}s ===\n`);
       for (const [k, v] of Object.entries(durations)) process.stdout.write(`  ${k}=${Math.round(v / 1000)}s\n`);
       process.stdout.write(`  日志：${path.relative(REPO, logFile)}\n`);
     }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    process.stderr.write(`${e.stack ?? e.message}\n`);
    process.exitCode = 1;
  });
}
