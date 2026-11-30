import React from 'react';
import { useTranslation } from 'react-i18next';

import type { SessionWorkbench } from '../../api/domains/ccParity';
import { useAuthStore } from '../../stores';
import { buildSessionRightPanelModel, type SessionWorkbenchStatus } from '../session-workbench/timelineModel';
import type { AgentChatMessage } from './chatRuntime';
import { memberWaitersOf } from './SessionRuntimePanel';
import './v3Cards.css';

// The backend names a blocker's owner only when it is an administrator (session_control_plane._runtime_task_user_blocker); such a wait is not the member's to answer.
const ADMIN_OWNERS = new Set(['company_admin', 'platform_admin']);
// Some runs store their session id as a compact UUID (no dashes), so compare without them.
const sameSession = (a: unknown, b: unknown) => String(a ?? '').replace(/-/g, '').toLowerCase() === String(b ?? '').replace(/-/g, '').toLowerCase();

/**
 * With 显示详细过程 off the runtime rail is not mounted, and with it went the member's way into a delegated
 * colleague's conversation that is waiting for them. One honey line per such conversation, one click into it: the
 * rail's own waiters (memberWaitersOf) and the rail's own handler (onSelectSession). Only waits that are the member's to
 * answer, in conversations handed to another colleague (the rail's team and delegation segments), are listed: not a
 * budget approval or a reconciliation an administrator decides, not a workflow, background or run item that merely has a child session, and never the
 * conversation on screen (its own run carries this session as its child session, and its approval card is already in view).
 */
export default function MemberWaiterLines({ messages, sessionWorkbench, activeSession, activeRunStatus, activeRunId, presentationStatus, onSelectSession }: {
  messages: AgentChatMessage[];
  sessionWorkbench: SessionWorkbench | Record<string, unknown> | null;
  activeSession: Record<string, unknown> | null;
  activeRunStatus?: string | null;
  activeRunId?: string | null;
  presentationStatus?: SessionWorkbenchStatus | null;
  onSelectSession?: (sessionId: string) => void;
}) {
  const { t } = useTranslation();
  const browserUserId = useAuthStore((state) => state.user?.id);
  const waiters = React.useMemo(() => memberWaitersOf(
    buildSessionRightPanelModel({ messages, sessionWorkbench, activeSession, activeRunStatus, activeRunId, presentationStatus }).runtimeConsole.waiters,
    messages, browserUserId,
  ).filter((waiter) => (waiter.segment === 'a2a' || waiter.segment === 'team') && waiter.enterable && waiter.childSessionId
    && !sameSession(waiter.childSessionId, activeSession?.id) && !ADMIN_OWNERS.has(waiter.userBlocker?.owner ?? '')),
  [messages, sessionWorkbench, activeSession, activeRunStatus, activeRunId, presentationStatus, browserUserId]);
  if (!onSelectSession || waiters.length === 0) return null;
  return (
    <div className="v3c-waiters" data-testid="member-waiters">
      {waiters.map((waiter) => (
        <button key={`${waiter.segment}:${waiter.id}`} type="button" className="v3c-waiter" data-testid="member-waiter"
          onClick={() => onSelectSession(waiter.childSessionId!)}>
          <i className="v3-dot is-honey" aria-hidden="true" />
          {t('v3Cards.waiter.line', '{{name}} is waiting for you', {
            name: waiter.colleagueName || t('v3Cards.waiter.someone', 'A colleague'),
          })}
        </button>
      ))}
    </div>
  );
}
