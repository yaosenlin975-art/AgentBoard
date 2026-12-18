/**
 * 今日目标服务端主存储 + localStorage 缓存/迁移（卡 519a8765）。
 * 覆盖：远端恢复与镜像、空库迁移、本地 mutation 串行 PUT、PUT 失败降级、
 * localStorage 不可用降级、卸载后迟到 GET 不 setState、连续写入顺序，
 * 以及 §16.3 reorder 沿用同一 commit/锁/远端写路径。
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from './server';
import {
  DAILY_GOALS_STORAGE_KEY,
  parseDailyGoalStore,
  type DailyGoalEntry,
  type DailyGoalStore,
} from '../lib/dailyGoal';
import { useDailyGoals } from '../components/dailyGoal/useDailyGoals';

const VIEW = '2026-12-15';

function entry(id: string, overrides: Partial<DailyGoalEntry> = {}): DailyGoalEntry {
  return {
    id,
    text: `目标 ${id}`,
    createdDate: VIEW,
    createdOrder: 1,
    done: false,
    doneDate: null,
    ...overrides,
  };
}

function store(entries: DailyGoalEntry[]): DailyGoalStore {
  return { version: 1, nextOrder: entries.length + 1, entries };
}

function readLocal(): DailyGoalStore {
  return parseDailyGoalStore(localStorage.getItem(DAILY_GOALS_STORAGE_KEY));
}
/** 取第 index 次 PUT 的 store；缺请求直接失败，避免 undefined 断言掩盖问题。 */
function putAt(puts: DailyGoalStore[], index: number): DailyGoalStore {
  const value = puts[index];
  if (value === undefined) throw new Error(`缺少第 ${index} 次 PUT`);
  return value;
}

let localStorageDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  localStorage.clear();
  localStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
});

afterEach(() => {
  if (localStorageDescriptor) {
    Object.defineProperty(window, 'localStorage', localStorageDescriptor);
  } else {
    delete (window as { localStorage?: Storage }).localStorage;
  }
});

