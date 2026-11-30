// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import type { Agent } from '../../types';
import AbilitiesSection from '../colleague-settings/AbilitiesSection';
import RulesSection from '../colleague-settings/RulesSection';
import WorkspaceMcpServersView from '../workspace/WorkspaceMcpServersView';
import McpOAuthSettings from '../../components/McpOAuthSettings';
import OffboardingNotice from '../layout/OffboardingNotice';
import DelegationCard from '../agent-detail/DelegationCard';
import PlanModeRequestCard from '../agent-detail/PlanModeRequestCard';
import { presentSystemStep } from '../agent-detail/systemStepPresentation';
import { triggerScheduleLabel } from '../agent-detail/wakePolicyForm';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh' },
  }),
}));

const mocks = vi.hoisted(() => ({
  agentUpdate: vi.fn(),
  agentList: vi.fn(),
  agentPermissions: vi.fn(),
  agentApprovals: vi.fn(),
  agentCompanyRules: vi.fn(),
  llmModels: vi.fn(),
  listUsers: vi.fn(),
  getAgentExtensions: vi.fn(),
  listEnterpriseMcpServers: vi.fn(),
  getMcpOAuthStatus: vi.fn(),
  subagentList: vi.fn(),
  fileList: vi.fn(),
  assistantGet: vi.fn(),
  autonomyGet: vi.fn(),
  autonomyHistory: vi.fn(),
  guardPolicyGet: vi.fn(),
}));

vi.mock('../../api/domains/agents', () => ({
  agentApi: {
    update: mocks.agentUpdate,
    list: mocks.agentList,
    getPermissions: mocks.agentPermissions,
    getApprovals: mocks.agentApprovals,
    getCompanyRules: mocks.agentCompanyRules,
  },
}));

vi.mock('../../api/domains/enterprise', () => ({
  enterpriseApi: {
    llmModels: mocks.llmModels,
  },
}));

vi.mock('../../api/domains/users', () => ({
  usersApi: {
    list: mocks.listUsers,
  },
}));

vi.mock('../../api/domains/extensions', () => ({
  extensionsApi: {
    getAgentExtensions: mocks.getAgentExtensions,
    listEnterpriseMcpServers: mocks.listEnterpriseMcpServers,
    getMcpOAuthStatus: mocks.getMcpOAuthStatus,
    listEnterpriseMcpServerTools: vi.fn().mockResolvedValue([]),
    reviewEnterpriseMcpServerToolMetadata: vi.fn(),
    setAgentMcpAssignment: vi.fn(),
  },
}));

vi.mock('../../api/domains/subagents', () => ({ subagentApi: { list: mocks.subagentList } }));
vi.mock('../../api/domains/files', () => ({ fileApi: { list: mocks.fileList } }));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: mocks.assistantGet } }));
vi.mock('../../api/domains/autonomy', () => ({
  autonomyApi: {
    getActionPolicy: mocks.autonomyGet,
    getActionPolicyHistory: mocks.autonomyHistory,
    updateActionPolicy: vi.fn(),
  },
}));
vi.mock('../../api/domains/governance', () => ({ governanceApi: { getGuardPolicy: mocks.guardPolicyGet } }));
vi.mock('../../stores', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) => selector({
    user: { id: 'u-admin', username: 'admin', display_name: '管理员', role: 'org_admin', tenant_id: 't-1' },
  }),
}));

