// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import type { Agent } from '../../types';
import { ProjectWorkbench } from '../Projects';
import ScheduledWork from '../ScheduledWork';
import Messages from '../Messages';
import AgentA2ASection from '../agent-detail/AgentA2ASection';
import AgentAwareSection from '../agent-detail/AgentAwareSection';
import RulesSection from '../colleague-settings/RulesSection';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh' },
  }),
}));

const mocks = vi.hoisted(() => ({
  agentList: vi.fn(),
  assistantGet: vi.fn(),
  projectsList: vi.fn(),
  projectsRead: vi.fn(),
  triggerList: vi.fn(),
  inbox: vi.fn(),
  a2aListCollaborators: vi.fn(),
  a2aGetManagement: vi.fn(),
  listWorkflowDefinitions: vi.fn(),
  agentApprovals: vi.fn(),
  agentCompanyRules: vi.fn(),
  autonomyGet: vi.fn(),
  autonomyHistory: vi.fn(),
  guardPolicyGet: vi.fn(),
}));

vi.mock('../../api/domains/agents', () => ({
  agentApi: {
    list: mocks.agentList,
    getApprovals: mocks.agentApprovals,
    getCompanyRules: mocks.agentCompanyRules,
  },
}));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: mocks.assistantGet } }));
vi.mock('../../api/domains/projects', () => ({
  projectsApi: {
    list: mocks.projectsList,
    read: mocks.projectsRead,
  },
}));
vi.mock('../../api/domains/triggers', () => ({ triggerApi: { list: mocks.triggerList, update: vi.fn() } }));
vi.mock('../../api/domains/messages', () => ({ messageApi: { inbox: mocks.inbox, markRead: vi.fn(), markAllRead: vi.fn() } }));
vi.mock('../../api/domains/a2a', () => ({
  a2aApi: {
    listCollaborators: mocks.a2aListCollaborators,
    getManagement: mocks.a2aGetManagement,
  },
}));
vi.mock('../../api/domains/workflows', () => ({ listWorkflowDefinitions: mocks.listWorkflowDefinitions }));
vi.mock('../../api/domains/autonomy', () => ({
  autonomyApi: {
    getActionPolicy: mocks.autonomyGet,
    getActionPolicyHistory: mocks.autonomyHistory,
    updateActionPolicy: vi.fn(),
  },
}));
vi.mock('../../api/domains/governance', () => ({ governanceApi: { getGuardPolicy: mocks.guardPolicyGet } }));
vi.mock('../../components/MachineIdentityControls', () => ({ default: () => null }));
vi.mock('../../components/RemoteA2AControls', () => ({ default: () => null }));
vi.mock('../agent-detail/TeamMemorySummaryCard', () => ({ default: () => null }));
vi.mock('../agent-detail/PlanQueueSection', () => ({ default: () => null }));
vi.mock('../agent-detail/RoutineWorkStatus', () => ({ default: () => null }));
vi.mock('../../stores', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) => selector({
    user: { id: 'u-admin', username: 'admin', display_name: '管理员', role: 'org_admin', tenant_id: 't-1' },
  }),
}));

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const ownAndColleagueAgents = [
  { id: 'agent-own', name: 'My Assistant', access_level: 'manage', creator_username: '管理员' },
  { id: 'agent-other', name: 'My Assistant', access_level: 'manage', creator_username: '张三' },
  { id: 'agent-no-owner', name: 'My Assistant', access_level: 'manage' },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'agent-own', name: 'My Assistant' } });
  mocks.agentList.mockResolvedValue(ownAndColleagueAgents);
  mocks.projectsList.mockResolvedValue({
    projects: [{ id: 'p-1', title: '研究项目', revision: 1, archived: false }],
    next_offset: null,
  });
  mocks.projectsRead.mockResolvedValue({
    id: 'p-1',
    title: '研究项目',
    revision: 1,
    owner_user_id: 'u-admin',
    can_manage: true,
    can_write: true,
    archived: false,
    next_offset: null,
    grants: [],
    entries: [],
  });
  mocks.listWorkflowDefinitions.mockResolvedValue([]);
  mocks.agentApprovals.mockResolvedValue([]);
  mocks.agentCompanyRules.mockResolvedValue([]);
  mocks.autonomyGet.mockResolvedValue({ actions: {} });
  mocks.autonomyHistory.mockResolvedValue([]);
  mocks.guardPolicyGet.mockResolvedValue({ egress_guard: { tool_rules: [] }, rules: [] });
});

afterEach(() => {
  cleanup();
});

