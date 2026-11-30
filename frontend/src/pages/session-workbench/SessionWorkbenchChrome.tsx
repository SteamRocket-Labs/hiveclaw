import { runtimeStatusKey, runtimeStatusLabel } from '../agent-detail/runtimeStatus';
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext, useNavigate } from 'react-router-dom';
import {
  IconAdjustmentsHorizontal,
  IconHistory,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react';

import { Avatar } from '../../components/ui';
import { useAuthStore } from '../../stores';
import RosterOpener from '../layout/RosterOpener';
import type { SessionWorkbenchHeaderModel } from './timelineModel';
import { sessionTitleForUser } from './sessionTitlePresentation';
import { PastedCredentialText } from './PastedCredentialNotice';
import { buildNewSessionDraftNavigation } from '../agent-detail/newSessionNavigation';
import { useOpenConversationLiveStatus } from '../agent-detail/useSidebarConversationRefresh';
import type { OpenConversation } from '../../stores/openConversationWaiting';
import './SessionWorkbenchChrome.css';

/** Who the conversation is with. AgentDetail provides it; the header reads it so it needs no request of its own. */
export interface AgentIdentity {
  id: string;
  name: string;
  /** One line of duty, already localized. */
  role: string;
  /** "我的助理" keeps the ink avatar. */
  isAssistant: boolean;
}

export const AgentIdentityContext = createContext<AgentIdentity | null>(null);

function historyTime(session: Record<string, unknown>, locale: string): string {
  const raw = session.last_message_at || session.updated_at || session.created_at;
  if (!raw) return '';
  try {
    return new Date(String(raw)).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

/**
 * A stop-acknowledgement notice describes a run that is still settling. Once
 * the run itself has reached its terminal state (已停止 and friends), the
 * notice is stale and must not linger above the composer (B2). Other notices
 * are untouched.
 */
export function settledRunHidesNotice(
  notice: string | null | undefined,
  runStatus: string | null | undefined,
  stopNoticeText: string,
): boolean {
  if (!notice || notice !== stopNoticeText) return false;
  return ['cancelled', 'canceled', 'stopped', 'failed', 'complete', 'completed'].includes(String(runStatus || ''));
}

export interface SessionHistoryMenuProps {
  /** The bot whose conversations these are; also the new-conversation target. */
  agentId: string;
  /** This bot's conversations, most recent first; existing session rows only. */
  sessions: Array<Record<string, unknown>>;
  loading?: boolean;
  activeSessionId?: string | null;
  /** Management entry (B5): set only for people who can manage this bot. */
  manageHref?: string | null;
  currentUserId?: string | null;
  onRemoveSession?: (sessionId: string) => void;
  /** Starts the draft in place (switches the active conversation at once); without it the menu navigates there. */
  onNewSession?: () => void;
  /** The conversation on screen when it is the member's own: the header publishes the status it shows for it to the sidebar. */
  openConversation?: OpenConversation | null;
}

/** The menu routes between conversations, so it needs a Router; mounted
 * harnesses that render the chat section bare get no menu. */
function SessionHistoryMenuWithRouter(props: SessionHistoryMenuProps) {
  if (!useInRouterContext()) return null;
  return <SessionHistoryMenu {...props} />;
}

function SessionHistoryMenu({ agentId, sessions, loading, activeSessionId, currentUserId, onRemoveSession, onNewSession }: SessionHistoryMenuProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const locale = i18n.language?.startsWith('zh') ? 'zh-CN' : 'en-US';

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div className="swb-history" ref={wrapRef}>
      <button
        type="button"
        className="ui-icon-btn swb-history-trigger"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={t('sessionWorkbench.history', 'History')}
        onClick={() => setOpen((value) => !value)}
        title={t('sessionWorkbench.history', 'History')}
      >
        <IconHistory size={17} stroke={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div className="swb-history-menu" data-testid="session-history-menu">
          <button
            type="button"
            className="swb-history-new"
            onClick={() => {
              setOpen(false);
              if (onNewSession) return onNewSession();
              const request = buildNewSessionDraftNavigation(agentId);
              navigate(request.to, { state: request.state });
            }}
          >
            <IconPlus size={13} stroke={1.8} />
            {t('agent.chat.newSession', 'New Conversation')}
          </button>
          <div className="swb-history-list" role="listbox">
            {loading ? (
              <div className="swb-history-empty">{t('common.loading', 'Loading')}</div>
            ) : sessions.length === 0 ? (
              <div className="swb-history-empty">{t('agent.chat.noSessionsYet', 'No conversations yet.')}</div>
            ) : (
              sessions.map((session) => {
                const id = String(session.id ?? '');
                const isActive = Boolean(activeSessionId) && (id === String(activeSessionId)
                  || String(session.chat_session_id || '') === String(activeSessionId));
                const title = sessionTitleForUser(session, t('agent.chat.session', 'Session'), t('agent.chat.delegation', 'Delegation'), t('assistant.title', 'My Assistant'));
                return (
                  <div key={id} className="swb-history-row">
                  <Link
                    to={`/agents/${agentId}?session_id=${encodeURIComponent(id)}#chat`}
                    role="option"
                    aria-selected={isActive}
                    className={`swb-history-item ${isActive ? 'active' : ''}`}
                    onClick={() => setOpen(false)}
                  >
                    <span className="swb-history-item-title">
                      <PastedCredentialText content={title} />
                    </span>
                    <span className="swb-history-item-meta">{[session.status ? runtimeStatusLabel(session.status, t) : '', historyTime(session, locale)].filter(Boolean).join(' · ')}</span>
                  </Link>
                  {onRemoveSession && currentUserId && String(session.user_id || '') === currentUserId && !session.operator_view && (
                    <button type="button" className="swb-history-remove"
                      aria-label={t('chat.removeNamedSession', 'Remove conversation from list: {{name}}', { name: title })}
                      title={t('chat.removeSession', 'Remove from list')}
                      onClick={() => { setOpen(false); onRemoveSession(id); }}>
                      <IconTrash size={13} stroke={1.8} />
                    </button>
                  )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function SessionWorkbenchHeader({ model, history, manageHref }: {
  model: SessionWorkbenchHeaderModel;
  /** When provided, the header offers this bot's conversations and a fresh one. */
  history?: SessionHistoryMenuProps;
  /** Management entry (B5 review): set only for people who can manage this
   * bot. Local-runtime conversations pass it directly — they have no history
   * menu, but their managers still need the way in. */
  manageHref?: string | null;
}) {
  const { t } = useTranslation();
  const identity = useContext(AgentIdentityContext);
  // v3 header: who you are talking to (avatar, name, one line of duty), the live state, then 历史 and
  // the colleague's settings. The conversation's own title lives in 历史; the model label moved to the composer.
  // Only the five user-visible states are shown (product definition P3); a conversation with no run yet
  // (idle) shows none. 在办 and 等你决定 are the loud ones (chip); finished states stay quiet text.
  const agentId = identity?.id ?? history?.agentId ?? null;
  // A hire card that waits for this member outranks a finished, failed or stopped run: 等你决定, in honey, until they answer
  // it. It never outranks a run that is going (running, streaming, queued): then the colleague is working, not waiting.
  // The card owns its status (it loads the draft under ['hr-creation-draft', agent, draft, viewer]); the header reads that
  // same cached answer, so the two never disagree and no request is made. Without a query client there is nothing to read.
  const client = useContext(QueryClientContext);
  const viewerId = useAuthStore((state) => state.user?.id);
  const hireDraftIds = agentId && model.hireDraftIds?.length ? model.hireDraftIds : null;
  const hasHireCards = hireDraftIds !== null;
  // Stable between renders: it only changes with the client or with whether the conversation has a hire card at all.
  const subscribeDrafts = useCallback((onChange: () => void) => (
    client && hasHireCards ? client.getQueryCache().subscribe(onChange) : () => undefined
  ), [client, hasHireCards]);
  const cardWaiting = useSyncExternalStore(
    subscribeDrafts,
    () => Boolean(client && hireDraftIds?.some((draftId) => (client.getQueryData(
      ['hr-creation-draft', agentId, draftId, viewerId]) as { draft_status?: string } | undefined)?.draft_status === 'awaiting_confirmation')),
    () => false,
  );
  const runIsGoing = model.status === 'running' || model.status === 'streaming' || model.phase === 'queued';
  const status = cardWaiting && !runIsGoing ? 'waiting' : model.status;
  // The sidebar row, the in-flight bar and the in-flight list say what this header says, at the same moment.
  useOpenConversationLiveStatus(client ?? undefined, history?.openConversation, status);
  const showRunStatus = status !== 'idle';
  const working = (status === 'running' || status === 'streaming') && model.phase !== 'queued';
  const waiting = status === 'waiting';
  // The shared label keeps the header, the runtime panel and the run block saying the same word.
  const statusLabel = runtimeStatusLabel(status, t, model.phase);
  const statusTone = waiting ? 'is-wait ui-chip ui-chip-warning' : (working || model.phase === 'queued') ? 'is-run ui-chip' : 'is-quiet';
  // A failed run keeps the guidance its recorded blocker supplied (B6); the generic "review the request" line is gone.
  const guidance = model.guidance || null;
  const managementHref = manageHref ?? history?.manageHref ?? null;
  // The settings page is the colleague's settings in v3 (/agents/:id/settings); without an identity (bare mounts) keep what was passed.
  const settingsHref = managementHref && identity && agentId ? `/agents/${encodeURIComponent(agentId)}/settings` : managementHref;
  const name = identity?.name || model.title || t('agent.chat.newSessionTitle', 'New conversation');
  return (
    <div data-testid="session-workbench-header" className="swb-header">
      <div className="swb-header-title-row">
        <RosterOpener className="swb-header-back" />
        {identity && agentId && (
          <Avatar id={agentId} name={identity.name} tone={identity.isAssistant ? 'ink' : undefined} className="swb-header-avatar" />
        )}
        <div className="swb-header-id">
          <div className="swb-header-name">
            <h2 className="swb-header-title">
              {identity ? name : <PastedCredentialText content={name} />}
            </h2>
            {showRunStatus && (
              <span className={`swb-header-status ${statusTone}`} role="status">
                <span className={`swb-status-dot${working ? ' ui-breathe' : ''}`} data-state={runtimeStatusKey(status)} aria-hidden="true" />
                {statusLabel}
              </span>
            )}
          </div>
          {identity?.role && <span className="swb-header-role" title={identity.role}>{identity.role}</span>}
        </div>
        <div className="swb-header-tools">
          {history && <SessionHistoryMenuWithRouter {...history} />}
          {settingsHref && (
            <Link
              className="ui-icon-btn swb-header-settings"
              to={settingsHref}
              aria-label={identity ? t('v3Shell.colleagueSettings', 'Settings for {{name}}', { name: identity.name }) : t('nav.settings', 'Settings')}
              title={t('nav.settings', 'Settings')}
            >
              <IconAdjustmentsHorizontal size={17} stroke={1.75} aria-hidden="true" />
            </Link>
          )}
        </div>
      </div>
      {guidance && <div className="swb-header-guidance" role="status">{guidance}</div>}
    </div>
  );
}
