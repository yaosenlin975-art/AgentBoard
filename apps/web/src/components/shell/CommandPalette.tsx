/**
 * 命令面板（P3-16 / B37）：Ctrl/Cmd+K 打开，模糊跳转视图、新建卡、搜索 issue 与知识页。
 *
 * 口径：
 * - 开关走既有 SHORTCUT_EVENT（'palette' 动作由 lib/shortcuts 全局派发，非输入焦点才触发）；
 * - 命令源复用既有层：视图跳转写 navStore；新建卡复用 SHORTCUT_EVENT 'new-issue'（Board 消费）；
 *   issue 搜索复用 endpoints.listIssues（当前工作区，客户端过滤）；知识页复用 /api/knowledge/search；
 * - issue 选中 → navStore.focusIssue（切看板并定位）；知识页选中 → panelStore.openRef（右栏浮窗）；
 * - 过滤自管（shouldFilter=false）：静态命令与 issue 按标题包含匹配，知识页由服务端搜索。
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { useAppStore } from '../../state/appStore';
import { useNavStore, type NavView } from '../../state/navStore';
import { usePanelStore } from '../../state/panelStore';
import { api } from '../../api/client';
import { listIssues } from '../../api/endpoints';
import { SHORTCUT_EVENT, type ShortcutEventDetail } from '../../lib/shortcuts';
import { resolveKnowledgeScope } from '../../lib/knowledgeScope';
import { SMART_CREATE_EVENT } from '../../lib/smartCreateEvents';

/** 每类动态结果最多渲染条数（本地客户端过滤的截断） */
const MAX_DYNAMIC = 8;

const VIEW_LABEL: Record<Exclude<NavView, 'dailyGoalCalendar'>, string> = {
  home: '首页',
  board: '任务看板',
  decisions: '待决策',
  knowledge: '知识库',
  log: '日志',
  guide: '教程',
  chat: '会话',
};

