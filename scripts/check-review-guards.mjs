#!/usr/bin/env node
/**
 * 审查回写守卫（Phase 5）：把 code-review 确认的 3 个未关闭发现（RW-1 / RW-2 / RW-3）
 * 变成可执行回归检查，规则原文见根 AGENTS.md「审查回写规则」。
 *
 * 用法：
 *   node scripts/check-review-guards.mjs              # 扫描当前仓库；基线外新回归 exit 1
 *   node scripts/check-review-guards.mjs --self-test  # 反例/正例夹具自测 + 打印当前仓库命中状态
 *
 * 存量豁免：scripts/review-guards-baseline.json 显式登记当前 3 处未关闭发现（键 <id>::<相对路径>），
 * 命中基线只输出 WARN 不阻断；基线外命中（或同键计数超出）才 exit 1。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'review-guards-baseline.json');

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** 保留换行地抹掉 CSS 注释，避免注释里的声明被当成真声明。 */
function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

/** 跳过字符串字面量（含模板字符串插值），返回闭合引号之后的下标。 */
function skipString(text, index) {
  const quote = text[index];
  let i = index + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (quote === '`' && ch === '$' && text[i + 1] === '{') {
      i += 2;
      let depth = 1;
      while (i < text.length && depth > 0) {
        const inner = text[i];
        if (inner === "'" || inner === '"' || inner === '`') {
          i = skipString(text, i);
          continue;
        }
        if (inner === '{') depth += 1;
        else if (inner === '}') depth -= 1;
        i += 1;
      }
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return i;
}

/** 从 openIndex 处的 open 字符起读平衡括号内容；不配平返回 null。 */
function readBalanced(text, openIndex, open, close) {
  let i = openIndex + 1;
  let depth = 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(text, i);
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) depth -= 1;
    i += 1;
  }
  return depth === 0 ? text.slice(openIndex + 1, i - 1) : null;
}

