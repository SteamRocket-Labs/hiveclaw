// @vitest-environment jsdom
// v3 w4 (wait, items 1 and 2): for the conversation on screen, the sidebar row, the in-flight list and the in-flight bar say what the
// conversation header says, in the same render. Run 52: a plaza post waits for the member's decision, the header says 等你决定 for the
// whole wait, and the row and the bar fell back to a grey 在办 135-216 ms after the card (the phase-based wait left `awaiting_approval`
// while the header, which reads the conversation itself, kept waiting). And when a run ended, 在办 stayed until the next read.
// The header is the real one, its model comes from the real timeline built from session events, and the page runs the same
// hooks AgentDetail runs; only the network is faked, with what GET /agents/sessions/sidebar returns (SidebarConversation).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
import type { ChatTranscriptEventPayload, RuntimePhase } from './agent-detail/chatRuntime';
import { hydrateSessionTranscriptEvents } from './agent-detail/sessionEventConsumer';
import { buildSessionHistoryProps } from './agent-detail/sessionHistoryProps';
import { useSidebarConversationRefresh } from './agent-detail/useSidebarConversationRefresh';
import InflightBar from './layout/InflightBar';
import Layout from './Layout';
import { SessionWorkbenchHeader } from './session-workbench/SessionWorkbenchChrome';
import { buildThreadTimeline } from './session-workbench/timelineModel';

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
const RUN = '11111111-1111-4111-8111-111111111111';
// What the server returns for the member's own conversation (every session carries is_current_user_session).
const session = { id: SESSION, agent_id: 'bot', user_id: member.id, title: 'Plaza post', is_current_user_session: true, audience_kind: 'direct', operator_view: false };
const row = (state: string | null, agent = 'bot') => ({ agent_id: agent, session_id: agent === 'bot' ? SESSION : 'beta-session', state,
  preview: '[E2E] 在公司广场发一条帖子', last_message_at: '2026-11-30T07:19:07.000Z' });

type Item = [kind: string, lifecycle: string, payload?: Record<string, unknown>, itemId?: string];
function events(items: Item[]): ChatTranscriptEventPayload[] {
  return items.map(([kind, lifecycle, payload = {}, itemId = kind], index) => {
    const sequence = index + 1;
    const at = `2026-11-30T04:00:${String(sequence).padStart(2, '0')}Z`;
    const base = { session_id: SESSION, thread_id: SESSION };
    const scope = kind === 'human_input' ? { ...base, level: 'session' }
      : kind === 'run' ? { ...base, level: 'run', turn_id: 'turn', run_id: RUN } : { ...base, level: 'round', turn_id: 'turn', run_id: RUN, round_id: 'round' };
    return { schema: 'hive.session_event', schema_version: 2, event_id: `event-${sequence}`, sequence, tenant_id: 'company', item_id: itemId, item_kind: kind,
      kind: `${kind}.${lifecycle}`, lifecycle, payload_schema: `hive.session.payload.${kind}.${lifecycle}.v2`, scope, actor: { type: 'runtime' },
      visibility: { audience: 'direct_user' }, payload, occurred_at: at, persisted_at: at } as unknown as ChatTranscriptEventPayload;
  });
}
const asked: Item[] = [['human_input', 'accepted', { intent: 'start_turn', content_parts: [{ type: 'text', text: 'Post to the plaza.' }] }], ['run', 'queued', {}, RUN]];
// The run ended asking a company approval (web_chat_runtime.py: run.completed, reason company_approval_required): the member's
// decision is pending, and the transcript says so for as long as it is.
const approvalAsked: Item[] = [...asked, ['tool_call', 'started', { name: 'plaza_create_post', arguments: { content: 'Team update' } }, 'call'],
  ['run', 'completed', { reason_code: 'company_approval_required' }, RUN]];
const answered: Item[] = [...asked, ['assistant_final', 'completed', { content: 'Posted.' }], ['run', 'completed', {}, RUN]];

