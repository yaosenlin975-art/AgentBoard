/**
 * 截断才提示的文本（C2）：包一层 truncate 文本；仅当实际溢出（scrollWidth > clientWidth）
 * 时才设 title=完整原文，未溢出无 tooltip。jsdom 不做布局，测试用 Object.defineProperty 伪造。
 */
import { useRef, useState, type ReactNode } from 'react';

/** 溢出判定（模块导出，测试可直接断言口径）；jsdom 下两值恒 0 → 恒不溢出 */
export function isTruncated(el: HTMLElement): boolean {
  return el.scrollWidth > el.clientWidth;
}

export function TruncatedTooltip({ children, className = '' }: { children: ReactNode; className?: string }) {
  const elRef = useRef<HTMLElement | null>(null);
  const [title, setTitle] = useState<string | null>(null);

  /** hover/focus 时按实时布局判定；无溢出清 title（窄→宽窗口变化也正确） */
  const probe = (): void => {
    const el = elRef.current;
    if (el === null) return;
    setTitle(isTruncated(el) ? el.textContent : null);
  };
  const clear = (): void => setTitle(null);

  return (
    <span
      ref={elRef}
      className={`truncate ${className}`}
      title={title ?? undefined}
      onMouseEnter={probe}
      onFocus={probe}
      onMouseLeave={clear}
      onBlur={clear}
    >
      {children}
    </span>
  );
}
