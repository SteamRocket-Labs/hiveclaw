// @vitest-environment jsdom
// v3 w3 (round 2, item B): the live wait fact and the user guard, on the hook alone.
import type { QueryClient } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useOpenConversationWaitingStore } from '../../stores/openConversationWaiting';
import type { RuntimePhase } from './chatRuntime';
import { useSidebarConversationRefresh } from './useSidebarConversationRefresh';

const session = { id: 'session-1', agent_id: 'agent-1', audience_kind: 'direct', operator_view: false } as never;
const waiting = () => useOpenConversationWaitingStore.getState().waiting;
const props = (userId: string | undefined, phase: RuntimePhase) => ({ userId, phase });

function mount(initial: { userId: string | undefined; phase: RuntimePhase }) {
  const invalidateQueries = vi.fn().mockResolvedValue(undefined);
  const queryClient = { invalidateQueries } as unknown as QueryClient;
  const view = renderHook(({ userId, phase }) => useSidebarConversationRefresh(queryClient, userId, session, undefined, phase), { initialProps: initial });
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
