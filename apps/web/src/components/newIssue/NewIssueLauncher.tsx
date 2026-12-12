/** 卡 070c09b0：所有普通建单入口的单一出口。桌面直接开独立窗；浏览器复用同一表单。 */
import { useEffect, useRef, useState } from 'react';
import { NewIssueDialog, type NewIssueDialogProps } from '../topbar/NewIssueDialog';

export function NewIssueLauncher(props: NewIssueDialogProps) {
  const { open, onClose, workspaceId, parentIssueId, parentIssueTitle, initialMode, allowDispatch } = props;
  const native = (window as unknown as { __TAURI_INTERNALS__?: { invoke: (command: string, args: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open || !native) return;
    let active = true;
    setError(null);
    void native.invoke('open_new_issue_window', { request: {
      workspaceId, parentIssueId: parentIssueId ?? null, parentIssueTitle: parentIssueTitle ?? null,
      mode: initialMode ?? 'manual', allowDispatch: allowDispatch ?? false,
    } }).then(() => { if (active) close.current(); }).catch((err: unknown) => {
      if (active) setError(`无法打开独立新建任务窗口：${err instanceof Error ? err.message : String(err)}`);
    });
    return () => { active = false; };
  }, [open, workspaceId, parentIssueId, parentIssueTitle, initialMode, allowDispatch, attempt]);
  if (!native) return <NewIssueDialog {...props} />;
  if (!open || !error) return null;
  return <div role="alert" className="fixed bottom-4 right-4 z-[70] rounded border border-hairline bg-surface-card p-3 text-sm text-ink">
    {error}<button type="button" onClick={() => setAttempt((value) => value + 1)} className="ml-3 text-accent">重试</button>
    <button type="button" onClick={onClose} className="ml-3">关闭</button>
  </div>;
}
