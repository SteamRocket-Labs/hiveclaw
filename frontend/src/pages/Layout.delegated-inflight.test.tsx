// @vitest-environment jsdom
// Run 59 (lab): the member handed five tasks to three colleagues in one conversation and, while all five were running, the bar said
// 在办 1 (only the assistant's own conversation) and listed no task; the phone showed no bar at all. The bar now counts and lists each
// task the open conversation handed to a colleague that is still in hand, the same on a desktop and on a phone, because it is the same
// Layout and the same composer. Only the network is faked, with what GET /agents/sessions/sidebar and GET /agents/{id}/runtime-tasks return.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import zh from '../i18n/zh.json';
import { useOpenConversationLiveStore, type OpenConversationLive } from '../stores/openConversationWaiting';
import { delegatedRefreshMs } from './layout/useDelegatedTasks';
import { useAuthStore } from '../stores';
import type { User } from '../types';
import InflightBar from './layout/InflightBar';
import Layout from './Layout';
import { assistantApi } from '../api/domains/assistant';

const server = vi.hoisted(() => ({ rows: [] as unknown[], tasks: [] as unknown[], taskReads: [] as string[] }));
vi.mock('../api/domains/agents', () => ({ agentApi: { list: vi.fn(() => Promise.resolve([
  { id: 'bot', name: 'My Assistant' }, { id: 'c1', name: '周报助手' }, { id: 'c2', name: '第五十七轮助手' },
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
const sidebarRow = (state: string | null) => ({ agent_id: 'bot', session_id: SESSION, state,
  preview: 'T11–T15 五件已派出', last_message_at: '2026-12-01T10:06:00.000Z' });
const task = (id: string, child: string, name: string, label: string | null) => ({ task_id: id, task_type: 'delegation', status: 'suspended',
  child_agent_id: child, child_agent_name: name, label, created_at: '2026-12-01T10:07:00.000Z' });
const FIVE = [
  task('t11', 'c2', '第五十七轮助手', 'T11 计算 99×99'), task('t12', 'c1', '周报助手', 'T12 写出春夏秋冬的拼音'),
  task('t13', 'c1', '周报助手', 'T13 1 小时等于多少秒'), task('t14', 'c2', '第五十七轮助手', 'T14 给晨星想一句口号'),
  task('t15', 'c1', '周报助手', 'T15 计算 2 的 10 次方'),
];

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}{location.search}{location.hash}</div>;
}

const RUNNING: OpenConversationLive = { agentId: 'bot', sessionId: SESSION, status: 'running' };
async function mount(width: number, live: OpenConversationLive | null = RUNNING) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('fetch', vi.fn().mockImplementation((input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }));
    if (url.includes('/agents/sessions/sidebar')) return answer(server.rows);
    if (url.includes('/runtime-tasks')) { server.taskReads.push(url); return answer(server.tasks); }
    return answer([]);
  }));
  const i18n = createInstance();
  await i18n.init({ lng: 'zh', resources: { en: { translation: en }, zh: { translation: zh } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // What the open conversation's header publishes (stores/openConversationWaiting): the member's own conversation, running.
  useOpenConversationLiveStore.setState({ live });
  const view = render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/agents/bot']}>
          <Routes><Route element={<Layout />}><Route path="agents/:id" element={<><InflightBar /><Where /></>} /></Route></Routes>
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  server.rows = [sidebarRow('running')];
  server.tasks = FIVE;
  server.taskReads = [];
  useAuthStore.getState().setAuth(member, 'synthetic-layout-token');
  localStorage.setItem('current_tenant_id', 'company');
});
afterEach(() => {
  cleanup();
  useOpenConversationLiveStore.setState({ live: null });
  useAuthStore.getState().logout();
  localStorage.clear();
  vi.unstubAllGlobals();
});

for (const [device, width] of [['a desktop', 1440], ['a phone', 390]] as const) {
  it(`counts and lists each task handed off from the open conversation on ${device}, instead of the assistant's one row`, async () => {
    await mount(width);
    // 5 tasks, not 5 + the assistant's own running conversation: the sidebar calls the conversation running because of these tasks.
    const bar = await screen.findByRole('button', { name: /在办 5/ });
    expect(bar.textContent).not.toContain('等你');

    // The read is the member's own conversation's delegations still in hand.
    const read = new URL(server.taskReads[0], 'http://x');
    expect(read.pathname).toBe('/api/agents/bot/runtime-tasks');
    expect(read.searchParams.get('task_type')).toBe('delegation');
    expect(read.searchParams.get('root_session_id')).toBe(SESSION);
    expect(read.searchParams.get('status')).toBe('pending,running,suspended,resumable');

    fireEvent.click(bar);
    const rows = within(screen.getByRole('dialog')).getAllByRole('button');
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('T11 计算 99×99'), expect.stringContaining('T12 写出春夏秋冬的拼音'), expect.stringContaining('T13 1 小时等于多少秒'),
      expect.stringContaining('T14 给晨星想一句口号'), expect.stringContaining('T15 计算 2 的 10 次方'),
    ]);
    expect(rows[0].textContent).toContain('第五十七轮助手');
    expect(rows[1].textContent).toContain('周报助手');
    for (const row of rows) expect(row.textContent).toContain('在办');
    expect(within(screen.getByRole('dialog')).queryByText('我的助理')).toBeNull();

    // A task opens its colleague's own conversation.
    fireEvent.click(rows[1]);
    expect(screen.getByTestId('where').textContent).toBe('/agents/c1#chat');
  });
}

it('keeps the assistant\'s own row when no task is in hand, and a wait the member owes beside the tasks', async () => {
  server.tasks = [];
  const { client } = await mount(390);
  fireEvent.click(await screen.findByRole('button', { name: /在办 1/ }));
  expect(within(screen.getByRole('dialog')).getAllByRole('button')).toHaveLength(1);
  expect(within(screen.getByRole('dialog')).getByText('T11–T15 五件已派出')).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });

  // The conversation also waits for the member's decision (an approval card): that stays, beside the tasks.
  server.tasks = FIVE.slice(0, 2);
  server.rows = [sidebarRow('waiting')];
  act(() => useOpenConversationLiveStore.setState({ live: { ...RUNNING, status: 'waiting' } })); // the header shows the card
  await act(async () => { await client.invalidateQueries(); });
  const bar = await screen.findByRole('button', { name: /等你 1/ });
  expect(bar.textContent).toContain('在办 2');
});