// The conversation page, reduced to what this is about: the hooks AgentDetail runs with the live phase, and the real header
// built from the transcript. The buttons stand for what arrives: the approval card, the phase moving on, the member's decision.
// What the page starts with: a turn that has just been asked, or (a reload) a transcript as it was stored.
const start = { items: asked, phase: 'thinking' as RuntimePhase, status: 'running' as string | undefined, row: 'bot' as string };
function Conversation() {
  const [items, setItems] = useState<Item[]>(start.items);
  const [phase, setPhase] = useState<RuntimePhase>(start.phase);
  const [status, setStatus] = useState<string | undefined>(start.status);
  // AgentDetail keeps its hooks on every tab; only the chat tab shows the header (AgentDetail.tsx: activeTab === 'chat').
  const [chatTab, setChatTab] = useState(true);
  const messages = hydrateSessionTranscriptEvents(events(items), 0).messages;
  const model = buildThreadTimeline({ messages, activeSession: session as never, activeRunId: RUN.replaceAll('-', ''), activeRunStatus: status,
    runtimePhase: phase, isWaiting: false, isStreaming: phase === 'thinking' });
  useSidebarConversationRefresh({ invalidateQueries: () => Promise.resolve() } as never, member.id, session as never, undefined, phase);
  return (
    <div>
      <button type="button" onClick={() => { setItems(approvalAsked); setPhase('awaiting_approval'); setStatus('suspended'); }}>approval card arrives</button>
      <button type="button" onClick={() => { setPhase('done'); setStatus(undefined); }}>phase moves on</button>
      <button type="button" onClick={() => { setItems(answered); setPhase('done'); setStatus(undefined); }}>run ends</button>
      <button type="button" onClick={() => setChatTab(false)}>leave the chat tab</button>
      {chatTab && <SessionWorkbenchHeader model={model.header} history={buildSessionHistoryProps({ agentId: 'bot', sessions: [session], loading: false, activeSession: session,
        headerStatus: model.header.status, currentUserId: member.id, onNewSession: () => undefined, canManage: false })} />}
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
    const answer = (body: string) => new Response(body, { headers: { 'Content-Type': 'application/json' } });
    if (!isSidebar) return Promise.resolve(answer('[]'));
    const asked = JSON.stringify(server.rows);
    if (!server.hold) return Promise.resolve(answer(asked));
    return new Promise<Response>((resolve) => { server.held.push(() => resolve(answer(asked))); });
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
  await screen.findByRole('button', { name: /在办/ });
  return { ...view, client };
}

beforeEach(() => {
  Object.assign(start, { items: asked, phase: 'thinking', status: 'running' });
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

const rowOf = (container: HTMLElement, agent: string) => container.querySelector(`a[href*="/agents/${agent}"] .v3-roster-sub[data-state]`) as HTMLElement | null;
const header = () => screen.getByTestId('session-workbench-header');
const headerChip = () => header().querySelector('.swb-header-status') as HTMLElement | null;

function expectWaitingEverywhere(container: HTMLElement) {
  expect(headerChip()?.className).toContain('is-wait');
  expect(headerChip()?.textContent).toBe('等你决定');
  const sidebarRow = rowOf(container, 'bot');
  expect(sidebarRow?.dataset.state).toBe('waiting');
  expect(sidebarRow?.textContent).toContain('等你决定');
  expect(sidebarRow?.querySelector('.v3-dot.is-honey')).not.toBeNull();
  const bar = screen.getByRole('button', { name: /等你 1/ });
  // The other colleague (beta) is at work, so the bar also counts one 在办; the honey part is the wait.
  expect(bar.querySelector('.is-honey')?.textContent).toBe('等你 1');
  fireEvent.click(bar);
  const chip = within(screen.getByRole('dialog')).getByText('等你决定');
  expect(chip.className).toContain('ui-chip-warning');
  fireEvent.click(bar);
}

it('shows a conversation that waits for a company approval as honey 等你决定 in the header, the row, the list and the bar, and keeps it when the phase moves on and the read returns', async () => {
  // The server's word at that moment is the one the lab got: "running".
  server.rows = [row('running'), row('running', 'beta')];
  const { container, client } = await mount();
  expect(headerChip()?.textContent).toBe('运行中');

  fireEvent.click(screen.getByRole('button', { name: 'approval card arrives' }));
  expectWaitingEverywhere(container);

  // v3 w4: 135-216 ms after the card the live phase left awaiting_approval (the run ended, the active-run read said so) while the
  // transcript, and so the header, still wait for the decision. The row and the bar used to fall back to the grey 在办 here.
  fireEvent.click(screen.getByRole('button', { name: 'phase moves on' }));
  expectWaitingEverywhere(container);

  // The next sidebar refresh returns, and still says "running" for this conversation: the row stays honey.
  const reads = server.reads;
  await act(async () => { await client.invalidateQueries({ queryKey: ['sidebar-conversations'] }); });
  await waitFor(() => expect(server.reads).toBeGreaterThan(reads));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expectWaitingEverywhere(container);

  // Another colleague keeps what the server said: the bar counts it as 在办.
  expect(rowOf(container, 'beta')?.dataset.state).toBe('running');
  expect(screen.getByRole('button', { name: /等你 1/ }).textContent).toContain('在办 1');
});

it('stops saying 在办 in the row and the bar in the render in which the header says the run is done, whatever the read still says', async () => {
  server.rows = [row('running'), row('running', 'beta')];
  const { container } = await mount();
  expect(headerChip()?.textContent).toBe('运行中');
  expect(rowOf(container, 'bot')?.dataset.state).toBe('running');
  expect(screen.getByRole('button', { name: /在办 2/ })).toBeTruthy();

  // Any read from now on stays in flight, so only the header's own word can change what the row says.
  server.hold = true;
  fireEvent.click(screen.getByRole('button', { name: 'run ends' }));
  // No await: the same render that turns the header to 完成 turns the row and the bar.
  expect(headerChip()?.textContent).toBe('完成');
  expect(rowOf(container, 'bot')).toBeNull();
  expect(screen.queryByRole('button', { name: /在办 2/ })).toBeNull();
  // The other colleague is still at work, as the server says.
  expect(rowOf(container, 'beta')?.dataset.state).toBe('running');
  expect(screen.getByRole('button', { name: /在办 1/ }).textContent).not.toContain('等你');
});

// v3 w4 round 2: which state wins. The header's word replaces the server's only when one of the two says running.
it('keeps a done conversation done after a reload although its transcript still ends on an approval nobody can decide any more', async () => {
  // The approval ran out (past its deadline or the 7-day cap) or was rejected without a continuation: the server's read says done
  // (sidebar_conversations._pending_member_decision counts only approvals approval_is_waiting still honours, pinned by
  // test_sidebar_waits_for_an_approval_only_while_it_can_still_be_decided), the stored transcript still says "asked".
  Object.assign(start, { items: approvalAsked, phase: 'done', status: undefined });
  server.rows = [row(null), row('running', 'beta')];
  const { container } = await mount();
  expect(headerChip()?.textContent).toBe('等你决定');
  expect(rowOf(container, 'bot')).toBeNull();
  expect(screen.queryByRole('button', { name: /等你 1/ })).toBeNull();
  expect(screen.getByRole('button', { name: /在办 1/ }).textContent).not.toContain('等你');
});

it('keeps a wait the server reports although this tab\'s header still says the turn is done', async () => {
  // Another tab started a turn that ended asking a company approval; this tab\'s transcript has not heard of it.
  Object.assign(start, { items: answered, phase: 'done', status: undefined });
  server.rows = [row('waiting'), row('running', 'beta')];
  const { container } = await mount();
  expect(headerChip()?.textContent).toBe('完成');
  expect(rowOf(container, 'bot')?.dataset.state).toBe('waiting');
  expect(rowOf(container, 'bot')?.querySelector('.v3-dot.is-honey')).not.toBeNull();
  expect(screen.getByRole('button', { name: /等你 1/ }).querySelector('.is-honey')?.textContent).toBe('等你 1');
});

it('does not erase an older conversation\'s running row when the open newer conversation is done, whatever phase the page is in', async () => {
  // The colleague's row still names an older conversation that is running; the open one is a newer conversation that is done.
  Object.assign(start, { items: answered, phase: 'awaiting_approval', status: undefined });
  server.rows = [{ ...row('running'), session_id: 'an-older-conversation', preview: 'an older task' }, row('running', 'beta')];
  const { container } = await mount();
  expect(headerChip()?.textContent).toBe('完成');
  expect(rowOf(container, 'bot')?.dataset.state).toBe('running');
  // The list still opens the older conversation with its own preview.
  fireEvent.click(screen.getByRole('button', { name: /在办 2/ }));
  expect(within(screen.getByRole('dialog')).getByText('an older task')).toBeTruthy();
});

it('shows the server\'s state again when the member leaves the chat tab while the conversation waits', async () => {
  server.rows = [row('running'), row('running', 'beta')];
  const { container } = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'approval card arrives' }));
  expect(rowOf(container, 'bot')?.dataset.state).toBe('waiting');
  // The phase stays awaiting_approval in AgentDetail\'s hooks while the header is gone: nothing may keep the wait on the row.
  server.hold = true;
  fireEvent.click(screen.getByRole('button', { name: 'leave the chat tab' }));
  expect(screen.queryByTestId('session-workbench-header')).toBeNull();
  expect(rowOf(container, 'bot')?.dataset.state).toBe('running');
  expect(screen.queryByRole('button', { name: /等你 1/ })).toBeNull();
  expect(screen.getByRole('button', { name: /在办 2/ })).toBeTruthy();
});

it('keeps another conversation\'s wait on the colleague\'s row while the open conversation is running', async () => {
  // v3 w4 round 3: the colleague's row names an older conversation that the server says waits for the member; the open one is running.
  server.rows = [{ ...row('waiting'), session_id: 'an-other-conversation', preview: 'a post that needs you' }, row('running', 'beta')];
  const { container } = await mount();
  expect(headerChip()?.textContent).toBe('运行中');
  expect(rowOf(container, 'bot')?.dataset.state).toBe('waiting');
  expect(rowOf(container, 'bot')?.querySelector('.v3-dot.is-honey')).not.toBeNull();
  const bar = screen.getByRole('button', { name: /等你 1/ });
  expect(bar.querySelector('.is-honey')?.textContent).toBe('等你 1');
  fireEvent.click(bar);
  expect(within(screen.getByRole('dialog')).getByText('a post that needs you')).toBeTruthy();
});