const defaultAssistant: Agent = {
  id: 'agent-own',
  name: 'My Assistant',
  role_description: "The user's assistant",
  role_revision: 'a'.repeat(64),
  status: 'idle',
  creator_id: 'u-admin',
  owner_user_id: 'u-admin',
  access_level: 'manage',
  is_owner: true,
  action_capabilities: {
    can_use: true,
    can_manage: true,
    can_manage_schedule: true,
    can_manage_channel: true,
    can_manage_permissions: true,
    can_transfer_ownership: false,
  },
  primary_model_id: 'm-1',
  tokens_used_today: 0,
  tokens_used_month: 0,
  heartbeat_enabled: false,
  heartbeat_interval_minutes: 240,
  heartbeat_active_hours: '09:00-18:00',
  created_at: '2026-11-01T00:00:00Z',
};

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.agentUpdate.mockResolvedValue({ ...defaultAssistant });
  mocks.llmModels.mockResolvedValue([{ id: 'm-1', label: 'MiniMax M3', enabled: true }]);
  mocks.getAgentExtensions.mockResolvedValue({ skills: [], mcp_servers: [] });
  mocks.subagentList.mockResolvedValue({ subagents: [] });
  mocks.fileList.mockResolvedValue([]);
  mocks.agentPermissions.mockResolvedValue({ scope_type: 'user', access_level: 'manage', is_owner: true, can_manage_permissions: true });
  mocks.agentApprovals.mockResolvedValue([]);
  mocks.agentCompanyRules.mockResolvedValue([]);
  mocks.autonomyGet.mockResolvedValue({ actions: {} });
  mocks.autonomyHistory.mockResolvedValue([]);
  mocks.guardPolicyGet.mockResolvedValue({ egress_guard: { tool_rules: [] }, rules: [] });
  mocks.assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'agent-own', name: 'My Assistant' } });
  mocks.agentList.mockResolvedValue([
    { id: 'agent-own', name: 'My Assistant', agent_type: 'native', owner_user_id: 'u-admin', creator_id: 'u-admin' },
    { id: 'agent-other', name: 'My Assistant', agent_type: 'native', owner_user_id: 'u-zhang', creator_id: 'u-zhang' },
    { id: 'agent-orphan', name: 'My Assistant', agent_type: 'native', owner_user_id: 'u-missing', creator_id: 'u-missing' },
    { id: 'agent-mac', name: 'rocky243deMacBook-Pro.local', agent_type: 'local_agent', owner_user_id: 'u-admin', creator_id: 'u-admin' },
  ]);
  mocks.listUsers.mockResolvedValue([
    { id: 'u-admin', username: 'admin', display_name: '管理员', email: 'admin@example.com' },
    { id: 'u-zhang', username: 'zhangsan', display_name: '张三', email: 'zhang@example.com' },
  ]);
});

afterEach(() => {
  cleanup();
});

