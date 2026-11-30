// @vitest-environment jsdom
// v3 w4 (wait, items 1 and 2): the open conversation's own state, laid over the sidebar read; the hook that publishes it from the
// conversation header; the rule for whose conversation may be published.
import type { QueryClient } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { SidebarConversation } from '../api/domains/chat';
import { useOpenConversationLiveStatus } from '../pages/agent-detail/useSidebarConversationRefresh';
import { liveStatusOfHeader, ownOpenConversation, useOpenConversationLiveStore, withOpenConversationLive } from './openConversationWaiting';

const row = (agent: string, session: string, state: SidebarConversation['state']): SidebarConversation =>
  ({ agent_id: agent, session_id: session, state, preview: `preview of ${session}`, last_message_at: '2026-11-30T07:19:07.000Z' });
const live = (status: 'running' | 'waiting' | 'failed' | 'finished', agent = 'bot', session = 's1') => ({ agentId: agent, sessionId: session, status });
const current = () => useOpenConversationLiveStore.getState().live;
afterEach(() => useOpenConversationLiveStore.setState({ live: null }));

it('maps the five header states to what a sidebar row can say, and idle to nothing', () => {
  expect(liveStatusOfHeader('waiting')).toBe('waiting');
  expect(liveStatusOfHeader('running')).toBe('running');
  expect(liveStatusOfHeader('streaming')).toBe('running');
  expect(liveStatusOfHeader('failed')).toBe('failed');
  expect(liveStatusOfHeader('complete')).toBe('finished');
  expect(liveStatusOfHeader('cancelled')).toBe('finished');
  // idle is also what the header says before the conversation has loaded: it must not clear what the server said.
  expect(liveStatusOfHeader('idle')).toBeNull();
});

it('lays the header\'s state over the open conversation\'s row only, with the server\'s preview and time', () => {
  const rows = [row('bot', 's1', 'running'), row('beta', 'b1', 'running')];
  expect(withOpenConversationLive(rows, live('waiting'))).toEqual([{ ...rows[0], state: 'waiting' }, rows[1]]);
  expect(withOpenConversationLive(rows, live('finished'))).toEqual([{ ...rows[0], state: null }, rows[1]]);
  expect(withOpenConversationLive(rows, live('failed'))).toEqual([{ ...rows[0], state: 'failed' }, rows[1]]);
  expect(withOpenConversationLive(rows, null)).toBe(rows);
  // Nothing to change: the same array, so nothing re-renders.
  expect(withOpenConversationLive(rows, live('running'))).toBe(rows);
});

it('shows a conversation that goes on, or waits while the server says its colleague is at work, when the colleague\'s row points to an older one, without that one\'s preview, and leaves other endings alone', () => {
  const rows = [row('bot', 'older', 'failed')];
  // v3 w4 round 2: a wait is laid over the server's word only when one of the two says running (see the table below); an older
  // conversation's failed row is the server's word, so it stands. It used to be replaced by this conversation's wait.
  expect(withOpenConversationLive(rows, live('waiting'))).toBe(rows);
  const running = [row('bot', 'older', 'running')];
  expect(withOpenConversationLive(running, live('waiting'))).toEqual([{ agent_id: 'bot', session_id: 's1', state: 'waiting', preview: null, last_message_at: null }]);
  expect(withOpenConversationLive(rows, live('running'))).toEqual([{ agent_id: 'bot', session_id: 's1', state: 'running', preview: null, last_message_at: null }]);
  expect(withOpenConversationLive([], live('running'))).toEqual([{ agent_id: 'bot', session_id: 's1', state: 'running', preview: null, last_message_at: null }]);
  // A finished or failed conversation says nothing about a row that is another conversation's.
  expect(withOpenConversationLive(rows, live('finished'))).toBe(rows);
  expect(withOpenConversationLive(rows, live('failed'))).toBe(rows);
});

// v3 w4 round 2: which state wins. The conversation's own state replaces the server's only when one of the two says running (在办);
// otherwise the server's state stands, so a stale transcript can neither pin a done conversation to 等你决定 nor hide a real wait.
it.each([
  ['the server says running and the header waits: waiting (run 52)', 'running', 'waiting', 'waiting'],
  ['the server says running and the header says finished: done (the run has ended, the read lags)', 'running', 'finished', null],
  ['the server says done and the header waits: done (the transcript ends on an approval nobody can decide any more)', null, 'waiting', null],
  ['the server says waiting and the header says finished: waiting (this tab\'s header is stale)', 'waiting', 'finished', 'waiting'],
  ['the server says running and the header says failed: failed', 'running', 'failed', 'failed'],
  ['the server says waiting and the header says running: running (the member decided here, the read lags)', 'waiting', 'running', 'running'],
  ['the server says done and the header says running: running (a turn the read has not seen yet)', null, 'running', 'running'],
  ['the server says failed and the header waits: failed', 'failed', 'waiting', 'failed'],
] as const)('the open conversation\'s own row: %s', (_label, server, headerSays, shown) => {
  const rows = [row('bot', 's1', server), row('beta', 'b1', 'running')];
  const result = withOpenConversationLive(rows, live(headerSays));
  expect(result.find((candidate) => candidate.agent_id === 'bot')?.state).toBe(shown);
  expect(result.find((candidate) => candidate.agent_id === 'beta')).toBe(rows[1]);
  // The server's preview and time stay on the row.
  expect(result[0].preview).toBe('preview of s1');
});