describe('useDailyGoals 服务端主存储', () => {
  it('服务端有库且本地为空/坏 JSON 时恢复并镜像回 localStorage', async () => {
    localStorage.setItem(DAILY_GOALS_STORAGE_KEY, '{坏 JSON');
    const remote = store(['a', 'b', 'c', 'd', 'e'].map((id) => entry(id)));
    server.use(http.get('/api/daily-goals', () => HttpResponse.json({ store: remote, updatedAt: 1 })));

    const { result } = renderHook(() => useDailyGoals(VIEW));

    await waitFor(() => expect(result.current.store.entries).toHaveLength(5));
    expect(readLocal().entries.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('服务端空库且本地有旧条目时 GET 后 PUT 迁移', async () => {
    localStorage.setItem(DAILY_GOALS_STORAGE_KEY, JSON.stringify(store([entry('a'), entry('b')])));
    const puts: DailyGoalStore[] = [];
    server.use(
      http.get('/api/daily-goals', () => HttpResponse.json({ store: null, updatedAt: null })),
      http.put('/api/daily-goals', async ({ request }) => {
        const body = (await request.json()) as { store: DailyGoalStore };
        puts.push(body.store);
        return HttpResponse.json({ store: body.store, updatedAt: Date.now() });
      }),
    );

    renderHook(() => useDailyGoals(VIEW));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(putAt(puts, 0).entries.map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('本地 add/setText/toggle/remove 后 PUT 求体含最新 store；PUT 失败不破坏本地状态', async () => {
    const puts: DailyGoalStore[] = [];
    server.use(
      http.put('/api/daily-goals', async ({ request }) => {
        const body = (await request.json()) as { store: DailyGoalStore };
        puts.push(body.store);
        return HttpResponse.json({ error: { code: 'INTERNAL', message: 'boom' } }, { status: 500 });
      }),
    );

    const { result } = renderHook(() => useDailyGoals(VIEW));
    await waitFor(() => expect(result.current.store.entries).toHaveLength(0));

    act(() => result.current.add('目标 A'));
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['目标 A']);
    const added = result.current.store.entries[0];
    if (added === undefined) throw new Error('add 未产生条目');
    const id = added.id;
    act(() => result.current.setText(id, '目标 A2'));
    act(() => result.current.toggle(id));
    act(() => result.current.remove(id));
    expect(result.current.store.entries).toHaveLength(0);

    // PUT 失败后本地仍可继续操作。
    act(() => result.current.add('目标 C'));
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['目标 C']);

    await waitFor(() => expect(puts.length).toBeGreaterThanOrEqual(5));
    expect(putAt(puts, 0).entries.map((item) => item.text)).toEqual(['目标 A']);
    expect(putAt(puts, 1).entries.map((item) => item.text)).toEqual(['目标 A2']);
    expect(putAt(puts, 2).entries[0]?.done).toBe(true);
    expect(putAt(puts, 3).entries).toHaveLength(0);
    expect(putAt(puts, 4).entries.map((item) => item.text)).toEqual(['目标 C']);
  });

  it('localStorage getItem/setItem 抛错时仍能从服务端恢复到内存并继续操作', async () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('storage denied');
      },
    });
    const remote = store([entry('a'), entry('b'), entry('c')]);
    server.use(http.get('/api/daily-goals', () => HttpResponse.json({ store: remote, updatedAt: 1 })));

    const { result } = renderHook(() => useDailyGoals(VIEW));

    await waitFor(() => expect(result.current.store.entries).toHaveLength(3));
    act(() => result.current.add('新目标'));
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['目标 a', '目标 b', '目标 c', '新目标']);
  });

  it('卸载后迟到 GET 不 setState（不采用、不镜像）', async () => {
    let resolveGet!: (value: { store: DailyGoalStore | null; updatedAt: number | null }) => void;
    const gate = new Promise<{ store: DailyGoalStore | null; updatedAt: number | null }>((resolve) => {
      resolveGet = resolve;
    });
    server.use(
      http.get('/api/daily-goals', () => gate.then((value) => HttpResponse.json(value))),
    );

    const { unmount } = renderHook(() => useDailyGoals(VIEW));
    unmount();
    resolveGet({ store: store([entry('a'), entry('b')]), updatedAt: 1 });
    await gate;
    await Promise.resolve();

    expect(localStorage.getItem(DAILY_GOALS_STORAGE_KEY)).toBeNull();
  });

  it('连续本地写入按顺序串行 PUT，每次带当时最新 store', async () => {
    const puts: DailyGoalStore[] = [];
    server.use(
      http.put('/api/daily-goals', async ({ request }) => {
        const body = (await request.json()) as { store: DailyGoalStore };
        puts.push(body.store);
        return HttpResponse.json({ store: body.store, updatedAt: Date.now() });
      }),
    );

    const { result } = renderHook(() => useDailyGoals(VIEW));
    await waitFor(() => expect(result.current.store.entries).toHaveLength(0));

    act(() => result.current.add('A'));
    act(() => result.current.add('B'));

    await waitFor(() => expect(puts).toHaveLength(2));
    expect(putAt(puts, 0).entries.map((item) => item.text)).toEqual(['A']);
    expect(putAt(puts, 1).entries.map((item) => item.text)).toEqual(['A', 'B']);
  });

  it('reorder 沿用远端写路径：GET 恢复交错条目后重排，本地状态、localStorage 缓存与 PUT 体一致', async () => {
    const remote: DailyGoalStore = {
      version: 1,
      nextOrder: 6,
      entries: [
        entry('A', { createdDate: VIEW, createdOrder: 2 }),
        entry('H1', { createdDate: '2026-12-14', createdOrder: 1 }),
        entry('H3', { createdDate: '2026-12-14', createdOrder: 5 }),
        entry('B', { createdDate: VIEW, createdOrder: 4 }),
        entry('H2', { createdDate: '2026-12-14', createdOrder: 3 }),
      ],
    };
    const puts: DailyGoalStore[] = [];
    server.use(
      http.get('/api/daily-goals', () => HttpResponse.json({ store: remote, updatedAt: 1 })),
      http.put('/api/daily-goals', async ({ request }) => {
        const body = (await request.json()) as { store: DailyGoalStore };
        puts.push(body.store);
        return HttpResponse.json({ store: body.store, updatedAt: Date.now() });
      }),
    );

    const { result } = renderHook(() => useDailyGoals(VIEW));
    await waitFor(() => expect(result.current.store.entries).toHaveLength(5));

    act(() => result.current.reorder(['B', 'A']));

    const orderOf = (s: DailyGoalStore, id: string): number | undefined =>
      s.entries.find((item) => item.id === id)?.createdOrder;
    expect(result.current.store.nextOrder).toBe(6);
    expect(result.current.store.entries).toHaveLength(5);
    expect(['H1', 'B', 'H2', 'A', 'H3'].map((id) => orderOf(result.current.store, id))).toEqual([1, 2, 3, 4, 5]);

    await waitFor(() => expect(puts).toHaveLength(1));
    const sent = putAt(puts, 0);
    expect(sent.nextOrder).toBe(6);
    expect(['H1', 'B', 'H2', 'A', 'H3'].map((id) => orderOf(sent, id))).toEqual([1, 2, 3, 4, 5]);
    expect(readLocal()).toEqual(sent);
  });

  it('reorder 顺序未变化时不写盘也不发 PUT', async () => {
    const remote = store([entry('A', { createdOrder: 1 }), entry('B', { createdOrder: 2 })]);
    const puts: DailyGoalStore[] = [];
    server.use(
      http.get('/api/daily-goals', () => HttpResponse.json({ store: remote, updatedAt: 1 })),
      http.put('/api/daily-goals', async ({ request }) => {
        const body = (await request.json()) as { store: DailyGoalStore };
        puts.push(body.store);
        return HttpResponse.json({ store: body.store, updatedAt: Date.now() });
      }),
    );

    const { result } = renderHook(() => useDailyGoals(VIEW));
    await waitFor(() => expect(result.current.store.entries).toHaveLength(2));
    const before = result.current.store;
    act(() => result.current.reorder(['A', 'B']));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.store).toBe(before);
    expect(puts).toHaveLength(0);
  });

  it('reorder 在 Web Locks 可用时按存储 key 串行写远端', async () => {
    const remote = store([entry('A', { createdOrder: 1 }), entry('B', { createdOrder: 2 })]);
    const puts: DailyGoalStore[] = [];
    server.use(
      http.get('/api/daily-goals', () => HttpResponse.json({ store: remote, updatedAt: 1 })),
      http.put('/api/daily-goals', async ({ request }) => {
        const body = (await request.json()) as { store: DailyGoalStore };
        puts.push(body.store);
        return HttpResponse.json({ store: body.store, updatedAt: Date.now() });
      }),
    );
    let tail = Promise.resolve();
    const lockNames: string[] = [];
    const locks = {
      request(name: string, callback: () => unknown) {
        lockNames.push(name);
        const run = tail.then(callback);
        tail = run.then(() => undefined, () => undefined);
        return run;
      },
    };
    const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    try {
      const { result } = renderHook(() => useDailyGoals(VIEW));
      await waitFor(() => expect(result.current.store.entries).toHaveLength(2));
      act(() => result.current.reorder(['B', 'A']));
      await waitFor(() => expect(puts).toHaveLength(1));
      expect(new Set(lockNames)).toEqual(new Set([DAILY_GOALS_STORAGE_KEY]));
      const orderOf = (s: DailyGoalStore, id: string): number | undefined =>
        s.entries.find((item) => item.id === id)?.createdOrder;
      expect(['B', 'A'].map((id) => orderOf(putAt(puts, 0), id))).toEqual([1, 2]);
      expect(['B', 'A'].map((id) => orderOf(result.current.store, id))).toEqual([1, 2]);
    } finally {
      if (original) Object.defineProperty(navigator, 'locks', original);
      else Reflect.deleteProperty(navigator, 'locks');
    }
  });
});
