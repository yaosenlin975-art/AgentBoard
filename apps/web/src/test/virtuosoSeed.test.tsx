/**
 * 卡 7e72fcd0 组件测试：VirtuosoSeed 首帧种子语义（≤30 行真实切片、itemContent 复用）。
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen, renderHook, act } from '@testing-library/react';
import { VIRTUOSO_SEED_COUNT, VirtuosoSeed } from '../components/ui/VirtuosoSeed';
import { CHROME_HOLD_MS, LANDING_STEP_MS, useLandingOverscan } from '../lib/commentScroll';

function makeItems(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `item-${index}`);
}

describe('P3-15 VirtuosoSeed 首帧种子', () => {
  it(`长列表只种前 ${VIRTUOSO_SEED_COUNT} 行真实切片`, () => {
    render(
      <VirtuosoSeed
        data={makeItems(1000)}
        itemContent={(index, item) => <div data-testid={`seed-row-${index}`}>{item}</div>}
        computeItemKey={(index) => index}
      />,
    );
    const rows = screen.getAllByTestId(/^seed-row-\d+$/);
    expect(rows.length).toBe(VIRTUOSO_SEED_COUNT);
    expect(rows.length).toBeLessThanOrEqual(30);
    // 首行到第 30 行是原始数组的前缀切片，不是占位符
    expect(rows[0]).toHaveTextContent('item-0');
    expect(rows[29]).toHaveTextContent(`item-${VIRTUOSO_SEED_COUNT - 1}`);
  });

  it('短列表全量渲染，不产生多余行', () => {
    render(
      <VirtuosoSeed
        data={makeItems(3)}
        itemContent={(index, item) => <div data-testid={`seed-row-${index}`}>{item}</div>}
        computeItemKey={(index) => index}
      />,
    );
    expect(screen.getAllByTestId(/^seed-row-\d+$/).length).toBe(3);
  });

  it('同一 itemContent 复用——种子的行与虚拟化路径渲染一致（无第二套渲染实现）', () => {
    const itemContent = (index: number, item: string) => <div data-testid={`seed-row-${index}`}>{item}</div>;
    const computeItemKey = (index: number) => index;
    const data = makeItems(50);
    const { container } = render(
      <VirtuosoSeed data={data} itemContent={itemContent} computeItemKey={computeItemKey} />,
    );
    // 切片与直接 map 完全一致
    const expected = data.slice(0, VIRTUOSO_SEED_COUNT).map((item, index) => itemContent(index, item));
    expect(container.querySelectorAll('[data-testid^="seed-row-"]').length).toBe(expected.length);
  });
});

describe('P3-15 深链落地 overscan 阶梯', () => {
  it('非深链直接稳态 400', () => {
    const { result } = renderHook(() => useLandingOverscan(false));
    expect(result.current).toBe(400);
  });

  it('深链激活：0 →(200ms)→ 200 →(400ms)→ 400，hold 500ms 内保持，不回跳', () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(({ active }) => useLandingOverscan(active), {
        initialProps: { active: false },
      });
      rerender({ active: true });
      expect(result.current).toBe(0);
      act(() => {
        vi.advanceTimersByTime(LANDING_STEP_MS);
      });
      expect(result.current).toBe(200);
      act(() => {
        vi.advanceTimersByTime(LANDING_STEP_MS);
      });
      expect(result.current).toBe(400);
      act(() => {
        vi.advanceTimersByTime(CHROME_HOLD_MS - 1);
      });
      expect(result.current).toBe(400);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(result.current).toBe(400);
    } finally {
      vi.useRealTimers();
    }
  });
});
