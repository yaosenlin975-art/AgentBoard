import '@testing-library/jest-dom/vitest';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { cleanup } from '@testing-library/react';
import { server } from './server';

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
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
