/*
 * 目标日历原型无头自测（jsdom，来自 apps/web 既有依赖，不新增依赖）。
 * 运行：node Docs/prototypes/daily-goal-calendar-2026-12-18/selftest.mjs（在仓库根执行）
 * 覆盖：加载/夹具、切日、今天延续项规则、未来日规则、新增、编辑、勾选、拖拽重排与跨日影响、
 *       localStorage 持久化、切月、重置夹具。
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require(join('D:', 'WorkSpaces', '任务看板', 'apps', 'web', 'node_modules', 'jsdom'));

const dir = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(dir, 'index.html'), 'utf8');
const appJs = readFileSync(join(dir, 'app.js'), 'utf8');

const dom = new JSDOM(html, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
const { document } = window;
window.eval(appJs);

const KEY = 'agentboard.proto.dailyGoalCalendar.legacy.v1'; // 根 index.html/app.js 为历史 legacy 原型（非最终 C），独立 prototype 键
const today = window.__proto_dg.getSelected();
const addDays = (dateStr, n) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
};
const yesterday = addDays(today, -1);
const twoDaysAgo = addDays(today, -2);
const future3 = addDays(today, 3);
const future6 = addDays(today, 6);

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}\n  实际: ${JSON.stringify(actual)}\n  期望: ${JSON.stringify(expected)}`);
  }
}

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const rowIds = () => $$('#agenda-list .agenda-item').map((li) => li.dataset.id);
const click = (el) => el.click();
const stored = () => JSON.parse(window.localStorage.getItem(KEY));

/** 点选日期：所需单元格不在当前月时逐月前进查找。 */
function selectDate(dateStr) {
  for (let i = 0; i < 40; i += 1) {
    const cell = document.querySelector(`#cal-grid .cell[data-date="${dateStr}"]`);
    if (cell) {
      click(cell);
      return;
    }
    click($('#cal-next'));
  }
  throw new Error(`找不到日期单元格 ${dateStr}`);
}

/** 拖拽：dragstart(源行) → dragover(目标行) → drop(目标行)，无 clientY 即插到目标行之前。 */
function dragRow(fromId, toId) {
  const from = document.querySelector(`#agenda-list .agenda-item[data-id="${fromId}"]`);
  const to = document.querySelector(`#agenda-list .agenda-item[data-id="${toId}"]`);
  from.dispatchEvent(new window.Event('dragstart', { bubbles: true, cancelable: true }));
  to.dispatchEvent(new window.Event('dragover', { bubbles: true, cancelable: true }));
  to.dispatchEvent(new window.Event('drop', { bubbles: true, cancelable: true }));
  from.dispatchEvent(new window.Event('dragend', { bubbles: true, cancelable: true }));
}

// A1 加载：夹具落盘、默认选中今天
check('A1a 夹具写入 localStorage', stored().entries.length, 8);
check('A1b 初始选中今天', window.__proto_dg.getSelected(), today);

// A2 今天列表 = 自有 + 之前未完成延续项（不含已完成过期的 g5、不含未来 g7/g8）
check('A2 今天列表', rowIds(), ['g1', 'g2', 'g3', 'g4', 'g6']);
check('A2b 今天单元格徽标', $('.cell[data-date="' + today + '"] .day-badge').textContent, '5');
check('A2c g1 显示超时标签', !!document.querySelector('#agenda-list .agenda-item[data-id="g1"] .overdue-tag'), true);
check('A2d g3 无超时标签', !!document.querySelector('#agenda-list .agenda-item[data-id="g3"] .overdue-tag'), false);

// A3 昨天视图 = g1,g2,g5（g5 已完成态显示）
selectDate(yesterday);
check('A3 昨天列表', rowIds(), ['g1', 'g2', 'g5']);
check('A3b 昨天无超时徽标错挂（g5 已完成不显示超时）', !!document.querySelector('#agenda-list .agenda-item[data-id="g5"] .overdue-tag'), false);

