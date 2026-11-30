/** One live fact the open conversation shares with the sidebar, the in-flight bar and the in-flight list (Zustand, like the other stores). */

import { create } from 'zustand';
import type { SidebarConversation } from '../api/domains/chat';
import { isDraftHumanChatSession } from '../pages/agent-detail/chatRuntime';

/** Which colleague's conversation the member has open, as the sidebar names it. */
export interface OpenConversation {
  agentId: string;
  sessionId: string;
}

/**
 * The open conversation, if it is the member's own direct conversation. Only the server can say it is the member's:
 * `is_current_user_session` (chat_sessions._session_view_flags). A placeholder AgentDetail builds before the session is fetched, a
 * group conversation, an operator view and a draft the client made before the server has a conversation (`is_draft`, a `draft:` id)
 * name no row of this member's sidebar.
 */
export function ownOpenConversation(
  session: { id?: unknown; agent_id?: unknown; is_current_user_session?: boolean; audience_kind?: string; operator_view?: boolean } | null | undefined,
): OpenConversation | null {
  if (!session?.id || !session.agent_id || session.is_current_user_session !== true
    || session.audience_kind === 'group' || session.operator_view
    || isDraftHumanChatSession(session)) return null;
  return { agentId: String(session.agent_id), sessionId: String(session.id) };
}

/** What the open conversation says about itself, in the words of the sidebar row ('finished' is a row with no state). */
export type OpenConversationLiveStatus = 'running' | 'waiting' | 'failed' | 'finished';

export interface OpenConversationLive extends OpenConversation {
  status: OpenConversationLiveStatus;
}

/**
 * The state the conversation header shows, as the sidebar row, the in-flight bar and the in-flight list say it. `idle` is
 * not a statement: it is also what the header says before the conversation has loaded, so it publishes nothing.
 */
export function liveStatusOfHeader(status: string): OpenConversationLiveStatus | null {
  if (status === 'waiting') return 'waiting';
  if (status === 'running' || status === 'streaming') return 'running';
  if (status === 'failed') return 'failed';
  if (status === 'complete' || status === 'cancelled') return 'finished';
  return null;
}

/**
 * Set by the open conversation's header with the status it shows, and cleared when the header leaves (it is only on screen on the
 * chat tab, so nothing is held after the member leaves it). The server's sidebar read knows every wait the header shows: a pause
 * for a tool permission, an open question, a company approval that can still be decided, a hire card that waits for the member
 * (sidebar_conversations._pending_member_decision). So this fact is only for the lag: the moments before the read has answered,
 * when the run pauses for a decision or ends. Other conversations keep what the server said.
 */
export const useOpenConversationLiveStore = create<{ live: OpenConversationLive | null }>(() => ({ live: null }));

/**
 * The sidebar rows with the open conversation's own state laid over its colleague's row. One rule decides which word wins: the
 * open conversation's replaces the server's only when one of the two says running (在办); otherwise the server's stands. So
 * server running + header waiting is waiting (the card is shown before the wait is stored), server running + header done is done
 * (the read lags the end), but server done + header waiting is done (a stored transcript can end on an approval nobody can decide
 * any more) and server waiting + header done is waiting (this tab's header can be stale). The server's word is the colleague's row,
 * whichever conversation it names; a conversation that ended or failed says nothing about a row that is another conversation's, and
 * no state of the open conversation replaces another conversation's waiting row.
 */
export function withOpenConversationLive(
  rows: SidebarConversation[],
  live: OpenConversationLive | null,
): SidebarConversation[] {
  if (!live) return rows;
  const { agentId, sessionId, status } = live;
  const state = status === 'finished' ? null : status;
  const row = rows.find((candidate) => candidate.agent_id === agentId);
  const own = row?.session_id === sessionId;
  const server = row?.state ?? null;
  if (own && state === server) return rows;
  if (state !== 'running' && server !== 'running') return rows;
  if (own) return rows.map((candidate) => (candidate === row ? { ...row, state } : candidate));
  // Another conversation's wait is the member's to decide: the open conversation going on never replaces it, and an end says nothing.
  if (server === 'waiting' || (state !== 'running' && state !== 'waiting')) return rows;
  // A row that points to an older conversation (or none) says nothing about this one: show it without a preview or time.
  const shown: SidebarConversation = { agent_id: agentId, session_id: sessionId, last_message_at: null, preview: null, state };
  return row ? rows.map((candidate) => (candidate === row ? shown : candidate)) : [...rows, shown];
}