describe('v3 w4 names: My Assistant never appears raw in Chinese UI', () => {
  it('shows 我的助理 in identity section and edit form, preserves stored "My Assistant" when name is untouched, and saves a new name when edited', async () => {
    const { container } = wrap(<AbilitiesSection agent={defaultAssistant} canManage />);
    expect(container.textContent).toContain('我的助理');
    expect(container.textContent).not.toContain('My Assistant');

    // Open identity modal: name input shows display name 我的助理, not My Assistant.
    fireEvent.click(screen.getByRole('button', { name: '改' }));
    const nameInput = screen.getByLabelText('名字') as HTMLInputElement;
    expect(nameInput.value).toBe('我的助理');

    // Edit greeting only and save: must NOT write display name 我的助理 back over stored default.
    const greetingInput = screen.getByLabelText('开场白') as HTMLTextAreaElement;
    fireEvent.change(greetingInput, { target: { value: '有什么可以帮你？' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(mocks.agentUpdate).toHaveBeenCalledTimes(1));
    const firstPayload = mocks.agentUpdate.mock.calls[0][1] as Record<string, unknown>;
    expect(firstPayload.name === undefined || firstPayload.name === 'My Assistant').toBe(true);
    expect(firstPayload.name).not.toBe('我的助理');
    expect(firstPayload.role_description).toBeUndefined();

    // Open again, type a genuinely new name, and save: must send that new name.
    mocks.agentUpdate.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '改' }));
    fireEvent.change(screen.getByLabelText('名字'), { target: { value: '研发助理' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(mocks.agentUpdate).toHaveBeenCalledTimes(1));
    expect((mocks.agentUpdate.mock.calls[0][1] as Record<string, unknown>).name).toBe('研发助理');
  });

  it('localizes DeepWiki employee chips as 我的助理 / owner label / 助理 and hides paired local computers', async () => {
    mocks.listEnterpriseMcpServers.mockResolvedValue([
      {
        id: 'srv-deepwiki',
        name: 'DeepWiki',
        server_key: 'deepwiki',
        status: 'connected',
        auth_status: 'none',
        transport: 'sse',
        tool_count: 3,
        agent_count: 4,
        agents: [
          { id: 'agent-own', name: 'My Assistant', enabled: true },
          { id: 'agent-other', name: 'My Assistant', enabled: true },
          { id: 'agent-orphan', name: 'My Assistant', enabled: true },
          { id: 'agent-mac', name: 'rocky243deMacBook-Pro.local', enabled: true },
        ],
      },
    ]);

    const { container } = render(<WorkspaceMcpServersView selectedTenantId="t-1" />);
    await screen.findByText('DeepWiki');
    await screen.findByText('我的助理');
    await screen.findByText('张三的助理');

    expect(container.textContent).toContain('我的助理');
    expect(container.textContent).toContain('张三的助理');
    expect(container.textContent).toContain('助理');
    expect(container.textContent).not.toContain('My Assistant');
    expect(container.textContent).not.toContain('rocky243deMacBook-Pro.local');
    expect(container.textContent).toContain('3 个员工');
  });

  it('localizes My Assistant in colleague rules modal, offboarding notice, MCP OAuth, delegation card, plan request card, system steps, and wake schedule', async () => {
    // RulesSection access modal
    const rulesView = wrap(
      <RulesSection
        agent={defaultAssistant}
        canManage
        canManagePermissions
        permissions={{ scope_type: 'company', scope_ids: [], department_ids: [], user_ids: [] } as any}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: translate('v3Settings.colleague.rules.manageAccess', 'Change access') }));
    expect(rulesView.container.textContent).toContain('我的助理');
    expect(rulesView.container.textContent).not.toContain('My Assistant');
    cleanup();

    // OffboardingNotice: v3 w4 r2: notice goes to the successor, so departing member's assistant is never 我的助理
    const handoverWithOwner = JSON.stringify({
      from_user_name: '张三',
      agents: [{ id: 'agent-other', name: 'My Assistant' }],
      knowledge: [],
      work: [],
      triggers: [],
      tools_needing_credentials: [{ agent_id: 'agent-other', agent_name: 'My Assistant', name: 'GitHub' }],
    });
    const offboardOwnerView = wrap(<OffboardingNotice body={handoverWithOwner} onNavigate={vi.fn()} />);
    expect(screen.getByRole('link', { name: '张三的助理' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '张三的助理 · GitHub' })).toBeTruthy();
    expect(offboardOwnerView.container.textContent).not.toContain('我的助理');
    expect(offboardOwnerView.container.textContent).not.toContain('My Assistant');
    cleanup();

    const handoverWithoutOwner = JSON.stringify({
      agents: [{ id: 'agent-other', name: 'My Assistant' }],
      knowledge: [],
      work: [],
      triggers: [],
      tools_needing_credentials: [{ agent_id: 'agent-other', agent_name: 'My Assistant', name: 'GitHub' }],
    });
    const offboardNeutralView = wrap(<OffboardingNotice body={handoverWithoutOwner} onNavigate={vi.fn()} />);
    expect(screen.getByRole('link', { name: '助理' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '助理 · GitHub' })).toBeTruthy();
    expect(offboardNeutralView.container.textContent).not.toContain('我的助理');
    expect(offboardNeutralView.container.textContent).not.toContain('My Assistant');
    cleanup();

    // McpOAuthSettings
    mocks.getMcpOAuthStatus.mockResolvedValue({
      server_id: 'srv-1',
      auth_status: 'connected',
      authorized_agents: [{ id: 'agent-own', name: 'My Assistant' }],
      registration: {},
      client_secret_configured: false,
    });
    const oauthView = render(<McpOAuthSettings serverId="srv-1" />);
    await waitFor(() => expect(oauthView.container.textContent).toContain('助理'));
    expect(oauthView.container.textContent).not.toContain('My Assistant');
    cleanup();

    // DelegationCard
    const deleView = render(
      <DelegationCard
        message={{
          id: 'm1',
          role: 'tool_call',
          content: '',
          toolName: 'delegate_to_agent',
          toolArgs: { agent_name: 'My Assistant' },
          toolMemberSummary: { kind: 'delegation', status: 'running', state: 'in_progress' },
        } as any}
      />,
    );
    expect(deleView.container.textContent).toContain('我的助理');
    expect(deleView.container.textContent).not.toContain('My Assistant');
    cleanup();

    // PlanModeRequestCard
    const planView = render(
      <PlanModeRequestCard agentName="My Assistant" reason="先整理计划" onApprove={vi.fn()} onDecline={vi.fn()} />,
    );
    expect(planView.container.textContent).toContain('我的助理');
    expect(planView.container.textContent).not.toContain('My Assistant');
    cleanup();

    // presentSystemStep
    const step = presentSystemStep(
      {
        id: 's1',
        title: 'Delegate',
        status: 'running',
        systemEvent: {
          type: 'runtime_action_started',
          metadata: { action_kind: 'a2a_delegation', status: 'running', target_agent_name: 'My Assistant' },
        },
      } as any,
      translate as any,
    );
    expect(step.summary).toContain('我的助理');
    expect(step.summary).not.toContain('My Assistant');

    // wakePolicyForm
    const sched = triggerScheduleLabel({ type: 'on_message', config: { from_agent_name: 'My Assistant' } }, translate as any);
    expect(sched).toContain('我的助理');
    expect(sched).not.toContain('My Assistant');
  });

  it('has no unlocalized raw agent.name render leaks in audited frontend UI files', () => {
    const srcRoot = path.resolve(__dirname, '../..');
    const auditedPatterns: Array<{ file: string; forbidden: RegExp }> = [
      { file: 'pages/colleague-settings/AbilitiesSection.tsx', forbidden: /<dd>\{agent\.name\}<\/dd>/ },
      { file: 'pages/colleague-settings/RulesSection.tsx', forbidden: /name:\s*agent\.name\b/ },
      { file: 'pages/workspace/WorkspaceMcpServersView.tsx', forbidden: />\{agentNameForDisplay\(agent\.name,\s*t\)\}</ },
      { file: 'pages/ScheduledWork.tsx', forbidden: /\{task\.agent\.name\}/ },
      { file: 'pages/UserManagement.tsx', forbidden: /className="ui-chip">\{agent\.name\}</ },
      { file: 'pages/CompanyKnowledgeControlPlane.tsx', forbidden: /label:\s*agent\.name\b/ },
      { file: 'components/McpOAuthSettings.tsx', forbidden: /<li key=\{agent\.id\}>\{agent\.name\}<\/li>/ },
      { file: 'components/TenantFeishuGroupRoutes.tsx', forbidden: /value=\{employee\.id\}>\{employee\.name\}<\/option>/ },
      { file: 'pages/workspace/CompanyOpeningGuide.tsx', forbidden: /value=\{row\.id\}>\{row\.name\}<\/option>/ },
      { file: 'pages/Projects.tsx', forbidden: /agents\.map\(row => <option key=\{row\.id\} value=\{row\.id\}>\{row\.name\}<\/option>\)/ },
      { file: 'pages/agent-detail/AgentA2ASection.tsx', forbidden: /className="agent-a2a-name">\{agent\.name\}</ },
      { file: 'pages/agent-detail/AgentAwareSection.tsx', forbidden: /\{agent\.name \|\| agent\.id\}/ },
      { file: 'pages/workspace/WorkspaceAgentInstalledToolsView.tsx', forbidden: /row\.installed_by_agent_name \|\| 'Unknown Agent'/ },
    ];

    for (const { file, forbidden } of auditedPatterns) {
      const content = fs.readFileSync(path.join(srcRoot, file), 'utf8');
      expect(content, `${file} still renders raw agent name`).not.toMatch(forbidden);
    }
  });
});
