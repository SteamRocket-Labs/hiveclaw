// @vitest-environment jsdom
// v3 w4 (wait, item 3): 我的助理 › 设置 › 规则 counts the approvals the person can still decide, not every pending row, and the list it
// opens offers 批准 / 拒绝 only on those.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { useAuthStore } from '../../stores';
import { translateFromCatalog } from '../../test/i18nMock';
import type { Agent, User } from '../../types';
import AgentApprovalsSection from '../agent-detail/AgentApprovalsSection';
import RulesSection from './RulesSection';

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
  // v3 w4 integration: RulesSection now names the assistant through useSharedAssistantName (names slice).
  useSharedAssistantName: () => (name: string) => name,
  PLATFORM_ASSISTANT_ROLE: 'platform_assistant',
}));

const owner = { id: 'u-1', username: 'member1', email: 'member1@example.com', display_name: '成员一', role: 'member', tenant_id: 't-1', is_active: true,
  created_at: '2026-10-01T00:00:00Z' } as User;
const agent: Agent = { id: 'agent-me', name: 'My Assistant', role_description: '', status: 'idle', creator_id: 'u-1', owner_user_id: 'u-1', access_level: 'manage',
  is_owner: true, primary_model_id: 'm-1', tokens_used_today: 0, tokens_used_month: 0, heartbeat_enabled: false, heartbeat_interval_minutes: 60,
  heartbeat_active_hours: '09:00-18:00', created_at: '2026-11-01T00:00:00Z' };

// What GET /agents/{id}/approvals returns (backend/app/api/agents.py list_agent_approvals), run 51's leftovers included.
// What GET /agents/{id}/approvals returns (backend/app/api/agents.py list_agent_approvals), run 51's leftovers included.
const approval = (id: string, extra: Record<string, unknown> = {}) => ({
  id, agent_id: agent.id, action_type: 'review', details: {}, status: 'pending', expired: false, created_at: '2026-11-30T04:00:00+00:00', resolved_at: null,
  resolved_by: null, decision_id: `approval:${id}`, tool_name: null, normalized_arguments: null, input_hash: null, policy_snapshot_hash: null,
  expires_at: '2026-11-30T04:30:00+00:00', consumed_at: null, execution_status: 'pending', execution_receipt: null, team_reviewers: [], ...extra,
});
const waitingRow = approval('waiting');
const staleRow = approval('stale', { expired: true, created_at: '2026-11-08T04:00:00+00:00', expires_at: '2026-11-08T04:30:00+00:00' });
const decidedRow = approval('decided', { status: 'approved', resolved_at: '2026-11-30T04:05:00+00:00', execution_status: 'succeeded' });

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

const rules = () => mount(<RulesSection agent={agent} canManage canManagePermissions />);

it('counts only the pending approvals the person can still decide', async () => {
  api.getApprovals.mockResolvedValue([waitingRow, staleRow, approval('stale-2', { expired: true }), decidedRow]);
  rules();
  expect(await screen.findByRole('button', { name: '待处理审批 (1)' })).toBeTruthy();
});

it('offers no pending-approvals entry when every pending row is past its deadline or its age cap', async () => {
  api.getApprovals.mockResolvedValue([staleRow, approval('stale-2', { expired: true }), decidedRow]);
  rules();
  await waitFor(() => expect(api.getApprovals).toHaveBeenCalled());
  await screen.findByText('什么时候问你');
  expect(screen.queryByRole('button', { name: /待处理审批/ })).toBeNull();
});

it('lists an expired pending row as history, labelled expired and without 批准 / 拒绝, and counts only the row that waits', async () => {
  api.getApprovals.mockResolvedValue([waitingRow, staleRow, decidedRow]);
  mount(<AgentApprovalsSection agentId={agent.id} />);
  expect(await screen.findByText('1 项待审批')).toBeTruthy();
  // One decision to make: one pair of buttons.
  expect(screen.getAllByRole('button', { name: '批准' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: '拒绝' })).toHaveLength(1);
  // The stale row sits in the history, with the expired label.
  expect(screen.getAllByText('已过期').length).toBeGreaterThan(0);
});

// v3 w4 round 2: a delegated manager can read this list, but resolve answers 400 to anyone who is not the owner or an administrator
// (can_resolve_approval). The server says per row whether this caller can decide it (`can_decide`).
const othersRow = approval('others', { can_decide: false });

