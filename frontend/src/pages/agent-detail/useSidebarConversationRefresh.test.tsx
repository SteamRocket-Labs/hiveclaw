// @vitest-environment jsdom
// v3 w3 (round 2, item B): the live wait fact and the user guard, on the hooks alone.
// v3 w4 round 2: the wave-3 fact (published from the live phase `awaiting_approval`, held for as long as AgentDetail's hooks were
// mounted, so it outlived the chat tab) is gone; the conversation header's own status is the one live fact, so these tests drive it
// through useOpenConversationLiveStatus, with the status the header shows ('waiting' where the phase was awaiting_approval), and the
// whose-conversation rule through ownOpenConversation. Every behaviour they held is still held; the last one in the old file, a
// run's end that is reached before the user is known, belongs to useSidebarConversationRefresh itself and is unchanged.
import type { QueryClient } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ownOpenConversation, useOpenConversationLiveStore } from '../../stores/openConversationWaiting';
import type { RuntimePhase } from './chatRuntime';
import { useOpenConversationLiveStatus, useSidebarConversationRefresh } from './useSidebarConversationRefresh';

// v3 w3 (round 3): the fact is only published for the member's own conversation, and only the server can say that: every session
// the server returns carries is_current_user_session (chat_sessions._session_view_flags), computed for the logged-in user.
const ownSession = { id: 'session-1', agent_id: 'agent-1', user_id: 'member', is_current_user_session: true, audience_kind: 'direct', operator_view: false } as never;
const live = () => useOpenConversationLiveStore.getState().live;
const waitingFact = { agentId: 'agent-1', sessionId: 'session-1', status: 'waiting' };
const props = (status: string) => ({ status });

function mountHeader(initial: { status: string }, session: unknown = ownSession) {
  const invalidateQueries = vi.fn().mockResolvedValue(undefined);
  const queryClient = { invalidateQueries } as unknown as QueryClient;
  const view = renderHook(({ status }) => useOpenConversationLiveStatus(queryClient, ownOpenConversation(session as never), status), { initialProps: initial });
  return { ...view, invalidateQueries };
}

afterEach(() => useOpenConversationLiveStore.setState({ live: null }));

it('publishes which colleague and which conversation wait while the header waits, and says it waits only then', () => {
  const { rerender } = mountHeader(props('running'));
  expect(live()).toEqual({ ...waitingFact, status: 'running' });
  rerender(props('waiting'));
  expect(live()).toEqual(waitingFact);
  rerender(props('running'));
  expect(live()).toEqual({ ...waitingFact, status: 'running' });
  rerender(props('waiting'));
  expect(live()).toEqual(waitingFact);
});

it('clears the fact when the page unmounts, and asks the sidebar read once so the row goes back to the server\'s word', () => {
  const { unmount, invalidateQueries } = mountHeader(props('waiting'));
  expect(live()).not.toBeNull();
  invalidateQueries.mockClear();
  unmount();
  expect(live()).toBeNull();
  expect(invalidateQueries).toHaveBeenCalledTimes(1);
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['sidebar-conversations'] });
});

it('leaves a newer conversation\'s fact alone when an older one clears', () => {
  const first = mountHeader(props('waiting'));
  useOpenConversationLiveStore.setState({ live: { agentId: 'agent-2', sessionId: 'session-2', status: 'waiting' } });
  first.unmount();
  expect(live()).toEqual({ agentId: 'agent-2', sessionId: 'session-2', status: 'waiting' });
});

it('does not lose a wait that starts before the user is known (finding 7): the fact does not depend on the user', () => {
  const { rerender } = mountHeader(props('waiting'));
  expect(live()).toEqual(waitingFact);
  rerender(props('waiting'));
  expect(live()).toEqual(waitingFact);
});

// A phase hook, as AgentDetail runs it beside the header.
function mountRefresh(initial: { userId: string | undefined; phase: RuntimePhase }) {
  const invalidateQueries = vi.fn().mockResolvedValue(undefined);
  const queryClient = { invalidateQueries } as unknown as QueryClient;
  const view = renderHook(({ userId, phase }) => useSidebarConversationRefresh(queryClient, userId, ownSession, undefined, phase), { initialProps: initial });
  return { ...view, invalidateQueries };
}

it('does not lose a run\'s end that is reached before the user is known: the read is asked once the user is (finding 7)', () => {
  const { rerender, invalidateQueries } = mountRefresh({ userId: undefined, phase: 'done' });
  expect(invalidateQueries).not.toHaveBeenCalled();
  rerender({ userId: 'member', phase: 'done' });
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['sidebar-conversations', 'member'] });
});

it('holds no wait of its own: the phase hook alone, at awaiting_approval, publishes nothing (the header is the one fact, and is only on the chat tab)', () => {
  mountRefresh({ userId: 'member', phase: 'awaiting_approval' });
  expect(live()).toBeNull();
});

// v3 w3 (round 3): the fact is for the member's own conversation only, as the server says it (is_current_user_session).
const waitingSession = { id: 'session-7', agent_id: 'agent-1', audience_kind: 'direct', operator_view: false };

it('publishes nothing for another member\'s waiting session that an admin opened (new finding 2)', () => {
  // SessionOut for a scoped business admin looking at someone else's conversation: not operator_view, not the admin's own.
  const { rerender } = mountHeader(props('waiting'), { ...waitingSession, user_id: 'other-member', is_current_user_session: false });
  expect(live()).toBeNull();
  rerender(props('running'));
  rerender(props('waiting'));
  expect(live()).toBeNull();
});

it('publishes nothing for a placeholder session that names no owner, whatever colleague it is stamped with (new finding 1)', () => {
  // The placeholders AgentDetail builds from a requested session id before the session is fetched (AgentDetail.tsx:1660, :1695).
  mountHeader(props('waiting'), { id: 'session-8', agent_id: 'parent-agent', title: 'Session', source_channel: 'unknown',
    listed_surface: 'chat', read_only: true, is_pending_session_lookup: true });
  expect(live()).toBeNull();
});

it('publishes nothing for the placeholder the honey line opens, although the client stamped the member as its user_id (new finding 1)', () => {
  // selectBranchSession (AgentDetail.tsx:965-979) for a session that is not loaded yet, e.g. a colleague's conversation opened from the
  // honey line: the page's colleague as agent_id and the member as user_id, both written by the client; the server has not said it is theirs.
  mountHeader(props('waiting'), { id: 'child-session', agent_id: 'parent-agent', user_id: 'member', title: 'Branch',
    source_channel: 'web', listed_surface: 'chat' });
  expect(live()).toBeNull();
});

it('publishes for the member\'s own session, which the server marks as theirs', () => {
  const view = mountHeader(props('waiting'), { ...waitingSession, user_id: 'member', is_current_user_session: true });
  expect(live()).toEqual({ agentId: 'agent-1', sessionId: 'session-7', status: 'waiting' });
  view.unmount();
  expect(live()).toBeNull();
});
