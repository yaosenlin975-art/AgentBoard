/*
 * 今日目标日历 · 方向 C 日期主屏 · 侧写清单（静态原型，卡 e4cd0fe7，Docs/design-daily-goal.md §16 口径）。
 * 仅静态夹具：不调用真实 API，不写产品键 agentboard.home.dailyGoals.v1；本方向独立键见 KEY。
 */
(() => {
  'use strict';

  const KEY = 'agentboard.proto.dailyGoalCalendar.cSheet.v1';

  // ---------- 日期工具（本地时区 YYYY-MM-DD，与 lib/dailyGoal.ts 同口径） ----------
  const pad2 = (n) => (n >= 10 ? `${n}` : `0${n}`);
  const localDateStr = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const addDays = (dateStr, n) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
  };
  const parseDateStr = (dateStr) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d);
  };
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const isDateStr = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

  // ---------- 本地夹具存储（sanitize 口径与 lib/dailyGoal.ts 一致） ----------
  function sanitizeEntry(value) {
    if (typeof value !== 'object' || value === null) return null;
    const e = value;
    if (typeof e.id !== 'string' || e.id === '' || typeof e.text !== 'string') return null;
    if (!isDateStr(e.createdDate)) return null;
    if (typeof e.createdOrder !== 'number' || !Number.isFinite(e.createdOrder)) return null;
    const doneDate = isDateStr(e.doneDate) ? e.doneDate : null;
    const done = e.done === true && doneDate !== null && doneDate >= e.createdDate;
    return { id: e.id, text: e.text, createdDate: e.createdDate, createdOrder: e.createdOrder, done, doneDate: done ? doneDate : null };
  }

  function parseDailyGoalStore(raw) {
    if (raw === null || raw === undefined) return null;
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || parsed.version !== 1 || !Array.isArray(parsed.entries)) return null;
      const entries = parsed.entries.map(sanitizeEntry).filter((e) => e !== null);
      const maxOrder = entries.reduce((max, e) => Math.max(max, e.createdOrder), 0);
      const nextOrder = typeof parsed.nextOrder === 'number' && Number.isFinite(parsed.nextOrder) && parsed.nextOrder >= maxOrder
        ? parsed.nextOrder
        : maxOrder + 1;
      return { version: 1, nextOrder, entries };
    } catch {
      return null;
    }
  }

  let storageWarning = '';

  function readStore() {
    try {
      const raw = window.localStorage.getItem(KEY);
      if (raw === null) return null;
      const parsed = parseDailyGoalStore(raw);
      if (parsed === null) {
        storageWarning = '本机原型夹具读取失败，已恢复为默认夹具（未触碰任何产品存储键）。';
        return null;
      }
      return parsed;
    } catch {
      storageWarning = '本机存储不可用：当前变更只保留在内存中，刷新后恢复默认夹具。';
      return null;
    }
  }

  function saveStore() {
    try {
      window.localStorage.setItem(KEY, JSON.stringify({
        version: 1,
        nextOrder: store.nextOrder,
        entries: store.entries.map((e) => ({ ...e, done: e.done === true, doneDate: e.done === true ? e.doneDate : null })),
      }));
    } catch {
      storageWarning = '本机存储不可用：当前变更只保留在内存中，刷新后恢复默认夹具。';
    }
  }

  function showWarning() {
    if (storageWarning === '') return;
    const host = document.querySelector('.stack') || document.querySelector('main');
    if (!host) return;
    let el = document.getElementById('proto-warning');
    if (el === null) {
      el = document.createElement('p');
      el.id = 'proto-warning';
      el.className = 'proto-warning';
      el.setAttribute('role', 'status');
      host.prepend(el);
    }
    el.textContent = storageWarning;
  }

  // ---------- 夹具（相对当日生成；与已有原型相同 8 条） ----------
  function fixtureStore(today) {
    const entries = [
      { id: 'g1', text: '整理周报初稿', createdDate: addDays(today, -2), createdOrder: 1, done: false, doneDate: null },
      { id: 'g2', text: '回复评审意见', createdDate: addDays(today, -1), createdOrder: 2, done: false, doneDate: null },
      { id: 'g3', text: '准备日历评审材料', createdDate: today, createdOrder: 3, done: false, doneDate: null },
      { id: 'g4', text: '下午跑步 30 分钟', createdDate: today, createdOrder: 4, done: false, doneDate: null },
      { id: 'g5', text: '清理收件箱', createdDate: addDays(today, -1), createdOrder: 5, done: true, doneDate: addDays(today, -1) },
      { id: 'g6', text: '给看板提改进建议', createdDate: today, createdOrder: 6, done: true, doneDate: today },
      { id: 'g7', text: '规划下周三件事', createdDate: addDays(today, 3), createdOrder: 7, done: false, doneDate: null },
      { id: 'g8', text: '预约体检', createdDate: addDays(today, 6), createdOrder: 8, done: false, doneDate: null },
    ];
    return { version: 1, nextOrder: 9, entries };
  }

  // ---------- 视图派生（§16：d === today 用延续公式；过去/未来仅显示该日创建的目标；createdOrder 升序、id 并列裁决） ----------
  function entriesForDate(entries, d, today) {
    const visible = entries.filter((e) => {
      if (d === today) return e.createdDate <= d && (!e.done || (e.doneDate !== null && e.doneDate >= d));
      return e.createdDate === d;
    });
    return visible.sort((a, b) => a.createdOrder - b.createdOrder || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1));
  }

  const isOverdue = (entry, d) => d > entry.createdDate && !entry.done;

  // ---------- store 操作 ----------
  const uuid = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `g-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);

  let pendingFocus = null;

  function focusAfterRender(target) {
    if (target === null) return;
    if (target.kind === 'cell') {
      const cell = Array.from(calGrid.children).find((el) => el.dataset.date === target.date);
      if (cell) cell.focus();
      return;
    }
    if (target.kind === 'input') {
      agendaInput.focus();
      return;
    }
    const row = Array.from(agendaList.children).find((el) => el.dataset && el.dataset.id === target.id);
    if (!row) {
      agendaInput.focus();
      return;
    }
    if (target.kind === 'check') {
      const input = row.querySelector('input[type="checkbox"]');
      if (input) input.focus();
    } else if (target.kind === 'grip') {
      const grip = row.querySelector('.grip');
      if (grip) grip.focus();
    } else if (target.kind === 'text') {
      const input = row.querySelector('.item-text');
      if (input) input.focus();
    } else if (target.kind === 'delete') {
      const del = row.querySelector('.del-btn');
      if (del) del.focus();
      else agendaInput.focus();
    }
  }

  function addEntry(text, viewDate) {
    const trimmed = text.trim();
    if (trimmed === '') return false;
    const order = store.nextOrder;
    store.entries.push({ id: uuid(), text: trimmed, createdDate: viewDate, createdOrder: order, done: false, doneDate: null });
    store.nextOrder = order + 1;
    saveStore();
    render();
    return true;
  }

  function setEntryText(id, text) {
    const trimmed = text.trim();
    if (trimmed === '') return;
    for (const e of store.entries) {
      if (e.id === id) e.text = trimmed;
    }
    saveStore();
    render();
  }

  function toggleEntryDone(id, viewDate) {
    for (const e of store.entries) {
      if (e.id !== id) continue;
      if (e.done) {
        e.done = false;
        e.doneDate = null;
      } else {
        e.done = true;
        e.doneDate = viewDate < e.createdDate ? e.createdDate : viewDate;
      }
    }
    saveStore();
    pendingFocus = { kind: 'check', id };
    render();
  }

  function removeEntry(id) {
    const ids = entriesForDate(store.entries, selected, today).map((e) => e.id);
    const idx = ids.indexOf(id);
    store.entries = store.entries.filter((e) => e.id !== id);
    saveStore();
    const neighbor = idx >= 0 && ids.length > 1 ? ids[idx + 1 === ids.length ? idx - 1 : idx + 1] : null;
    pendingFocus = neighbor === null ? { kind: 'input', id: null } : { kind: 'delete', id: neighbor };
    render();
  }

  /**
   * 拖拽改位的落盘（可编辑的全局优先序，不按创建顺序单调）：
   * 取全部条目按 (createdOrder, id) 升序（id 直接字典序比较，确定性处理相等 order），
   * 当前可见条目所占的序列槽位按拖后 ids 依次替换；隐藏条目保持全局相对次序与原槽位；
   * 最后按重建的全局序列把所有条目 createdOrder 唯一重编号 1..N，store.nextOrder = N+1。
   */
  function writeVisibleOrder(ids) {
    const visibleSet = new Set(ids);
    const byId = new Map(store.entries.map((e) => [e.id, e]));
    let visPos = 0;
    const rebuilt = [...store.entries]
      .sort((a, b) => (a.createdOrder - b.createdOrder || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1)))
      .map((entry) => {
        if (!visibleSet.has(entry.id)) return entry;
        const target = byId.get(ids[visPos]);
        visPos += 1;
        return target === undefined ? entry : target;
      });
    rebuilt.forEach((entry, i) => {
      entry.createdOrder = i + 1;
    });
    store.nextOrder = rebuilt.length + 1;
  }

  /** 拖拽改位（§16.3）：全局槽位替换。拖后可见 ids 依次写入可见条目当前所占槽位；隐藏条目保持相对次序与原槽位；全局重编号 createdOrder 1..N，nextOrder=N+1。 */
  function reorderVisible(d, dragId, hoveredId, after) {
    const ids = entriesForDate(store.entries, d, today).map((e) => e.id);
    const from = ids.indexOf(dragId);
    const hoverIdx = ids.indexOf(hoveredId);
    if (from < 0 || hoverIdx < 0 || dragId === hoveredId) return;
    ids.splice(from, 1);
    const base = ids.indexOf(hoveredId);
    ids.splice(base + (after ? 1 : 0), 0, dragId);
    writeVisibleOrder(ids);
    saveStore();
    render();
  }

  /** 键盘替代：聚焦把手按 ↑/↓ 与相邻条目交换位置。 */
  function moveByOffset(d, id, delta) {
    const ids = entriesForDate(store.entries, d, today).map((e) => e.id);
    const i = ids.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    const tmp = ids[i];
    ids[i] = ids[j];
    ids[j] = tmp;
    writeVisibleOrder(ids);
    saveStore();
    pendingFocus = { kind: 'grip', id };
    render();
  }

  // ---------- 状态 ----------
  const today = localDateStr(new Date());
  let store = readStore();
  if (store === null || store.entries.length === 0) {
    store = fixtureStore(today);
    saveStore();
  }
  const todayParts = today.split('-').map(Number);
  let viewYear = todayParts[0];
  let viewMonth = todayParts[1];
  let selected = today;

  // ---------- DOM 引用 ----------
  const calGrid = document.getElementById('cal-grid');
  const calTitle = document.getElementById('cal-title');
  const agendaTitle = document.getElementById('agenda-title');
  const agendaCount = document.getElementById('agenda-count');
  const dateChip = document.getElementById('agenda-date-chip');
  const agendaInput = document.getElementById('agenda-input');
  const agendaList = document.getElementById('agenda-list');
  const agendaYear = document.getElementById('agenda-year');
  const agendaMonth = document.getElementById('agenda-month');
  const agendaDay = document.getElementById('agenda-day');
  const agendaWeekday = document.getElementById('agenda-weekday');

  const ICON_GRIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M9 6.5v0M9 12v0M9 17.5v0M15 6.5v0M15 12v0M15 17.5v0"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="m6 7 1 14h10l1-14M9 7V4h6v3"/></svg>';

  // ---------- 月历渲染 ----------
  function renderCalendar() {
    calTitle.textContent = `${viewYear}年${viewMonth}月`;
    const first = new Date(viewYear, viewMonth - 1, 1);
    const lead = (first.getDay() + 6) % 7; // 周一首列
    const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
    const rows = Math.ceil((lead + daysInMonth) / 7);
    const cells = [];
    for (let i = 0; i < rows * 7; i += 1) {
      const dateStr = addDays(localDateStr(first), i - lead);
      const parts = dateStr.split('-').map(Number);
      const outside = parts[1] !== viewMonth;
      const count = entriesForDate(store.entries, dateStr, today).length;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cell' + (outside ? ' is-outside' : '') + (dateStr === today ? ' is-today' : '') + (dateStr === selected ? ' is-selected' : '');
      btn.dataset.date = dateStr;
      btn.setAttribute('aria-pressed', dateStr === selected ? 'true' : 'false');
      btn.setAttribute('aria-label', `${parts[0]}年${parts[1]}月${parts[2]}日${dateStr === today ? '，今天' : ''}，${count} 项目`);
      const num = document.createElement('span');
      num.className = 'day-num';
      num.textContent = String(parts[2]);
      btn.appendChild(num);
      if (count > 0) {
        const badge = document.createElement('span');
        badge.className = 'day-badge';
        badge.setAttribute('aria-hidden', 'true');
        badge.textContent = count > 9 ? '9+' : String(count);
        btn.appendChild(badge);
      }
      btn.addEventListener('click', () => {
        selected = dateStr;
        if (outside) {
          viewYear = parts[0];
          viewMonth = parts[1];
        }
        pendingFocus = { kind: 'cell', date: dateStr };
        render();
      });
      cells.push(btn);
    }
    calGrid.replaceChildren(...cells);
  }

  // ---------- 选中日清单渲染 ----------
  function renderAgenda() {
    const d = parseDateStr(selected);
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const weekday = WEEKDAYS[d.getDay()];
    agendaTitle.textContent = `${month}月${day}日（${weekday}）`;
    if (agendaYear) agendaYear.textContent = String(d.getFullYear());
    if (agendaMonth) agendaMonth.textContent = `${month}月`;
    if (agendaDay) agendaDay.textContent = String(day);
    if (agendaWeekday) agendaWeekday.textContent = weekday;

    const visible = entriesForDate(store.entries, selected, today);
    agendaCount.textContent = String(visible.length);
    if (dateChip) {
      dateChip.textContent = selected > today ? '未来日' : selected < today ? '历史日' : '今天';
      dateChip.classList.toggle('is-today', selected === today);
    }
    agendaInput.placeholder = selected > today
      ? '为所选未来日期添加目标，回车确认'
      : selected < today
        ? '补记所选日期的目标，回车确认'
        : '添加今日目标，回车确认';

    const rows = visible.map((entry) => {
      const li = document.createElement('li');
      li.className = 'agenda-item' + (entry.done ? ' is-done' : '');
      li.dataset.id = entry.id;

      const grip = document.createElement('button');
      grip.type = 'button';
      grip.className = 'grip';
      grip.innerHTML = ICON_GRIP;
      grip.setAttribute('aria-label', `调整顺序：${entry.text}（按上、下方向键移动）`);
      grip.title = '拖动整行改位，或聚焦后按 ↑ / ↓';
      grip.addEventListener('keydown', (ev) => {
        if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
        ev.preventDefault();
        moveByOffset(selected, entry.id, ev.key === 'ArrowUp' ? -1 : 1);
      });
      grip.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        li.draggable = true;
        armedRow = li;
      });
      li.appendChild(grip);

      const checkHit = document.createElement('label');
      checkHit.className = 'check-hit';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = entry.done === true;
      checkbox.setAttribute('aria-label', entry.done ? `恢复未完成：${entry.text}` : `完成目标：${entry.text}`);
      checkbox.addEventListener('change', () => toggleEntryDone(entry.id, selected));
      const box = document.createElement('span');
      box.className = 'check-box';
      box.setAttribute('aria-hidden', 'true');
      checkHit.appendChild(checkbox);
      checkHit.appendChild(box);
      li.appendChild(checkHit);

      let enterCommit = false;
      const text = document.createElement('input');
      text.type = 'text';
      text.className = 'item-text';
      text.value = entry.text;
      text.setAttribute('aria-label', `编辑目标：${entry.text}`);
      text.draggable = false;
      text.addEventListener('keydown', (ev) => {
        if (ev.isComposing) return;
        if (ev.key === 'Enter') {
          enterCommit = true;
          ev.currentTarget.blur();
        } else if (ev.key === 'Escape') {
          ev.currentTarget.value = entry.text;
          enterCommit = false;
          ev.currentTarget.blur();
        }
      });
      text.addEventListener('blur', () => {
        const value = text.value.trim();
        const changed = value !== '' && value !== entry.text;
        if (enterCommit && changed) pendingFocus = { kind: 'text', id: entry.id };
        if (changed) setEntryText(entry.id, value);
        else text.value = entry.text;
        enterCommit = false;
      });
      li.appendChild(text);

      if (isOverdue(entry, selected)) {
        const tag = document.createElement('span');
        tag.className = 'overdue-tag';
        tag.textContent = '超时';
        tag.title = `创建于 ${entry.createdDate}，早于所选日期且尚未完成`;
        li.appendChild(tag);
      }

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del-btn';
      del.innerHTML = ICON_DEL;
      del.setAttribute('aria-label', `删除目标：${entry.text}`);
      del.addEventListener('click', () => removeEntry(entry.id));
      li.appendChild(del);

      // HTML5 拖拽：按住左侧把手拖动整行（grip 按下才武装，松开未拖则解除），落点按悬停行上半/下半决定前/后（§16.3）
      li.draggable = false;
      li.addEventListener('dragstart', (ev) => {
        if (ev.dataTransfer) {
          ev.dataTransfer.setData('text/plain', entry.id);
          ev.dataTransfer.effectAllowed = 'move';
        }
        li.classList.add('is-dragging');
      });
      li.addEventListener('dragend', () => {
        li.classList.remove('is-dragging');
        clearDropMarks();
        dragId = null;
        armedRow = null;
        li.draggable = false;
      });
      li.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
        clearDropMarks();
        const rect = li.getBoundingClientRect();
        const after = rect.height > 0 && ev.clientY - rect.top > rect.height / 2;
        li.classList.add(after ? 'drop-below' : 'drop-above');
        li.dataset.dropAfter = after ? '1' : '0';
      });
      li.addEventListener('drop', (ev) => {
        ev.preventDefault();
        const after = li.dataset.dropAfter === '1';
        clearDropMarks();
        if (dragId !== null) reorderVisible(selected, dragId, entry.id, after);
      });
      return li;
    });

    if (rows.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'agenda-empty';
      empty.textContent = selected > today
        ? `${selected} 还没有目标；未来日只显示在该日新增的目标`
        : selected < today
          ? `${selected} 没有目标；历史日只显示当日新增与之前未完成的`
          : '今天还没有目标，在下方输入并回车即可添加';
      agendaList.replaceChildren(empty);
    } else {
      agendaList.replaceChildren(...rows);
    }
  }

  let dragId = null;
  let armedRow = null;
  document.addEventListener('dragstart', (ev) => {
    const li = ev.target && ev.target.closest ? ev.target.closest('.agenda-item') : null;
    dragId = li ? li.dataset.id : null;
  });
  document.addEventListener('pointerup', () => {
    if (armedRow !== null) {
      armedRow.draggable = false;
      armedRow = null;
    }
  }, true);
  function clearDropMarks() {
    for (const li of agendaList.querySelectorAll('.drop-above, .drop-below')) {
      li.classList.remove('drop-above', 'drop-below');
      delete li.dataset.dropAfter;
    }
  }

  function render() {
    renderCalendar();
    renderAgenda();
    showWarning();
    const target = pendingFocus;
    pendingFocus = null;
    focusAfterRender(target);
  }

  // ---------- 月历控制 ----------
  document.getElementById('cal-prev').addEventListener('click', () => {
    viewMonth -= 1;
    if (viewMonth === 0) {
      viewMonth = 12;
      viewYear -= 1;
    }
    render();
  });
  document.getElementById('cal-next').addEventListener('click', () => {
    viewMonth += 1;
    if (viewMonth === 13) {
      viewMonth = 1;
      viewYear += 1;
    }
    render();
  });
  document.getElementById('cal-today').addEventListener('click', () => {
    viewYear = todayParts[0];
    viewMonth = todayParts[1];
    selected = today;
    pendingFocus = { kind: 'cell', date: today };
    render();
  });

  // ---------- 新增 ----------
  document.getElementById('agenda-add-btn').addEventListener('click', () => {
    if (addEntry(agendaInput.value, selected)) agendaInput.value = '';
    agendaInput.focus();
  });
  agendaInput.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
    ev.preventDefault();
    if (addEntry(agendaInput.value, selected)) agendaInput.value = '';
  });

  // ---------- 原型控制条（非产品 UI） ----------
  document.getElementById('btn-reset').addEventListener('click', () => {
    store = fixtureStore(today);
    saveStore();
    viewYear = todayParts[0];
    viewMonth = todayParts[1];
    selected = today;
    pendingFocus = { kind: 'cell', date: today };
    render();
  });
  document.getElementById('btn-dark').addEventListener('click', () => {
    document.documentElement.classList.toggle('dark');
  });
  if (new URLSearchParams(window.location.search).has('clean')) {
    document.body.classList.add('clean');
  }

  render();

  // 自测/验收钩子（仅本方向原型键）
  window.__proto_dg = {
    key: KEY,
    getStore: () => store,
    getSelected: () => selected,
    getView: () => ({ year: viewYear, month: viewMonth }),
    getToday: () => today,
  };
})();
