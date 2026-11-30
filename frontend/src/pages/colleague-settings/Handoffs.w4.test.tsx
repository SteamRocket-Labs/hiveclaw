// @vitest-environment jsdom
// v3 w4 (wait, item 4): 它做过什么 counts the work the colleague handed to other colleagues, a first task for a colleague it has just
// created included, not the business tasks assigned to it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { useAuthStore } from '../../stores';
import { translateFromCatalog } from '../../test/i18nMock';
import type { Agent, User } from '../../types';
import HistorySection from './HistorySection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));

const api = vi.hoisted(() => ({
  getApprovals: vi.fn(), getCompanyRules: vi.fn(), listOwn: vi.fn(), getActionPolicy: vi.fn(),
  listRuntimeTasks: vi.fn(), listTasks: vi.fn(), listTriggers: vi.fn(), listSessions: vi.fn(), listActivity: vi.fn(),
}));
vi.mock('../../api/domains/agents', () => ({ agentApi: { getApprovals: api.getApprovals, getCompanyRules: api.getCompanyRules, resolveApproval: vi.fn() } }));
vi.mock('../../api/domains/memory', () => ({ memoryApi: { listOwn: api.listOwn, deleteOwn: vi.fn() } }));
vi.mock('../../api/domains/autonomy', () => ({ autonomyApi: { getActionPolicy: api.getActionPolicy, listRuntimeTasks: api.listRuntimeTasks } }));
vi.mock('../../api/domains/tasks', () => ({ taskApi: { list: api.listTasks } }));
vi.mock('../../api/domains/triggers', () => ({ triggerApi: { list: api.listTriggers } }));
vi.mock('../../api/domains/chat', () => ({ chatApi: { listSessions: api.listSessions } }));
vi.mock('../../api/domains/activity', () => ({ activityApi: { list: api.listActivity } }));
vi.mock('../ScheduledWork', () => ({ default: () => <div data-testid="scheduled-work-mock" /> }));
vi.mock('../assistant/assistantScope', () => ({
  useAssistantAgentId: () => 'agent-me',
  useAssistantTenant: (fallback: string | null) => fallback || 't-1',
  assistantNameForDisplay: (name: string) => name,
  PLATFORM_ASSISTANT_ROLE: 'platform_assistant',
}));

const owner = { id: 'u-1', username: 'member1', email: 'member1@example.com', display_name: '成员一', role: 'member', tenant_id: 't-1', is_active: true,
  created_at: '2026-10-01T00:00:00Z' } as User;
const agent: Agent = { id: 'agent-me', name: 'My Assistant', role_description: '', status: 'idle', creator_id: 'u-1', owner_user_id: 'u-1', access_level: 'manage',
  is_owner: true, primary_model_id: 'm-1', tokens_used_today: 0, tokens_used_month: 0, heartbeat_enabled: false, heartbeat_interval_minutes: 60,
  heartbeat_active_hours: '09:00-18:00', created_at: '2026-11-01T00:00:00Z' };

// What GET /agents/{id}/approvals returns (backend/app/api/agents.py list_agent_approvals), run 51's leftovers included.
function mount(ui: ReactElement) {
  useAuthStore.setState({ user: owner });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  api.listOwn.mockResolvedValue([]);
  api.getCompanyRules.mockResolvedValue([]);
  api.getActionPolicy.mockResolvedValue({ schema: 'hive.owner_action_policy.v1', actions: {}, version: 1, revision_id: null, content_hash: 'h', source: 'default', valid: true,
    error_code: null, can_manage: true });
  api.listTasks.mockResolvedValue([]);
  api.listTriggers.mockResolvedValue([]);
  api.listSessions.mockResolvedValue([]);
  api.listActivity.mockResolvedValue([]);
  api.listRuntimeTasks.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
  vi.clearAllMocks();
});

const handoffs = () => mount(<HistorySection agent={agent} />);
// What GET /agents/{id}/runtime-tasks?task_type=delegation returns (autonomy_overview.build_runtime_task_view).
const delegation = (id: string, status: string) => ({ task_id: id, task_type: 'delegation', status, display_summary: '', attention_reason: null,
  created_at: '2026-11-30T04:10:00+00:00', started_at: '2026-11-30T04:10:01+00:00', completed_at: null, artifact: null });
const statOf = (label: string) => screen.getByText(label).closest('.v3-stat') as HTMLElement;

it('counts the work the colleague handed to other colleagues, a first task for a colleague it just created included', async () => {
  // run 52 step 3: 我的助理 handed the intro task to the new colleague; no business task exists, so GET /agents/{id}/tasks is empty.
  api.listTasks.mockResolvedValue([]);
  api.listRuntimeTasks.mockResolvedValue([delegation('first-task', 'running'), delegation('older', 'completed')]);
  handoffs();
  await waitFor(() => expect(within(statOf('交给同事的事')).getByText('2')).toBeTruthy());
  expect(api.listRuntimeTasks).toHaveBeenCalledWith(agent.id, { taskType: 'delegation', limit: 200 });
  // It says what it counts: a window and whose work. And the list below is the tasks assigned to it, under its own name.
  expect(within(statOf('交给同事的事')).getByText('近 30 天，你发起的')).toBeTruthy();
  expect(screen.getByText('分给它的任务')).toBeTruthy();
  expect(screen.getByText('还没有分给它的任务。')).toBeTruthy();
  expect(screen.queryByText('交出去的事')).toBeNull();
  expect(screen.queryByText('最近交出去的事')).toBeNull();
});

it('shows 0 when nothing was handed over, and a dash, not a number, while the read has not answered or has failed', async () => {
  handoffs();
  await waitFor(() => expect(within(statOf('交给同事的事')).getByText('0')).toBeTruthy());
  cleanup();
  api.listRuntimeTasks.mockRejectedValue(new Error('network'));
  handoffs();
  await waitFor(() => expect(api.listRuntimeTasks).toHaveBeenCalledTimes(2));
  expect(within(statOf('交给同事的事')).getByText('–')).toBeTruthy();
  expect(within(statOf('交给同事的事')).queryByText('0')).toBeNull();
});

// v3 w4 round 2: the count is the signed-in member's own delegations, so its cache entry is theirs: another member who signs in
// on the same page session must not see the previous member's number, not even until their own read answers.
it('does not show the previous member\'s count to the next member while the next member\'s read is on its way', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const show = () => render(<QueryClientProvider client={client}><MemoryRouter><HistorySection agent={agent} /></MemoryRouter></QueryClientProvider>);
  useAuthStore.setState({ user: owner });
  api.listRuntimeTasks.mockResolvedValue([delegation('a1', 'running'), delegation('a2', 'completed'), delegation('a3', 'completed')]);
  show();
  await waitFor(() => expect(within(statOf('交给同事的事')).getByText('3')).toBeTruthy());
  cleanup();
  useAuthStore.setState({ user: { ...owner, id: 'u-2' } });
  api.listRuntimeTasks.mockReturnValue(new Promise(() => undefined));
  show();
  await waitFor(() => expect(api.listRuntimeTasks).toHaveBeenCalledTimes(2));
  expect(within(statOf('交给同事的事')).getByText('–')).toBeTruthy();
  expect(within(statOf('交给同事的事')).queryByText('3')).toBeNull();
});
