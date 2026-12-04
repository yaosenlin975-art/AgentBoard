/**
 * 多卡草稿的共享实现：draft.cards[] → 可编辑卡片 → 逐张创建（MULTI-DRAFT）。
 * NewIssueDialog 与 capture 浮窗共用，避免两处复制逐张取消/创建/结果区逻辑。
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Priority } from '@agentboard/shared';
import { createIssue } from '../api/endpoints';
import type { DraftCard } from './smartDraft';
import { BUTTON_PRIMARY } from '../components/ui/buttonStyles';

const inputCls =
  'w-full rounded border border-hairline bg-surface-card px-2 py-1.5 text-sm text-ink outline-none transition-colors duration-150 focus:border-accent motion-reduce:transition-none';

interface CardResult {
  localId: string;
  title: string;
  ok: boolean;
  error?: string;
}

export interface DraftCardsOptions {
  workspaceId: string;
  priority: Priority;
  attachmentIds?: string[];
  onAllCreated?: () => void;
  onNotice?: (message: string) => void;
  /** 创建成功后回传新任务 id（用于「创建并派发」；无此需求时不传） */
  onIssuesCreated?: (issueIds: string[]) => void;
}

export interface DraftCardsController {
  cards: DraftCard[] | null;
  canceled: string[];
  results: { ok: number; fail: number; rows: CardResult[] } | null;
  creating: boolean;
  remainingCount: number;
  start: (cards: DraftCard[]) => void;
  clear: () => void;
  setTitle: (localId: string, title: string) => void;
  setDescription: (localId: string, description: string) => void;
  toggleCancel: (localId: string) => void;
  createCards: () => Promise<void>;
}

export function useDraftCards(options: DraftCardsOptions): DraftCardsController {
  const queryClient = useQueryClient();
  const [cards, setCards] = useState<DraftCard[] | null>(null);
  const [canceled, setCanceled] = useState<string[]>([]);
  const [results, setResults] = useState<DraftCardsController['results']>(null);
  const [creating, setCreating] = useState(false);

  const start = (next: DraftCard[]): void => {
    setCards(next.map((card) => ({ ...card })));
    setCanceled([]);
    setResults(null);
  };

  const clear = (): void => {
    setCards(null);
    setCanceled([]);
    setResults(null);
  };

  const patch = (localId: string, field: 'title' | 'description', value: string): void => {
    setCards((current) =>
      current === null ? current : current.map((card) => (card.localId === localId ? { ...card, [field]: value } : card)),
    );
  };

  const toggleCancel = (localId: string): void => {
    setCanceled((current) => (current.includes(localId) ? current.filter((id) => id !== localId) : [...current, localId]));
  };

  const createCards = async (): Promise<void> => {
    if (cards === null || creating) return;
    const chosen = cards.filter((card) => !canceled.includes(card.localId) && card.title.trim() !== '');
    if (chosen.length === 0) {
      options.onNotice?.('没有可创建的卡（已全部取消或标题为空）');
      return;
    }
    setCreating(true);
    const rows: CardResult[] = [];
    const createdIds: string[] = [];
    for (const card of chosen) {
      try {
        const created = await createIssue(
          {
            workspace_id: options.workspaceId,
            title: card.title.trim(),
            description: card.description,
            priority: options.priority,
            labels: card.labels,
            attachment_ids: options.attachmentIds ?? [],
          },
          { idempotencyKey: crypto.randomUUID() },
        );
        createdIds.push(created.id);
        rows.push({ localId: card.localId, title: card.title.trim(), ok: true });
      } catch (e) {
        rows.push({ localId: card.localId, title: card.title.trim(), ok: false, error: e instanceof Error ? e.message : '创建失败' });
      }
    }
    const okCount = rows.filter((row) => row.ok).length;
    const failCount = rows.length - okCount;
    setResults({ ok: okCount, fail: failCount, rows });
    setCreating(false);
    await queryClient.invalidateQueries({ queryKey: ['issues', options.workspaceId] });
    if (createdIds.length > 0) options.onIssuesCreated?.(createdIds);
    const okIds = rows.filter((row) => row.ok).map((row) => row.localId);
    const rest = (cards ?? []).filter((card) => !okIds.includes(card.localId));
    setCards(rest.length > 0 ? rest : null);
    if (failCount === 0) options.onAllCreated?.();
  };

  const remainingCount = cards === null ? 0 : cards.filter((card) => !canceled.includes(card.localId) && card.title.trim() !== '').length;
  return {
    cards,
    canceled,
    results,
    creating,
    remainingCount,
    start,
    clear,
    setTitle: (localId, title) => patch(localId, 'title', title),
    setDescription: (localId, description) => patch(localId, 'description', description),
    toggleCancel,
    createCards,
  };
}

export function DraftCardsEditor({ controller }: { controller: DraftCardsController }) {
  const { cards, canceled, results, creating, remainingCount } = controller;
  if (cards === null) return null;
  return (
    <div data-testid="draft-cards" className="space-y-2 rounded-lg border border-hairline bg-surface-card p-2">
      <p className="text-xs text-ink-3">
        已按需求分条生成 {cards.length} 张草稿卡（1 条需求 1 张）：可逐张改标题/正文，勾「不创建」可跳过。
      </p>
      {cards.map((card, index) => {
        const isCanceled = canceled.includes(card.localId);
        return (
          <div
            key={card.localId}
            data-testid={`draft-card-${card.localId}`}
            data-canceled={isCanceled ? 'true' : 'false'}
            className={`space-y-1 rounded-md border border-hairline p-2 ${isCanceled ? 'opacity-50' : ''}`}
          >
            <input
              data-testid={`draft-card-title-${card.localId}`}
              aria-label={`第 ${index + 1} 张卡片标题`}
              value={card.title}
              onChange={(event) => controller.setTitle(card.localId, event.target.value)}
              className={inputCls}
            />
            <textarea
              data-testid={`draft-card-description-${card.localId}`}
              aria-label={`第 ${index + 1} 张卡片描述`}
              rows={3}
              value={card.description}
              onChange={(event) => controller.setDescription(card.localId, event.target.value)}
              className={inputCls}
            />
            <label className="flex items-center gap-1.5 text-xs text-ink-2">
              <input
                type="checkbox"
                data-testid={`draft-card-cancel-${card.localId}`}
                checked={isCanceled}
                onChange={() => controller.toggleCancel(card.localId)}
              />
              不创建这张
            </label>
            {card.warnings.length > 0 && (
              <p className="text-[11px] text-ink-3">{card.warnings.join('；')}</p>
            )}
          </div>
        );
      })}
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="draft-cards-create"
          onClick={() => void controller.createCards()}
          disabled={creating}
          className={BUTTON_PRIMARY}
        >
          创建 {remainingCount} 张
        </button>
        {results !== null && (
          <p data-testid="draft-cards-result" role="status" className="text-xs text-ink-2">
            成功 {results.ok} / 失败 {results.fail}
            {results.fail > 0 && `（${results.rows.filter((row) => !row.ok).map((row) => `${row.title}：${row.error ?? '失败'}`).join('；')}）`}
          </p>
        )}
      </div>
    </div>
  );
}
