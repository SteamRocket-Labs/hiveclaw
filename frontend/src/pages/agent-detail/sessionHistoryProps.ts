import type { SessionHistoryMenuProps } from '../session-workbench/SessionWorkbenchChrome';
import { ownOpenConversation } from '../../stores/openConversationWaiting';

/**
 * 历史 (B3): the bot's own conversations live behind one header entry; the app sidebar no longer lists sessions.
 * The merged mine+groups list can name a row twice — keep the first. 设置 (B5): the one management entry, for
 * people who can already manage this bot.
 */
export function buildSessionHistoryProps(input: {
  agentId: string;
  sessions: any[];
  loading: boolean;
  activeSession: any;
  headerStatus: string;
  currentUserId: string | null;
  onRemoveSession?: (sessionId: string) => void;
  onNewSession: () => void;
  canManage: boolean;
}): SessionHistoryMenuProps {
  const activeSessionId = input.activeSession?.id ? String(input.activeSession.id) : null;
  return {
    agentId: input.agentId,
    sessions: input.sessions.filter((session, index) => (
      !session.is_draft && input.sessions.findIndex((other) => String(other?.id) === String(session.id)) === index
    )).map((session) => String(session.id) === activeSessionId
      ? { ...session, status: input.headerStatus === 'idle' ? null : input.headerStatus } : session),
    loading: input.loading,
    activeSessionId,
    currentUserId: input.currentUserId,
    onRemoveSession: input.onRemoveSession,
    onNewSession: input.onNewSession,
    openConversation: ownOpenConversation(input.activeSession),
    manageHref: input.canManage ? `/agents/${input.agentId}?manage=true#status` : null,
  };
}