describe('v3 w4 r2: shared-view helper on lists that can include other people\'s assistants', () => {
  it('Projects source picker shows 我的助理 once and other assistants with owner or neutral label', async () => {
    wrap(<ProjectWorkbench scope={{ userId: 'u-admin', tenantId: 't-1' }} projectId="p-1" />);
    const select = await screen.findByRole('combobox', { name: translate('projects.employee') });
    await waitFor(() => {
      const labels = Array.from(select.querySelectorAll('option')).map((opt) => opt.textContent);
      expect(labels).toContain('我的助理');
      expect(labels).toContain('张三的助理');
      expect(labels).toContain('助理');
      expect(labels.filter((label) => label === '我的助理')).toHaveLength(1);
    });
  });

  it('AgentAwareSection wake-rule agent picker shows 我的助理 once and other assistants not as 我的助理', async () => {
    wrap(
      <AgentAwareSection
        agentId="agent-own"
        awareTriggers={[]}
        reflectionSessions={[]}
        reflectionMessages={{}}
        autonomyOverview={{ triggers: [], recent_attempts: [], findings: [] }}
        expandedReflection={null}
        showAllTriggers={false}
        reflectionPage={1}
        onSetExpandedReflection={vi.fn()}
        onSetReflectionMessages={vi.fn()}
        onSetShowAllTriggers={vi.fn()}
        onSetReflectionPage={vi.fn()}
        onRefetchTriggers={vi.fn()}
        initialShowCreateWake
      />,
    );
    const select = await screen.findByRole('combobox', { name: translate('agent.aware.selectAgent', 'Select agent') });
    await waitFor(() => {
      const labels = Array.from(select.querySelectorAll('option')).map((opt) => opt.textContent);
      expect(labels).toEqual(['我的助理', '张三的助理', '助理']);
    });
  });

  it('AgentA2ASection shows 我的助理 only for the viewer\'s assistant and neutral/owner labels for colleagues', async () => {
    mocks.a2aListCollaborators.mockResolvedValue({
      same_owner_agents: [{ id: 'agent-own', name: 'My Assistant', role_description: 'Own' }],
      public_agents: [{ id: 'agent-other', name: 'My Assistant', role_description: 'Colleague' }],
      collaboration_groups: [],
    });
    mocks.a2aGetManagement.mockResolvedValue({ groups: [] });

    const { container } = wrap(<AgentA2ASection agentId="agent-own" canManage />);
    await waitFor(() => {
      const names = Array.from(container.querySelectorAll('.agent-a2a-name')).map((el) => el.textContent);
      expect(names).toEqual(['我的助理', '助理']);
    });
  });

  it('ScheduledWork shows 我的助理 only for viewer\'s own assistant and not for colleagues\' assistants or failed banners', async () => {
    mocks.triggerList.mockImplementation(async (agentId: string) => {
      if (agentId === 'agent-no-owner') throw new Error('unavailable');
      return [
        {
          id: `t-${agentId}`,
          name: `任务-${agentId}`,
          type: 'webhook',
          is_enabled: true,
          config: { created_by: 'u-admin' },
        },
      ];
    });

    const { container } = wrap(<ScheduledWork />);
    await screen.findByText('任务-agent-own');
    await screen.findByText('任务-agent-other');

    await waitFor(() => {
      const ownRow = screen.getByText('任务-agent-own').closest('section')!;
      const otherRow = screen.getByText('任务-agent-other').closest('section')!;
      expect(ownRow.textContent).toContain('我的助理 · ');
      expect(otherRow.textContent).toContain('张三的助理 · ');
      expect(otherRow.textContent).not.toContain('我的助理');
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('助理');
    expect(alert?.textContent).not.toContain('我的助理');
  });

  it('Messages inbox uses shared display so peer assistants without viewer match never read 我的助理', async () => {
    mocks.inbox.mockResolvedValue([
      {
        id: 'm-1',
        msg_type: 'text',
        sender_name: 'My Assistant',
        receiver_name: 'My Assistant',
        content: '同步进展',
        created_at: '2026-11-30T00:00:00Z',
      },
    ]);

    const { container } = wrap(<Messages />);
    await screen.findByText('同步进展');
    expect(container.querySelector('.messages-page-sender')?.textContent).toBe('助理');
    expect(container.textContent).not.toContain('我的助理');
    expect(container.textContent).not.toContain('My Assistant');
  });

  it('RulesSection access modal labels a colleague\'s assistant as 张三的助理 instead of 我的助理 when an admin opens it', async () => {
    const colleagueAssistant: Agent = {
      id: 'agent-other',
      name: 'My Assistant',
      creator_username: '张三',
      role_description: "The user's assistant",
      status: 'idle',
      creator_id: 'u-zhang',
      owner_user_id: 'u-zhang',
      access_level: 'manage',
      is_owner: false,
      primary_model_id: 'm-1',
      tokens_used_today: 0,
      tokens_used_month: 0,
      heartbeat_enabled: false,
      heartbeat_interval_minutes: 240,
      heartbeat_active_hours: '09:00-18:00',
      created_at: '2026-11-01T00:00:00Z',
    };

    const { container } = wrap(
      <RulesSection
        agent={colleagueAssistant}
        canManage
        canManagePermissions
        permissions={{ scope_type: 'company', scope_ids: [], department_ids: [], user_ids: [] } as any}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: translate('v3Settings.colleague.rules.manageAccess', 'Change access') }));
    await waitFor(() => expect(container.textContent).toContain('张三的助理'));
    expect(container.textContent).not.toContain('我的助理');
    expect(container.textContent).not.toContain('My Assistant');
  });
});
