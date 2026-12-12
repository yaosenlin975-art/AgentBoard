/**
 * 设置抽屉锚定算法（DRAWER-ANCHOR）：
 * 抽屉不再钉在视口最右边，改为紧贴左侧导航栏右边缘出现，宽度随内容区放宽。
 * 纯函数便于单测：入参是左栏右边缘（视口坐标）与视口宽度，出参是视口坐标下的左偏移与宽度；
 * DOM 层再把视口坐标换算成定位容器（App 里的 relative 布局壳）的相对坐标。
 */

/** 抽屉与左栏之间的水平间距（与详情浮窗同口径） */
export const DRAWER_ANCHOR_GAP = 8;
/** 抽屉与视口右边缘的安全边距（宽度上限按内容区宽度 - 该值） */
export const DRAWER_ANCHOR_MARGIN = 24;
/** 宽度下限：保证设置内容可读 */
export const DRAWER_MIN_WIDTH = 400;
/** 宽度上限：不要顶到右边缘 */
export const DRAWER_MAX_WIDTH = 720;
/** 小于该视口宽度退回既有抽屉行为（挤压 / 整宽覆盖） */
export const DRAWER_ANCHOR_MIN_VIEWPORT = 920;
/** SETTINGS-LAYOUT：设置抽屉宽度占可用面板宽度的比例 */
export const SETTINGS_WIDTH_RATIO = 0.75;
/** SETTINGS-LAYOUT：设置抽屉宽度下限（再窄正文会换行爆炸） */
export const SETTINGS_MIN_WIDTH = 420;
/** SETTINGS-LAYOUT：并排面板可用的最小剩余空间；不足即降级为覆盖式抽屉 */
export const SIDE_PANEL_MIN_AVAILABLE = 360;
/** SETTINGS-LAYOUT：并排面板宽度上下限 */
export const SIDE_PANEL_MIN_WIDTH = 360;
export const SIDE_PANEL_MAX_WIDTH = 480;
/** SETTINGS-LAYOUT：并排面板与视口右边缘的安全边距 */
export const SIDE_PANEL_MARGIN = 24;
/** SETTINGS-LAYOUT：窄于此视口一律降级为覆盖式抽屉 */
export const SIDE_PANEL_MIN_VIEWPORT = 768;

export type DrawerAnchor =
  | { mode: 'legacy' }
  | {
      mode: 'anchored';
      /** 视口坐标下的面板左边缘 = sidebarRight + gap */
      left: number;
      width: number;
    };

/** 按内容区宽度算设置面板基准宽度：clamp(400, min(720, 内容区宽度 - 24)) */
export function drawerPanelWidth(contentWidth: number): number {
  return Math.min(DRAWER_MAX_WIDTH, Math.max(DRAWER_MIN_WIDTH, contentWidth - DRAWER_ANCHOR_MARGIN));
}

/** 设置抽屉宽度：基准宽度的 3/4，下限 420（窄屏正文不被挤碎） */
export function settingsPanelWidth(contentWidth: number): number {
  return Math.max(SETTINGS_MIN_WIDTH, Math.round(drawerPanelWidth(contentWidth) * SETTINGS_WIDTH_RATIO));
}

/**
 * 锚定到左栏右边缘：
 * - <920px：`legacy`，由调用方沿用挤压 / 整宽覆盖两态；
 * - ≥920px：`left = sidebarRight + 8`，设置宽度按内容区自适应，基准上限 720、下限 400，实际下限 420。
 */
export function computeDrawerAnchor(sidebarRight: number, viewportWidth: number): DrawerAnchor {
  if (viewportWidth < DRAWER_ANCHOR_MIN_VIEWPORT) return { mode: 'legacy' };
  const contentWidth = viewportWidth - sidebarRight;
  return {
    mode: 'anchored',
    left: sidebarRight + DRAWER_ANCHOR_GAP,
    width: settingsPanelWidth(contentWidth),
  };
}

export type SidePanelLayout =
  | { mode: 'side'; /** 视口坐标下的面板左边缘 = 锚定面板右边缘 */ left: number; width: number }
  | { mode: 'overlay' };

/** 并排面板宽度：clamp(360, 480, 剩余可用空间) */
export function sidePanelWidth(available: number): number {
  return Math.min(SIDE_PANEL_MAX_WIDTH, Math.max(SIDE_PANEL_MIN_WIDTH, available));
}

/**
 * 并排面板落位：贴在 `anchorRight`（设置抽屉右边缘）右侧、无间隙（hairline 分隔）。
 * 剩余空间（视口 - 锚定右边缘 - 右安全边距）不足 360px 时降级为覆盖式抽屉。
 */
export function computeSidePanel(anchorRight: number, viewportWidth: number): SidePanelLayout {
  if (viewportWidth < SIDE_PANEL_MIN_VIEWPORT) return { mode: 'overlay' };
  const available = viewportWidth - anchorRight - SIDE_PANEL_MARGIN;
  if (available < SIDE_PANEL_MIN_AVAILABLE) return { mode: 'overlay' };
  return { mode: 'side', left: anchorRight, width: sidePanelWidth(available) };
}

/**
 * 0c0ef052：工作区抽屉（WorkspaceSidebarOverlay）高度约束。
 *
 * 抽屉 `absolute top-full` 锚定在侧栏品牌位正下方，真实顶边 = 标题栏（桌面 32px）+ 品牌位高度，
 * 并非视口顶部。旧实现 `max-h-[calc(100dvh-5rem)]` 只从整视口减 80px，未计入这段顶部偏移，
 * 桌面全屏时抽屉底边溢出视口（约 +27px），尾部「已归档」被 window/OS 状态栏遮挡。
 * 改为按真实顶边动态算可用高，并在视口底部留状态栏安全边距。
 */
/** 视口底部为 window/OS 状态栏（任务栏）预留的安全边距（px） */
export const WORKSPACE_DRAWER_BOTTOM_MARGIN = 48;
/** 抽屉顶边与锚点底边之间的间距（与组件 mt-1 同口径，px） */
export const WORKSPACE_DRAWER_TOP_GAP = 4;
/** 视口极矮时的兜底最小高度（内部滚动，保证可用） */
export const WORKSPACE_DRAWER_MIN_HEIGHT = 160;

/**
 * 抽屉最大高度 = 视口高 - 抽屉真实顶边 - 底部安全边距，下限兜底。
 * 不变量：drawerTop + 结果 + BOTTOM_MARGIN ≤ viewportHeight（结果取到兜底下限除外），
 * 即抽屉底边永不越过「视口底 - 状态栏边距」，无论桌面/浏览器、全屏/最大化。
 */
export function workspaceDrawerMaxHeight(drawerTop: number, viewportHeight: number): number {
  const available = viewportHeight - drawerTop - WORKSPACE_DRAWER_BOTTOM_MARGIN;
  return Math.max(WORKSPACE_DRAWER_MIN_HEIGHT, available);
}