// A4 前天视图 = 只有 g1（g5 的 doneDate 在前天之后不显示）
selectDate(twoDaysAgo);
check('A4 前天列表', rowIds(), ['g1']);

// A5 未来日规则：只显示该日自己的目标；今天列表不含未来目标
selectDate(future3);
check('A5a 未来+3 列表', rowIds(), ['g7']);
selectDate(today);
check('A5b 今天不含未来目标', rowIds().includes('g7'), false);

// A6 未来日新增（createdDate=所选日期，写入 localStorage）
selectDate(future3);
const input = $('#agenda-input');
input.value = '给未来日加一条';
input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
const newId = rowIds().find((id) => !['g7', 'g8'].includes(id));
check('A6a 未来日新增进列表', rowIds(), ['g7', newId]);
const newEntry = stored().entries.find((e) => e.id === newId);
check('A6b 新增 createdDate=未来日', newEntry.createdDate, future3);
check('A6c 新增 order=9', newEntry.createdOrder, 9);
check('A6d nextOrder 递增', stored().nextOrder, 10);

// A7 未来日勾选：doneDate=所选未来日（D2）
const newCheckbox = document.querySelector(`#agenda-list .agenda-item[data-id="${newId}"] input[type="checkbox"]`);
newCheckbox.click();
check('A7 勾选后 doneDate=未来日', stored().entries.find((e) => e.id === newId).doneDate, future3);

// A8 未来日编辑文字
const newTextInput = document.querySelector(`#agenda-list .agenda-item[data-id="${newId}"] input[type="text"]`);
newTextInput.value = '给未来日改一条';
newTextInput.dispatchEvent(new window.Event('blur', { bubbles: false }));
check('A8 编辑文字落盘', stored().entries.find((e) => e.id === newId).text, '给未来日改一条');

// A9 今天列表拖拽重排：g2 拖到 g1 之前 → g2,g1,g3,g4,g6；重编 1..N
selectDate(today);
dragRow('g2', 'g1');
check('A9a 今天拖拽后顺序', rowIds(), ['g2', 'g1', 'g3', 'g4', 'g6']);
const orderOf = (id) => stored().entries.find((e) => e.id === id).createdOrder;
check('A9b 重编 createdOrder', ['g2', 'g1', 'g3', 'g4', 'g6'].map(orderOf), [1, 2, 3, 4, 5]);

// A10 跨日影响：昨天列表顺序随之翻转（g2 在 g1 前）
selectDate(yesterday);
check('A10 昨天顺序翻转', rowIds(), ['g2', 'g1', 'g5']);

// A11 删除
selectDate(today);
document.querySelector('#agenda-list .agenda-item[data-id="g4"] .del-btn').click();
check('A11 删除 g4', rowIds(), ['g2', 'g1', 'g3', 'g6']);
check('A11b g4 从 store 移除', stored().entries.some((e) => e.id === 'g4'), false);

// A12 切月往返：上一月/下一月/今天按钮
const thisYear = Number(today.slice(0, 4));
const thisMonth = Number(today.slice(5, 7));
const thisMonthTitle = `${thisYear}年${thisMonth}月`;
const prevMonthTitle = thisMonth === 1 ? `${thisYear - 1}年12月` : `${thisYear}年${thisMonth - 1}月`;
click($('#cal-prev'));
check('A12a 切到上一月', $('#cal-title').textContent, prevMonthTitle);
click($('#cal-next'));
check('A12b 回到本月', $('#cal-title').textContent, thisMonthTitle);
click($('#cal-today'));
check('A12c 今天按钮复位', [window.__proto_dg.getView().year, window.__proto_dg.getView().month, window.__proto_dg.getSelected()], [thisYear, thisMonth, today]);

// A13 重置夹具
click($('#btn-reset'));
check('A13a 重置后今天顺序', rowIds(), ['g1', 'g2', 'g3', 'g4', 'g6']);
check('A13b 重置后 nextOrder', stored().nextOrder, 9);
check('A13c 重置后条目数', stored().entries.length, 8);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
