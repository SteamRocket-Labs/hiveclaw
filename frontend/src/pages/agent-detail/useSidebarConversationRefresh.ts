import { useEffect, useLayoutEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { ChatSession, SessionRun } from '../../api/domains/chat';
import {
  liveStatusOfHeader,
  useOpenConversationLiveStore,
  useOpenConversationWaitingStore,
  type OpenConversation,
  type OpenConversationWaiting,
} from '../../stores/openConversationWaiting';
import { SIDEBAR_CONVERSATIONS_QUERY_KEY } from '../layout/sidebarConversationQuery';
import { TERMINAL_RUNTIME_PHASES, type RuntimePhase } from './chatRuntime';

export function useSidebarConversationRefresh(
  queryClient: QueryClient,
  userId: string | undefined,
  session: Pick<ChatSession, 'id' | 'agent_id' | 'is_current_user_session' | 'audience_kind' | 'operator_view'> | null,
  run: SessionRun | null | undefined,
  phase: RuntimePhase,
) {
  const sessionId = session?.audience_kind !== 'group' && !session?.operator_view ? session?.id : undefined;
  const agentId = session?.agent_id ? String(session.agent_id) : undefined;
  const runState = sessionId && run ? `${sessionId}:${run.run_id}:${run.status}` : run === null ? null : undefined;
  const liveBoundary = sessionId && (TERMINAL_RUNTIME_PHASES.has(phase) || phase === 'awaiting_approval')
    ? `${sessionId}:${phase}` : null;
  const previousRun = useRef<string | null>(null);
  const previousBoundary = useRef<string | null>(null);

  useEffect(() => {
    // Without a user there is no read to refresh: leave the boundaries unseen, so the first render that has one still acts on them.
    if (!userId) return;
    // A short run can end before runs/active observes it. The existing live
    // phase supplies that boundary, including pauses for a decision.
    const observedChange = runState !== undefined && previousRun.current !== runState;
    const reachedBoundary = liveBoundary !== null && previousBoundary.current !== liveBoundary;
    if (runState !== undefined) previousRun.current = runState;
    previousBoundary.current = liveBoundary;
    if (observedChange || reachedBoundary) {
      void queryClient.invalidateQueries({ queryKey: [...SIDEBAR_CONVERSATIONS_QUERY_KEY, userId] });
    }
  }, [queryClient, userId, runState, liveBoundary]);

  // While this conversation waits for the member's decision, say so as one live fact (stores/openConversationWaiting) that the
  // sidebar row, the bar and the in-flight list lay over what the server said; the cache itself is never written. It is cleared
  // in the same commit that leaves the wait or unmounts the page (a layout effect, so it is never painted after the decision),
  // and the read is asked once more so the row goes back to what the server says.
  // Only the member's own conversation, and only the server can say so: every session it returns carries `is_current_user_session`,
  // computed for the logged-in user (chat_sessions._session_view_flags). Not a `user_id` the client wrote: AgentDetail builds
  // placeholders before a session is fetched, stamped with the page's colleague as agent_id (and, for a conversation opened from the
  // honey line, the member as user_id); an admin can also open another member's waiting conversation. Neither may mark a row of this
  // member's sidebar. The server read then shows the wait on the right row.
  const ownedByMember = session?.is_current_user_session === true;
  const waiting = sessionId !== undefined && agentId !== undefined && ownedByMember && phase === 'awaiting_approval';
  useLayoutEffect(() => {
    if (!waiting || !sessionId || !agentId) return undefined;
    const fact: OpenConversationWaiting = { agentId, sessionId };
    useOpenConversationWaitingStore.setState({ waiting: fact });
    return () => {
      if (useOpenConversationWaitingStore.getState().waiting === fact) useOpenConversationWaitingStore.setState({ waiting: null });
      void queryClient.invalidateQueries({ queryKey: SIDEBAR_CONVERSATIONS_QUERY_KEY });
    };
  }, [queryClient, waiting, agentId, sessionId]);
}

/**
 * The conversation header says what the conversation is doing (the five states, a company approval and a colleague still at work
 * included); the sidebar row, the in-flight bar and the in-flight list say the same thing for this conversation, in the same
 * commit (see stores/openConversationWaiting). Published only for the member's own conversation (ownOpenConversation), and
 * removed when the header leaves or the conversation changes; the read is asked once more then, so the row goes back to what
 * the server says. Layout effects, so a status is never painted in the header and not yet in the row.
 */
export function useOpenConversationLiveStatus(
  queryClient: QueryClient | undefined,
  conversation: OpenConversation | null | undefined,
  headerStatus: string,
) {
  const agentId = conversation?.agentId;
  const sessionId = conversation?.sessionId;
  const status = liveStatusOfHeader(headerStatus);
  const isOurs = (live: { agentId: string; sessionId: string } | null) => live?.agentId === agentId && live?.sessionId === sessionId;
  useLayoutEffect(() => {
    if (!agentId || !sessionId) return;
    if (status !== null) useOpenConversationLiveStore.setState({ live: { agentId, sessionId, status } });
    else if (isOurs(useOpenConversationLiveStore.getState().live)) useOpenConversationLiveStore.setState({ live: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isOurs is built from agentId and sessionId
  }, [agentId, sessionId, status]);
  useLayoutEffect(() => {
    if (!agentId || !sessionId) return undefined;
    return () => {
      if (!isOurs(useOpenConversationLiveStore.getState().live)) return;
      useOpenConversationLiveStore.setState({ live: null });
      void queryClient?.invalidateQueries({ queryKey: SIDEBAR_CONVERSATIONS_QUERY_KEY });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isOurs is built from agentId and sessionId
  }, [queryClient, agentId, sessionId]);
}
