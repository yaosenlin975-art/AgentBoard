#!/usr/bin/env node
/**
 * 今日目标列表密度检查（卡 5b45c4de）：在真实 Chromium 里量首页、浮窗、回看页的目标行布局并断言。
 * jsdom 不加载 CSS，量不出行高；这里自起隔离 dev server + headless Chromium，走真实路由：
 *   /                     首页（HomeDailyGoalSection）
 *   /task-widget          浮窗（main.tsx 的独立路由，没有独立 html）
 *   /daily-goal/calendar  回看页（DailyGoalHistoryPage）
 * 用法：node apps/web/scripts/check-daily-goal-density.mjs [--browser <Chromium 可执行文件>] [--out <取证目录>]
 * 退出码：0 全部通过；1 断言失败或环境起不来；2 找不到 Chromium。
 * --out 另写 daily-goal-density.json（全部读数）与 daily-goal-density.png（首页与浮窗并排截图）。
 *
 * 隔离：useDailyGoals 挂载后会 GET /api/daily-goals，服务端空库而本地有数据时会 PUT 迁移。
 * 所以 dev server 的 /api 代理指向无人监听的端口，GET 失败即静默中止，数据只来自注入的 localStorage，
 * 不读也不写任何真实库。仅 /api/workspaces 被 CDP 拦截成空数组，因为首页视图在该接口失败时整块报错不渲染。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEV_PORT = 5190;
const DEAD_PORT = 5191;
const BASE = `http://127.0.0.1:${DEV_PORT}`;
const ROWS = 12;
const HOME_VIEWPORT = { width: 1440, height: 900 };
/** 原生浮窗展开态上限：宽 400（TASK_WIDGET_EXPANDED_WIDTH）、高 700（TaskWidgetWindow 的 MAX_HEIGHT）。 */
const WIDGET_VIEWPORT = { width: 400, height: 700 };
const ROW_HEIGHT = 26;
const ROW_GAP = 6;
const CONTROL = 18;
const FONT_SIZE = '12px';
/** 回看页用 .dgc-page 自定密度（dailyGoalCalendar.css），与共享列表默认值无关；这里是它改前的实测值。 */
const HISTORY_ROW_HEIGHT = 48;
const KIND_LABEL = { normal: '普通', overdue: '超时', done: '已完成' };
const WATCHDOG_MS = 150_000;

function parseArgs(argv) {
  const out = { browser: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--browser') out.browser = argv[i + 1];
    else if (argv[i] === '--out') out.out = argv[i + 1];
    else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log(
        '用法：node apps/web/scripts/check-daily-goal-density.mjs [--browser <Chromium 可执行文件>] [--out <取证目录>]',
      );
      process.exit(0);
    }
  }
  return out;
}

function findBrowser(explicit) {
  if (explicit) return explicit;
  const candidates = [];
  const playwrightCache = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : null;
  if (playwrightCache && existsSync(playwrightCache)) {
    // 多个版本并存时取目录名最大的（chromium-1248 > chromium-1243）。
    const versions = readdirSync(playwrightCache)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort();
    const latest = versions.at(-1);
    if (latest) candidates.push(path.join(playwrightCache, latest, 'chrome-win64', 'chrome.exe'));
  }
  candidates.push(
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  );
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function waitForServer(viteProcess, stderrText) {
  const deadline = Date.now() + 90_000;
  return (async () => {
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) return;
      } catch {
        /* 还没起来 */
      }
      if (viteProcess.exitCode !== null)
        throw new Error(`dev server 提前退出（exit ${viteProcess.exitCode}）：${stderrText().slice(-600)}`);
      await sleep(300);
    }
    throw new Error(`dev server 90 秒未就绪：${stderrText().slice(-600)}`);
  })();
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (!waiter) return;
        if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
        else waiter.resolve(message.result);
      } else {
        for (const handler of this.handlers.get(message.method) ?? []) handler(message.params, message.sessionId);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }

  on(method, handler) {
    this.handlers.set(method, [...(this.handlers.get(method) ?? []), handler]);
  }
}

