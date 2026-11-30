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
