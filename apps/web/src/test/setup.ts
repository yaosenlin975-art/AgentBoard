import '@testing-library/jest-dom/vitest';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { configure } from '@testing-library/dom';
import { cleanup } from '@testing-library/react';
import { server } from './server';
import { ONBOARDING_DONE, ONBOARDING_STORAGE_KEY } from '../state/onboardingStore';

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
// RTL findBy*/waitFor 默认 1000ms：合跑负载下 solo 3 秒级的用例（AppNav 逐入口、互斥等）会边缘超时。
// 放宽到 4000ms，只影响超时上限，不改变断言语义；solo/合跑结果因此一致。
configure({ asyncUtilTimeout: 4000 });
afterEach(() => {
  // vitest globals 未开启，RTL 自动 cleanup 不生效，手动调用
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

// jsdom 未实现 matchMedia（主题跟随系统需要）
if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

// jsdom 未实现 PointerEvent（fireEvent pointer* 的 clientX 需要）
if (typeof window.PointerEvent !== 'function') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  }
  Object.defineProperty(window, 'PointerEvent', {
    writable: true,
    value: PointerEventPolyfill,
  });
}

// jsdom 未实现 ResizeObserver（react-virtuoso 测量需要）；异步触发避免在挂载中间 setState
if (typeof window.ResizeObserver !== 'function') {
  class ResizeObserverPolyfill {
    private callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element): void {
      const entry = { target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry;
      window.setTimeout(() => this.callback([entry], this as unknown as ResizeObserver), 0);
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  Object.defineProperty(window, 'ResizeObserver', {
    writable: true,
    configurable: true,
    value: ResizeObserverPolyfill,
  });
}

// jsdom 未实现 Element.scrollIntoView（cmdk 选中项滚动需要）；writable+configurable 允许个别用例覆盖
if (typeof Element !== 'undefined' && typeof Element.prototype.scrollIntoView !== 'function') {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    writable: true,
    configurable: true,
    value: () => {},
  });
}

// 新手引导默认置为已完成：App 全树测试（App/AppNav/appNewIssueShortcut/shortcuts 等）挂载后
// 引导气泡延时 800ms 自动弹出并 focus 自身，合跑负载下弹出时机漂移，挤掉 toHaveFocus()/视图断言
// （solo 快速通过是假绿）。onboarding.test.tsx 自身 beforeEach 会 clear + reset，不受此种子影响。
localStorage.setItem(ONBOARDING_STORAGE_KEY, ONBOARDING_DONE);
