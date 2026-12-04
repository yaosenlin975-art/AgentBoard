/**
 * SMART-CREATE-PANEL（73319181）：独立智能创建面板。
 * 流程：需求文本 → 生成可编辑草稿卡 → 默认只创建；「创建并派发」必须二次确认。
 * 复用 requestDraft / useDraftCards / DraftCardsEditor；不新增服务端接口。
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Priority } from '@agentboard/shared';
import { api } from '../../api/client';
import { dispatchIssue } from '../../api/endpoints';
import { useAppStore } from '../../state/appStore';
import {
  ADAPTER_LABEL,
  DRAFT_ADAPTERS,
  DraftAbortError,
  DraftError,
  requestDraft,
  type DraftAdapter,
  type IssueDraft,
} from '../../lib/smartDraft';
import { SMART_CREATE_EVENT } from '../../lib/smartCreateEvents';
import { DraftCardsEditor, useDraftCards } from '../../lib/draftCards';
import { Modal } from '../ui/Modal';
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from '../ui/buttonStyles';

const inputCls =
  'w-full rounded border border-hairline bg-surface-card px-2 py-1.5 text-sm text-ink outline-none transition-colors duration-150 focus:border-accent motion-reduce:transition-none';
const PRIORITIES: readonly Priority[] = ['低', '中', '高'];
const PRIORITY_LABEL: Record<Priority, string> = { 低: '低', 中: '中', 高: '高' };

interface CliStatus {
  id: string;
  installed: boolean;
  version: string | null;
}

function describeDraftError(error: unknown, adapter: DraftAdapter): string {
  if (error instanceof DraftAbortError) return '已取消生成';
  if (error instanceof DraftError) {
    return `执行方式「${ADAPTER_LABEL[adapter]}」生成失败（${error.code || `HTTP ${error.status}`}）：${error.message}。需求原文已保留。`;
  }
  return `生成草稿失败：${error instanceof Error ? error.message : '未知原因'}。需求原文已保留。`;
}

export function SmartCreatePanel() {
  const workspaceId = useAppStore((s) => s.workspaceId);
  const [open, setOpen] = useState(false);
  const [requirement, setRequirement] = useState('');
  const [adapter, setAdapter] = useState<DraftAdapter>('codex');
  const [priority, setPriority] = useState<Priority>('中');
  const [draft, setDraft] = useState<IssueDraft | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const dispatchRef = useRef(false);

  useEffect(() => {
    const onOpen = (): void => setOpen(true);
    window.addEventListener(SMART_CREATE_EVENT, onOpen);
    return () => window.removeEventListener(SMART_CREATE_EVENT, onOpen);
  }, []);

  const clis = useQuery({
    queryKey: ['smart-create-clis'],
    queryFn: () => api.get<CliStatus[]>('/api/clis'),
    enabled: open,
    staleTime: 60_000,
  });

  const cards = useDraftCards({
    workspaceId: workspaceId ?? '',
    priority,
    onNotice: setNotice,
    onIssuesCreated: (ids) => {
      if (!dispatchRef.current) return;
      dispatchRef.current = false;
      void (async () => {
        const prompt = requirement.trim();
        const failed: string[] = [];
        for (const id of ids) {
          try {
            await dispatchIssue(id, { cli: adapter, prompt, workspace_id: workspaceId ?? undefined });
          } catch {
            failed.push(id);
          }
        }
        setNotice(failed.length === 0
          ? `已创建并派发 ${ids.length} 张任务。`
          : `已创建 ${ids.length} 张任务，其中 ${failed.length} 张派发失败。`);
      })();
    },
  });

  const close = (): void => {
    abortRef.current?.abort();
    abortRef.current = null;
    setOpen(false);
    setGenerating(false);
  };

  const generate = async (): Promise<void> => {
    const text = requirement.trim();
    if (text === '' || workspaceId === null) return;
    setError(null);
    setNotice(null);
    setDraft(null);
    cards.clear();
    setGenerating(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const next = await requestDraft({ workspace_id: workspaceId, requirement: text, adapter }, { signal: controller.signal });
      setDraft(next);
      cards.start(next.cards);
    } catch (e) {
      setError(describeDraftError(e, adapter));
    } finally {
      abortRef.current = null;
      setGenerating(false);
    }
  };

  const cancelGenerate = (): void => {
    abortRef.current?.abort();
  };

  const createAndDispatch = async (): Promise<void> => {
    const count = cards.remainingCount;
    if (count === 0 || cards.creating) return;
    const ok = window.confirm(`将创建 ${count} 张任务并立即派发给「${ADAPTER_LABEL[adapter]}」，确认继续？`);
    if (!ok) return;
    setError(null);
    setNotice(null);
    dispatchRef.current = true;
    await cards.createCards();
  };

  const installed = (id: string): boolean => clis.data?.find((cli) => cli.id === id)?.installed ?? false;

  return (
    <Modal open={open} title="智能创建任务" onClose={close} size="lg" scrollable>
      <div className="space-y-3" data-testid="smart-create-panel">
        {workspaceId === null && (
          <p role="alert" data-testid="smart-create-no-workspace" className="text-sm text-red-600 dark:text-red-400">
            请先选择工作空间。
          </p>
        )}
        <label className="block space-y-1">
          <span className="text-xs text-ink-2">需求描述</span>
          <textarea
            data-testid="smart-create-requirement"
            aria-label="需求描述"
            rows={5}
            value={requirement}
            onChange={(event) => setRequirement(event.target.value)}
            placeholder="把要做的事写清楚：目标、范围、验收标准…"
            className={inputCls}
          />
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1">
            <span className="block text-xs text-ink-2">执行方式</span>
            <select
              data-testid="smart-create-adapter"
              aria-label="执行方式"
              value={adapter}
              onChange={(event) => setAdapter(event.target.value as DraftAdapter)}
              className={inputCls}
            >
              {DRAFT_ADAPTERS.map((id) => (
                <option key={id} value={id} disabled={clis.data !== undefined && !installed(id)}>
                  {ADAPTER_LABEL[id]}
                  {clis.data !== undefined && !installed(id) ? '（本机不可用）' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-xs text-ink-2">优先级</span>
            <select
              data-testid="smart-create-priority"
              aria-label="优先级"
              value={priority}
              onChange={(event) => setPriority(event.target.value as Priority)}
              className={inputCls}
            >
              {PRIORITIES.map((value) => (
                <option key={value} value={value}>{PRIORITY_LABEL[value]}</option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="smart-create-generate"
              disabled={generating || requirement.trim() === '' || workspaceId === null}
              onClick={() => void generate()}
              className={BUTTON_PRIMARY}
            >
              {generating ? '生成中…' : '生成草稿'}
            </button>
            {generating && (
              <button type="button" data-testid="smart-create-cancel" onClick={cancelGenerate} className={BUTTON_SECONDARY}>
                取消生成
              </button>
            )}
          </div>
        </div>
        {error !== null && <p role="alert" data-testid="smart-create-error" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        {notice !== null && <p role="status" data-testid="smart-create-notice" className="text-sm text-ink-2">{notice}</p>}
        {draft !== null && (
          <div data-testid="smart-create-draft" className="space-y-2">
            <p className="text-xs text-ink-3">
              草稿会话：{draft.sessionReused ? '复用已有会话' : '新建会话'}
              {draft.sessionTurn !== null ? ` · 第 ${draft.sessionTurn} 轮` : ''}
              {draft.warnings.length > 0 ? ` · ${draft.warnings.join('；')}` : ''}
            </p>
            <DraftCardsEditor controller={cards} />
            <button
              type="button"
              data-testid="smart-create-dispatch"
              disabled={cards.remainingCount === 0 || cards.creating}
              onClick={() => void createAndDispatch()}
              className={BUTTON_SECONDARY}
            >
              创建并派发 {cards.remainingCount} 张（需确认）
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
