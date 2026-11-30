// @vitest-environment jsdom
// v3 w3 (round 2, item B): the live wait fact and the user guard, on the hook alone.
import type { QueryClient } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useOpenConversationWaitingStore } from '../../stores/openConversationWaiting';
import type { RuntimePhase } from './chatRuntime';
import { useSidebarConversationRefresh } from './useSidebarConversationRefresh';

// v3 w3 (round 3): the fact is only published for the member's own conversation, and only the server can say that: every session
// the server returns carries is_current_user_session (chat_sessions._session_view_flags), computed for the logged-in user.
const ownSession = { id: 'session-1', agent_id: 'agent-1', user_id: 'member', is_current_user_session: true, audience_kind: 'direct', operator_view: false } as never;
const waiting = () => useOpenConversationWaitingStore.getState().waiting;
const props = (userId: string | undefined, phase: RuntimePhase) => ({ userId, phase });

function mount(initial: { userId: string | undefined; phase: RuntimePhase }, session: unknown = ownSession) {
  const invalidateQueries = vi.fn().mockResolvedValue(undefined);
  const queryClient = { invalidateQueries } as unknown as QueryClient;
  const view = renderHook(({ userId, phase }) => useSidebarConversationRefresh(queryClient, userId, session as never, undefined, phase), { initialProps: initial });
  return { ...view, invalidateQueries };
}

afterEach(() => useOpenConversationWaitingStore.setState({ waiting: null }));

it('publishes which colleague and which conversation wait while the phase is awaiting_approval, and only then', () => {
  const { rerender } = mount(props('member', 'thinking'));
  expect(waiting()).toBeNull();
  rerender(props('member', 'awaiting_approval'));
  expect(waiting()).toEqual({ agentId: 'agent-1', sessionId: 'session-1' });
  rerender(props('member', 'thinking'));
  expect(waiting()).toBeNull();
  rerender(props('member', 'awaiting_approval'));
  expect(waiting()).toEqual({ agentId: 'agent-1', sessionId: 'session-1' });
});

it('clears the fact when the page unmounts, and asks the sidebar read once so the row goes back to the server\'s word', () => {
  const { unmount, invalidateQueries } = mount(props('member', 'awaiting_approval'));
  expect(waiting()).not.toBeNull();
  invalidateQueries.mockClear();
  unmount();
  expect(waiting()).toBeNull();
  expect(invalidateQueries).toHaveBeenCalledTimes(1);
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['sidebar-conversations'] });
});

it('leaves a newer conversation\'s fact alone when an older one clears', () => {
  const first = mount(props('member', 'awaiting_approval'));
  useOpenConversationWaitingStore.setState({ waiting: { agentId: 'agent-2', sessionId: 'session-2' } });
  first.unmount();
  expect(waiting()).toEqual({ agentId: 'agent-2', sessionId: 'session-2' });
});

it('does not lose a wait that starts before the user is known (finding 7)', () => {
  const { rerender } = mount(props(undefined, 'awaiting_approval'));
  expect(waiting()).toEqual({ agentId: 'agent-1', sessionId: 'session-1' });
  rerender(props('member', 'awaiting_approval'));
  expect(waiting()).toEqual({ agentId: 'agent-1', sessionId: 'session-1' });
});

it('does not lose a run\'s end that is reached before the user is known: the read is asked once the user is (finding 7)', () => {
  const { rerender, invalidateQueries } = mount(props(undefined, 'done'));
  expect(invalidateQueries).not.toHaveBeenCalled();
  rerender(props('member', 'done'));
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['sidebar-conversations', 'member'] });
});

// v3 w3 (round 3): the fact is for the member's own conversation only, as the server says it (is_current_user_session).
const waitingSession = { id: 'session-7', agent_id: 'agent-1', audience_kind: 'direct', operator_view: false };

it('publishes nothing for another member\'s waiting session that an admin opened (new finding 2)', () => {
  // SessionOut for a scoped business admin looking at someone else's conversation: not operator_view, not the admin's own.
  const { rerender } = mount(props('admin', 'awaiting_approval'), { ...waitingSession, user_id: 'other-member', is_current_user_session: false });
  expect(waiting()).toBeNull();
  rerender(props('admin', 'thinking'));
  rerender(props('admin', 'awaiting_approval'));
  expect(waiting()).toBeNull();
});

it('publishes nothing for a placeholder session that names no owner, whatever colleague it is stamped with (new finding 1)', () => {
  // The placeholders AgentDetail builds from a requested session id before the session is fetched (AgentDetail.tsx:1660, :1695).
  mount(props('member', 'awaiting_approval'), { id: 'session-8', agent_id: 'parent-agent', title: 'Session', source_channel: 'unknown',
    listed_surface: 'chat', read_only: true, is_pending_session_lookup: true });
  expect(waiting()).toBeNull();
});

it('publishes nothing for the placeholder the honey line opens, although the client stamped the member as its user_id (new finding 1)', () => {
  // selectBranchSession (AgentDetail.tsx:965-979) for a session that is not loaded yet, e.g. a colleague's conversation opened from the
  // honey line: the page's colleague as agent_id and the member as user_id, both written by the client; the server has not said it is theirs.
  mount(props('member', 'awaiting_approval'), { id: 'child-session', agent_id: 'parent-agent', user_id: 'member', title: 'Branch',
    source_channel: 'web', listed_surface: 'chat' });
  expect(waiting()).toBeNull();
});

it('publishes for the member\'s own session, which the server marks as theirs', () => {
  const view = mount(props('member', 'awaiting_approval'), { ...waitingSession, user_id: 'member', is_current_user_session: true });
  expect(waiting()).toEqual({ agentId: 'agent-1', sessionId: 'session-7' });
  view.unmount();
  expect(waiting()).toBeNull();
});
