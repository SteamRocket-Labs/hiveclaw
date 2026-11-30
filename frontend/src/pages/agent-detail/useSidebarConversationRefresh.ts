import { useEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { ChatSession, SessionRun, SidebarConversation } from '../../api/domains/chat';
import { SIDEBAR_CONVERSATIONS_QUERY_KEY } from '../layout/sidebarConversationQuery';
import { TERMINAL_RUNTIME_PHASES, type RuntimePhase } from './chatRuntime';

const WAITING_PHASE = 'awaiting_approval';

/**
 * Show the open conversation's row from the live phase, without waiting for a sidebar read to come back. The row, the bar
 * and the in-flight list all derive from this one query, so the three change together. Returns false when the sidebar has
 * no row for this conversation to show.
 * - awaiting_approval: the card is shown from a live event that is sent before the wait is stored (the tool call emits it,
 *   and only then is permission_state = "waiting" committed), so a read made at that moment can still say "running".
 * - done, stopped, failed: a running row is no longer running (failed: not finished). The server stores the final status
 *   before it sends the terminal event, so the read asked for at that moment is not stale; it takes a round trip, and the
 *   run-status read that follows cancels and restarts it (run 51: 1 to 3 s of 在办 after the run had ended). Its answer
 *   replaces this, so a colleague still working on a finished run shows as in progress again.
 */
function showOpenConversation(queryClient: QueryClient, userId: string, sessionId: string, phase: RuntimePhase): boolean {
  let shown = false;
  const next = (state: SidebarConversation['state']): SidebarConversation['state'] => {
    if (phase === WAITING_PHASE) return 'waiting';
    return state === 'running' ? (phase === 'failed' ? 'failed' : null) : state;
  };
  queryClient.setQueriesData<SidebarConversation[]>({ queryKey: [...SIDEBAR_CONVERSATIONS_QUERY_KEY, userId] }, (rows) => {
    if (!rows?.some((row) => row.session_id === sessionId)) return rows;
    shown = true;
    return rows.map((row) => (row.session_id === sessionId && row.state !== next(row.state) ? { ...row, state: next(row.state) } : row));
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
    const shown = reachedBoundary && sessionId !== undefined && showOpenConversation(queryClient, userId, sessionId, phase);
    // A wait is not read for at that moment (the read could still say running); the end of a run still is, as before.
    const readNow = reachedBoundary && (!shown || phase !== WAITING_PHASE);
    if (observedChange || leftWait || readNow) {
      void queryClient.invalidateQueries({ queryKey: [...SIDEBAR_CONVERSATIONS_QUERY_KEY, userId] });
    }
  }, [queryClient, userId, sessionId, runState, liveBoundary, phase]);
}
