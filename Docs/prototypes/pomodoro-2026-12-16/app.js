/* =========================================================================
   番茄钟原型 · POMODORO-PROTO · 2026-12-16
   纯静态脚本（非 ES module，file:// 直接可跑）。
   逻辑口径来自 Docs/design-pomodoro.md §6.3 / §9 / §11.3 / §16。
  ========================================================================= */
(function () {
  'use strict';

  /* ---------------- 常量 ---------------- */
  var DEFAULT_SETTINGS = { focusMin: 25, shortMin: 5, longMin: 15, roundsPerLongBreak: 4 };
  var PILL_MIN = 132, PILL_MAX = 240;
  /* 目标行图标：火焰（专注）与垃圾桶（删除）对齐正式应用 DailyGoalList.tsx 的 homeActionIcons */
  var FLAME_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" class="icon-svg" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21c4.2 0 7-2.9 7-6.6 0-2.9-2-5.2-4.7-7.2C14 11 12.5 12 12.5 12c.3-2.9-1-5.7-3.8-8C8.5 8.4 5 10.6 5 14.4 5 18.2 7.8 21 12 21Z"/><path d="M12 21c-1.8-1.3-2.2-3.7-.2-5.8 1.8 1.5 2.3 3.5 1.6 5.4"/><path d="M10.4 3.8 12 2.5l1.6 1.3"/></svg>';
  var TRASH_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" class="icon-svg" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="m6 7 1 14h10l1-14M9 7V4h6v3"/></svg>';
  var GOAL_TEXTS = {
    short: '写周报',
    normal: '写周报大纲',
    long: '把本周周报大纲、下周排期和风险清单一起写完并同步给团队'
  };
  var SCENE_TEXT = { idle: '未开始', focus: '专注中', paused: '暂停', shortBreak: '短休', longBreak: '长休', awaiting: '休息结束' };
  /* 设置图标：对齐正式应用 SideBar.tsx:345-347 的太阳形 SVG（circle r=3 + 8 道光线） */
  var SUN_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" class="icon-svg" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 15a3 3 0 100-6 3 3 0 000 6M4 12h2M18 12h2M12 4v2M12 18v2M6.5 6.5l1.4 1.4M16.1 16.1l1.4 1.4M17.5 6.5l-1.4 1.4M7.9 16.1l-1.4 1.4"/></svg>';
  var COLLAPSE_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" class="icon-svg" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>';
  /* 胶囊内的动作与停止图标：实心 currentColor，颜色由 .tw-pill-act / .tw-pill-stopicon 给 */
  var PAUSE_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" class="icon-svg" fill="currentColor"><rect x="7" y="5" width="3.6" height="14" rx="1"/><rect x="13.4" y="5" width="3.6" height="14" rx="1"/></svg>';
  var PLAY_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" class="icon-svg" fill="currentColor"><path d="M9 6.2v11.6a.8.8 0 0 0 1.22.68l9.3-5.8a.8.8 0 0 0 0-1.36l-9.3-5.8A.8.8 0 0 0 9 6.2z"/></svg>';
  var STOP_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" class="icon-svg" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>';
  /* 圆环手势：短于 CLICK_MAX_MS 算单击，按住超过 HOLD_VISIBLE_AFTER 才露出危险色累计环 */
  var LONG_PRESS_MS = 1000;
  var HOLD_VISIBLE_AFTER = 120;
  var CLICK_MAX_MS = 250;
  /* 键盘激活后会紧跟一次 detail=0 的 click，用这个窗口吞掉，免得一次按键切两次 */
  var KEY_CLICK_GUARD_MS = 350;

  /* ---------------- 状态 ---------------- */
  var state = {
    scene: 'idle',
    goalLen: 'normal',
    mainMinimized: false,
    dark: false,
    speed: 1,
    expanded: false,
    chatOpen: false,
    settingsOpen: false,
    selectedGoalId: 'g1',
    session: null,
    /* 胶囊圆环里的「当前进行中任务数」：演示可变状态，默认 0（与用户截图一致） */
    inProgressCount: 0,
    nextGoalSeq: 7,
    settings: clone(DEFAULT_SETTINGS),
    /* overdueDays 只用于原型演示超时阶梯：0/3/6/10/15 各一行 + 一条已完成 */
    goals: [
      { id: 'g1', text: GOAL_TEXTS.normal, done: false, overdueDays: 0 },
      { id: 'g2', text: '整理需求评审笔记', done: false, overdueDays: 3 },
      { id: 'g3', text: '回复客户邮件', done: false, overdueDays: 6 },
      { id: 'g4', text: '复盘本周发布', done: false, overdueDays: 10 },
      { id: 'g5', text: '整理季度目标草稿', done: false, overdueDays: 15 },
      { id: 'g6', text: '归档旧原型笔记', done: true, overdueDays: 0 }
    ],
    counts: { g1: 0, g2: 1, g3: 0, g4: 0, g5: 0, g6: 2 },
    hint: ''
  };

  var lastPillWidth = PILL_MIN;
  var hintTimer = null;
  var sysToastTimer = null;
  /* 专注区往返飞行层：进入 focus 时从目标行飞向顶部专注区，退出时反向飞回。
     flyAnim 持有 DOM 层与收尾计时；focusHidden 让真实 #dg-focus 在飞行期间不可见。 */
  var FLY_DURATION = 320;
  var flyAnim = null;
  var focusHidden = false;
  var lastHomePhase = 'idle';
  var lastFocusGoalId = '';

  /* ---------------- 工具 ---------------- */
  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function clone(o) { var r = {}; Object.keys(o).forEach(function (k) { r[k] = o[k]; }); return r; }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function goalById(id) {
    for (var i = 0; i < state.goals.length; i++) if (state.goals[i].id === id) return state.goals[i];
    return null;
  }
  function fmt(ms) {
    var total = Math.max(0, Math.ceil((ms || 0) / 1000));
    var m = Math.floor(total / 60), s = total % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function nextRoundNumber(s) { return s.phase === 'longBreak' ? 1 : s.round + 1; }
  function badgeText(s) {
    if (s.status === 'awaiting') return '待开始';
    if (s.status === 'paused') return '暂停';
    if (s.phase === 'focus') return '第' + s.round + '轮';
    return s.phase === 'longBreak' ? '长休' : '短休';
  }
  function isBreakPhase(s) { return s.phase === 'shortBreak' || s.phase === 'longBreak'; }
  function clockText(s) {
    if (isBreakPhase(s)) return fmt(Math.max(0, s.durationMs - s.remainingMs));
    return fmt(s.remainingMs);
  }
  function pillRightText(s) { return s.status === 'awaiting' ? '休息结束' : clockText(s); }
  function memoHint(text) {
    state.hint = text;
    renderMemo();
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(function () { state.hint = ''; renderMemo(); }, 3600);
  }

  /* ---------------- 会话构造与推进（对应 §6.3 T1-T9） ---------------- */
  function makeFocusSession(goal, round) {
    var dur = state.settings.focusMin * 60000;
    return { goalId: goal.id, goalText: goal.text, phase: 'focus', status: 'running', round: round, totalRounds: state.settings.roundsPerLongBreak, durationMs: dur, remainingMs: dur };
  }
  function makeBreakSession(goalId, goalText, phase, round) {
    var mins = phase === 'longBreak' ? state.settings.longMin : state.settings.shortMin;
    var dur = mins * 60000;
    return { goalId: goalId, goalText: goalText, phase: phase, status: 'running', round: round, totalRounds: state.settings.roundsPerLongBreak, durationMs: dur, remainingMs: dur };
  }
  function demoSession() {
    var g1 = goalById('g1');
    var dur = state.settings.focusMin * 60000;
    return { goalId: 'g1', goalText: g1 ? g1.text : GOAL_TEXTS.normal, phase: 'focus', status: 'running', round: 1, totalRounds: state.settings.roundsPerLongBreak, durationMs: dur, remainingMs: dur };
  }

  /* 控制条场景切换：直接摆出对应状态，便于单屏验收 */
  function applyScene(scene) {
    state.scene = scene;
    state.expanded = false;
    hideConfirm();
    state.counts.g1 = scene === 'awaiting' ? 1 : 0;
    var g1 = goalById('g1') || { id: 'g1', text: GOAL_TEXTS[state.goalLen] };

    if (scene === 'idle') { state.session = null; return; }

    if (scene === 'focus' || scene === 'paused') {
      var f = makeFocusSession(g1, 1);
      if (scene === 'paused') { f.status = 'paused'; f.remainingMs = Math.round(f.durationMs * 0.62); }
      state.session = f;
      return;
    }
    if (scene === 'shortBreak' || scene === 'longBreak') {
      var round = scene === 'longBreak' ? state.settings.roundsPerLongBreak : 1;
      var b = makeBreakSession(g1.id, g1.text, scene, round);
      b.remainingMs = Math.round(b.durationMs * 0.6);
      state.session = b;
      return;
    }
    /* awaiting：短休刚结束，等用户手动开始第 2 轮 */
    var a = makeBreakSession(g1.id, g1.text, 'shortBreak', 1);
    a.status = 'awaiting';
    a.remainingMs = 0;
    state.session = a;
  }

  function startFocus(goalId) {
    if (state.session) return;
    var g = goalById(goalId);
    if (!g) { memoHint('先在下拉里选一条今日目标'); return; }
    if (g.done) { memoHint('已完成的目标不能开新会话'); return; }
    state.selectedGoalId = g.id;
    state.session = makeFocusSession(g, 1);
    state.scene = 'focus';
    renderAll();
  }

  function pauseSession() {
    var s = state.session;
    if (!s || s.status !== 'running') return;
    s.status = 'paused';
    state.scene = 'paused';
    renderAll();
  }
  function resumeSession() {
    var s = state.session;
    if (!s || s.status !== 'paused') return;
    s.status = 'running';
    state.scene = s.phase;
    renderAll();
  }
  /* U9：专注相位（含暂停中的专注）停止要二次确认；休息与 awaiting 直接停 */
  function requestStop() {
    var s = state.session;
    if (!s) return;
    if (s.phase === 'focus') { showConfirm(); return; }
    doStop();
  }
  function doStop() {
    state.session = null;
    state.scene = 'idle';
    state.expanded = false;
    hideConfirm();
    renderAll();
  }
  function startNextRound() {
    var s = state.session;
    /* 暂停走 resume；短休/长休/休息结束直接进下一轮（与 awaiting 同一规则） */
    if (!s || s.phase === 'focus') return;
    var round = nextRoundNumber(s);
    var dur = state.settings.focusMin * 60000;
    state.session = { goalId: s.goalId, goalText: s.goalText, phase: 'focus', status: 'running', round: round, totalRounds: s.totalRounds || state.settings.roundsPerLongBreak, durationMs: dur, remainingMs: dur };
    state.scene = 'focus';
    renderAll();
  }

  /* 一次最多推进一格：专注到期 -> 自动进休息；休息到期 -> awaiting（等手动） */
  function completePhase() {
    var s = state.session;
    if (!s) return;
    if (s.phase === 'focus') {
      var round = s.round;
      var isLong = round >= state.settings.roundsPerLongBreak;
      var nextPhase = isLong ? 'longBreak' : 'shortBreak';
      state.counts[s.goalId] = (state.counts[s.goalId] || 0) + 1;
      state.session = makeBreakSession(s.goalId, s.goalText, nextPhase, round);
      state.scene = nextPhase;
      notifyFocusEnded(round, nextPhase);
    } else {
      var nextRound = nextRoundNumber(s);
      s.status = 'awaiting';
      s.remainingMs = 0;
      state.scene = 'awaiting';
      notifyBreakEnded(nextRound);
    }
    renderAll();
  }

  /* ---------------- 通知（§11.3 文案；系统通知只示意） ---------------- */
  function showToast(text) {
    var stack = $('#toast-stack');
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    stack.appendChild(el);
    while (stack.children.length > 3) stack.removeChild(stack.firstChild);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 8000);
  }
  function showSysToast(title, body) {
    $('#sys-title').textContent = title;
    $('#sys-body').textContent = body;
    $('#sys-toast').hidden = false;
    if (sysToastTimer) clearTimeout(sysToastTimer);
    sysToastTimer = setTimeout(function () { $('#sys-toast').hidden = true; }, 9000);
  }
  function notifyFocusEnded(round, nextPhase) {
    var isLong = nextPhase === 'longBreak';
    var mins = isLong ? state.settings.longMin : state.settings.shortMin;
    var title = '第 ' + round + ' 轮专注完成';
    var body = '休息一下：' + (isLong ? '长休 ' : '短休 ') + mins + ' 分钟';
    var inapp = '第 ' + round + ' 轮专注完成，开始' + (isLong ? '长休 ' : '短休 ') + mins + ' 分钟';
    showToast(inapp);
    showSysToast(title, body);
  }
  /* U1：休息结束只发应用内提示，不发系统通知 */
  function notifyBreakEnded(nextRound) {
    showToast('休息结束，随时开始第 ' + nextRound + ' 轮');
  }

  /* ---------------- 渲染：目标下拉（浮窗空闲条用） ---------------- */
  function goalSelectHTML() {
    var opts = '<option value="">未选择目标</option>';
    state.goals.forEach(function (g) {
      if (g.done) return;
      opts += '<option value="' + esc(g.id) + '"' + (g.id === state.selectedGoalId ? ' selected' : '') + '>' + esc(g.text) + '</option>';
    });
    return '<select class="pc-select" data-role="goal-select" aria-label="选择专注目标">' + opts + '</select>';
  }
  /* ---------------- 渲染：今日目标行 ---------------- */
  function focusCell(g) {
    var s = state.session;
    if (s && s.goalId === g.id) return { label: '进行中', disabled: true, title: '该目标正在专注中' };
    if (g.done) return { label: '专注', disabled: true, title: '已完成的目标不能开新会话' };
    if (s) return { label: '专注', disabled: true, title: '会话进行中，先停止当前会话再换目标' };
    return { label: '专注', disabled: false, title: '给这条目标开始专注' };
  }
  /* 超时阶梯：0-1 天→0，2-3→1，4-6→2，7-13→3，>=14→4；已完成不参与超时底色 */
  function overdueLevel(g) {
    if (g.done) return 0;
    var d = Number(g.overdueDays) || 0;
    if (d <= 1) return 0;
    if (d <= 3) return 1;
    if (d <= 6) return 2;
    if (d <= 13) return 3;
    return 4;
  }

  function goalRowHTML(g) {
    var s = state.session;
    var count = state.counts[g.id] || 0;
    var cell = focusCell(g);
    var active = !!(s && s.goalId === g.id);
    var level = overdueLevel(g);
    var overdue = !g.done && (Number(g.overdueDays) || 0) > 0;
    return '<li class="dg-item" data-id="' + esc(g.id) + '" data-done="' + (g.done ? 'true' : 'false') +
      '" data-active="' + (active ? 'true' : 'false') + '" data-overdue-level="' + level + '">' +
      '<input type="checkbox" class="dg-check" data-act="toggle" data-id="' + esc(g.id) + '" aria-label="完成目标：' + esc(g.text) + '"' + (g.done ? ' checked' : '') + '>' +
      '<input type="text" class="dg-text" data-role="goal-text" data-id="' + esc(g.id) + '" value="' + esc(g.text) + '" aria-label="编辑目标：' + esc(g.text) + '">' +
      (overdue ? '<span class="dg-overdue" data-testid="daily-goal-overdue-' + esc(g.id) + '">超时</span>' : '') +
      '<span class="dg-count-pill" data-testid="daily-goal-pomodoro-count-' + esc(g.id) + '" title="今日完成番茄数">🍅 ' + count + '</span>' +
      '<button type="button" class="btn btn-small dg-focus" data-act="focus" data-id="' + esc(g.id) + '" data-testid="daily-goal-focus-' + esc(g.id) + '"' + (cell.disabled ? ' disabled' : '') + ' aria-label="' + esc(cell.label) + '" title="' + esc(cell.title) + '">' + FLAME_SVG + '</button>' +
      '<button type="button" class="btn btn-small btn-ghost dg-del" data-act="remove" data-id="' + esc(g.id) + '" data-testid="daily-goal-remove-' + esc(g.id) + '" aria-label="删除目标：' + esc(g.text) + '" title="删除目标：' + esc(g.text) + '">' + TRASH_SVG + '</button>' +
      '</li>';
  }

  /* 已完成统一排到末尾；未完成保持既有顺序（稳定排序） */
  function goalRowsHTML(excludeId) {
    return state.goals.slice().sort(function (a, b) {
      if (!!a.done === !!b.done) return 0;
      return a.done ? 1 : -1;
    }).filter(function (g) { return g.id !== excludeId; }).map(goalRowHTML).join('');
  }

  var POPOVER_HTML =
    '<div class="pomo-popover" id="settings-popover" hidden role="dialog" aria-label="番茄钟设置">' +
    '<div class="pop-head">番茄钟设置</div>' +
    '<label class="pop-row"><span>专注（分钟）</span><input id="set-focus" type="number" min="1" max="120" step="1" inputmode="numeric"></label>' +
    '<label class="pop-row"><span>短休（分钟）</span><input id="set-short" type="number" min="1" max="60" step="1" inputmode="numeric"></label>' +
    '<label class="pop-row"><span>长休（分钟）</span><input id="set-long" type="number" min="1" max="90" step="1" inputmode="numeric"></label>' +
    '<label class="pop-row"><span>每几轮长休</span><input id="set-rounds" type="number" min="2" max="8" step="1" inputmode="numeric"></label>' +
    '<p class="pop-note">修改不影响进行中相位（I9）：只改下一轮用的时长。</p>' +
    '<div class="pop-foot">' +
    '<button type="button" class="btn btn-ghost" id="set-reset" data-act="set-reset">恢复默认</button>' +
    '<button type="button" class="btn btn-primary" id="set-close" data-act="set-close">完成</button>' +
    '</div></div>';

  function ringLabel(s) {
    if (s.phase === 'focus') return s.status === 'paused' ? '继续专注' : '暂停专注';
    if (s.phase === 'shortBreak' || s.phase === 'longBreak' || s.status === 'awaiting') return '开始下一轮专注';
    return '暂停专注';
  }
  function pausedTagHTML(s) {
    return s.status === 'paused' ? '<span class="pc-paused-tag">已暂停</span>' : '';
  }
  /* 首页专注区：focus / shortBreak / longBreak / awaiting 都渲染；idle 不渲染 */
  function focusRoundHTML(s) {
    /* awaiting 的 phase 仍是 shortBreak，必须先判状态，否则文案落到「短休」 */
    if (s.status === 'awaiting') return '休息结束 · 第 ' + nextRoundNumber(s) + ' 轮待开始';
    var round = Math.min(Math.max(s.round, 1), s.totalRounds);
    if (s.phase === 'focus') return '第 ' + round + ' 轮 / 共 ' + s.totalRounds + ' 轮';
    if (s.phase === 'shortBreak') return '第 ' + round + ' 轮完成 · 短休';
    if (s.phase === 'longBreak') return '第 ' + round + ' 轮完成 · 长休';
    return '休息结束 · 第 ' + nextRoundNumber(s) + ' 轮待开始';
  }
  function focusRestHTML(s) {
    if (s.status === 'awaiting') return '随时继续';
    var round = Math.min(Math.max(s.round, 1), s.totalRounds);
    if (s.phase === 'focus') {
      return round >= s.totalRounds ? '完成后结束' : '完成后短休 ' + state.settings.shortMin + ' 分钟';
    }
    if (s.phase === 'longBreak') return '长休 ' + state.settings.longMin + ' 分钟';
    if (s.phase === 'shortBreak') return '短休 ' + state.settings.shortMin + ' 分钟';
    return '休息结束，随时继续';
  }
  function focusMetaHTML(s) {
    return '<span class="dg-rounds">' + focusRoundHTML(s) + '</span>' +
      '<span class="dg-rest">' + focusRestHTML(s) + '</span>' +
      pausedTagHTML(s);
  }
   /* running focus 显示倒计时；paused / 短休 / 长休 / 休息结束在圆环内显示 PLAY_SVG 继续图标，不显示时间 */
   function focusFaceHTML(s, scope) {
     if (s.phase === 'focus' && s.status === 'running') {
       return '<span class="pc-ring-time" data-testid="pomodoro-countdown" data-dyn="countdown">' + fmt(s.remainingMs) + '</span>' +
         '<span class="pc-ring-icon pc-ring-action" aria-hidden="true">' + PAUSE_SVG + '</span>';
     }
    var tid = scope === 'panel' ? 'pomodoro-continue-panel' : 'pomodoro-continue';
    /* span 复用 PLAY_SVG：`.pc-ring-continue svg` 才能命中真实子元素，图标才是 22px */
    return '<span class="pc-ring-continue" data-testid="' + tid + '">' + PLAY_SVG + '</span>';
   }
  function ringProgress(s) {
    if (s.phase !== 'focus' && s.status === 'awaiting') return 1;
    return progressOf(s);
  }
   function focusBlockHTML(scope) {
     var s = state.session;
     if (!s || !s.goalId) return '';
     var label = ringLabel(s);
     var isPanel = scope === 'panel';
     var liveId = isPanel ? 'dg-focus-panel' : 'dg-focus';
     var ringId = isPanel ? 'pomo-ring-panel' : 'pomo-ring';
     var arcId = ringId + '-arc';
     var toggleId = isPanel ? 'pomodoro-toggle-panel' : 'pomodoro-toggle';
     var stopId = isPanel ? 'pomodoro-stop-panel' : 'pomodoro-stop';
     var blockId = isPanel ? 'pomodoro-focus-block-panel' : 'pomodoro-focus-block';
     var pending = !isPanel && focusHidden ? ' is-fly-pending' : '';
     return '<div class="pc-live' + pending + '" id="' + liveId + '" data-testid="' + blockId + '" data-phase="' + s.phase + '">' +
       '<div class="pc-live-main">' +
         '<div class="pc-goal" title="' + esc(s.goalText) + '">' + esc(s.goalText) + '</div>' +
         '<div class="pc-meta" data-testid="pomodoro-round">' + focusMetaHTML(s) + '</div>' +
       '</div>' +
       '<button type="button" class="pc-ring" id="' + ringId + '" data-testid="' + toggleId + '" data-phase="' + s.phase + '" aria-label="' + label + '" title="' + label + '">' +
         '<span class="pc-ring-arc" id="' + arcId + '" aria-hidden="true" style="--p:' + ringProgress(s).toFixed(4) + '"></span>' +
         '<span class="pc-ring-hold" data-testid="' + stopId + '" aria-hidden="true"></span>' +
         '<span class="pc-ring-face">' + focusFaceHTML(s, scope) + '<span class="pc-ring-icon pc-ring-stop" aria-hidden="true">' + STOP_SVG + '</span></span>' +
       '</button>' +
     '</div>';
   }
  /* 设置改动只更新专注区内部，不重建节点、不重播飞行（避免打断输入焦点与闪烁） */
   function updateFocusNode(node, s) {
     if (!node || !s) return;
     var scope = node.id === 'dg-focus-panel' ? 'panel' : 'home';
     node.setAttribute('data-phase', s.phase);
     var goal = node.querySelector('.pc-goal');
     if (goal) { goal.textContent = s.goalText; goal.title = s.goalText; }
     var meta = node.querySelector('.pc-meta');
     if (meta) meta.innerHTML = focusMetaHTML(s);
     var ring = node.querySelector('.pc-ring');
     if (ring) {
       var label = ringLabel(s);
       ring.setAttribute('aria-label', label);
       ring.setAttribute('data-phase', s.phase);
       ring.title = label;
     }
     var arc = node.querySelector('.pc-ring-arc');
     if (arc) arc.style.setProperty('--p', ringProgress(s).toFixed(4));
     var face = node.querySelector('.pc-ring-face');
     if (face) face.innerHTML = focusFaceHTML(s, scope) + '<span class="pc-ring-icon pc-ring-stop" aria-hidden="true">' + STOP_SVG + '</span>';
   }
  function renderFocusBlock() {
    /* 设置改动时首页与展开面板的专注区都要就地刷新，不能只更新 #dg-focus */
    ['dg-focus', 'dg-focus-panel'].forEach(function (id) {
      var focus = document.getElementById(id);
      if (!focus) return;
      if (state.session) updateFocusNode(focus, state.session);
      else focus.remove();
    });
  }

  /* 首页与展开浮窗共用同一套目标栏：scope 只决定 id 前缀，以及首页是否保留「回看」+ 设置齿轮 */
  function dailyGoalBarHTML(scope, skipFocus) {
    var head = '<div class="dg-head"><h2>今日目标 <span class="dg-count" id="dg-count-' + scope + '" data-testid="daily-goal-count">' + state.goals.length + '</span></h2>' +
      (scope === 'home'
        ? '<span class="dg-viewall" aria-hidden="true">回看</span>' +
          '<button type="button" class="icon-btn dg-settings" data-act="settings" data-testid="pomodoro-settings-open" aria-haspopup="dialog" aria-expanded="' + (state.settingsOpen ? 'true' : 'false') + '" aria-label="番茄钟设置" title="番茄钟设置">' + SUN_SVG + '</button>'
        : '') + '</div>';
    var s = state.session;
    var hasSession = !!s;
    var focusPhase = hasSession && s.phase === 'focus';
     var showFocus = (scope === 'home' || scope === 'panel') && hasSession && s.goalId;
     var focus = (showFocus && !skipFocus) ? focusBlockHTML(scope) : '';
    /* focus 相位：列表隐藏行内火焰/删除按钮，且不再渲染当前专注目标行；休息/休息结束保留目标行 */
    var listFocus = focusPhase ? ' is-focus' : '';
    var list = '<ul class="dg-list' + listFocus + '" id="dg-list-' + scope + '" data-scope="' + scope + '">' + goalRowsHTML(focusPhase ? s.goalId : null) + '</ul>';
    var add = '<div class="dg-add">' +
      '<input type="text" id="dg-add-' + scope + '" data-scope="' + scope + '" placeholder="添加新目标后回车" aria-label="新目标文本">' +
      '<button type="button" class="btn btn-small" id="dg-addbtn-' + scope + '" data-act="add" data-scope="' + scope + '">添加</button></div>';
    var popover = scope === 'home' ? POPOVER_HTML : '';
    return head + focus + list + add + popover;
  }

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function findGoalRow(root, id) {
    if (!root || !id) return null;
    var items = root.querySelectorAll('.dg-item');
    for (var i = 0; i < items.length; i++) {
      if (items[i].getAttribute('data-id') === id) return items[i];
    }
    return null;
  }
  /* 收尾上一段飞行层：移除 DOM 与计时，并让真实专注块恢复可见 */
  function clearFlyLayer() {
    if (!flyAnim) return;
    if (flyAnim.timer) clearTimeout(flyAnim.timer);
    if (flyAnim.layer && flyAnim.layer.parentNode) flyAnim.layer.parentNode.removeChild(flyAnim.layer);
    flyAnim = null;
  }
  function cancelFly() {
    clearFlyLayer();
    if (focusHidden) {
      focusHidden = false;
      var fb = document.getElementById('dg-focus');
      if (fb) fb.classList.remove('is-fly-pending');
    }
  }
  /* 装饰性飞行层：盒形、标题字号、圆环外径与时间字号都从 source 连续插值到 destination；
     aria-hidden、不可交互、无按钮。字形只随 font-size 变化，不做非等比 scale。 */
  /* 飞行层内容快照：标题、圆环面文本与圆环进度，入场/退场共用，避免空白卡片或默认满环 */
   function focusSnapshot(el) {
     if (!el) return { goal: '', time: '', face: '', progress: '' };
     var goalEl = el.querySelector('.pc-goal');
     var timeEl = el.querySelector('.pc-ring-time');
     var faceEl = el.querySelector('.pc-ring-continue');
     var arc = el.querySelector('.pc-ring-arc');
     var progress = arc ? arc.style.getPropertyValue('--p').trim() : '';
     if (progress === '' && state.session) progress = ringProgress(state.session).toFixed(4);
     return {
       goal: goalEl ? goalEl.textContent.trim() : '',
       time: timeEl ? timeEl.textContent.trim() : '',
       face: faceEl ? faceEl.outerHTML : '',
       progress: progress
     };
   }
   function startFly(mode, srcRect, dstRect, snap, metaHTML, rest, onDone) {
    clearFlyLayer();
    if (!srcRect || !dstRect || !dstRect.width || !dstRect.height) {
      if (onDone) onDone();
      return false;
    }
    if (reducedMotion()) {
      if (onDone) onDone();
      return false;
    }
    var inn = mode === 'in';
    var layer = document.createElement('div');
    layer.className = 'focus-fly';
    layer.setAttribute('data-focus-fly', mode);
    layer.setAttribute('aria-hidden', 'true');
     if (rest) layer.classList.add('is-rest');
     layer.innerHTML =
       '<div class="focus-fly-main">' +
         '<div class="focus-fly-goal"></div>' +
         '<div class="focus-fly-meta pc-meta"></div>' +
       '</div>' +
       '<div class="focus-fly-ring"><span class="focus-fly-time"></span><span class="focus-fly-face"></span></div>';
     layer.querySelector('.focus-fly-goal').textContent = snap.goal || '';
     layer.querySelector('.focus-fly-meta').innerHTML = metaHTML || '';
     layer.querySelector('.focus-fly-time').textContent = snap.time ||
       (state.session && state.session.phase === 'focus' ? fmt(state.session.remainingMs) : '');
     layer.querySelector('.focus-fly-face').innerHTML = snap.face || '';
    var p = Number(snap.progress);
    if (!isFinite(p)) p = inn ? 0 : 1;
    layer.style.setProperty('--p', Math.max(0, Math.min(1, p)).toFixed(4));
    layer.style.setProperty('--w0', srcRect.width + 'px');
    layer.style.setProperty('--h0', srcRect.height + 'px');
    layer.style.setProperty('--x0', srcRect.left + 'px');
    layer.style.setProperty('--y0', srcRect.top + 'px');
    layer.style.setProperty('--w1', dstRect.width + 'px');
    layer.style.setProperty('--h1', dstRect.height + 'px');
    layer.style.setProperty('--x1', dstRect.left + 'px');
    layer.style.setProperty('--y1', dstRect.top + 'px');
    layer.style.setProperty('--tfs0', inn ? '12px' : '22px');
    layer.style.setProperty('--tfs1', inn ? '22px' : '12px');
    layer.style.setProperty('--g0', inn ? '0px' : '12px');
    layer.style.setProperty('--g1', inn ? '12px' : '0px');
    layer.style.setProperty('--rs0', inn ? '0px' : '64px');
    layer.style.setProperty('--rs1', inn ? '64px' : '0px');
    layer.style.setProperty('--timefs', '11px');
    layer.style.setProperty('--to0', inn ? '0' : '1');
    layer.style.setProperty('--to1', inn ? '1' : '0');
    layer.style.setProperty('--mfs0', inn ? '0px' : '11.5px');
    layer.style.setProperty('--mfs1', inn ? '11.5px' : '0px');
    layer.style.setProperty('--mop0', inn ? '0' : '1');
    layer.style.setProperty('--mop1', inn ? '1' : '0');
    layer.style.setProperty('--k', '0');
    document.body.appendChild(layer);
    flyAnim = { layer: layer, timer: 0, mode: mode, onDone: onDone };
    /* 先提交初始几何，下一帧再过渡到目标，确保 transition 有起点 */
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (!flyAnim || flyAnim.layer !== layer) return;
        layer.style.setProperty('--k', '1');
      });
    });
    var finish = function () {
      if (!flyAnim || flyAnim.layer !== layer) return;
      var cb = flyAnim.onDone;
      clearFlyLayer();
      if (cb) cb();
    };
    layer.addEventListener('transitionend', function (e) {
      if (e.target !== layer || e.propertyName !== '--k') return;
      finish();
    });
    flyAnim.timer = setTimeout(finish, FLY_DURATION + 160);
    return true;
  }
  function goalTextRect(row) {
    if (!row) return null;
    var text = row.querySelector('.dg-text');
    return text ? text.getBoundingClientRect() : row.getBoundingClientRect();
  }
  function renderRows() {
    var bar = document.getElementById('dg-bar');
    if (!bar) return;
    /* 重建 #dg-bar 前先收尾上一段飞行层 */
    cancelFly();
    var s = state.session;
    var phase = s ? s.phase : 'idle';
    var prev = lastHomePhase;
    var active = phase !== 'idle';
    var prevActive = prev !== 'idle';
    /* 活跃相位之间切换：保留原 #dg-focus 节点，只更新内部，避免整块闪掉重建 */
    var keepFocus = active && prevActive && !!document.getElementById('dg-focus');
    var keptNode = keepFocus ? document.getElementById('dg-focus') : null;
    if (keptNode && keptNode.parentNode) keptNode.parentNode.removeChild(keptNode);

    var enterSrc = null, enterSnap = null, enterMeta = '';
    var exitSrc = null, exitSnap = null, exitMeta = '';
    var exitGoalId = '';
    if (prev !== phase) {
      if (phase === 'focus') {
        var srcRow = findGoalRow(bar, s && s.goalId);
        enterSrc = goalTextRect(srcRow);
        enterMeta = focusMetaHTML(s);
        lastFocusGoalId = s ? s.goalId : '';
        focusHidden = !!enterSrc;
      } else if (phase === 'idle' && prevActive) {
        var oldFocus = document.getElementById('dg-focus');
        if (oldFocus) {
          exitSrc = oldFocus.getBoundingClientRect();
          exitSnap = focusSnapshot(oldFocus);
          var oldMeta = oldFocus.querySelector('.pc-meta');
          exitMeta = oldMeta ? oldMeta.innerHTML : '';
        }
        exitGoalId = lastFocusGoalId;
        focusHidden = false;
      }
    }
    lastHomePhase = phase;

    bar.innerHTML = dailyGoalBarHTML('home', keepFocus);
    if (keptNode) {
      var list = document.getElementById('dg-list-home');
      if (list && list.parentNode) list.parentNode.insertBefore(keptNode, list);
      updateFocusNode(keptNode, s);
    }
    if (enterSrc) {
      var target = document.getElementById('dg-focus');
      enterSnap = focusSnapshot(target);
      if (target) target.classList.add('is-fly-pending');
       var started = startFly('in', enterSrc, target ? target.getBoundingClientRect() : null,
         enterSnap || { goal: '', time: '', face: '', progress: '' }, enterMeta, false, function () {
          focusHidden = false;
          var el = document.getElementById('dg-focus');
          if (el) el.classList.remove('is-fly-pending');
        });
      if (!started) {
        focusHidden = false;
        if (target) target.classList.remove('is-fly-pending');
      }
    }
    if (exitSrc) {
      var targetRow = findGoalRow(bar, exitGoalId);
      var dst = goalTextRect(targetRow);
      if (targetRow && dst) {
        targetRow.classList.add('is-fly-target');
         var startedOut = startFly('out', exitSrc, dst,
           exitSnap || { goal: '', time: '', face: '', progress: '' }, exitMeta,
           prev === 'shortBreak' || prev === 'longBreak', function () {
          targetRow.classList.remove('is-fly-target');
        });
        if (!startedOut) targetRow.classList.remove('is-fly-target');
      }
    }
  }

  function addGoal(scope) {
    var input = document.getElementById('dg-add-' + scope);
    var text = input ? input.value.trim() : '';
    if (!text) return;
    var id = 'g' + state.nextGoalSeq++;
    state.goals.push({ id: id, text: text, done: false, overdueDays: 0 });
    state.counts[id] = 0;
    renderAll();
  }

  /* ---------------- 渲染：浮窗（圆环 / 胶囊 / 展开面板） ---------------- */
  function ringHTML(interactive, show) {
    if (show === false) return '';
    /* 数字与圆环描边同属 .tw-ring 这个居中容器，避免数字跑到圆环外侧 */
    var inner = '<span class="tw-ring-outline" data-complete="' + (state.inProgressCount === 0 ? 'true' : 'false') + '"></span>' +
      '<span class="tw-ring-center"><span class="tw-ring-count">' + state.inProgressCount + '</span></span>';
    if (interactive) {
      return '<button type="button" class="tw-ring tw-ring-btn" data-act="expand" data-testid="task-widget-expand" aria-label="展开任务浮窗" title="展开任务浮窗">' + inner + '</button>';
    }
    return '<div class="tw-ring" aria-hidden="true">' + inner + '</div>';
  }

  /* 隐藏尺子量自然宽度（亚像素），+1px 余量后 clamp 到 [132, 240] */
  /* 比 §9.3 的 offsetWidth 口径多这一步的原因：offsetWidth 四舍五入成整数，会把内容需要的亚像素让出去，未到上限就触发省略号 */
  function measurePill(goal, right, badge, showRing) {
    var ruler = $('#pill-ruler');
    ruler.innerHTML =
      (showRing ? ringHTML(false) : '') +
      '<span class="tw-pill-goal">' + esc(goal) + '</span>' +
      '<span class="tw-pill-right">' + esc(right) + '</span>' +
      '<span class="tw-pill-badge">' + esc(badge) + '</span>';
    var natural = ruler.getBoundingClientRect().width;
    lastPillWidth = Math.min(PILL_MAX, Math.max(PILL_MIN, Math.ceil(natural) + 1));
    return lastPillWidth;
  }

  function pillBadgeHTML(s, badge) {
    return '<span class="tw-pill-badge" data-testid="task-widget-pill-badge">' + esc(badge) + '</span>';
  }

  function pillTimerHTML(s) {
    var awaiting = s.status === 'awaiting';
    /* 短休/长休 running 单击是进入下一轮专注，不是暂停；文案必须与实际动作一致 */
    var label = awaiting ? '休息结束，单击开始下一轮，长按 1 秒停止'
      : (s.status === 'paused' ? '单击继续，长按 1 秒停止'
        : (s.phase === 'focus' ? '单击暂停，长按 1 秒停止' : '单击开始下一轮专注，长按 1 秒停止'));
    var icon = (s.status === 'paused' || s.phase !== 'focus') ? PLAY_SVG : PAUSE_SVG;
    return '<button type="button" class="tw-pill-timer" id="pill-timer" data-testid="task-widget-pill-countdown" data-run="' + (s.status === 'running') + '" aria-label="' + esc(label) + '" title="' + esc(label) + '">' +
      '<span class="tw-pill-time"' + (awaiting ? '' : ' data-dyn="countdown"') + '>' + esc(awaiting ? '休息结束' : clockText(s)) + '</span>' +
      '<span class="tw-pill-ticon tw-pill-act">' + icon + '</span>' +
      '<span class="tw-pill-ticon tw-pill-stopicon">' + STOP_SVG + '</span>' +
      '</button>';
  }

  function pillHTML(opts) {
    var s = opts.session;
    var awaiting = s.status === 'awaiting';
    var right = pillRightText(s);
    var badge = badgeText(s);
    /* 有会话且进行中为 0 → 不渲染圆环与数字；无会话 → 始终显示（对照/圆环） */
    var showRing = opts.ring != null ? opts.ring : (!!s ? state.inProgressCount > 0 : true);
    var width = measurePill(s.goalText, right, badge, showRing);
    var style = ' style="width:' + width + 'px"';
    var ring = showRing ? '<span class="tw-ring" aria-hidden="true">' +
      '<span class="tw-ring-outline" data-complete="' + (state.inProgressCount === 0 ? 'true' : 'false') + '"></span>' +
      '<span class="tw-ring-center"><span class="tw-ring-count">' + state.inProgressCount + '</span></span></span>' : '';
    var goal = '<span class="tw-pill-goal" data-testid="task-widget-pill-goal">' + esc(s.goalText) + '</span>';
    var badgeEl = pillBadgeHTML(s, badge);
    if (!opts.interactive) {
      var dyn = (opts.dyn && !awaiting) ? ' data-dyn="countdown"' : '';
      return '<div class="tw-pill" data-compact-mode="pill" aria-hidden="true"' + style + '>' + ring + goal +
        '<span class="tw-pill-right" data-testid="task-widget-pill-countdown"' + dyn + '>' + esc(right) + '</span>' + badgeEl + '</div>';
    }
    /* 胶囊里不能按钮套按钮：展开按钮只包圆环与目标文本，计时器统一为真实 #pill-timer */
    var timer = pillTimerHTML(s);
    /* timer 与徽标直接作为 .tw-pill 的 flex 子项，继承外层 gap:6px，与 measurePill 尺子结构一致 */
    return '<div class="tw-pill tw-pill-btn" data-compact-mode="pill"' + style + '>' +
      '<span class="tw-pill-hold" data-testid="task-widget-pill-hold" aria-hidden="true"></span>' +
      '<button type="button" class="tw-pill-open" data-act="expand" data-testid="task-widget-expand" aria-label="展开任务浮窗" title="点击展开任务浮窗">' + ring + goal + '</button>' +
      timer + badgeEl + '</div>';
  }

  function stripIdleHTML() {
    return goalSelectHTML() + '<button type="button" class="btn btn-primary btn-small" data-act="start" data-testid="pomodoro-start">开始专注</button>';
  }
  function stripSessionHTML(s) {
    if (s.status === 'awaiting') {
      return '<span class="strip-goal" title="' + esc(s.goalText) + '">' + esc(s.goalText) + '</span>' +
        '<span class="strip-awaiting">休息结束</span>' +
        '<button type="button" class="btn btn-primary btn-small" data-act="next-round">开始第 ' + nextRoundNumber(s) + ' 轮</button>' +
        '<button type="button" class="btn btn-ghost btn-small" data-act="stop">停止</button>';
    }
    var roundText = s.phase === 'focus'
      ? '第 ' + s.round + ' 轮 / 共 ' + state.settings.roundsPerLongBreak + ' 轮'
      : (s.phase === 'longBreak' ? '长休' : '短休');
    return '<span class="strip-goal" title="' + esc(s.goalText) + '">' + esc(s.goalText) + '</span>' +
      '<span class="strip-count" data-dyn="countdown">' + clockText(s) + '</span>' +
      '<span class="strip-round">' + roundText + '</span>' +
      '<button type="button" class="btn btn-small" data-act="pause"' + (s.status === 'paused' ? ' disabled' : '') + '>暂停</button>' +
      '<button type="button" class="btn btn-small" data-act="resume"' + (s.status === 'running' ? ' disabled' : '') + '>继续</button>' +
      '<button type="button" class="btn btn-ghost btn-small" data-act="stop">停止</button>';
  }
  function panelHTML() {
    var s = state.session;
    var strip = s ? stripSessionHTML(s) : stripIdleHTML();
    return '<div class="tw-panel" data-testid="task-widget-panel" role="region" aria-label="任务浮窗（展开态）">' +
      '<div class="tw-panel-head"><span class="tw-panel-title">任务浮窗</span>' +
      '<button type="button" class="icon-btn" data-act="collapse" aria-label="收起为胶囊" title="收起为胶囊">' + COLLAPSE_SVG + '</button></div>' +
      '<div class="pomodoro-strip" data-testid="pomodoro-strip">' + strip + '</div>' +
      '<div class="tw-panel-section" data-testid="task-widget-daily-goal">' + dailyGoalBarHTML('panel') + '</div>' +
      '<div class="tw-panel-section"><h3 class="tw-section-title">进行中 2</h3><ul class="tw-tasks">' +
      '<li class="tw-task">接通番茄钟浮窗显隐</li><li class="tw-task">整理发布清单</li></ul></div>' +
      '<div class="tw-panel-section"><h3 class="tw-section-title">已领取 1</h3><ul class="tw-tasks">' +
      '<li class="tw-task">核对周报数据</li></ul></div>' +
      '</div>';
  }

  /* 显隐规则：番茄钟模式（有会话）任何情况都显示；非番茄钟模式只在主窗不可见时显示圆环 */
  function renderWidget() {
    var s = state.session;
    var visible = !!s || state.mainMinimized;
    var slot = $('#widget-slot');
    $('#widget-hidden').hidden = visible;
    if (!visible) { slot.innerHTML = ''; return; }
    if (state.expanded) { slot.innerHTML = panelHTML(); return; }
    slot.innerHTML = s ? pillHTML({ interactive: true, session: s, dyn: true }) : ringHTML(true);
  }

  /* 圆环可见规则：无会话（非番茄钟）始终显示；有会话且进行中为 0 时隐藏 */
  function ringVisible(session) {
    if (!session) return true;
    return state.inProgressCount > 0;
  }

  function renderCompare() {
    $('#compare-ring').innerHTML = ringHTML(false);
    var s = state.session || demoSession();
    $('#compare-pill').innerHTML = pillHTML({ interactive: false, session: s, dyn: !!state.session, ring: ringVisible(state.session) });
    $('#pill-width').textContent = '宽 ' + lastPillWidth + 'px';
  }

  /* ---------------- 渲染：主窗浮标 / 会话面板 / 遮罩 ---------------- */
  function renderFabs() {
    /* U5：会话面板打开时番茄浮标不渲染 */
    var fab = $('#pomo-fab');
    fab.hidden = !state.session || state.chatOpen;
    fab.dataset.phase = state.session ? state.session.phase : '';
  }
  function renderChat() { $('#chat-panel').hidden = !state.chatOpen; }
  function renderMask() { $('#min-mask').hidden = !state.mainMinimized; }

  function visKey() {
    if (state.session) return state.mainMinimized ? 'minimized-session' : 'visible-session';
    return state.mainMinimized ? 'minimized-idle' : 'visible-idle';
  }
  function renderProto() {
    $$('.proto-btn[data-scene]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-scene') === state.scene)); });
    $$('.proto-btn[data-goallen]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-goallen') === state.goalLen)); });
    $$('.proto-btn[data-inprogress]').forEach(function (b) { b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-inprogress')) === state.inProgressCount)); });
    var vk = visKey();
    $$('.proto-btn[data-vis]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-vis') === vk)); });
    $$('.proto-btn[data-speed]').forEach(function (b) { b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-speed')) === state.speed)); });
    $('#btn-expanded').setAttribute('aria-pressed', String(state.expanded));
    $('#btn-theme').setAttribute('aria-pressed', String(state.dark));
  }
  function renderMemo() {
    var visText = {
      'visible-idle': '主窗可见 + 无会话 → 不显示浮窗',
      'visible-session': '主窗可见 + 有会话 → 胶囊浮窗置顶显示',
      'minimized-session': '主窗最小化 + 有会话 → 胶囊浮窗仍显示',
      'minimized-idle': '主窗最小化 + 无会话 → 圆环（现有规则）'
    }[visKey()];
    var parts = ['场景：' + (SCENE_TEXT[state.scene] || state.scene), visText];
    if (state.session && state.expanded) parts.push('展开浮窗');
    parts.push('加速 ' + state.speed + '×（非产品 UI）');
    if (state.hint) parts.push('· ' + state.hint);
    $('#memo').textContent = parts.join(' · ');
  }

  /* 每 250ms 只改动态文本与进度弧，不重建 DOM（避免打断输入与焦点） */
  /* 每 250ms 只改动态文本与进度弧，不重建 DOM（避免打断输入与焦点） */
  function renderDynamic() {
    var s = state.session;
    if (!s) return;
    var awaiting = s.status === 'awaiting';
    $$('[data-dyn="countdown"]').forEach(function (el) {
      el.textContent = awaiting ? '待开始' : clockText(s);
      el.style.fontSize = awaiting ? '9px' : '';
    });
    var inner = document.querySelector('#pomo-fab .fab-pomo-inner');
    /* 内圈 32px 放不下 10px 的三字「待开始」，降到 9px */
    if (inner) inner.style.fontSize = awaiting ? '9px' : '';
    var p = progressOf(s);
    var arc = $('#pomo-fab-ring');
    if (arc) arc.style.setProperty('--p', p.toFixed(4));
    /* awaiting 的进度按满环口径（与 focusBlockHTML / updateFocusNode 一致），不用 remaining 的 0 */
    $$('.pc-ring-arc').forEach(function (el) { el.style.setProperty('--p', ringProgress(s).toFixed(4)); });
  }

  /* 剩余比例：浮标环用；暂停时 remainingMs 不动，所以弧也冻结。短休/长休用正向经过比例 */
  function progressOf(s) {
    var duration = s.durationMs;
    var progress = duration > 0 ? Math.max(0, Math.min(1, s.remainingMs / duration)) : 0;
    return isBreakPhase(s) ? 1 - progress : progress;
  }

  function renderAll() {
    /* 重渲染会换掉圆环与胶囊节点：先清长按状态，免得 rAF 或 .is-holding 落在已脱离 DOM 的旧节点上 */
    cancelHold();
    document.documentElement.classList.toggle('dark', state.dark);
    renderRows();
    renderWidget();
    renderCompare();
    renderFabs();
    renderChat();
    renderMask();
    renderProto();
    renderMemo();
    renderDynamic();
    $('#settings-popover').hidden = !state.settingsOpen;
  }

  /* ---------------- 设置 popover ---------------- */
  var SETTING_FIELDS = [
    ['set-focus', 'focusMin', 1, 120],
    ['set-short', 'shortMin', 1, 60],
    ['set-long', 'longMin', 1, 90],
    ['set-rounds', 'roundsPerLongBreak', 2, 8]
  ];
  function fillSettingsInputs() {
    SETTING_FIELDS.forEach(function (f) { document.getElementById(f[0]).value = String(state.settings[f[1]]); });
  }
  function readSettingsInputs(normalize) {
    SETTING_FIELDS.forEach(function (f) {
      var el = document.getElementById(f[0]);
      var n = parseInt(el.value, 10);
      if (!isFinite(n)) n = DEFAULT_SETTINGS[f[1]];
      n = Math.min(f[3], Math.max(f[2], n));
      state.settings[f[1]] = n;
      if (normalize) el.value = String(n);
    });
    renderFocusBlock();
    renderMemo();
  }
  function toggleSettings() {
    state.settingsOpen = !state.settingsOpen;
    if (state.settingsOpen) fillSettingsInputs();
    $('#settings-popover').hidden = !state.settingsOpen;
  }

  /* ---------------- 二次确认 ---------------- */
  function showConfirm() {
    $('#confirm-stop').hidden = false;
    $('#confirm-cancel').focus();
  }
  function hideConfirm() { $('#confirm-stop').hidden = true; }

  /* ---------------- 目标操作 ---------------- */
  function toggleGoal(id) {
    var g = goalById(id);
    if (!g) return;
    g.done = !g.done;
    if (g.done && state.selectedGoalId === id) state.selectedGoalId = '';
    renderAll();
    if (state.session && state.session.goalId === id && g.done) {
      memoHint('会话中目标被勾选完成：会话继续，番茄照常记到该目标（U10）');
    }
  }
  function removeGoal(id) {
    var g = goalById(id);
    if (!g) return;
    state.goals = state.goals.filter(function (x) { return x.id !== id; });
    if (state.selectedGoalId === id) state.selectedGoalId = '';
    renderAll();
    if (state.session && state.session.goalId === id) {
      memoHint('目标已删除：会话继续，胶囊显示文本快照（默认假设）');
    }
  }
  function renameGoal(id, text) {
    var g = goalById(id);
    if (!g) return;
    var trimmed = String(text || '').trim();
    if (trimmed === '') return;
    g.text = trimmed;
    if (state.session && state.session.goalId === id) {
      /* 快照不随目标文本改动：胶囊继续显示开始时的文本 */
      memoHint('会话用文本快照：改目标文本不影响进行中的会话');
    }
  }

  /* ---------------- 展开 / 收起 ---------------- */
  function toggleExpanded() {
    var visible = !!state.session || state.mainMinimized;
    if (!visible) { memoHint('浮窗当前不可见：先选「主窗可见 · 有会话」或「主窗最小化」'); return; }
    state.expanded = !state.expanded;
    renderAll();
  }

  /* ---------------- 计时驱动（绝对时间戳的简化版：本地递减 + 250ms tick） ---------------- */
  setInterval(function () {
    var s = state.session;
    if (!s || s.status !== 'running') return;
    s.remainingMs -= 250 * state.speed;
    if (s.remainingMs <= 0) { s.remainingMs = 0; completePhase(); return; }
    renderDynamic();
  }, 250);

  /* ---------------- 胶囊倒计时的按住手势：单击暂停或继续，长按 1 秒停止 ----------------
     指针与键盘共用同一套时长判定；任一时刻只允许一个 activeHold。 */
  var HOLD_SELECTOR = '#pomo-ring, #pomo-ring-panel, #pill-timer';
  var activeHold = null;
  var keyboardHandledAt = 0;

  function holdNodeFrom(e) {
    return e.target && e.target.closest ? e.target.closest(HOLD_SELECTOR) : null;
  }

  /* 圆环把 --hold 写在自己身上；胶囊要整颗灌水，写到 .tw-pill 外层 */
  function holdTarget(node) {
    if (node.id === 'pill-timer') return node.closest ? node.closest('.tw-pill') : null;
    return node;
  }

  function dropHold() {
    var hold = activeHold;
    activeHold = null;
    if (!hold) return null;
    if (hold.timer) clearTimeout(hold.timer);
    if (hold.raf) cancelAnimationFrame(hold.raf);
    hold.target.classList.remove('is-holding');
    hold.target.style.removeProperty('--hold');
    return hold;
  }

  /* 重渲染前调用：只清动画与状态，不得触发暂停或停止 */
  function cancelHold() { dropHold(); }

  function beginHold(node, source, pointerId) {
    if (activeHold) return;
    var target = holdTarget(node);
    if (!target) return;
    var hold = {
      kind: node.id === 'pill-timer' ? 'pill' : 'ring',
      source: source, pointerId: pointerId, target: target, nodeId: node.id,
      start: performance.now(), timer: 0, raf: 0
    };
    activeHold = hold;
    hold.timer = setTimeout(function () {
      hold.timer = 0;
      if (activeHold !== hold) return;
      hold.target.classList.add('is-holding');
      stepHold(hold);
    }, HOLD_VISIBLE_AFTER);
  }

  /* 累计进度由 rAF 写 --hold 驱动，不走 CSS transition，松手即停 */
  function stepHold(hold) {
    if (activeHold !== hold) return;
    var elapsed = performance.now() - hold.start;
    if (elapsed >= LONG_PRESS_MS) {
      /* 先清状态再停止：doStop 会重渲染，后面的 pointerup/keyup 不得再走一次单击判定 */
      dropHold();
      doStop();
      return;
    }
    hold.target.style.setProperty('--hold', Math.max(0, Math.min(1, elapsed / LONG_PRESS_MS)).toFixed(3));
    hold.raf = requestAnimationFrame(function () { stepHold(hold); });
  }

  function toggleSession() {
    var s = state.session;
    if (!s) return;
    if (s.phase === 'focus') {
      if (s.status === 'running') pauseSession();
      else if (s.status === 'paused') resumeSession();
      return;
    }
    /* 休息 / 休息结束：单击倒计时 = 进入下一轮专注 */
    startNextRound();
  }

  /* 松手结算：短于 CLICK_MAX_MS 算单击，按住更久只取消不切换 */
  function endHold(allowToggle) {
    var hold = dropHold();
    if (!hold || !allowToggle) return;
    if (performance.now() - hold.start >= CLICK_MAX_MS) return;
    toggleSession();
    /* 重渲染换掉了节点，键盘用户需要把焦点放回新节点 */
    if (hold.source === 'key') {
      var again = document.getElementById(hold.nodeId);
      if (again && again.focus) again.focus();
    }
  }

  document.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    var node = holdNodeFrom(e);
    if (!node) return;
    /* 捕获指针：在窗口外松手也能收到 pointerup，否则 rAF 会一路跑到 1 秒误触发停止 */
    try { node.setPointerCapture(e.pointerId); } catch (err) { /* 老浏览器或已失效的 pointerId 直接忽略 */ }
    beginHold(node, 'pointer', e.pointerId);
  });
  function onPointerEnd(e, allowToggle) {
    if (!activeHold || activeHold.source !== 'pointer' || activeHold.pointerId !== e.pointerId) return;
    endHold(allowToggle);
  }
  document.addEventListener('pointerup', function (e) { onPointerEnd(e, true); });
  /* 触摸被系统手势接管（滚动、弹菜单）时只取消，不当成一次单击 */
  document.addEventListener('pointercancel', function (e) { onPointerEnd(e, false); });
  /* 触屏与鼠标长按都会弹系统菜单，圆环与胶囊倒计时上必须挡掉 */
  document.addEventListener('contextmenu', function (e) {
    if (holdNodeFrom(e)) e.preventDefault();
  });

  /* 键盘 Space/Enter 与指针共用同一套按住判定 */
  document.addEventListener('keydown', function (e) {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    var node = holdNodeFrom(e);
    if (!node) return;
    e.preventDefault();
    if (e.repeat) return;
    keyboardHandledAt = performance.now();
    beginHold(node, 'key', 0);
  });
  document.addEventListener('keyup', function (e) {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    if (!activeHold || activeHold.source !== 'key') return;
    keyboardHandledAt = performance.now();
    endHold(true);
  });
  /* 失焦与窗口切走都视为松手：只取消，不切换 */
  document.addEventListener('focusout', function () {
    if (activeHold && activeHold.source === 'key') dropHold();
  });
  window.addEventListener('blur', function () { dropHold(); });

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (el) {
      var act = el.getAttribute('data-act');
      var id = el.getAttribute('data-id');
      if (act === 'start') startFocus(state.selectedGoalId);
      else if (act === 'focus') startFocus(id);
      else if (act === 'pause') pauseSession();
      else if (act === 'resume') resumeSession();
      else if (act === 'stop') requestStop();
      else if (act === 'next-round') startNextRound();
      else if (act === 'settings') toggleSettings();
      else if (act === 'expand') { state.expanded = true; renderAll(); }
      else if (act === 'collapse') { state.expanded = false; renderAll(); }
      else if (act === 'remove') removeGoal(id);
      else if (act === 'add') addGoal(el.getAttribute('data-scope'));
      else if (act === 'set-reset') {
        state.settings = { ...DEFAULT_SETTINGS };
        fillSettingsInputs(); renderProto(); showToast('已恢复默认设置');
      } else if (act === 'set-close') {
        state.settingsOpen = false;
        var pop = document.getElementById('settings-popover');
        if (pop) pop.hidden = true;
      }
      return;
    }
    /* 圆环与胶囊倒计时：手势已由 pointerup/keyup 结算，剩下的 click 只处理辅助技术合成的那次 */
    if (holdNodeFrom(e)) {
      if (e.detail > 0) return;
      if (performance.now() - keyboardHandledAt < KEY_CLICK_GUARD_MS) return;
      if (activeHold) return;
      toggleSession();
      return;
    }
    /* 点设置 popover 与设置按钮以外区域时收起 popover */
    if (state.settingsOpen && !e.target.closest('#settings-popover') && !e.target.closest('[data-act="settings"]')) {
      state.settingsOpen = false;
      $('#settings-popover').hidden = true;
    }
  });

  document.addEventListener('change', function (e) {
    var el = e.target;
    if (!el || !el.matches) return;
    if (el.matches('[data-role="goal-select"]')) { state.selectedGoalId = el.value; return; }
    if (el.matches('[data-act="toggle"]')) { toggleGoal(el.getAttribute('data-id')); return; }
    if (el.matches('[data-role="goal-text"]')) { renameGoal(el.getAttribute('data-id'), el.value); return; }
    if (el.id === 'set-focus' || el.id === 'set-short' || el.id === 'set-long' || el.id === 'set-rounds') {
      readSettingsInputs(true);
    }
  });
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (!el || !el.id) return;
    if (el.id === 'set-focus' || el.id === 'set-short' || el.id === 'set-long' || el.id === 'set-rounds') {
      readSettingsInputs(false);
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    /* 按住胶囊倒计时时 Esc 只取消长按，不顺手关弹层也不停止会话 */
    if (activeHold) { dropHold(); return; }
    if (!$('#confirm-stop').hidden) { hideConfirm(); return; }
    if (state.settingsOpen) { state.settingsOpen = false; $('#settings-popover').hidden = true; return; }
    if (state.chatOpen) { state.chatOpen = false; renderAll(); }
  });

  $('#confirm-cancel').addEventListener('click', function () { hideConfirm(); });
  $('#confirm-ok').addEventListener('click', function () { doStop(); });

  /* 浮标：U4 默认点击切到首页（原型内滚动并高亮首页今日目标区） */
  $('#pomo-fab').addEventListener('click', function () {
    var bar = $('#dg-bar');
    if (!bar) return;
    if (bar.scrollIntoView) bar.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    bar.classList.remove('is-flash');
    void bar.offsetWidth;
    bar.classList.add('is-flash');
    setTimeout(function () { bar.classList.remove('is-flash'); }, 1200);
    memoHint('浮标点击 → setView(\'home\')（原型内：滚动并高亮首页今日目标，U4）');
  });
  $('#chat-fab').addEventListener('click', function () { state.chatOpen = true; renderAll(); });
  $('#chat-close').addEventListener('click', function () { state.chatOpen = false; renderAll(); });

  /* 原型控制条 */
  $$('.proto-btn[data-scene]').forEach(function (b) {
    b.addEventListener('click', function () { applyScene(b.getAttribute('data-scene')); renderAll(); });
  });
  $$('.proto-btn[data-goallen]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.goalLen = b.getAttribute('data-goallen');
      var text = GOAL_TEXTS[state.goalLen];
      var g1 = goalById('g1');
      if (g1) g1.text = text;
      /* 原型简化：为了让胶囊宽度演示跟手，会话快照同步改成当前文本 */
      if (state.session && state.session.goalId === 'g1') state.session.goalText = text;
      renderAll();
    });
  });
  $$('.proto-btn[data-vis]').forEach(function (b) {
    b.addEventListener('click', function () {
      var key = b.getAttribute('data-vis');
      if (key === 'visible-idle') { state.mainMinimized = false; applyScene('idle'); }
      else if (key === 'visible-session') { state.mainMinimized = false; if (!state.session) applyScene('focus'); }
      else if (key === 'minimized-session') { state.mainMinimized = true; if (!state.session) applyScene('focus'); }
      else if (key === 'minimized-idle') { state.mainMinimized = true; applyScene('idle'); }
      renderAll();
    });
  });
  $$('.proto-btn[data-speed]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.speed = Number(b.getAttribute('data-speed')) || 1;
      renderAll();
    });
  });
  $$('.proto-btn[data-inprogress]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.inProgressCount = Number(b.getAttribute('data-inprogress')) || 0;
      renderAll();
    });
  });
  $('#btn-expanded').addEventListener('click', toggleExpanded);
  $('#btn-theme').addEventListener('click', function () { state.dark = !state.dark; renderAll(); });

  /* ---------------- 启动 ---------------- */
  if (new URLSearchParams(location.search).get('clean') === '1') document.body.classList.add('clean');
  applyScene('idle');
  renderAll();
  fillSettingsInputs();
})();
