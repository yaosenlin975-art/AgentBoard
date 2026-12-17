/**
 * 97f31c82：项目文档一等卡详情。
 *
 * 项目文档（服务端 source_kind==='project_doc'）与 managed 知识卡共用知识库界面，但读写走
 * 文件事实源接口：读 GET /api/knowledge/sources/detail，写 PUT 同路径（mtime CAS）。
 * 绝不能调用 managed 的 /api/knowledge/pages/:id 写接口——那会绕过文件事实源。
 *
 * 两个入口复用同一组件，只靠 detailTestId 区分测试 id 前缀：
 * - 列表/星图/深链选中的项目文档 → knowledge-project-doc-detail
 * - 「项目文档」tab（docs+root 全部来源）→ knowledge-docs-detail
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { MarkdownView } from '../../lib/markdown';
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from '../ui/buttonStyles';
import { Skeleton } from '../ui/Skeleton';
import { OpenPathButton } from './KnowledgePageDetail';

interface DocSource {
  id: string;
  origin?: 'docs' | 'root';
  rel_path: string;
  title: string;
  bytes: number;
  mtime_ms: number;
  content_hash: string;
}

/** e8d88b68：docs 来源相对 Docs/，root 来源相对工作区根；「打开」按钮需要工作区根相对路径 */
function docWorkspaceRelPath(doc: { origin?: 'docs' | 'root'; rel_path: string }): string {
  return doc.origin === 'root' ? doc.rel_path : `Docs/${doc.rel_path}`;
}

export function ProjectDocDetail({
  docId,
  workspaceId,
  detailTestId = 'knowledge-project-doc-detail',
  onChanged,
}: {
  docId: string;
  workspaceId: string | null;
  /** 测试 id 前缀：详情根 / -skeleton / -meta；编辑相关见 actionTestId */
  detailTestId?: string;
  /** 保存成功后通知宿主刷新列表（knowledge.changed 之外的主动失效） */
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  // 「项目文档」tab 的历史 id 是 knowledge-docs-edit/-editor/-save/-cancel（不带 -detail）
  const actionTestId = detailTestId.endsWith('-detail') ? detailTestId.slice(0, -'-detail'.length) : detailTestId;
  const detailKey = ['knowledge-docs-detail', workspaceId, docId] as const;
  const detail = useQuery({
    queryKey: detailKey,
    enabled: workspaceId !== null,
    queryFn: async () => {
      const params = new URLSearchParams({ workspace_id: workspaceId!, id: docId });
      return api.get<{ source: DocSource; body_md: string }>(`/api/knowledge/sources/detail?${params}`);
    },
  });
  const [draft, setDraft] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (input: { body_md: string; expected_mtime_ms: number }) => {
      return api.put<DocSource>('/api/knowledge/sources/detail', { workspace_id: workspaceId!, id: docId, ...input });
    },
    onSuccess: (saved, input) => {
      setDraft(null);
      queryClient.setQueryData<{ source: DocSource; body_md: string }>(detailKey, (old) =>
        old === undefined ? old : { source: saved, body_md: input.body_md });
      void queryClient.invalidateQueries({ queryKey: ['knowledge-docs'] });
      void queryClient.invalidateQueries({ queryKey: ['knowledge'] });
      onChanged?.();
    },
  });

  return (
    <div
      data-testid={detailTestId}
      className="min-h-0 min-w-0 flex-1 rounded-lg border border-hairline bg-surface-card px-5 py-4 lg:h-full lg:overflow-y-auto"
    >
      {workspaceId === null
        ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">未选择工作区，无法读取项目文档。</p>
        : <>
          {detail.isPending && <Skeleton testId={`${detailTestId}-skeleton`} rows={4} />}
          {detail.isError && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{detail.error.message}</p>}
          {detail.data && <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="truncate text-base font-medium text-ink">{detail.data.source.title}</h2>
                <p data-testid={`${detailTestId}-meta`} className="mt-1 truncate font-mono text-xs text-ink-3">{docWorkspaceRelPath(detail.data.source)}</p>
              </div>
              {/* 复用既有「打开」按钮（POST /api/knowledge/files/open，路径相对工作区根） */}
              <OpenPathButton workspaceId={workspaceId} target={{ path: docWorkspaceRelPath(detail.data.source), line: null }} copyPath={docWorkspaceRelPath(detail.data.source)} />
            </div>
            <div className="mt-3"><MarkdownView>{detail.data.body_md}</MarkdownView></div>
            {draft === null
              ? <button type="button" data-testid={`${actionTestId}-edit`} className={`${BUTTON_SECONDARY} mt-3`} onClick={() => setDraft(detail.data!.body_md)}>编辑文档</button>
              : <div className="mt-3 space-y-2">
                  <textarea
                    data-testid={`${actionTestId}-editor`}
                    aria-label="文档编辑"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    className="h-64 w-full resize-y rounded-md border border-hairline bg-surface-page px-2 py-1.5 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                  <div className="flex items-center gap-2">
                    <button type="button" data-testid={`${actionTestId}-save`} className={BUTTON_PRIMARY} disabled={save.isPending} onClick={() => save.mutate({ body_md: draft, expected_mtime_ms: detail.data!.source.mtime_ms })}>保存</button>
                    <button type="button" data-testid={`${actionTestId}-cancel`} className={BUTTON_SECONDARY} onClick={() => setDraft(null)}>取消</button>
                    {save.isError && <span role="alert" className="text-xs text-red-600 dark:text-red-400">{save.error.message}</span>}
                  </div>
                </div>}
          </>}
        </>}
    </div>
  );
}
