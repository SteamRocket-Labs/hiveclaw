import { useEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { ChatSession, SessionRun, SidebarConversation } from '../../api/domains/chat';
import { SIDEBAR_CONVERSATIONS_QUERY_KEY } from '../layout/sidebarConversationQuery';
import { TERMINAL_RUNTIME_PHASES, type RuntimePhase } from './chatRuntime';

const WAITING_PHASE = 'awaiting_approval';

/**
 * The permission card is shown from a live event that is sent before the wait is stored (the tool call emits it, and only
 * then is permission_state = "waiting" committed), so a read made at that moment can still say "running". Show the open
 * conversation as waiting from the event itself; the reads that follow (the run's status change, the 15 s poll) replace it
 * with the server's own answer. Returns false when the sidebar has no row for this conversation to show.
 */
function showOpenConversationWaiting(queryClient: QueryClient, userId: string, sessionId: string): boolean {
  let shown = false;
  queryClient.setQueriesData<SidebarConversation[]>({ queryKey: [...SIDEBAR_CONVERSATIONS_QUERY_KEY, userId] }, (rows) => {
    if (!rows?.some((row) => row.session_id === sessionId)) return rows;
    shown = true;
    return rows.map((row) => (row.session_id === sessionId && row.state !== 'waiting' ? { ...row, state: 'waiting' } : row));
  });
  return shown;
}

export function useSidebarConversationRefresh(
  queryClient: QueryClient,
  userId: string | undefined,
  session: Pick<ChatSession, 'id' | 'audience_kind' | 'operator_view'> | null,
  run: SessionRun | null | undefined,
  phase: RuntimePhase,
) {
  const sessionId = session?.audience_kind !== 'group' && !session?.operator_view ? session?.id : undefined;
  const runState = sessionId && run ? `${sessionId}:${run.run_id}:${run.status}` : run === null ? null : undefined;
  const liveBoundary = sessionId && (TERMINAL_RUNTIME_PHASES.has(phase) || phase === WAITING_PHASE)
    ? `${sessionId}:${phase}` : null;
  const previousRun = useRef<string | null>(null);
  const previousBoundary = useRef<string | null>(null);

  useEffect(() => {
    // A short run can end before runs/active observes it. The existing live
    // phase supplies that boundary, including pauses for a decision.
    const observedChange = runState !== undefined && previousRun.current !== runState;
    const reachedBoundary = liveBoundary !== null && previousBoundary.current !== liveBoundary;
    // The decision was made (or the conversation changed): ask the read again so the waiting mark does not outlive it.
    const leftWait = previousBoundary.current?.endsWith(`:${WAITING_PHASE}`) === true && previousBoundary.current !== liveBoundary;
    if (runState !== undefined) previousRun.current = runState;
    previousBoundary.current = liveBoundary;
    if (!userId) return;
    const shownWaiting = reachedBoundary && sessionId !== undefined && liveBoundary === `${sessionId}:${WAITING_PHASE}`
      && showOpenConversationWaiting(queryClient, userId, sessionId);
    if (observedChange || leftWait || (reachedBoundary && !shownWaiting)) {
      void queryClient.invalidateQueries({ queryKey: [...SIDEBAR_CONVERSATIONS_QUERY_KEY, userId] });
    }
  }, [queryClient, userId, sessionId, runState, liveBoundary]);
}
