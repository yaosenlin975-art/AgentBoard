/*
 * 目标日历原型（卡 e4cd0fe7，历史方向 · 非最终）：月历 + 选中日清单 + 拖拽排序 + 未来日期编辑。
 * 口径同 Docs/design-daily-goal.md §16；store 解析与写入复制 apps/web/src/lib/dailyGoal.ts，
 * 视图派生按 §16 修订：d > today 仅取 createdDate=d；排序 createdOrder 升序、id 直接字典序裁决。
 * 静态原型：本地夹具数据，仅写独立 prototype 键（见 KEY），不触碰产品键 agentboard.home.dailyGoals.v1。
 */
(() => {
  'use strict';

  const KEY = 'agentboard.proto.dailyGoalCalendar.legacy.v1';

  // ---------- 日期工具（与 lib/dailyGoal.ts / planningSort 同口径：本地时区 YYYY-MM-DD） ----------
  const pad2 = (n) => (n >= 10 ? `${n}` : `0${n}`);
  const localDateStr = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  /** 纯日期加减天（UTC 算术，避免跨月/夏令时偏移）。 */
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

  // ---------- store 解析（复制 lib/dailyGoal.ts sanitize 口径） ----------
  const isDateStr = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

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

  function readStore() {
    try {
      return parseDailyGoalStore(window.localStorage.getItem(KEY));
    } catch {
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
      /* 隐私模式写失败：原型仍保留内存态 */
    }
  }

  // ---------- 夹具（相对当日生成） ----------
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

  // ---------- 视图派生（§16 修订口径） ----------
  /** d > today：仅该日自己的条目；否则现行公式。排序 createdOrder 升序、id 并列裁决。 */
  function entriesForDate(entries, d, today) {
    const visible = entries.filter((e) => {
      if (d > today) return e.createdDate === d;
      return e.createdDate <= d && (!e.done || (e.doneDate !== null && e.doneDate >= d));
    });
    return visible.sort((a, b) => a.createdOrder - b.createdOrder || a.id.localeCompare(b.id));
  }

  const isOverdue = (entry, d) => d > entry.createdDate && !entry.done;

  // ---------- store 操作 ----------
  const uuid = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `g-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);

  function addEntry(text, viewDate) {
    const trimmed = text.trim();
    if (trimmed === '') return;
    const order = store.nextOrder;
    store.entries.push({ id: uuid(), text: trimmed, createdDate: viewDate, createdOrder: order, done: false, doneDate: null });
    store.nextOrder = order + 1;
    saveStore();
    render();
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
    render();
  }

  function removeEntry(id) {
    store.entries = store.entries.filter((e) => e.id !== id);
    saveStore();
    render();
  }

  /**
   * 拖拽排序（§16.3）：把 dragId 移到 hoveredId 前/后，当前列表可见条目重编 createdOrder 1..N。
   * 其余条目不动；nextOrder 不变（仍大于现有最大值，新增追加末尾）。
   */
  function reorderVisible(d, dragId, hoveredId, after) {
    const ids = entriesForDate(store.entries, d, today).map((e) => e.id);
    const from = ids.indexOf(dragId);
    const hoverIdx = ids.indexOf(hoveredId);
    if (from < 0 || hoverIdx < 0 || dragId === hoveredId) return;
    ids.splice(from, 1);
    let base = ids.indexOf(hoveredId); // 移除 dragId 后 hovered 的下标
    const insertAt = base + (after ? 1 : 0);
    ids.splice(insertAt, 0, dragId);
    const orderMap = new Map(ids.map((id, i) => [id, i + 1]));
    for (const e of store.entries) {
      if (orderMap.has(e.id)) e.createdOrder = orderMap.get(e.id);
    }
    saveStore();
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
  let viewMonth = todayParts[1]; // 1..12
  let selected = today;

  // ---------- 渲染 ----------
  const grid = document.getElementById('cal-grid');
  const calTitle = document.getElementById('cal-title');
  const agendaList = document.getElementById('agenda-list');
  const agendaTitle = document.getElementById('agenda-title');
  const agendaCount = document.getElementById('agenda-count');
  const todayChip = document.getElementById('agenda-today-chip');
  const agendaInput = document.getElementById('agenda-input');

  const ICON_GRIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M9 6.5v0M9 12v0M9 17.5v0M15 6.5v0M15 12v0M15 17.5v0"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="m6 7 1 14h10l1-14M9 7V4h6v3"/></svg>';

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
      btn.setAttribute('aria-label', `${dateStr} ${count} 项目`);
      const num = document.createElement('span');
      num.className = 'day-num';
      num.textContent = String(parts[2]);
      btn.appendChild(num);
      if (count > 0) {
        const badge = document.createElement('span');
        badge.className = 'day-badge';
        badge.textContent = count > 9 ? '9+' : String(count);
        btn.appendChild(badge);
      }
      btn.addEventListener('click', () => {
        selected = dateStr;
        if (outside) {
          viewYear = parts[0];
          viewMonth = parts[1];
        }
        render();
      });
      cells.push(btn);
    }
    grid.replaceChildren(...cells);
  }

  function renderAgenda() {
    const d = parseDateStr(selected);
    agendaTitle.textContent = `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）`;
    const visible = entriesForDate(store.entries, selected, today);
    agendaCount.textContent = String(visible.length);
    todayChip.hidden = selected !== today;

    const rows = visible.map((entry) => {
      const li = document.createElement('li');
      li.className = 'agenda-item' + (entry.done ? ' is-done' : '');
      li.dataset.id = entry.id;

      const grip = document.createElement('span');
      grip.className = 'grip';
      grip.innerHTML = ICON_GRIP;
      grip.setAttribute('aria-hidden', 'true');
      li.appendChild(grip);

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = entry.done === true;
      checkbox.setAttribute('aria-label', `完成目标：${entry.text}`);
      checkbox.addEventListener('change', () => toggleEntryDone(entry.id, selected));
      li.appendChild(checkbox);

      const text = document.createElement('input');
      text.type = 'text';
      text.value = entry.text;
      text.setAttribute('aria-label', `编辑目标：${entry.text}`);
      text.draggable = false;
      text.addEventListener('keydown', (ev) => {
        if (ev.isComposing) return;
        if (ev.key === 'Enter') ev.currentTarget.blur();
        if (ev.key === 'Escape') {
          ev.currentTarget.value = entry.text;
          ev.currentTarget.blur();
        }
      });
      text.addEventListener('blur', () => {
        if (text.value.trim() !== entry.text) setEntryText(entry.id, text.value);
        else text.value = entry.text;
      });
      li.appendChild(text);

      if (isOverdue(entry, selected)) {
        const tag = document.createElement('span');
        tag.className = 'overdue-tag';
        tag.textContent = '超时';
        li.appendChild(tag);
      }

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del-btn';
      del.innerHTML = ICON_DEL;
      del.setAttribute('aria-label', `删除目标：${entry.text}`);
      del.addEventListener('click', () => removeEntry(entry.id));
      li.appendChild(del);

      // HTML5 拖拽：行级 draggable，落点按悬停行前/后计算（§16.3 列表内改位）
      li.draggable = true;
      li.addEventListener('dragstart', (ev) => {
        if (ev.dataTransfer) {
          ev.dataTransfer.setData('text/plain', entry.id);
          ev.effectAllowed = 'move';
        }
        li.classList.add('is-dragging');
      });
      li.addEventListener('dragend', () => {
        li.classList.remove('is-dragging');
        clearDropMarks();
        dragId = null;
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
      const empty = document.createElement('p');
      empty.className = 'agenda-empty';
      empty.textContent = selected > today ? `${selected} 还没有目标（未来日只显示该日自己的目标）` : `${selected} 没有目标`;
      agendaList.replaceChildren(empty);
    } else {
      agendaList.replaceChildren(...rows);
    }
  }

  let dragId = null;
  // dragstart 里同步记录被拖条目（dataTransfer 在 drop 事件外不可读）
  document.addEventListener('dragstart', (ev) => {
    const li = ev.target && ev.target.closest ? ev.target.closest('.agenda-item') : null;
    dragId = li ? li.dataset.id : null;
  });
  function clearDropMarks() {
    for (const li of agendaList.querySelectorAll('.drop-above, .drop-below')) {
      li.classList.remove('drop-above', 'drop-below');
      delete li.dataset.dropAfter;
    }
  }

  function render() {
    renderCalendar();
    renderAgenda();
  }

  // ---------- 月历控制 ----------
  document.getElementById('cal-prev').addEventListener('click', () => {
    viewMonth -= 1;
    if (viewMonth === 0) {
      viewMonth = 12;
      viewYear -= 1;
    }
    renderCalendar();
  });
  document.getElementById('cal-next').addEventListener('click', () => {
    viewMonth += 1;
    if (viewMonth === 13) {
      viewMonth = 1;
      viewYear += 1;
    }
    renderCalendar();
  });
  document.getElementById('cal-today').addEventListener('click', () => {
    viewYear = todayParts[0];
    viewMonth = todayParts[1];
    selected = today;
    render();
  });

  // ---------- 新增 ----------
  document.getElementById('agenda-add-btn').addEventListener('click', () => {
    addEntry(agendaInput.value, selected);
    agendaInput.value = '';
  });
  agendaInput.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.isComposing) return;
    ev.preventDefault();
    addEntry(agendaInput.value, selected);
    agendaInput.value = '';
  });

  // ---------- 原型控制条（非产品 UI） ----------
  document.getElementById('btn-reset').addEventListener('click', () => {
    store = fixtureStore(today);
    saveStore();
    viewYear = todayParts[0];
    viewMonth = todayParts[1];
    selected = today;
    render();
  });
  document.getElementById('btn-dark').addEventListener('click', () => {
    document.documentElement.classList.toggle('dark');
  });
  if (new URLSearchParams(window.location.search).has('clean')) {
    document.body.classList.add('clean');
  }

  render();

  // 自测钩子：selftest.mjs 读取内部状态用
  window.__proto_dg = {
    getStore: () => store,
    getSelected: () => selected,
    getView: () => ({ year: viewYear, month: viewMonth }),
  };
})();
