/**
 * 右侧面板视图状态：detail / ref 互斥，可整体收起（rightOpen）。
 * openDetail/openRef 只切换视图并展开，不重置另一视图的数据：
 * 视图组件各持 react-query 缓存，往返切换不丢选中 issue。
 * 聊天移除（W2）：chat 视图/会话选择/未读计数/聊天草稿已整体删除；
 * 旧 `agentboard.panel` 快照里的这些字段不再恢复（视图意图本就不持久化，见 PANEL-VIEW-BUG）。
 */
import { create } from 'zustand';

/** 面板视图：detail（任务详情）/ ref（知识/日志软链接浮窗） */
export type PanelView = 'detail' | 'ref';

/** 软链接浮窗目标（MD-LINKS）：知识页或日志详情，只带定位信息，正文由 RefPanel 自己拉取 */
export interface RefPanelTarget {
  kind: 'knowledge' | 'log';
  id: string;
  title: string;
}

interface PanelState {
  view: PanelView | null;
  issueId: string | null;
  /** 软链接浮窗目标（MD-LINKS），仅 view==='ref' 时有意义 */
  refPanel: RefPanelTarget | null;
  /** 右侧面板是否展开（收起保留 view/issueId，展开按钮恢复） */
  rightOpen: boolean;
  /** 打开任务详情并展开右侧 */
  openDetail: (issueId: string) => void;
  /** 打开知识/日志软链接浮窗（MD-LINKS）并展开右侧；详情已开时与之并存，不替换详情 */
  openRef: (target: RefPanelTarget) => void;
  /** 只关闭引用浮窗：详情视图下保留详情，ref 视图下等同整体收起 */
  closeRef: () => void;
  /** 收起右侧面板（数据保留） */
  closeRight: () => void;
  /** 关闭浮窗并清空视图意图（view/issueId 归零） */
  clearView: () => void;
}

export const usePanelStore = create<PanelState>()((set) => ({
  view: null,
  issueId: null,
  refPanel: null,
  rightOpen: false,
  openDetail: (issueId) => set({ view: 'detail', issueId, refPanel: null, rightOpen: true }),
  openRef: (target) =>
    set((s) =>
      // MD-LINKS-FIX：详情开着时知识/日志浮窗独立并存，不清 issueId、不切 view；
      // 没有详情时才退回「右侧单浮窗」的 ref 视图语义。
      s.view === 'detail'
        ? { refPanel: target, rightOpen: true }
        : { view: 'ref', refPanel: target, issueId: null, rightOpen: true },
    ),
  closeRef: () =>
    set((s) =>
      s.view === 'ref'
        ? { view: null, issueId: null, refPanel: null, rightOpen: false }
        : { refPanel: null },
    ),
  closeRight: () => set({ rightOpen: false }),
  clearView: () => set({ view: null, issueId: null, refPanel: null, rightOpen: false }),
}));
