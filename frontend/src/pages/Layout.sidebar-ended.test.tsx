// @vitest-environment jsdom
// v3 w3 (wait, item 3): when the open conversation's run ends (done, stopped or failed), the sidebar row, the bar and the
// list stop saying 在办 at once, not after the next read of the sidebar has come back.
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

// `hold` keeps the next sidebar reads open until `answer` is called: the page is looked at while the server has not answered.
const server = vi.hoisted(() => ({ rows: [] as unknown[], reads: 0, hold: false, waiting: [] as Array<() => void> }));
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
const SESSION = '704090e5-ad42-5d22-8bea-b3174b053478';
const row = (state: string | null) => ({ agent_id: 'bot', session_id: SESSION, state, preview: '[E2E] 帮我把公司广场最近二十条帖子逐条总结成表格',
  last_message_at: '2026-11-30T07:28:28.000Z' });
const answer = (rows: unknown[]) => {
  server.rows = rows;
  act(() => { server.waiting.splice(0).forEach((release) => release()); });
};

// The conversation page reduced to what this is about: the live phase, the hook AgentDetail calls with it, and the bar.
function Conversation() {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<RuntimePhase>('thinking');
  useSidebarConversationRefresh(queryClient, member.id, { id: SESSION, audience_kind: 'direct', operator_view: false } as never, undefined, phase);
  return (
    <div>
      <button type="button" onClick={() => setPhase('done')}>run ends</button>
      <button type="button" onClick={() => setPhase('cancelled')}>run is stopped</button>
      <button type="button" onClick={() => setPhase('failed')}>run fails</button>
      <InflightBar />
    </div>
  );
}

async function mount(ready = /在办 1/) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('fetch', vi.fn().mockImplementation((input: RequestInfo | URL) => {
    const isSidebar = String(input instanceof Request ? input.url : input).includes('/agents/sessions/sidebar');
    const respond = () => new Response(JSON.stringify(isSidebar ? server.rows : []), { headers: { 'Content-Type': 'application/json' } });
    if (!isSidebar) return Promise.resolve(respond());
    server.reads += 1;
    return server.hold ? new Promise<Response>((resolve) => server.waiting.push(() => resolve(respond()))) : Promise.resolve(respond());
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
  await screen.findByRole('button', { name: ready });
  return view;
}

beforeEach(() => {
  Object.assign(server, { reads: 0, hold: false, waiting: [] });
  useAuthStore.getState().setAuth(member, 'synthetic-layout-token');
  localStorage.setItem('current_tenant_id', 'company');
});
afterEach(() => {
  server.waiting.splice(0).forEach((release) => release());
  cleanup();
  useAuthStore.getState().logout();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const rosterState = (container: HTMLElement) => container.querySelector('.v3-roster-sub[data-state]') as HTMLElement | null;

it.each([
  ['the run ends', 'run ends'],
  ['the run is stopped', 'run is stopped'],
])('says nothing is in progress in the sidebar row, the bar and the list when %s, before the sidebar read answers', async (_name, button) => {
  server.rows = [row('running')];
  const { container } = await mount();
  expect(rosterState(container)?.dataset.state).toBe('running');
  fireEvent.click(screen.getByRole('button', { name: /在办 1/ }));
  expect(within(screen.getByRole('dialog')).getByText('在办').className).toContain('ui-chip');

  // The server has not answered the read the end of the run asks for.
  server.hold = true;
  fireEvent.click(screen.getByRole('button', { name: button }));

  await waitFor(() => expect(rosterState(container)).toBeNull());
  expect(screen.queryByRole('button', { name: /在办|等你/ })).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(container.querySelector('.v3-dot.is-run')).toBeNull();

  // And it stays that way when the server's answer is that nothing is in progress.
  answer([row(null)]);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(rosterState(container)).toBeNull();
  expect(screen.queryByRole('button', { name: /在办|等你/ })).toBeNull();
});

it('shows a failed run as not finished at once, in the row only, and clears the bar', async () => {
  server.rows = [row('running')];
  const { container } = await mount();
  server.hold = true;
  fireEvent.click(screen.getByRole('button', { name: 'run fails' }));
  await waitFor(() => expect(rosterState(container)?.dataset.state).toBe('failed'));
  expect(rosterState(container)?.textContent).toContain('没做完');
  expect(screen.queryByRole('button', { name: /在办|等你/ })).toBeNull();
});

it('takes the server\'s word afterwards: a colleague still working on a finished run shows as in progress again', async () => {
  server.rows = [row('running')];
  const { container } = await mount();
  server.hold = true;
  fireEvent.click(screen.getByRole('button', { name: 'run ends' }));
  await waitFor(() => expect(rosterState(container)).toBeNull());
  answer([row('running')]);
  await waitFor(() => expect(rosterState(container)?.dataset.state).toBe('running'));
  expect(screen.getByRole('button', { name: /在办 1/ })).toBeTruthy();
});

it('leaves a conversation that is waiting for the member waiting when its run ends', async () => {
  server.rows = [row('waiting')];
  const { container } = await mount(/等你 1/);
  server.hold = true;
  fireEvent.click(screen.getByRole('button', { name: 'run ends' }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(rosterState(container)?.dataset.state).toBe('waiting');
  expect(screen.getByRole('button', { name: /等你 1/ })).toBeTruthy();
});
