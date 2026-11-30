import { useEffect, useLayoutEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { ChatSession, SessionRun } from '../../api/domains/chat';
import {
  liveStatusOfHeader,
  useOpenConversationLiveStore,
  type OpenConversation,
  type OpenConversationLiveStatus,
} from '../../stores/openConversationWaiting';
import { SIDEBAR_CONVERSATIONS_QUERY_KEY } from '../layout/sidebarConversationQuery';
import { TERMINAL_RUNTIME_PHASES, type RuntimePhase } from './chatRuntime';

export function useSidebarConversationRefresh(
  queryClient: QueryClient,
  userId: string | undefined,
  session: Pick<ChatSession, 'id' | 'audience_kind' | 'operator_view'> | null,
  run: SessionRun | null | undefined,
  phase: RuntimePhase,
) {
  const sessionId = session?.audience_kind !== 'group' && !session?.operator_view ? session?.id : undefined;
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
}

/**
 * The conversation header says what the conversation is doing (the five states, a company approval and a colleague still at work
 * included); the sidebar row, the in-flight bar and the in-flight list say the same thing for this conversation, in the same
 * commit (see stores/openConversationWaiting, which also holds the rule for which word wins over the server's). Published only for
 * the member's own conversation (ownOpenConversation), and removed when the header leaves or the conversation changes. The read
 * is asked once more then, and when the header leaves a wait, so the row goes back to what the server says. Layout effects, so a
 * status is never painted in the header and not yet in the row.
 */
export function useOpenConversationLiveStatus(
  queryClient: QueryClient | undefined,
  conversation: OpenConversation | null | undefined,
  headerStatus: string,
) {
  const agentId = conversation?.agentId;
  const sessionId = conversation?.sessionId;
  const status = liveStatusOfHeader(headerStatus);
  const previous = useRef<OpenConversationLiveStatus | null>(null);
  const isOurs = (live: { agentId: string; sessionId: string } | null) => live?.agentId === agentId && live?.sessionId === sessionId;
  useLayoutEffect(() => {
    if (!agentId || !sessionId) return;
    if (status !== null) useOpenConversationLiveStore.setState({ live: { agentId, sessionId, status } });
    else if (isOurs(useOpenConversationLiveStore.getState().live)) useOpenConversationLiveStore.setState({ live: null });
    // The server's wait may still be on its row when the header has moved on: ask again, so the row shows what it says now.
    if (previous.current === 'waiting' && status !== 'waiting') void queryClient?.invalidateQueries({ queryKey: SIDEBAR_CONVERSATIONS_QUERY_KEY });
    previous.current = status;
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
