// @vitest-environment jsdom
// v3 w3 (wait, item 2): while the open conversation waits for a decision, the sidebar row, the bar and the in-flight list
// all say so from the moment the card shows, and go back when the member has decided.
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createInstance } from 'i18next';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import zh from '../i18n/zh.json';
import { useAuthStore } from '../stores';
import type { User } from '../types';
import type { RuntimePhase } from './agent-detail/chatRuntime';
import { useSidebarConversationRefresh } from './agent-detail/useSidebarConversationRefresh';
import InflightBar from './layout/InflightBar';
import Layout from './Layout';

const server = vi.hoisted(() => ({ rows: [] as unknown[], reads: 0 }));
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
const row = (state: string | null) => ({ agent_id: 'bot', session_id: SESSION, state, preview: '[E2E] 在公司广场发一条帖子',
  last_message_at: '2026-11-30T07:19:07.000Z' });

// The conversation page, reduced to what this is about: the live phase the page already has, the hook AgentDetail calls
// with it, and the bar the composer shows. The buttons stand for the card arriving and for the member deciding.
function Conversation() {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<RuntimePhase>('thinking');
  useSidebarConversationRefresh(queryClient, member.id, { id: SESSION, audience_kind: 'direct', operator_view: false } as never, undefined, phase);
  return (
    <div>
      <button type="button" onClick={() => setPhase('awaiting_approval')}>card arrives</button>
      <button type="button" onClick={() => setPhase('thinking')}>member decides</button>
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
    return Promise.resolve(new Response(JSON.stringify(isSidebar ? server.rows : []), { headers: { 'Content-Type': 'application/json' } }));
  }));
  const i18n = createInstance();
  await i18n.init({ lng: 'zh', resources: { en: { translation: en }, zh: { translation: zh } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/agents/bot']}>
          <Routes><Route element={<Layout />}><Route path="agents/:id" element={<Conversation />} /></Route></Routes>
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: /在办 1/ });
  return view;
}

beforeEach(() => {
  server.reads = 0;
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

  // No read is asked for at the card: one made now could still answer "running". The run's status change and the poll do.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(server.reads).toBe(readsAtCard);
  expect(rosterState(container)?.dataset.state).toBe('waiting');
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
  server.rows = [row(null)];
  fireEvent.click(screen.getByRole('button', { name: 'card arrives' }));
  fireEvent.click(screen.getByRole('button', { name: 'member decides' }));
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