/** 在页面里执行：量一个表面内全部目标行的布局读数。 */
function measure(selector) {
  const root = document.querySelector(selector);
  if (!root) return null;
  const round = (value) => Math.round(value * 100) / 100;
  const box = (el) => {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return [round(rect.width), round(rect.height)];
  };
  const style = (el, props) => {
    if (!el) return null;
    const computed = getComputedStyle(el);
    return Object.fromEntries(props.map((prop) => [prop, computed.getPropertyValue(prop)]));
  };
  const list = root.querySelector('[data-testid="daily-goal-list"]');
  const form = root.querySelector('[data-testid="daily-goal-add-input"]')?.parentElement ?? null;
  const formRect = form?.getBoundingClientRect() ?? null;
  const rows = Array.from(root.querySelectorAll('[data-dg-row]'));
  return {
    listClass: list?.className ?? null,
    formBeforeList: Boolean(list && form && form.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING),
    formRect: formRect ? [round(formRect.top), round(formRect.bottom)] : null,
    rows: rows.map((row, index) => {
      const remove = row.querySelector('[data-testid^="daily-goal-remove-"]');
      const focus = row.querySelector('.dg-focus');
      const overdue = row.querySelector('[data-testid^="daily-goal-overdue-"]');
      return {
        id: row.dataset.dgRow,
        kind: row.dataset.overdue === 'true' ? 'overdue' : row.dataset.done === 'true' ? 'done' : 'normal',
        size: box(row),
        gapToNext: rows[index + 1]
          ? round(rows[index + 1].getBoundingClientRect().top - row.getBoundingClientRect().bottom)
          : null,
        grip: box(row.querySelector('.dg-grip')),
        checkbox: box(row.querySelector('input[type="checkbox"]')),
        focus: { size: box(focus), icon: focus?.textContent === '🍅' ? '🍅' : 'svg' },
        remove: { size: box(remove), icon: remove?.querySelector('svg') ? 'svg' : 'text' },
        rowStyle: style(row, ['font-size', 'line-height', 'padding-top', 'padding-bottom', 'column-gap']),
        textStyle: style(row.querySelector('.dg-text'), ['font-size', 'line-height', 'color', 'text-decoration-line']),
        overdue: overdue ? { text: overdue.textContent, ...style(overdue, ['color', 'font-size']) } : null,
      };
    }),
  };
}

