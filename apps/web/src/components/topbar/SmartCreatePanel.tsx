/** 卡 070c09b0：保留智能创建事件入口；不再维护第三套表单。 */
import { useEffect, useState } from 'react';
import { SMART_CREATE_EVENT } from '../../lib/smartCreateEvents';
import { useAppStore } from '../../state/appStore';
import { NewIssueLauncher } from '../newIssue/NewIssueLauncher';

export function SmartCreatePanel() {
  const [open, setOpen] = useState(false);
  const workspaceId = useAppStore((state) => state.workspaceId);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(SMART_CREATE_EVENT, show);
    return () => window.removeEventListener(SMART_CREATE_EVENT, show);
  }, []);
  return <NewIssueLauncher open={open} workspaceId={workspaceId ?? ''} initialMode="smart" allowDispatch onClose={() => setOpen(false)} />;
}
