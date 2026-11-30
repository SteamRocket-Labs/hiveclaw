// @vitest-environment jsdom
// v3 w3 (wait, item 2 and round 2 item B): while the open conversation waits for a decision, the sidebar row, the bar and the
// in-flight list all say so from the moment the card shows, whatever the sidebar read answers, and go back when the member has
// decided or left the page. The read's cache stays what the server said; the wait is a live fact laid over it.
// v3 w4 round 2: the live fact is the conversation header's status (the wave-3 fact published from the phase is gone), so the page
// below publishes it the way the header does: 'waiting' while the phase is awaiting_approval, 'complete' once the run is done,
// 'running' otherwise. Each behaviour asserted here is as it was; where the one rule for which word wins (stores/openConversationWaiting)
// changes a case it is said next to it.
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createInstance } from 'i18next';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import zh from '../i18n/zh.json';
import { useAuthStore } from '../stores';
import type { User } from '../types';
import type { RuntimePhase } from './agent-detail/chatRuntime';
import { useOpenConversationLiveStatus, useSidebarConversationRefresh } from './agent-detail/useSidebarConversationRefresh';
import { ownOpenConversation } from '../stores/openConversationWaiting';
import InflightBar from './layout/InflightBar';
import Layout from './Layout';

// `hold`: a sidebar read is answered (with the rows as they are when it is asked) only when the test releases it, so a read can be in flight.
const server = vi.hoisted(() => ({ rows: [] as unknown[], reads: 0, hold: false, held: [] as Array<() => void> }));
vi.mock('../api/domains/agents', () => ({ agentApi: { list: vi.fn(() => Promise.resolve([
  { id: 'bot', name: 'My Assistant' }, { id: 'beta', name: 'Beta' },
])) } }));
vi.mock('../api/domains/assistant', () => ({ assistantApi: { get: vi.fn().mockResolvedValue({ agent: null }) } }));
vi.mock('../api/domains/notifications', () => ({
  notificationsApi: { getUnreadCount: vi.fn().mockResolvedValue({ unread_count: 0 }), list: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../api/domains/system', () => ({ systemApi: { getVersion: vi.fn().mockResolvedValue({ version: '1.0.0' }) } }));
vi.mock('../components/TenantFeishuSettings', () => ({ TenantFeishuIdentity: () => null }));
vi.mock('../components/TenantCompanyIdentity', () => ({ default: () => null }));

const member = { id: 'member', tenant_id: 'company', role: 'member', username: 'Member', display_name: 'Member' } as User;
const SESSION = '6d560b02-69d6-541a-88a6-74784826cb32';
// v3 w3 (round 3): whose conversation is open, as the server says it (is_current_user_session). The member's own by default; a test sets
// another member's (an admin looking at it).
const open = { own: true };
const row = (state: string | null) => ({ agent_id: 'bot', session_id: SESSION, state, preview: '[E2E] 在公司广场发一条帖子',
  last_message_at: '2026-11-30T07:19:07.000Z' });

// The conversation page, reduced to what this is about: the live phase the page already has, the hook AgentDetail calls
// with it, and the bar the composer shows. The buttons stand for the card arriving, for the member deciding and for the member
// going to another page. v3 w3: the session has the agent_id every real ChatSession has (the live fact names the colleague).
function Conversation() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [phase, setPhase] = useState<RuntimePhase>('thinking');
  const session = { id: SESSION, agent_id: 'bot', user_id: open.own ? member.id : 'someone-else', is_current_user_session: open.own, audience_kind: 'direct', operator_view: false } as never;
  useSidebarConversationRefresh(queryClient, member.id, session, undefined, phase);
  useOpenConversationLiveStatus(queryClient, ownOpenConversation(session), phase === 'awaiting_approval' ? 'waiting' : phase === 'done' ? 'complete' : 'running');
  return (
    <div>
      <button type="button" onClick={() => setPhase('awaiting_approval')}>card arrives</button>
      <button type="button" onClick={() => setPhase('thinking')}>member decides</button>
      <button type="button" onClick={() => setPhase('done')}>run ends</button>
      <button type="button" onClick={() => navigate('/knowledge')}>leave page</button>
      <output data-testid="where">{location.search}</output>
      <InflightBar />
    </div>
  );
}

async function mount() {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('fetch', vi.fn().mockImplementation((input: RequestInfo | URL) => {
    const isSidebar = String(input instanceof Request ? input.url : input).includes('/agents/sessions/sidebar');
    if (isSidebar) server.reads += 1;
    const answer = () => new Response(JSON.stringify(isSidebar ? server.rows : []), { headers: { 'Content-Type': 'application/json' } });
    if (!isSidebar || !server.hold) return Promise.resolve(answer());
    const asked = JSON.stringify(server.rows);
    return new Promise<Response>((resolve) => {
      server.held.push(() => resolve(new Response(asked, { headers: { 'Content-Type': 'application/json' } })));
    });
  }));
  const i18n = createInstance();
  await i18n.init({ lng: 'zh', resources: { en: { translation: en }, zh: { translation: zh } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/agents/bot']}>
          <Routes><Route element={<Layout />}>
            <Route path="agents/:id" element={<Conversation />} />
            <Route path="knowledge" element={<div>elsewhere</div>} />
          </Route></Routes>
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: /在办 1/ });
  return view;
}

beforeEach(() => {
  open.own = true;
  server.reads = 0;
  server.hold = false;
  server.held = [];
  useAuthStore.getState().setAuth(member, 'synthetic-layout-token');
  localStorage.setItem('current_tenant_id', 'company');
});
afterEach(() => {
  cleanup();
  useAuthStore.getState().logout();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const rosterState = (container: HTMLElement) => container.querySelector('.v3-roster-sub[data-state]') as HTMLElement | null;

it('shows the open conversation as waiting in the sidebar row, the bar and the list when the card shows, even if a read still says running', async () => {
  server.rows = [row('running')];
  const { container } = await mount();
  expect(rosterState(container)?.dataset.state).toBe('running');
  expect(screen.getByRole('button', { name: /在办 1/ }).textContent).not.toContain('等你');

  // The server is still behind (the wait is not stored yet): it keeps answering "running".
  const readsAtCard = server.reads;
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));

  // Sidebar row: honey dot and 等你决定, no running dot.
  await waitFor(() => expect(rosterState(container)?.dataset.state).toBe('waiting'));
  expect(rosterState(container)?.textContent).toContain('等你决定');
  expect(rosterState(container)?.querySelector('.v3-dot.is-honey')).not.toBeNull();
  expect(rosterState(container)?.querySelector('.v3-dot.is-run')).toBeNull();
  // Bar: 等你 1, and no 在办 any more.
  const bar = screen.getByRole('button', { name: /等你 1/ });
  expect(bar.textContent).toBe('等你 1');
  expect(bar.querySelector('.is-honey')).not.toBeNull();
  // List: the row says 等你决定 in the warning (honey) chip.
  fireEvent.click(bar);
  const chip = within(screen.getByRole('dialog')).getByText('等你决定');
  expect(chip.className).toContain('ui-chip-warning');

  // v3 w3: the read at the card is asked again (it used to be skipped, because its answer could still say "running"). Its answer
  // is laid under the live fact now, so the thing to hold is that it changes nothing.
  await waitFor(() => expect(server.reads).toBeGreaterThan(readsAtCard));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(rosterState(container)?.dataset.state).toBe('waiting');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(within(screen.getByRole('dialog')).getByText('等你决定').className).toContain('ui-chip-warning');
});

it('goes back to what the read says once the member has decided', async () => {
  server.rows = [row('running')];
  const { container } = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  await waitFor(() => expect(rosterState(container)?.dataset.state).toBe('waiting'));
  const reads = server.reads;

  fireEvent.click(screen.getByRole('button', { name: 'member decides' }));
  await waitFor(() => expect(server.reads).toBeGreaterThan(reads));
  await waitFor(() => expect(rosterState(container)?.dataset.state).toBe('running'));
  expect(screen.getByRole('button', { name: /在办 1/ }).textContent).not.toContain('等你');

  // Nothing left to do: the read says so and the row and the bar go away.
  // v3 w4 round 2: the run's end is the header saying 完成 (it used to be the phase moving off the wait, which left the row to the read).
  server.rows = [row(null)];
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  fireEvent.click(screen.getByRole('button', { name: 'run ends' }));
  await waitFor(() => expect(rosterState(container)).toBeNull());
  expect(screen.queryByRole('button', { name: /在办|等你/ })).toBeNull();
});

it('asks the read when the sidebar has no row for the open conversation yet', async () => {
  server.rows = [{ ...row('running'), session_id: 'an-older-conversation' }];
  const { container } = await mount();
  const reads = server.reads;
  server.rows = [row('waiting')];
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  await waitFor(() => expect(rosterState(container)?.dataset.state).toBe('waiting'));
  expect(server.reads).toBeGreaterThan(reads);
});

// v3 w3 (round 2, item B): the wait is a live fact laid over the read, not a write into the read's cache.
const releaseHeldReads = () => act(async () => {
  server.held.splice(0).forEach((release) => release());
  await new Promise((resolve) => setTimeout(resolve, 20));
});
const expectWaitingEverywhere = (container: HTMLElement) => {
  expect(rosterState(container)?.dataset.state).toBe('waiting');
  expect(rosterState(container)?.querySelector('.v3-dot.is-honey')).not.toBeNull();
  const bar = screen.getByRole('button', { name: /等你 1/ });
  expect(bar.textContent).toBe('等你 1');
  fireEvent.click(bar);
  const chip = screen.getByRole('dialog').querySelector('.v3-inflight-row .ui-chip');
  expect(chip?.textContent).toBe('等你决定');
  expect(chip?.className).toContain('ui-chip-warning');
  fireEvent.click(bar);
};

it('keeps the wait when the phase bounces and a read that was asked before the wait was stored answers "running" afterwards', async () => {
  server.rows = [row('running')];
  const { container } = await mount();
  server.hold = true;
  // The card, then the run's own bounce through "thinking" (tool result before the wait is committed), then the card again.
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  fireEvent.click(screen.getByRole('button', { name: 'member decides' }));
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  expect(server.held.length).toBeGreaterThan(0);
  expectWaitingEverywhere(container);

  // The read that was in flight now answers what the server knew when it was asked: "running".
  await releaseHeldReads();
  expectWaitingEverywhere(container);
});

it('shows a brand-new conversation as waiting while its colleague\'s sidebar row still points to an older conversation', async () => {
  server.rows = [{ ...row('running'), session_id: 'an-older-conversation', preview: 'an older preview' }];
  const { container } = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  await waitFor(() => expect(rosterState(container)?.dataset.state).toBe('waiting'));
  // The read that follows still names the older conversation as running: the row stays waiting.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expectWaitingEverywhere(container);
  // The list opens the conversation that waits, not the older one, and shows nothing of the older one.
  fireEvent.click(screen.getByRole('button', { name: /等你 1/ }));
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).not.toContain('an older preview');
  fireEvent.click(dialog.querySelector('.v3-inflight-row') as HTMLElement);
  expect(screen.getByTestId('where').textContent).toContain(`session_id=${SESSION}`);
});

it('clears the wait at once when the member leaves the page while it waits, without waiting for the poll', async () => {
  server.rows = [row('running')];
  const { container } = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  await waitFor(() => expect(rosterState(container)?.dataset.state).toBe('waiting'));
  // Any read from now on stays in flight, so only the page going away can change what the row says.
  server.hold = true;
  fireEvent.click(screen.getByRole('button', { name: 'leave page' }));
  expect(screen.getByText('elsewhere')).toBeTruthy();
  expect(rosterState(container)?.dataset.state).toBe('running');
  expect(rosterState(container)?.querySelector('.v3-dot.is-honey')).toBeNull();
});

it('clears the wait in the same render in which the phase leaves it', async () => {
  server.rows = [row('running')];
  const { container } = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  await waitFor(() => expect(rosterState(container)?.dataset.state).toBe('waiting'));
  server.hold = true;
  fireEvent.click(screen.getByRole('button', { name: 'member decides' }));
  // No await: the read is held, and the mark is already gone in the render the click caused.
  expect(rosterState(container)?.dataset.state).toBe('running');
  expect(screen.getByRole('button', { name: /在办 1/ }).textContent).not.toContain('等你');
  expect(screen.queryByRole('button', { name: /等你 1/ })).toBeNull();
});

it('leaves the viewer\'s own sidebar row alone while the open conversation is another member\'s that waits (new finding 2)', async () => {
  open.own = false;
  server.rows = [row('running')];
  const { container } = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(rosterState(container)?.dataset.state).toBe('running');
  expect(screen.getByRole('button', { name: /在办 1/ }).textContent).not.toContain('等你');
  expect(screen.queryByRole('button', { name: /等你 1/ })).toBeNull();
});