/** 在页面里执行：把同一份数据写进 localStorage，返回「今天」。第 2 行超时、第 3 行已完成，其余普通。 */
function seed(rows) {
  const pad = (n) => String(n).padStart(2, '0');
  const format = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const now = new Date();
  const today = format(now);
  const yesterday = format(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const entries = Array.from({ length: rows }, (_, index) => {
    const order = index + 1;
    const extra = order === 2 ? { createdDate: yesterday } : order === 3 ? { done: true, doneDate: today } : {};
    return {
      id: `g${order}`,
      text: `目标 ${order}`,
      createdDate: today,
      createdOrder: order,
      done: false,
      doneDate: null,
      ...extra,
    };
  });
  localStorage.setItem('agentboard.home.dailyGoals.v1', JSON.stringify({ version: 1, nextOrder: rows + 1, entries }));
  return today;
}

function inPage(fn, ...args) {
  return `(${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(',')})`;
}

async function main(args) {
  const browserPath = findBrowser(args.browser);
  if (!browserPath) {
    console.error('找不到 Chromium：用 --browser <可执行文件> 指定，或安装 Playwright Chromium 缓存 / Edge / Chrome。');
    return 2;
  }
  const checks = [];
  const check = (name, ok, detail = '') => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
  };

  let viteStderr = '';
  let ws = null;
  const vite = spawn(
    process.execPath,
    [
      path.join(WEB_ROOT, 'node_modules/vite/bin/vite.js'),
      '--port',
      String(DEV_PORT),
      '--strictPort',
      '--host',
      '127.0.0.1',
    ],
    {
      cwd: WEB_ROOT,
      env: { ...process.env, AGENTBOARD_WEB_API_TARGET: `http://127.0.0.1:${DEAD_PORT}` },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  vite.stderr.on('data', (chunk) => {
    viteStderr += chunk;
  });

  const profile = mkdtempSync(path.join(tmpdir(), 'daily-goal-density-'));
  const chrome = spawn(
    browserPath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let chromeExited = false;
  chrome.on('exit', () => {
    chromeExited = true;
  });

  const cleanup = async () => {
    ws?.close();
    chrome.kill();
    vite.kill();
    const deadline = Date.now() + 5000;
    while (!chromeExited && Date.now() < deadline) await sleep(100);
    // Windows 上浏览器进程退出后可能仍短暂占用 profile，留给系统临时目录清理，不阻塞结论。
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* 见上 */
    }
  };

  try {
    await waitForServer(vite, () => viteStderr);
    // 硬门禁：/api/daily-goals 经代理必须拿不到 2xx，否则 GET 成功后可能用注入数据 PUT 迁移到真实库。
    const status = await fetch(`${BASE}/api/daily-goals`, { signal: AbortSignal.timeout(8000) }).then(
      (res) => res.status,
      () => 0,
    );
    if (status >= 200 && status < 300) {
      throw new Error(`隔离失败：/api/daily-goals 经代理返回 ${status}，端口 ${DEAD_PORT} 上有服务，中止。`);
    }

    const devtoolsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chromium 30 秒未给出 DevTools 地址')), 30_000);
      chrome.stderr.on('data', (chunk) => {
        const match = chunk.toString().match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
    });
    ws = new WebSocket(devtoolsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const cdp = new Cdp(ws);
    const exceptions = [];
    cdp.on('Runtime.exceptionThrown', (params) =>
      exceptions.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text),
    );
    const attach = async (url) => {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Page.enable', {}, sessionId);
      await cdp.send('Runtime.enable', {}, sessionId);
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/workspaces*' }] }, sessionId);
      cdp.on('Fetch.requestPaused', (params, eventSession) => {
        if (eventSession !== sessionId) return;
        cdp
          .send(
            'Fetch.fulfillRequest',
            {
              requestId: params.requestId,
              responseCode: 200,
              responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
              body: Buffer.from('[]').toString('base64'),
            },
            sessionId,
          )
          .catch(() => undefined);
      });
      const evaluate = async (expression) => {
        const result = await cdp.send(
          'Runtime.evaluate',
          { expression, returnByValue: true, awaitPromise: true },
          sessionId,
        );
        if (result.exceptionDetails)
          throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
      };
      const viewport = (size) =>
        cdp.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false }, sessionId);
      const until = async (expression, label, timeoutMs = 30_000) => {
        const deadline = Date.now() + timeoutMs;
        let lastError = null;
        while (Date.now() < deadline) {
          try {
            const value = await evaluate(expression);
            if (value) return value;
          } catch (error) {
            lastError = error;
          }
          await sleep(150);
        }
        throw new Error(`等待超时（${timeoutMs}ms）：${label}${lastError ? `，最后错误 ${lastError.message}` : ''}`);
      };
      const click = async (selector) => {
        const point = await evaluate(
          `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
        );
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point }, sessionId);
        await cdp.send(
          'Input.dispatchMouseEvent',
          { type: 'mousePressed', ...point, button: 'left', clickCount: 1 },
          sessionId,
        );
        await cdp.send(
          'Input.dispatchMouseEvent',
          { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 },
          sessionId,
        );
      };
      // navigate 返回时新文档可能还没提交，旧文档的 readyState 与元素同样满足条件；所以先等顶层 frameNavigated。
      const goto = async (urlToOpen, size, readyExpression, label) => {
        await viewport(size);
        const committed = new Promise((resolve) => {
          const handler = (params, eventSession) => {
            if (eventSession !== sessionId || params.frame.parentId !== undefined) return;
            cdp.handlers.set(
              'Page.frameNavigated',
              cdp.handlers.get('Page.frameNavigated').filter((item) => item !== handler),
            );
            resolve();
          };
          cdp.on('Page.frameNavigated', handler);
        });
        await cdp.send('Page.navigate', { url: urlToOpen }, sessionId);
        await Promise.race([committed, sleep(15_000)]);
        await until(readyExpression, label);
      };
      return { sessionId, evaluate, goto, click, until, cdp };
    };

    const page = await attach();
    const rowsReady = (selector) =>
      `document.querySelectorAll(${JSON.stringify(`${selector} [data-dg-row]`)}).length === ${ROWS}`;
    const HOME_ENTRY = '!!document.querySelector(\'[data-testid="sidebar-entry-home"]\')';
    const homeView = async () => {
      // 全新 profile 默认停在看板视图，真实点击侧栏「首页」切过去；首次进入的新手引导遮住页面，点「跳过」。
      await page.goto(`${BASE}/`, HOME_VIEWPORT, HOME_ENTRY, '侧栏首页入口');
      await page.click('[data-testid="sidebar-entry-home"]');
      await page.evaluate(`document.querySelector('[data-testid="onboarding-skip"]')?.click()`);
      await page.until(rowsReady('[data-testid="home-daily-goal"]'), '首页 12 行目标');
    };

    await page.goto(`${BASE}/`, HOME_VIEWPORT, HOME_ENTRY, '侧栏首页入口');
    const today = await page.evaluate(inPage(seed, ROWS));
    await homeView();
    const home = await page.evaluate(inPage(measure, '[data-testid="home-daily-goal"]'));

    // 浮窗：真实点击圆环展开，窗口按原生展开态上限 400x700。
    // 面板与外框有 180ms 过渡，量取与截图要等过渡结束，否则截到半透明中间帧。
    const widgetView = async () => {
      await page.goto(
        `${BASE}/task-widget`,
        WIDGET_VIEWPORT,
        rowsReady('[data-testid="task-widget-daily-goal"]'),
        '浮窗 12 行目标',
      );
      await page.click('[data-testid="task-widget-expand"]');
      await page.until(
        'document.querySelector(\'[data-testid="task-widget"]\').getAttribute("data-expanded") === "true"',
        '浮窗展开',
      );
      await page.until(
        'getComputedStyle(document.querySelector(".task-widget-panel")).opacity === "1"',
        '浮窗展开过渡结束',
      );
    };
    await widgetView();
    const widget = await page.evaluate(inPage(measure, '[data-testid="task-widget-daily-goal"]'));
    const panel = await page.evaluate(
      `(() => { const p = document.querySelector('.task-widget-panel'); const c = document.querySelector('[data-testid="task-widget-content"]'); return { scrollHeight: p.scrollHeight, clientHeight: p.clientHeight, contentHeight: c.getBoundingClientRect().height, opacity: getComputedStyle(p).opacity, viewportHeight: innerHeight }; })()`,
    );

    // 回看页
    await page.goto(
      `${BASE}/daily-goal/calendar`,
      HOME_VIEWPORT,
      rowsReady('[data-testid="daily-goal-history-page"]'),
      '回看页 12 行目标',
    );
    const history = await page.evaluate(inPage(measure, '[data-testid="daily-goal-history-page"]'));

    // ---- 断言：首页与浮窗同密度 ----
    const same = (label, pick) => {
      const left = home.rows.map(pick);
      const right = widget.rows.map(pick);
      const index = left.findIndex((value, i) => JSON.stringify(value) !== JSON.stringify(right[i]));
      check(
        `${label}：首页与浮窗逐行一致`,
        index === -1,
        index === -1
          ? `实测 ${JSON.stringify([...new Set(left.map((value) => JSON.stringify(value)))])}`
          : `第 ${index + 1} 行 首页 ${JSON.stringify(left[index])} / 浮窗 ${JSON.stringify(right[index])}`,
      );
    };
    const both = [...home.rows, ...widget.rows];
    const byKind = (surface, kind) => surface.rows.filter((row) => row.kind === kind);

    check(
      `首页 ${ROWS} 行、浮窗 ${ROWS} 行、回看页 ${ROWS} 行`,
      home.rows.length === ROWS && widget.rows.length === ROWS && history.rows.length === ROWS,
      `${home.rows.length} / ${widget.rows.length} / ${history.rows.length}`,
    );
    check(
      '首页与浮窗列表带同一密度类 is-compact',
      home.listClass.includes('is-compact') && widget.listClass.includes('is-compact'),
      `首页 ${home.listClass} / 浮窗 ${widget.listClass}`,
    );
    same('行高', (row) => row.size[1]);
    check(
      `行高 ${ROW_HEIGHT}px（两处）`,
      both.every((row) => row.size[1] === ROW_HEIGHT),
    );
    same('行间距', (row) => row.gapToNext);
    check(
      `行间距 ${ROW_GAP}px（两处）`,
      both.every((row) => row.gapToNext === null || row.gapToNext === ROW_GAP),
    );
    same('握柄尺寸', (row) => row.grip);
    check(
      `握柄 ${CONTROL}x${CONTROL}（两处）`,
      both.every((row) => row.grip?.[0] === CONTROL && row.grip?.[1] === CONTROL),
    );
    same('字号', (row) => row.textStyle['font-size']);
    check(
      `字号 ${FONT_SIZE}（两处）`,
      both.every((row) => row.textStyle['font-size'] === FONT_SIZE),
    );
    same('行内样式（字号、行高、上下内边距、列间距）', (row) => row.rowStyle);
    same('复选框尺寸', (row) => row.checkbox);
    same('专注按钮（尺寸与图标）', (row) => row.focus);
    same('删除按钮（尺寸与图标）', (row) => row.remove);
    check(
      `专注与删除按钮 ${CONTROL}x${CONTROL}（两处）`,
      both.every((row) =>
        [row.focus.size, row.remove.size].every((size) => size?.[0] === CONTROL && size?.[1] === CONTROL),
      ),
    );
    same('超时标签（文案、颜色、字号）', (row) => row.overdue);
    same('完成态文字样式（颜色、删除线）', (row) => row.textStyle);
    same('行类型', (row) => row.kind);

    for (const kind of Object.keys(KIND_LABEL)) {
      check(
        `两处都渲染「${KIND_LABEL[kind]}」行且数量相同`,
        byKind(home, kind).length > 0 && byKind(home, kind).length === byKind(widget, kind).length,
        `${byKind(home, kind).length} 行`,
      );
    }
    const normalColor = byKind(home, 'normal')[0]?.textStyle.color;
    const overdueOf = (surface) => surface.rows.filter((row) => row.kind === 'overdue');
    const doneOf = (surface) => surface.rows.filter((row) => row.kind === 'done');
    check(
      '超时行：两处都有「超时」标签，红字且颜色一致、与普通行不同',
      [home, widget].every((surface) =>
        overdueOf(surface).every(
          (row) =>
            row.overdue?.text === '超时' &&
            row.overdue.color !== normalColor &&
            row.overdue.color === overdueOf(home)[0]?.overdue?.color,
        ),
      ),
      `颜色 ${overdueOf(home)[0]?.overdue?.color}`,
    );
    check(
      '已完成行：两处都有删除线且颜色一致',
      [home, widget].every((surface) =>
        doneOf(surface).every(
          (row) =>
            row.textStyle['text-decoration-line'] === 'line-through' &&
            row.textStyle.color === doneOf(home)[0]?.textStyle.color,
        ),
      ),
      `颜色 ${doneOf(home)[0]?.textStyle.color}`,
    );
    check(
      '普通行：两处都无超时标签、无删除线',
      [home, widget].every((surface) =>
        byKind(surface, 'normal').every(
          (row) => row.overdue === null && row.textStyle['text-decoration-line'] === 'none',
        ),
      ),
    );

    // ---- 断言：浮窗添加栏置顶且无需滚动 ----
    check('浮窗添加栏在列表之上', widget.formBeforeList === true);
    check('浮窗读数取自展开过渡结束后的状态（面板不透明）', panel.opacity === '1', `opacity ${panel.opacity}`);
    check(
      `浮窗添加栏在 ${WIDGET_VIEWPORT.height}px 视口内完整可见`,
      widget.formRect?.[0] >= 0 && widget.formRect?.[1] <= WIDGET_VIEWPORT.height,
      `top ${widget.formRect?.[0]} / bottom ${widget.formRect?.[1]}`,
    );
    check(
      '浮窗面板 12 行不出现滚动条',
      panel.scrollHeight <= panel.clientHeight,
      `scrollHeight ${panel.scrollHeight} / clientHeight ${panel.clientHeight}`,
    );
    check(
      `浮窗展开态内容高不超过 ${WIDGET_VIEWPORT.height}px 上限`,
      panel.contentHeight <= WIDGET_VIEWPORT.height,
      `内容高 ${panel.contentHeight}`,
    );

    // ---- 断言：回看页不被波及 ----
    check(
      `回看页保持自身密度：行高 ${HISTORY_ROW_HEIGHT}px`,
      history.rows.every((row) => row.size[1] === HISTORY_ROW_HEIGHT),
      `实测 ${[...new Set(history.rows.map((row) => row.size[1]))].join(', ')}`,
    );
    check('回看页列表不带 is-compact', !history.listClass.includes('is-compact'), history.listClass);
    check('回看页添加栏仍在列表之后', history.formBeforeList === false);
    check('三个页面无未捕获异常', exceptions.length === 0, exceptions.slice(0, 3).join(' | '));

    if (args.out) {
      // 首页与浮窗并排：各自裁目标区，再在一个空白页里左右拼起来，免图像库。
      const crop = async (selector) => {
        const rect = await page.evaluate(
          `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'start' }); const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`,
        );
        const clip = {
          x: Math.max(0, Math.floor(rect.x) - 6),
          y: Math.max(0, Math.floor(rect.y) - 6),
          width: Math.ceil(rect.width) + 12,
          height: Math.ceil(rect.height) + 12,
          scale: 1,
        };
        const { data } = await page.cdp.send(
          'Page.captureScreenshot',
          { format: 'png', clip, captureBeyondViewport: false },
          page.sessionId,
        );
        return { png: data, width: clip.width, height: clip.height };
      };
      await homeView();
      const homeShot = await crop('[data-testid="home-daily-goal"]');
      await widgetView();
      const widgetShot = await crop('[data-testid="task-widget-daily-goal"]');
      const version = await cdp.send('Browser.getVersion');
      const margin = 16;
      const shots = [
        { label: '首页', viewport: HOME_VIEWPORT, surface: home, ...homeShot },
        { label: '浮窗', viewport: WIDGET_VIEWPORT, surface: widget, ...widgetShot },
      ];
      const boardWidth = margin * 3 + homeShot.width + widgetShot.width;
      const describe = (shot) =>
        `${shot.label}（${shot.viewport.width}×${shot.viewport.height} 视口）行高 ${shot.surface.rows[0].size[1]}px，行距 ${shot.surface.rows[0].gapToNext}px，握柄 ${shot.surface.rows[0].grip.join('×')}，字号 ${shot.surface.rows[0].textStyle['font-size']}`;
      const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#e4e4e7;font:13px/1.5 'Microsoft YaHei',system-ui,sans-serif;color:#18181b"><div style="padding:${margin}px ${margin}px 8px;font-size:14px;font-weight:600">今日目标列表密度对照：左 首页，右 浮窗（${ROWS} 行同一份数据，${today}）</div><div style="display:flex;align-items:flex-start;gap:${margin}px;padding:0 ${margin}px ${margin}px">${shots.map((shot) => `<figure style="margin:0;width:${shot.width}px"><figcaption style="min-height:40px">${describe(shot)}</figcaption><img style="display:block" width="${shot.width}" height="${shot.height}" src="data:image/png;base64,${shot.png}"></figure>`).join('')}</div></body>`;
      const board = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId: boardSession } = await cdp.send('Target.attachToTarget', {
        targetId: board.targetId,
        flatten: true,
      });
      const boardViewport = (height) =>
        cdp.send(
          'Emulation.setDeviceMetricsOverride',
          { width: boardWidth, height, deviceScaleFactor: 1, mobile: false },
          boardSession,
        );
      await boardViewport(4000);
      await cdp.send('Page.navigate', { url: 'about:blank' }, boardSession);
      const written = await cdp.send(
        'Runtime.evaluate',
        {
          expression: `(async () => { document.open(); document.write(${JSON.stringify(html)}); document.close(); await Promise.all([...document.images].map((img) => img.decode().catch(() => undefined))); return document.images.length; })()`,
          awaitPromise: true,
          returnByValue: true,
        },
        boardSession,
      );
      if (written.result.value !== shots.length)
        throw new Error(`并排截图只加载了 ${written.result.value}/${shots.length} 张图`);
      // html 元素至少撑满临时视口，所以要量内容底边而不是 documentElement.scrollHeight。
      const contentBottom = (
        await cdp.send(
          'Runtime.evaluate',
          {
            expression:
              'Math.ceil([...document.body.children].reduce((max, el) => Math.max(max, el.getBoundingClientRect().bottom), 0))',
            returnByValue: true,
          },
          boardSession,
        )
      ).result.value;
      await boardViewport(contentBottom);
      const full = await cdp.send(
        'Page.captureScreenshot',
        { format: 'png', captureBeyondViewport: false },
        boardSession,
      );
      mkdirSync(args.out, { recursive: true });
      writeFileSync(path.join(args.out, 'daily-goal-density.png'), Buffer.from(full.data, 'base64'));
      writeFileSync(
        path.join(args.out, 'daily-goal-density.json'),
        `${JSON.stringify({ browser: version.product, today, home, widget, panel, history, checks }, null, 2)}\n`,
      );
      console.log(`取证产物：${path.join(args.out, 'daily-goal-density.png')}、daily-goal-density.json`);
    }
    const failed = checks.filter((item) => !item.ok);
    console.log(
      `\n浏览器 ${(await cdp.send('Browser.getVersion')).product}，${today}，${checks.length - failed.length}/${checks.length} 通过${failed.length ? `，失败 ${failed.length}：${failed.map((item) => item.name).join('；')}` : ''}`,
    );
    return failed.length === 0 ? 0 : 1;
  } finally {
    await cleanup();
  }
}

const watchdog = setTimeout(() => {
  console.error(`看门狗：${WATCHDOG_MS / 1000} 秒未结束，强制退出`);
  process.exit(124);
}, WATCHDOG_MS);

try {
  process.exitCode = await main(parseArgs(process.argv.slice(2)));
} catch (error) {
  console.error(`检查失败：${error.stack ?? error.message}`);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
}