it('does not count a pending row this person cannot decide, so no 待处理审批 entry is offered for it', async () => {
  api.getApprovals.mockResolvedValue([othersRow, staleRow, decidedRow]);
  rules();
  await waitFor(() => expect(api.getApprovals).toHaveBeenCalled());
  await screen.findByText('什么时候问你');
  expect(screen.queryByRole('button', { name: /待处理审批/ })).toBeNull();
  cleanup();
  api.getApprovals.mockResolvedValue([{ ...waitingRow, can_decide: true }, othersRow]);
  rules();
  expect(await screen.findByRole('button', { name: '待处理审批 (1)' })).toBeTruthy();
});

it('offers 批准 / 拒绝 only on the rows this person can decide, and reads the others as waiting for someone else', async () => {
  api.getApprovals.mockResolvedValue([{ ...waitingRow, can_decide: true }, othersRow, staleRow]);
  mount(<AgentApprovalsSection agentId={agent.id} />);
  expect(await screen.findByText('1 项待审批')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: '批准' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: '拒绝' })).toHaveLength(1);
  expect(screen.getAllByText('等其他人决定')).toHaveLength(1);
  cleanup();
  // Only rows nobody here can decide: no heading of work to do, no buttons, the row still listed.
  api.getApprovals.mockResolvedValue([othersRow]);
  mount(<AgentApprovalsSection agentId={agent.id} />);
  expect(await screen.findByText('等其他人决定')).toBeTruthy();
  expect(screen.queryByText(/项待审批/)).toBeNull();
  expect(screen.queryByRole('button', { name: '批准' })).toBeNull();
  expect(screen.queryByRole('button', { name: '拒绝' })).toBeNull();
});

it('shows a time on an expired row in the history: when it ran out, else when it was asked', async () => {
  api.getApprovals.mockResolvedValue([staleRow, approval('stale-no-deadline', { expired: true, expires_at: null, created_at: '2026-11-01T05:00:00+00:00' })]);
  const { container } = mount(<AgentApprovalsSection agentId={agent.id} />);
  await screen.findAllByText('已过期');
  const times = Array.from(container.querySelectorAll('.agent-approvals-time-sm')).map((cell) => cell.textContent);
  expect(times).toEqual([new Date('2026-11-08T04:30:00+00:00').toLocaleString(), new Date('2026-11-01T05:00:00+00:00').toLocaleString()]);
});

// v3 w4 round 3: the list is what this caller may read and decide (`can_decide`), so its cache entry is theirs: a second member who signs
// in on the same page session must not be shown the first member's rows, not even until their own read answers.
function twoMembers(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const show = (user: User) => {
    useAuthStore.setState({ user });
    return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
  };
  return show;
}

it('does not count the previous member\'s approvals for the next member while the next member\'s read is on its way', async () => {
  const show = twoMembers(<RulesSection agent={agent} canManage canManagePermissions />);
  api.getApprovals.mockResolvedValue([{ ...waitingRow, can_decide: true }]);
  show(owner);
  expect(await screen.findByRole('button', { name: '待处理审批 (1)' })).toBeTruthy();
  cleanup();
  api.getApprovals.mockReturnValue(new Promise(() => undefined));
  show({ ...owner, id: 'u-2' });
  await waitFor(() => expect(api.getApprovals).toHaveBeenCalledTimes(2));
  await screen.findByText('什么时候问你');
  expect(screen.queryByRole('button', { name: /待处理审批/ })).toBeNull();
});

it('does not list the previous member\'s approvals, or their buttons, for the next member while the next member\'s read is on its way', async () => {
  const show = twoMembers(<AgentApprovalsSection agentId={agent.id} />);
  api.getApprovals.mockResolvedValue([{ ...waitingRow, can_decide: true }]);
  show(owner);
  expect(await screen.findByText('1 项待审批')).toBeTruthy();
  cleanup();
  api.getApprovals.mockReturnValue(new Promise(() => undefined));
  show({ ...owner, id: 'u-2' });
  await waitFor(() => expect(api.getApprovals).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(/项待审批/)).toBeNull();
  expect(screen.queryByRole('button', { name: '批准' })).toBeNull();
});
