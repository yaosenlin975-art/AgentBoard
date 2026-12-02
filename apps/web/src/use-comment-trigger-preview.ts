/**
 * P1-6（卡 4b436266）：发送前 trigger preview——草稿 debounce 300ms 后查询服务端收件人判定
 * （服务端与写路径共用同一判定函数，防 MUL-3375 式 preview/实际漂移）。
 * 空草稿或 /note（与 isNoteComment 同口径）不查询，chips 不渲染。
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TriggerPreviewRecipient } from '@agentboard/shared';
import { previewIssueCommentTriggers } from './api/endpoints';

export const TRIGGER_PREVIEW_DEBOUNCE_MS = 300;

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** 空草稿或首 token 为 /note → 不触发（与服务端 isNoteComment 同口径） */
export function isPreviewSkippable(content: string): boolean {
  const firstToken = content.trimStart().split(/\s/, 1)[0] ?? '';
  return firstToken === '' || firstToken.toLowerCase() === '/note';
}

export function useCommentTriggerPreview(issueId: string, content: string): TriggerPreviewRecipient[] | undefined {
  const debounced = useDebouncedValue(content, TRIGGER_PREVIEW_DEBOUNCE_MS);
  // content 门控：/note 或清空时立刻隐藏 chips；debounced 门控：输入后 300ms 窗口内不发空草稿请求
  const enabled = !isPreviewSkippable(content) && !isPreviewSkippable(debounced);
  const { data } = useQuery({
    queryKey: ['trigger-preview', issueId, debounced],
    queryFn: () => previewIssueCommentTriggers(issueId, { content: debounced }),
    enabled,
  });
  return enabled ? data?.recipients : undefined;
}