interface KbSearchItem {
  page_id: string;
  title: string;
  snippet?: string;
}

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const workspaceId = useAppStore((s) => s.workspaceId);
  const needle = search.trim().toLowerCase();

  // 开关监听：Ctrl/Cmd+K（shortcuts.ts 派发 'palette' 动作）
  useEffect(() => {
    const onShortcut = (event: Event): void => {
      const action = (event as CustomEvent<ShortcutEventDetail>).detail?.action;
      if (action === 'palette') setOpen((value) => !value);
    };
    window.addEventListener(SHORTCUT_EVENT, onShortcut);
    return () => window.removeEventListener(SHORTCUT_EVENT, onShortcut);
  }, []);
  // 关闭即清搜索词，下次打开从全量命令开始
  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);

  const issues = useQuery({
    queryKey: ['palette-issues', workspaceId],
    queryFn: () => listIssues(workspaceId),
    enabled: open && workspaceId !== null,
    staleTime: 60_000,
  });

  const kbScope = resolveKnowledgeScope(workspaceId !== null);
  const kb = useQuery({
    queryKey: ['palette-kb', workspaceId, needle],
    queryFn: () => {
      const params = new URLSearchParams({ q: search.trim(), scope: kbScope });
      if (kbScope !== 'common' && workspaceId) params.set('workspace_id', workspaceId);
      params.set('limit', String(MAX_DYNAMIC));
      return api.get<KbSearchItem[]>(`/api/knowledge/search?${params}`);
    },
    enabled: open && needle !== '',
    staleTime: 60_000,
  });

  const close = (): void => setOpen(false);
  const jump = (view: NavView): void => {
    close();
    useNavStore.getState().setView(view);
  };
  const newIssue = (): void => {
    close();
    // 新建卡弹窗由 Board 消费 SHORTCUT_EVENT 弹出；先切到看板保证监听已挂载
    useNavStore.getState().setView('board');
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent<ShortcutEventDetail>(SHORTCUT_EVENT, { detail: { action: 'new-issue' } }));
    }, 0);
  };
  const smartCreate = (): void => {
    close();
    window.dispatchEvent(new CustomEvent(SMART_CREATE_EVENT));
  };
  const openIssue = (issueId: string): void => {
    close();
    useNavStore.getState().focusIssue(issueId);
  };
  const openKb = (pageId: string, title: string): void => {
    close();
    usePanelStore.getState().openRef({ kind: 'knowledge', id: pageId, title });
  };

  const matches = (text: string): boolean => text.toLowerCase().includes(needle);
  const issueRows = (issues.data ?? [])
    .filter((issue) => needle === '' || matches(issue.title))
    .slice(0, MAX_DYNAMIC);
  const kbRows = kb.data ?? [];

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="命令面板"
      shouldFilter={false}
      loop
      overlayClassName="fixed inset-0 z-50 bg-black/40"
      contentClassName="fixed left-1/2 top-24 z-50 w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-lg border border-hairline bg-surface-page shadow-xl"
      data-testid="command-palette"
    >
      <Command.Input
        data-testid="palette-input"
        value={search}
        onValueChange={setSearch}
        placeholder="搜索命令、任务、知识页…"
        className="w-full border-b border-hairline bg-transparent px-3 py-2.5 text-sm text-ink outline-none placeholder:text-ink-3"
      />
      <Command.List
        data-testid="palette-list"
        className="max-h-72 overflow-y-auto p-1"
      >
        <Command.Empty data-testid="palette-empty" className="px-3 py-4 text-center text-xs text-ink-3">
          无匹配命令
        </Command.Empty>
        <Command.Group heading="命令" className="text-ink-3 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase">
          {(Object.keys(VIEW_LABEL) as Array<keyof typeof VIEW_LABEL>)
            .filter((view) => needle === '' || matches(VIEW_LABEL[view]))
            .map((view) => (
              <Command.Item
                key={view}
                value={`view-${view}`}
                data-testid={`palette-item-view-${view}`}
                onSelect={() => jump(view)}
                className="flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-sm text-ink data-[selected=true]:bg-accent-soft"
              >
                <span>跳转到 {VIEW_LABEL[view]}</span>
                <span className="text-xs text-ink-3">视图</span>
              </Command.Item>
            ))}
          {needle === '' || matches('新建任务') ? (
            <Command.Item
              value="new-issue"
              data-testid="palette-item-new-issue"
              onSelect={newIssue}
              className="flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-sm text-ink data-[selected=true]:bg-accent-soft"
            >
              <span>新建任务</span>
              <span className="text-xs text-ink-3">命令</span>
            </Command.Item>
          ) : null}
          {needle === '' || matches('智能创建') ? (
            <Command.Item
              value="smart-create"
              data-testid="palette-item-smart-create"
              onSelect={smartCreate}
              className="flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-sm text-ink data-[selected=true]:bg-accent-soft"
            >
              <span>智能创建</span>
              <span className="text-xs text-ink-3">命令</span>
            </Command.Item>
          ) : null}
        </Command.Group>
        {issueRows.length > 0 && (
          <Command.Group heading="任务" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase text-ink-3">
            {issueRows.map((issue) => (
              <Command.Item
                key={issue.id}
                value={`issue-${issue.id}`}
                data-testid={`palette-item-issue-${issue.id}`}
                onSelect={() => openIssue(issue.id)}
                className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-sm text-ink data-[selected=true]:bg-accent-soft"
              >
                <span className="min-w-0 truncate">{issue.title}</span>
                <span className="shrink-0 text-xs text-ink-3">{issue.status}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {kbRows.length > 0 && (
          <Command.Group heading="知识页" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase text-ink-3">
            {kbRows.map((page) => (
              <Command.Item
                key={page.page_id}
                value={`kb-${page.page_id}`}
                data-testid={`palette-item-kb-${page.page_id}`}
                onSelect={() => openKb(page.page_id, page.title)}
                className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-sm text-ink data-[selected=true]:bg-accent-soft"
              >
                <span className="min-w-0 truncate">{page.title}</span>
                <span className="shrink-0 text-xs text-ink-3">知识</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
      </Command.List>
    </Command.Dialog>
  );
}
