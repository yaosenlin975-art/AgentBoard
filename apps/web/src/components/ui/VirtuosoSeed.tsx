/** 虚拟化首帧种子：Virtuoso 尚未挂上滚动容器时，先平铺真实行切片防白闪。 */
import { Fragment, type Key, type ReactNode } from 'react';

/**
 * 首帧种子的行数上限；交给 Virtuoso 时也作为 initialItemCount。
 * 一屏左右足以在路由回位重挂时填满视口；真实 Virtuoso 下一帧裁剪到实测窗口。
 */
export const VIRTUOSO_SEED_COUNT = 30;

export function VirtuosoSeed<T>({
  data,
  itemContent,
  computeItemKey,
  count = VIRTUOSO_SEED_COUNT,
}: {
  data: T[];
  itemContent: (index: number, item: T) => ReactNode;
  computeItemKey: (index: number, item: T) => Key;
  count?: number;
}) {
  const seeded = data.slice(0, count);
  return (
    <>
      {seeded.map((item, index) => (
        <Fragment key={computeItemKey(index, item)}>
          {itemContent(index, item)}
        </Fragment>
      ))}
    </>
  );
}