/** 取 JSX 中 attr={...} 的平衡花括号表达式；找不到返回 null。 */
function extractJsxAttr(text, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*\\{`);
  const match = re.exec(text);
  if (!match) return null;
  const braceIndex = match.index + match[0].length - 1;
  return readBalanced(text, braceIndex, '{', '}');
}

/** 取包含 marker 的 <button ...>...</button> 区域。 */
function extractButtonRegion(text, marker) {
  const markerIndex = text.indexOf(marker);
  if (markerIndex === -1) return null;
  const openIndex = text.lastIndexOf('<button', markerIndex);
  const closeIndex = text.indexOf('</button>', markerIndex);
  if (openIndex === -1 || closeIndex === -1) return null;
  return { text: text.slice(openIndex, closeIndex + '</button>'.length), index: openIndex };
}

// ---- RW-1：隐藏测量尺不得 width:auto，须显式 width:max-content ----

function detectRulerWidth(content) {
  const source = stripCssComments(content);
  const blockRe = /(?:^|[,}\s])\.task-widget-pill-ruler(?:\s*,[^{}]*)?\s*\{([^{}]*)\}/g;
  const findings = [];
  let seen = 0;
  let match;
  while ((match = blockRe.exec(source)) !== null) {
    seen += 1;
    const body = match[1];
    const line = lineOf(source, match.index + match[0].indexOf('.task-widget-pill-ruler'));
    const hasAuto = /(?:^|[;{\s])width\s*:\s*auto\b/i.test(body);
    const hasMaxContent = /(?:^|[;{\s])width\s*:\s*max-content\b/i.test(body);
    if (hasAuto) {
      findings.push({
        line,
        message: '.task-widget-pill-ruler 使用 width:auto：绝对定位 + auto 的 shrink-to-fit 会被窄窗口夹到 min-content，量不出自然宽；改为 width:max-content',
      });
    } else if (!hasMaxContent) {
      findings.push({
        line,
        message: '.task-widget-pill-ruler 缺少 width:max-content：隐藏测量尺必须显式量自然宽',
      });
    }
  }
  if (seen === 0) {
    findings.push({ line: 1, message: '找不到 .task-widget-pill-ruler 规则块（测量尺被改名/删除时需同步守卫）' });
  }
  return findings;
}

// ---- RW-2：胶囊倒计时按钮须有 Space/Enter 键盘长按，与指针入口同源 ----

function detectPillTimerKeyboard(content) {
  const region = extractButtonRegion(content, 'id="pill-timer"');
  if (!region) {
    return [{ line: 1, message: '找不到胶囊倒计时按钮（id="pill-timer"），需同步守卫' }];
  }
  const line = lineOf(content, region.index);
  const keyDown = extractJsxAttr(region.text, 'onKeyDown');
  const keyUp = extractJsxAttr(region.text, 'onKeyUp');
  const missing = [];

  if (keyDown === null) {
    missing.push('缺少 onKeyDown');
  } else {
    const hasSpace = /key\s*===\s*['"] ['"]/.test(keyDown);
    const hasEnter = /key\s*===\s*['"]Enter['"]/.test(keyDown);
    if (!hasSpace || !hasEnter) missing.push("onKeyDown 未同时处理 Space(' ') 与 Enter");
    if (!/(?:start|begin)PillPress\s*\(/.test(keyDown)) missing.push('onKeyDown 未调用 startPillPress（与指针入口同源的 begin 逻辑）');
  }

  if (keyUp === null) {
    missing.push('缺少 onKeyUp（键盘长按抬起时须按同一 finish 逻辑结算）');
  } else if (!/(?:finish|end)PillPress\s*\(/.test(keyUp)) {
    missing.push('onKeyUp 未调用 finishPillPress（与指针入口同源的 finish 逻辑）');
  }

  if (missing.length === 0) return [];
  return [{
    line,
    message: `胶囊倒计时按钮缺少与首页圆环一致的 Space/Enter 键盘长按（180ms 显示 / 3000ms 停止）：${missing.join('；')}`,
  }];
}

// ---- RW-3：RingButton 指针按下须过滤 event.button（只接受主键 0） ----

function hasButtonGuard(body) {
  return /\b\w+\.button\b\s*(?:!==?|===?)\s*0\b/.test(body) || /\b0\s*(?:!==?|===?)\s*\w+\.button\b/.test(body);
}

/** 把 onPointerDown={begin} 的标识符解析到其定义体，再检查 button 过滤。 */
function resolveIdentifierBody(content, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const defRe = new RegExp(`(?:const|let|var)\\s+${escaped}\\s*=\\s*`);
  const match = defRe.exec(content);
  if (!match) return null;
  const defStart = match.index + match[0].length;
  const head = content.slice(defStart);

  const callback = /^(?:React\.)?useCallback\s*\(/.exec(head);
  if (callback) {
    const openIndex = defStart + callback[0].length - 1;
    return readBalanced(content, openIndex, '(', ')');
  }

  if (content[defStart] === '(') {
    const params = readBalanced(content, defStart, '(', ')');
    if (params === null) return null;
    const afterParams = defStart + params.length + 2;
    const arrow = /^\s*=>\s*/.exec(content.slice(afterParams));
    if (!arrow) return null;
    const bodyStart = afterParams + arrow[0].length;
    if (content[bodyStart] === '{') return readBalanced(content, bodyStart, '{', '}');
    const lineEnd = content.indexOf('\n', bodyStart);
    return content.slice(bodyStart, lineEnd === -1 ? content.length : lineEnd);
  }

  if (/^function\b/.test(head)) {
    const braceIndex = content.indexOf('{', defStart);
    if (braceIndex === -1) return null;
    return readBalanced(content, braceIndex, '{', '}');
  }

  return null;
}

function pointerExprHasButtonFilter(expr, content) {
  const identifier = /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(expr);
  const body = identifier ? resolveIdentifierBody(content, identifier[1]) : expr;
  return body !== null && hasButtonGuard(body);
}

function detectPomodoroPointerButton(content) {
  const re = /\bonPointerDown\s*=\s*\{/g;
  const findings = [];
  let seen = 0;
  let match;
  while ((match = re.exec(content)) !== null) {
    seen += 1;
    const braceIndex = match.index + match[0].length - 1;
    const expr = readBalanced(content, braceIndex, '{', '}');
    const line = lineOf(content, match.index);
    if (expr === null) {
      findings.push({ line, message: 'onPointerDown 表达式无法解析，需同步守卫' });
      continue;
    }
    if (!pointerExprHasButtonFilter(expr, content)) {
      findings.push({
        line,
        message: `onPointerDown（${expr.trim().slice(0, 48)}）未过滤 event.button：右键/中键可能误触发暂停切换或长按停止；须检查 event.button === 0`,
      });
    }
  }
  if (seen === 0) {
    findings.push({ line: 1, message: '找不到 onPointerDown 指针按下处理（入口被改名/移除时需同步守卫）' });
  }
  return findings;
}

const GUARDS = [
  {
    id: 'RW-1',
    file: 'apps/web/src/components/taskWidget/taskWidget.css',
    detect: detectRulerWidth,
  },
  {
    id: 'RW-2',
    file: 'apps/web/src/components/taskWidget/TaskWidgetWindow.tsx',
    detect: detectPillTimerKeyboard,
  },
  {
    id: 'RW-3',
    file: 'apps/web/src/components/pomodoro/PomodoroPanel.tsx',
    detect: detectPomodoroPointerButton,
  },
];

function scanRepo(root = ROOT) {
  const findings = [];
  for (const guard of GUARDS) {
    const full = join(root, guard.file);
    if (!existsSync(full)) {
      findings.push({ id: guard.id, file: guard.file, line: 1, message: `找不到被检查文件 ${guard.file}` });
      continue;
    }
    const content = readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
    for (const item of guard.detect(content)) {
      findings.push({ id: guard.id, file: guard.file, line: item.line, message: item.message });
    }
  }
  return findings;
}

function runScan() {
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  } catch {
    console.error(`review-guards: 基线文件不可读：${BASELINE_PATH}`);
    return 1;
  }
  const frozen = baseline.frozen ?? {};
  const findings = scanRepo();
  const counts = new Map();
  for (const finding of findings) {
    const key = `${finding.id}::${finding.file}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const frozenHits = [];
  const regressions = [];
  for (const [key, count] of counts) {
    const allowed = frozen[key] ?? 0;
    if (count > allowed) regressions.push({ key, count, allowed });
    else frozenHits.push({ key });
  }
  const cleared = Object.keys(frozen).filter((key) => !counts.has(key));

  if (frozenHits.length > 0) {
    console.log(`review-guards: 命中基线 ${frozenHits.length} 项（未关闭审查发现，WARN 不阻断）`);
    for (const { key } of frozenHits) {
      const finding = findings.find((item) => `${item.id}::${item.file}` === key);
      if (finding) {
        console.log(`  WARN ${finding.id} ${finding.file}:${finding.line} [基线内] ${finding.message}`);
      }
    }
  }

  if (regressions.length > 0) {
    console.error(`review-guards: 新增回归 ${regressions.length} 处（不在 scripts/review-guards-baseline.json 基线内）`);
    for (const { key, count, allowed } of regressions) {
      for (const finding of findings.filter((item) => `${item.id}::${item.file}` === key)) {
        console.error(`  ERROR ${finding.id} ${finding.file}:${finding.line} [${allowed} → ${count}] ${finding.message}`);
      }
    }
    console.error('修复代码；若确认是新增未关闭发现，在 scripts/review-guards-baseline.json 显式登记并在卡里说明。');
    return 1;
  }

  console.log(
    `review-guards OK：未发现基线外回归（基线内未关闭发现 ${frozenHits.length} 项）` +
      (cleared.length > 0 ? `；基线中 ${cleared.length} 项已清零，可收缩 scripts/review-guards-baseline.json` : ''),
  );
  return 0;
}

function runSelfTest() {
  const cases = [
    {
      id: 'RW-1',
      name: 'counterexample-width-auto',
      expect: true,
      detect: detectRulerWidth,
      sample: '.task-widget-pill-ruler {\n  visibility: hidden;\n  width: auto;\n  max-width: none;\n}',
    },
    {
      id: 'RW-1',
      name: 'fixed-width-max-content',
      expect: false,
      detect: detectRulerWidth,
      sample: '.task-widget-pill-ruler {\n  visibility: hidden;\n  width: max-content;\n  max-width: none;\n}',
    },
    {
      id: 'RW-2',
      name: 'counterexample-escape-only',
      expect: true,
      detect: detectPillTimerKeyboard,
      sample:
        '<button id="pill-timer" type="button" onPointerDown={onPillTimerPointerDown} onKeyDown={(event) => {\n' +
        "  if (event.key === 'Escape') finishPillPress();\n" +
        '}} onBlur={() => finishPillPress()} onClick={(event) => {\n' +
        '  if (event.detail === 0) togglePomodoro();\n' +
        '}}>...</button>',
    },
    {
      id: 'RW-2',
      name: 'fixed-space-enter-longpress',
      expect: false,
      detect: detectPillTimerKeyboard,
      sample:
        '<button id="pill-timer" type="button" onPointerDown={onPillTimerPointerDown} onKeyDown={(event) => {\n' +
        "  if (event.key === ' ' || event.key === 'Enter') {\n" +
        '    if (event.repeat) return;\n' +
        '    event.preventDefault();\n' +
        '    startPillPress(-1);\n' +
        "  } else if (event.key === 'Escape') finishPillPress();\n" +
        '}} onKeyUp={(event) => {\n' +
        "  if (event.key !== ' ' && event.key !== 'Enter') return;\n" +
        '  event.preventDefault();\n' +
        '  finishPillPress();\n' +
        '}} onBlur={() => finishPillPress()}>...</button>',
    },
    {
      id: 'RW-3',
      name: 'counterexample-identifier-no-button',
      expect: true,
      detect: detectPomodoroPointerButton,
      sample:
        'const begin = useCallback(() => {\n' +
        '  if (tokenRef.current !== null) return;\n' +
        '}, []);\n' +
        '<button data-testid="pomodoro-toggle" onPointerDown={begin} onPointerUp={() => finish(\'pointer\')} />',
    },
    {
      id: 'RW-3',
      name: 'fixed-inline-button-filter',
      expect: false,
      detect: detectPomodoroPointerButton,
      sample:
        '<button data-testid="pomodoro-toggle" onPointerDown={(event) => {\n' +
        '  if (event.button !== 0) return;\n' +
        '  begin();\n' +
        '}} />',
    },
    {
      id: 'RW-3',
      name: 'fixed-callback-button-filter',
      expect: false,
      detect: detectPomodoroPointerButton,
      sample:
        'const begin = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {\n' +
        '  if (event.button !== 0) return;\n' +
        '  if (tokenRef.current !== null) return;\n' +
        '}, []);\n' +
        '<button data-testid="pomodoro-toggle" onPointerDown={begin} />',
    },
  ];

  console.log('self-test fixtures（反例须命中 / 正例须干净）:');
  let failures = 0;
  for (const testCase of cases) {
    const findings = testCase.detect(testCase.sample);
    const matched = findings.length > 0;
    if (matched === testCase.expect) {
      if (testCase.expect) console.log(`  MATCHED ${testCase.id} (${testCase.name}) ${findings[0].message}`);
      else console.log(`  CLEAN ${testCase.id} (${testCase.name})`);
    } else {
      failures += 1;
      const actual = matched ? 'MATCHED' : 'CLEAN';
      const expected = testCase.expect ? 'MATCHED' : 'CLEAN';
      console.error(`  FAIL ${testCase.id} (${testCase.name}) expected ${expected} got ${actual}`);
    }
  }

  // 当前仓库实时状态：只报告不参与自测失败判定（修复后 live 变 CLEAN 属正常，基线会提示收缩）。
  console.log('self-test live scan（当前仓库代码）:');
  const live = scanRepo();
  for (const guard of GUARDS) {
    const hit = live.find((item) => item.id === guard.id);
    if (hit) console.log(`  MATCHED ${guard.id} ${guard.file}:${hit.line} ${hit.message}`);
    else console.log(`  CLEAN ${guard.id} ${guard.file}`);
  }

  if (failures > 0) {
    console.error(`self-test FAILED：${failures} 个夹具不符合预期`);
    return 1;
  }
  console.log(`self-test OK：${cases.length} 个夹具全部符合预期`);
  return 0;
}

process.exit(process.argv.includes('--self-test') ? runSelfTest() : runScan());
