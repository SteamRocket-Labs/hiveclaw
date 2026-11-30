/** One live fact the open conversation shares with the sidebar, the in-flight bar and the in-flight list (Zustand, like the other stores). */

import { create } from 'zustand';
import type { SidebarConversation } from '../api/domains/chat';

/** Which colleague, and which of their conversations, is waiting for this member's decision right now. */
export interface OpenConversationWaiting {
  agentId: string;
  sessionId: string;
}

/**
 * Set by the open conversation while its live phase is `awaiting_approval`, and cleared when the phase leaves it or the page
 * goes away. The permission card is shown from a live event that is sent before the wait is stored, so the sidebar read can
 * still say "running" for a moment, or never name this conversation at all (the row still points to an older one). The read
 * stays what the server said; readers lay this fact over it.
 */
export const useOpenConversationWaitingStore = create<{ waiting: OpenConversationWaiting | null }>(() => ({ waiting: null }));

/** The sidebar rows as the member sees them: the server's rows, with the colleague that waits for the member shown as waiting. */
export function withOpenConversationWaiting(
  rows: SidebarConversation[],
  waiting: OpenConversationWaiting | null,
): SidebarConversation[] {
  if (!waiting) return rows;
  const { agentId, sessionId } = waiting;
  const row = rows.find((candidate) => candidate.agent_id === agentId);
  if (row?.session_id === sessionId && row.state === 'waiting') return rows;
  // A row that points to an older conversation of the same colleague says nothing true about this one: show no preview or time.
  const shown: SidebarConversation = row?.session_id === sessionId
    ? { ...row, state: 'waiting' }
    : { agent_id: agentId, session_id: sessionId, last_message_at: null, preview: null, state: 'waiting' };
  return row ? rows.map((candidate) => (candidate === row ? shown : candidate)) : [...rows, shown];
}

/** Which colleague's conversation the member has open, as the sidebar names it. */
export type OpenConversation = Pick<OpenConversationWaiting, 'agentId' | 'sessionId'>;

/**
 * The open conversation, if it is the member's own direct conversation. Only the server can say it is the member's:
 * `is_current_user_session` (chat_sessions._session_view_flags), the same rule useSidebarConversationRefresh holds to for the
 * waiting fact. A placeholder AgentDetail builds before the session is fetched, a group conversation and an operator view
 * name no row of this member's sidebar.
 */
export function ownOpenConversation(
  session: { id?: unknown; agent_id?: unknown; is_current_user_session?: boolean; audience_kind?: string; operator_view?: boolean } | null | undefined,
): OpenConversation | null {
  if (!session?.id || !session.agent_id || session.is_current_user_session !== true
    || session.audience_kind === 'group' || session.operator_view) return null;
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
 * Set by the open conversation's header with the status it shows (the one it computes from the conversation itself, a hire card
 * that waits for the member included), and cleared when the header leaves. It outranks the phase-based fact above, which only
 * knows a pause for a tool permission: the header also knows a run that ended asking a company approval, and a colleague
 * still working on a finished run. Other conversations keep what the server said.
 */
export const useOpenConversationLiveStore = create<{ live: OpenConversationLive | null }>(() => ({ live: null }));

/** The sidebar rows with the open conversation's own state laid over its colleague's row. */
export function withOpenConversationLive(
  rows: SidebarConversation[],
  live: OpenConversationLive | null,
): SidebarConversation[] {
  if (!live) return rows;
  const { agentId, sessionId, status } = live;
  const state = status === 'finished' ? null : status;
  const row = rows.find((candidate) => candidate.agent_id === agentId);
  if (row?.session_id === sessionId) {
    return row.state === state ? rows : rows.map((candidate) => (candidate === row ? { ...row, state } : candidate));
  }
  // A row that points to an older conversation (or none) says nothing about this one: a conversation that is going or waiting
  // is shown without a preview or time; one that ended or failed adds nothing to a row that is not its own.
  if (state !== 'running' && state !== 'waiting') return rows;
  const shown: SidebarConversation = { agent_id: agentId, session_id: sessionId, last_message_at: null, preview: null, state };
  return row ? rows.map((candidate) => (candidate === row ? shown : candidate)) : [...rows, shown];
}