it('never replaces another conversation\'s waiting row: the open conversation going on does not hide a wait elsewhere', () => {
  // v3 w4 round 3: the colleague's row names s-other, which the server says waits for the member; the open s-open is running.
  const rows = [row('bot', 's-other', 'waiting')];
  expect(withOpenConversationLive(rows, live('running', 'bot', 's-open'))).toBe(rows);
  expect(withOpenConversationLive(rows, live('waiting', 'bot', 's-open'))).toBe(rows);
  expect(rows[0].preview).toBe('preview of s-other');
});

it('leaves an older conversation\'s running row, with its preview, when the open newer conversation ends (the review\'s reproduced clobber)', () => {
  const rows = [row('bot', 's-old', 'running')];
  expect(withOpenConversationLive(rows, live('finished', 'bot', 's-new'))).toBe(rows);
  expect(withOpenConversationLive(rows, live('failed', 'bot', 's-new'))).toBe(rows);
});

it('names the open conversation only when the server says it is the member\'s own direct conversation', () => {
  const own = { id: 's1', agent_id: 'bot', is_current_user_session: true, audience_kind: 'direct', operator_view: false };
  expect(ownOpenConversation(own)).toEqual({ agentId: 'bot', sessionId: 's1' });
  // A placeholder AgentDetail builds names the page's colleague and carries no flag; an admin looking at another member's
  // conversation gets false; a group conversation and an operator view are not rows of this sidebar.
  expect(ownOpenConversation({ id: 's1', agent_id: 'bot', user_id: 'member' } as never)).toBeNull();
  expect(ownOpenConversation({ ...own, is_current_user_session: false })).toBeNull();
  expect(ownOpenConversation({ ...own, audience_kind: 'group' })).toBeNull();
  expect(ownOpenConversation({ ...own, operator_view: true })).toBeNull();
  expect(ownOpenConversation(null)).toBeNull();
});

it('does not name a draft conversation the client made before the server has one (is_draft, a draft: id)', () => {
  const own = { id: 's1', agent_id: 'bot', is_current_user_session: true, audience_kind: 'direct', operator_view: false };
  expect(ownOpenConversation({ ...own, is_draft: true } as never)).toBeNull();
  expect(ownOpenConversation({ ...own, id: 'draft:2f8e8a52' })).toBeNull();
  expect(ownOpenConversation({ ...own, id: 'draft:2f8e8a52', is_draft: true } as never)).toBeNull();
});

function mount(initial: { conversation: { agentId: string; sessionId: string } | null; status: string }) {
  const invalidateQueries = vi.fn().mockResolvedValue(undefined);
  const queryClient = { invalidateQueries } as unknown as QueryClient;
  const view = renderHook(({ conversation, status }) => useOpenConversationLiveStatus(queryClient, conversation, status), { initialProps: initial });
  return { ...view, invalidateQueries };
}
const s1 = { agentId: 'bot', sessionId: 's1' };

it('publishes the header\'s status as it changes, never passing through nothing, and publishes nothing for idle or for a conversation that is not the member\'s', () => {
  const seen: Array<string | undefined> = [];
  const stop = useOpenConversationLiveStore.subscribe((state) => seen.push(state.live?.status));
  const { rerender } = mount({ conversation: s1, status: 'idle' });
  expect(current()).toBeNull();
  rerender({ conversation: s1, status: 'running' });
  expect(current()).toEqual(live('running'));
  rerender({ conversation: s1, status: 'waiting' });
  expect(current()).toEqual(live('waiting'));
  rerender({ conversation: s1, status: 'complete' });
  expect(current()).toEqual(live('finished'));
  expect(seen).toEqual(['running', 'waiting', 'finished']);
  rerender({ conversation: s1, status: 'idle' });
  expect(current()).toBeNull();
  stop();
  mount({ conversation: null, status: 'waiting' });
  expect(current()).toBeNull();
});

it('asks the sidebar read once when the header leaves waiting, because the server may still say waiting, and for no other change', () => {
  const { rerender, invalidateQueries } = mount({ conversation: s1, status: 'running' });
  invalidateQueries.mockClear();
  rerender({ conversation: s1, status: 'waiting' });
  expect(invalidateQueries).not.toHaveBeenCalled();
  rerender({ conversation: s1, status: 'running' });
  expect(invalidateQueries).toHaveBeenCalledTimes(1);
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['sidebar-conversations'] });
  rerender({ conversation: s1, status: 'complete' });
  expect(invalidateQueries).toHaveBeenCalledTimes(1);
});

it('removes the fact when the header leaves, and asks the sidebar read once so the row goes back to the server\'s word', () => {
  const { unmount, invalidateQueries } = mount({ conversation: s1, status: 'waiting' });
  expect(current()).toEqual(live('waiting'));
  invalidateQueries.mockClear();
  unmount();
  expect(current()).toBeNull();
  expect(invalidateQueries).toHaveBeenCalledTimes(1);
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['sidebar-conversations'] });
});

it('moves the fact to the next conversation when the member opens another, and leaves a newer conversation\'s fact alone when an older one goes', () => {
  const { rerender } = mount({ conversation: s1, status: 'waiting' });
  rerender({ conversation: { agentId: 'bot', sessionId: 's2' }, status: 'running' });
  expect(current()).toEqual(live('running', 'bot', 's2'));
  const first = mount({ conversation: s1, status: 'idle' });
  useOpenConversationLiveStore.setState({ live: live('waiting', 'beta', 'b1') });
  first.unmount();
  expect(current()).toEqual(live('waiting', 'beta', 'b1'));
});