it('drops a task from the bar when the next read no longer lists it', async () => {
  const { client } = await mount(1440);
  await screen.findByRole('button', { name: /在办 5/ });
  server.tasks = FIVE.slice(0, 3);
  await act(async () => { await client.invalidateQueries({ queryKey: ['delegated-inflight'] }); });
  await waitFor(() => expect(screen.getByRole('button', { name: /在办 3/ })).toBeTruthy());
  server.tasks = [];
  await act(async () => { await client.invalidateQueries({ queryKey: ['delegated-inflight'] }); });
  // Nothing in hand any more: the bar is the sidebar's own read again (the assistant's running conversation).
  await waitFor(() => expect(screen.getByRole('button', { name: /在办 1/ })).toBeTruthy());
});

it('refreshes on the sidebar\'s 15 s pace only while the conversation runs or a task is listed', () => {
  expect(delegatedRefreshMs('running', [])).toBe(15000);
  expect(delegatedRefreshMs('waiting', undefined)).toBe(15000);
  expect(delegatedRefreshMs('finished', [{}])).toBe(15000);
  expect(delegatedRefreshMs('finished', [])).toBe(false);
  expect(delegatedRefreshMs('failed', undefined)).toBe(false);
});

it('reads nothing while no conversation of the member\'s own is open', async () => {
  await mount(1440, null);
  await screen.findByRole('button', { name: /在办 1/ });
  expect(server.taskReads).toEqual([]);
});

it('names a task handed to an inherited default assistant 助理, not 我的助理 (the viewer-aware rule from the G8 run)', async () => {
  // The member's own assistant is bound ('bot'); the colleague the task went to is another bot still named My Assistant,
  // for example one handed over when its owner left.
  vi.mocked(assistantApi.get).mockResolvedValue({ agent: { id: 'bot' } } as never);
  try {
    server.tasks = [task('t21', 'inherited', 'My Assistant', 'T21 汇总上周报价')];
    await mount(1440);
    fireEvent.click(await screen.findByRole('button', { name: /在办 1/ }));
    const row = await waitFor(() => {
      const found = within(screen.getByRole('dialog')).getByText('T21 汇总上周报价').closest('button');
      expect(found?.textContent).toContain('助理');
      return found!;
    });
    expect(row.textContent).not.toContain('我的助理');
  } finally {
    vi.mocked(assistantApi.get).mockResolvedValue({ agent: null } as never);
  }
});
