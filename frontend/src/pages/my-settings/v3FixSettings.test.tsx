// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { useAuthStore } from '../../stores';
import type { Agent, User } from '../../types';
import ColleagueSettings from '../colleague-settings/ColleagueSettings';
import MySettings from './MySettings';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh', changeLanguage: vi.fn().mockResolvedValue(undefined) },
  }),
}));

const agentApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  getById: vi.fn(),
  getPermissions: vi.fn(),
  update: vi.fn(),
  updatePermissions: vi.fn(),
  getChannelCapabilities: vi.fn(),
  getApprovals: vi.fn(),
  getCompanyRules: vi.fn(),
}));

const enterpriseApiMocks = vi.hoisted(() => ({
  llmModels: vi.fn(),
}));

const extensionsApiMocks = vi.hoisted(() => ({
  getAgentExtensions: vi.fn(),
  setAgentMcpAssignment: vi.fn(),
}));

const subagentApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
}));

const fileApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(),
}));

const taskApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
}));

const triggerApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  update: vi.fn(),
}));

const chatApiMocks = vi.hoisted(() => ({
  listSessions: vi.fn(),
}));

const activityApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
}));

const memoryApiMocks = vi.hoisted(() => ({
  listOwn: vi.fn(),
  deleteOwn: vi.fn(),
}));

const autonomyApiMocks = vi.hoisted(() => ({
  getActionPolicy: vi.fn(),
  getActionPolicyHistory: vi.fn(),
  updateActionPolicy: vi.fn(),
}));

const governanceApiMocks = vi.hoisted(() => ({
  getGuardPolicy: vi.fn(),
}));

const vaultApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  replace: vi.fn(),
  remove: vi.fn(),
}));

const localBridgeApiMocks = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getInstallGuide: vi.fn(),
  approvePairing: vi.fn(),
  rejectPairing: vi.fn(),
  revokeConnection: vi.fn(),
}));

const knowledgeApiMocks = vi.hoisted(() => ({
  myPersonalGrants: vi.fn(),
  myPersonalDeleteGrant: vi.fn(),
}));

const plazaApiMocks = vi.hoisted(() => ({
  listUsers: vi.fn(),
}));

vi.mock('../../api/domains/agents', () => ({ agentApi: agentApiMocks }));
vi.mock('../../api/domains/enterprise', () => ({ enterpriseApi: enterpriseApiMocks }));
vi.mock('../../api/domains/extensions', () => ({ extensionsApi: extensionsApiMocks }));
vi.mock('../../api/domains/subagents', () => ({ subagentApi: subagentApiMocks }));
vi.mock('../../api/domains/files', () => ({ fileApi: fileApiMocks }));
vi.mock('../../api/domains/tasks', () => ({ taskApi: taskApiMocks }));
vi.mock('../../api/domains/triggers', () => ({ triggerApi: triggerApiMocks }));
vi.mock('../../api/domains/chat', () => ({ chatApi: chatApiMocks }));
vi.mock('../../api/domains/activity', () => ({ activityApi: activityApiMocks }));
vi.mock('../../api/domains/memory', () => ({ memoryApi: memoryApiMocks }));
vi.mock('../../api/domains/autonomy', () => ({ autonomyApi: autonomyApiMocks }));
vi.mock('../../api/domains/governance', () => ({ governanceApi: governanceApiMocks }));
vi.mock('../../api/domains/vault', () => ({ vaultApi: vaultApiMocks }));
vi.mock('../../api/domains/localBridge', () => ({ localBridgeApi: localBridgeApiMocks }));
vi.mock('../../api/domains/knowledge', () => ({ knowledgeApi: knowledgeApiMocks }));
vi.mock('../../api/domains/plaza', () => ({ plazaApi: plazaApiMocks }));
vi.mock('../assistant/assistantScope', () => ({
  useAssistantAgentId: () => 'agent-bound-assistant',
  useAssistantTenant: (fallback: string | null) => fallback || 't-1',
  assistantNameForDisplay: (name: string, label: string) => (name === 'My Assistant' ? label : name),
  // v3 w4 r2: RulesSection and ScheduledWork now use useSharedAssistantName
  useSharedAssistantName: () => (name: string, agentId?: string | null, ownerName?: string | null) =>
    name !== 'My Assistant' ? name : agentId === 'agent-bound-assistant' ? '我的助理' : ownerName ? `${ownerName}的助理` : '助理',
  PLATFORM_ASSISTANT_ROLE: "The user's assistant",
}));

const memberUser: User = {
  id: 'u-1',
  username: 'lixiang',
  email: 'lixiang@example.com',
  display_name: '李想',
  role: 'member',
  tenant_id: 't-1',
  tenant_name: '青禾科技',
  is_active: true,
  created_at: '2026-11-01T00:00:00Z',
};

const baseAgent: Agent & { owner_username?: string | null } = {
  id: 'agent-weekly',
  name: '周报助手',
  role_description: '每周一整理销售数据，写好周报草稿给你看',
  role_revision: 'rev-1',
  status: 'idle',
  creator_id: 'u-1',
  owner_user_id: 'u-1',
  owner_username: '李想',
  access_level: 'manage',
  is_owner: true,
  action_capabilities: {
    can_use: true,
    can_manage: true,
    can_manage_schedule: true,
    can_manage_channel: true,
    can_manage_permissions: false,
    can_transfer_ownership: false,
  },
  primary_model_id: 'm-1',
  tokens_used_today: 12000,
  tokens_used_month: 234000,
  max_tokens_per_month: 500000,
  max_tokens_per_day: 100000,
  heartbeat_enabled: false,
  heartbeat_interval_minutes: 240,
  heartbeat_active_hours: '09:00-18:00',
  created_at: '2026-11-01T00:00:00Z',
};

function renderRoute(path: string, user: User = memberUser) {
  localStorage.setItem('current_tenant_id', user.tenant_id || 't-1');
  useAuthStore.setState({ user });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/settings" element={<MySettings />} />
          <Route path="/settings/:section" element={<MySettings />} />
          <Route path="/agents/:id/settings" element={<ColleagueSettings />} />
          <Route path="/agents/:id/settings/:section" element={<ColleagueSettings />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  agentApiMocks.list.mockResolvedValue([baseAgent]);
  agentApiMocks.getById.mockResolvedValue(baseAgent);
  agentApiMocks.getPermissions.mockResolvedValue({
    scope_type: 'user',
    scope_ids: [],
    scope_names: [],
    access_level: 'manage',
    is_owner: true,
    can_manage_permissions: false,
  });
  agentApiMocks.update.mockResolvedValue(baseAgent);
  agentApiMocks.updatePermissions.mockResolvedValue(undefined);
  agentApiMocks.getChannelCapabilities.mockResolvedValue([]);
  agentApiMocks.getApprovals.mockResolvedValue([]);
  agentApiMocks.getCompanyRules.mockResolvedValue([]); // v3 w2: real shape of GET /agents/{id}/company-rules
  enterpriseApiMocks.llmModels.mockResolvedValue([
    { id: 'm-1', label: 'MiniMax M3', provider: 'minimax', model: 'm3', enabled: true },
  ]);
  extensionsApiMocks.getAgentExtensions.mockResolvedValue({
    skills: [{ id: 's-1', name: '读销售台账', source: 'internal', status: 'active' }],
    mcp_servers: [
      { id: 'mcp-1', name: '飞书文档', status: 'connected', enabled: true, tool_count: 4, default_tool_mode: 'auto', always_load: false },
    ],
  });
  extensionsApiMocks.setAgentMcpAssignment.mockResolvedValue({ id: 'a', agent_id: 'agent-weekly', server_id: 'mcp-1', enabled: false });
  subagentApiMocks.list.mockResolvedValue({
    subagents: [{ name: '数据核对', scope: 'agent', type: 'explorer', description: '复核数字', allowed_tools: [] }],
    evolution_auto_approve: false,
  });
  fileApiMocks.list.mockResolvedValue([]);
  taskApiMocks.list.mockResolvedValue([]);
  triggerApiMocks.list.mockResolvedValue([]);
  chatApiMocks.listSessions.mockResolvedValue([]);
  activityApiMocks.list.mockResolvedValue([]);
  memoryApiMocks.listOwn.mockResolvedValue([{ id: 'mem-1', content: '周报用表格，一页以内' }]);
  memoryApiMocks.deleteOwn.mockResolvedValue(undefined);
  autonomyApiMocks.getActionPolicy.mockResolvedValue({
    schema: 'hive.owner_action_policy.v1',
    actions: {
      'tool.external_effect': 'confirm_first',
      'tool.local_read': 'full_authority',
      'tool.local_write': 'confirm_first',
    },
    version: 1,
    revision_id: null,
    content_hash: 'h',
    source: 'default',
    valid: true,
    error_code: null,
    can_manage: true,
  });
  governanceApiMocks.getGuardPolicy.mockResolvedValue({
    id: 'gp-1',
    tenant_id: 't-1',
    version: 1,
    zone_guard: { tool_rules: [] },
    egress_guard: { tool_rules: [] },
  });
  vaultApiMocks.list.mockResolvedValue([]);
  localBridgeApiMocks.listConnections.mockResolvedValue({ connections: [] });
  localBridgeApiMocks.getInstallGuide.mockResolvedValue({
    product_name: 'Hive Connect',
    skill_repo_url: '',
    skill_name: 'hive-connect',
    npm_package: '',
    binary_name: 'hive-connect',
    install_skill_command: '',
    install_cli_command: '',
    login_command: 'hive-connect login',
    status_command: '',
    run_command: '',
    user_prompt: '',
    instructions: [],
  });
  knowledgeApiMocks.myPersonalGrants.mockResolvedValue({ grants: [] });
  plazaApiMocks.listUsers.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe('v3-fix-set regressions', () => {
  it('#1 removes 你交代的规矩, shows truthful memory copy/empty state without audience line, and confirms memory deletion', async () => {
    renderRoute('/agents/agent-weekly/settings/rules');
    await screen.findByText('周报用表格，一页以内');

    expect(screen.queryByText('你交代的规矩')).toBeNull();
    expect(screen.queryByRole('button', { name: /编辑规矩/ })).toBeNull();
    expect(screen.getByText('你让它记下的。删掉后它不再用。')).toBeTruthy();
    expect(screen.queryByText('只有你看得到')).toBeNull();

    // Clicking delete opens confirmation dialog first instead of deleting immediately.
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const dialog = screen.getByRole('dialog');
    expect(memoryApiMocks.deleteOwn).not.toHaveBeenCalled();

    // Cancel keeps the memory intact.
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(memoryApiMocks.deleteOwn).not.toHaveBeenCalled();

    // Re-open and confirm deletes the memory.
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const confirmDialog = screen.getByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '删除' }));
    await waitFor(() => {
      expect(memoryApiMocks.deleteOwn).toHaveBeenCalledWith('agent-weekly', 'mem-1');
    });

    // Empty state check.
    cleanup();
    memoryApiMocks.listOwn.mockResolvedValue([]);
    renderRoute('/agents/agent-weekly/settings/rules');
    expect(await screen.findByText('还没有让它记下的东西。')).toBeTruthy();
  });

  it('#2 shows 还没有同事在用 when a company connection has an empty bots list', async () => {
    vaultApiMocks.list.mockResolvedValue([
      {
        kind: 'company_mcp',
        id: 'c-2',
        name: '飞书文档',
        scope: 'company',
        configured: true,
        read_only: true,
        fields: [{ key: 'access_token', label: '' }],
        bots: [],
        removal: { fallback: 'configuration' },
      },
    ]);
    renderRoute('/settings/connections');
    await screen.findByText('飞书文档');
    expect(screen.getByText('还没有同事在用')).toBeTruthy();
    expect(screen.queryByText('你的每位同事都能用')).toBeNull();
  });

  it('#3 omits the hard-coded guard row, and 公司规定 says plainly that nothing applies when no rules are returned', async () => {
    renderRoute('/agents/agent-weekly/settings/rules', memberUser);
    await screen.findByText('周报用表格，一页以内');
    // v3 w2: 公司规定 is no longer hidden for members; an empty list says so in plain words
    expect(await screen.findByText('目前没有适用于这位同事的公司规定。')).toBeTruthy();
    expect(screen.queryByText('公司自动检查与安全规则')).toBeNull();

    cleanup();
    governanceApiMocks.getGuardPolicy.mockResolvedValue({
      id: 'gp-1',
      tenant_id: 't-1',
      version: 1,
      zone_guard: { tool_rules: [] },
      egress_guard: { tool_rules: [] },
    });
    renderRoute('/agents/agent-weekly/settings/rules', { ...memberUser, role: 'org_admin' });
    await screen.findByText('周报用表格，一页以内');
    // v3 w2: admins read company rules through the same member endpoint; the admin-only guard-policy query is not used here
    await waitFor(() => expect(agentApiMocks.getCompanyRules).toHaveBeenCalledWith('agent-weekly'));
    expect(governanceApiMocks.getGuardPolicy).not.toHaveBeenCalled();
    expect(await screen.findByText('目前没有适用于这位同事的公司规定。')).toBeTruthy();
    expect(screen.queryByText('公司自动检查与安全规则')).toBeNull();
  });

  it('#4 sends primary_model_id: null for company default and keeps model modal open with error on failure', async () => {
    // v3 w3: only scoped company admins change a colleague's model; members see the lock
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      action_capabilities: { ...baseAgent.action_capabilities!, can_manage_permissions: true },
    });
    renderRoute('/agents/agent-weekly/settings/abilities', { ...memberUser, role: 'org_admin' });
    await screen.findByText('MiniMax M3');

    fireEvent.click(screen.getByRole('button', { name: '更换模型' }));
    const dialog = screen.getByRole('dialog');
    const select = within(dialog).getByLabelText('模型') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(agentApiMocks.update).toHaveBeenCalledWith('agent-weekly', { primary_model_id: null });
    });
    const sentPayload = agentApiMocks.update.mock.calls[0][1];
    expect(JSON.parse(JSON.stringify(sentPayload))).toEqual({ primary_model_id: null });

    // Failure path keeps dialog open and renders error alert inside dialog.
    agentApiMocks.update.mockRejectedValueOnce(new Error('模型不可用'));
    fireEvent.click(screen.getByRole('button', { name: '更换模型' }));
    const retryDialog = screen.getByRole('dialog');
    fireEvent.click(within(retryDialog).getByRole('button', { name: '保存' }));
    expect(await within(retryDialog).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('#5 splits 连接 (mcp/company_mcp) and 保险箱 (api/email/bot/company) and keeps MCP maxLength=16384', async () => {
    const mixedRows = [
      { kind: 'mcp', id: 'r-mcp', name: 'GitHub MCP', scope: 'personal', configured: true, read_only: false, fields: [{ key: 'access_token', label: '' }], bots: [], removal: { fallback: 'configuration' } },
      { kind: 'company_mcp', id: 'r-cmcp', name: '公司飞书 MCP', scope: 'company', configured: true, read_only: true, fields: [{ key: 'access_token', label: '' }], bots: [], removal: { fallback: 'company' } },
      { kind: 'api', id: 'r-api', name: '飞书日历 API', scope: 'personal', configured: true, read_only: false, fields: [{ key: 'api_key', label: '' }], bots: [], removal: { fallback: 'configuration' } },
      { kind: 'email', id: 'r-email', name: '工作邮箱', scope: 'personal', configured: true, read_only: false, fields: [{ key: 'auth_code', label: '' }], bots: [], removal: { fallback: 'configuration' } },
      { kind: 'bot', id: 'r-bot', name: '行业库密码', scope: 'bot', configured: true, read_only: false, fields: [{ key: 'basic_password', label: '' }], field: 'basic_password', bots: [], removal: { fallback: 'configuration' } },
      { kind: 'company', id: 'r-co', name: '销售台账密钥', scope: 'company', configured: true, read_only: true, fields: [{ key: 'api_key', label: '' }], field: 'api_key', bots: [], removal: { fallback: 'company' } },
    ];
    vaultApiMocks.list.mockResolvedValue(mixedRows);

    renderRoute('/settings/connections');
    await screen.findByText('GitHub MCP');
    expect(screen.getByText('公司飞书 MCP')).toBeTruthy();
    expect(screen.queryByText('飞书日历 API')).toBeNull();
    expect(screen.queryByText('工作邮箱')).toBeNull();
    expect(screen.queryByText('行业库密码')).toBeNull();
    expect(screen.queryByText('销售台账密钥')).toBeNull();

    // Check MCP credential input keeps maxLength=16384 from VaultList.
    fireEvent.click(screen.getByRole('button', { name: '替换' }));
    const dialog = screen.getByRole('dialog');
    const secretInput = within(dialog).getByLabelText('凭据') as HTMLInputElement;
    expect(secretInput.maxLength).toBe(16384);

    cleanup();
    renderRoute('/settings/vault');
    await screen.findByText('飞书日历 API');
    expect(screen.getByText('工作邮箱')).toBeTruthy();
    expect(screen.getByText('行业库密码')).toBeTruthy();
    expect(screen.getByText('销售台账密钥')).toBeTruthy();
    expect(screen.queryByText('GitHub MCP')).toBeNull();
    expect(screen.queryByText('公司飞书 MCP')).toBeNull();
  });

  it('#6 preserves per-person sharing in 谁能用 modal and sends no request when saving unchanged', async () => {
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      action_capabilities: { ...baseAgent.action_capabilities!, can_manage_permissions: true },
    });
    agentApiMocks.getPermissions.mockResolvedValue({
      scope_type: 'user',
      scope_ids: ['u-2'],
      scope_names: [{ id: 'u-2', name: '林小满' }],
      access_level: 'use',
      is_owner: true,
      can_manage_permissions: true,
    });

    renderRoute('/agents/agent-weekly/settings/rules', { ...memberUser, role: 'org_admin' });
    await screen.findByText(/林小满/);

    fireEvent.click(screen.getByRole('button', { name: '更改使用范围' }));
    const dialog = screen.getByRole('dialog');
    const selectedRadio = within(dialog).getByRole('radio', { checked: true });
    expect(selectedRadio.textContent).toContain('林小满');

    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(agentApiMocks.updatePermissions).not.toHaveBeenCalled();
  });

  it('#7 handles effective scope without 只有你能用 and displays real owner name or omits 负责人', async () => {
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      owner_user_id: 'u-other',
      owner_username: '张敏',
      is_owner: false,
      access_level: 'use',
      action_capabilities: {
        can_use: true,
        can_manage: false,
        can_manage_schedule: false,
        can_manage_channel: false,
        can_manage_permissions: false,
        can_transfer_ownership: false,
      },
    });
    agentApiMocks.getPermissions.mockResolvedValue({
      scope_type: 'effective',
      scope_ids: [],
      scope_names: [],
      access_level: 'use',
      is_owner: false,
      can_manage_permissions: false,
    });

    renderRoute('/agents/agent-weekly/settings/rules', memberUser);
    await screen.findByText('周报助手 · 设置');
    expect(screen.getByText('负责人：张敏')).toBeTruthy();
    expect(screen.queryByText(/负责人：负责人/)).toBeNull();
    expect(screen.queryByText(/只有你能用/)).toBeNull();

    // When owner display name is absent, omit 负责人 completely.
    cleanup();
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      owner_user_id: 'u-other',
      owner_username: undefined,
      is_owner: false,
      access_level: 'use',
    });
    renderRoute('/agents/agent-weekly/settings/rules', memberUser);
    await screen.findByText('周报助手 · 设置');
    expect(screen.queryByText(/负责人：/)).toBeNull();
  });

  it('#8 uses LocalAgentDeviceControls for disconnect safety steps and keeps revoked devices with work to reconcile', async () => {
    const activeDevice = {
      id: 'conn-1',
      tenant_id: 't-1',
      user_id: 'u-1',
      device_name: '李想的 MacBook Pro',
      client_kind: 'hive-connect',
      runtime_kind: 'claude_code',
      status: 'active',
      presence_status: 'online',
      scopes: [],
      expires_at: '2026-12-29T00:00:00Z',
    };
    const revokedPendingDevice = {
      id: 'conn-2',
      tenant_id: 't-1',
      user_id: 'u-1',
      device_name: '旧台式机',
      client_kind: 'hive-connect',
      runtime_kind: 'codex',
      status: 'revoked',
      presence_status: 'offline',
      work_control: {
        schema: 'hive.local_connection_control.v1',
        connection_id: 'conn-2',
        actor_user_id: 'u-1',
        request_counts: { cancelled_before_dispatch: 1, needs_reconciliation: 2 },
        host_execution_state: 'unknown',
        stop_confirmation: 'unavailable',
        next_action: 'inspect_original_runner',
        recorded_at: '2026-11-29T09:00:00Z',
      },
      scopes: [],
    };
    localBridgeApiMocks.listConnections.mockResolvedValue({
      connections: [activeDevice, revokedPendingDevice],
    });
    // Return an invalid receipt to prove receipt validation runs!
    localBridgeApiMocks.revokeConnection.mockResolvedValue({
      status: 'revoked',
      connection_id: 'conn-1',
      work_control: { schema: 'wrong.schema', connection_id: 'conn-1', request_counts: { cancelled_before_dispatch: 0, needs_reconciliation: 0 } },
    });

    renderRoute('/settings/local');
    await screen.findByText('李想的 MacBook Pro');
    expect(screen.getByText('旧台式机')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '断开' }));
    const dialog = screen.getByRole('dialog');
    expect(localBridgeApiMocks.revokeConnection).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/设备上已经运行的工作可能仍会继续/)).toBeTruthy();

    const revokeBtn = await within(dialog).findByRole('button', { name: '撤销此设备的访问权限' });
    fireEvent.click(revokeBtn);
    await waitFor(() => expect(localBridgeApiMocks.revokeConnection).toHaveBeenCalled());
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
  });

  it('#9 fixes copy leaks across Local, AlwaysAllow, Display, Abilities, and Account', async () => {
    // Local: runtime mapping + omit unknown/unmapped + pairing code format
    localBridgeApiMocks.listConnections.mockResolvedValue({
      connections: [
        { id: 'c1', tenant_id: 't-1', user_id: 'u-1', device_name: 'Mac1', client_kind: 'hive-connect', runtime_kind: 'claude_code', status: 'active', presence_status: 'online', scopes: [] },
        { id: 'c2', tenant_id: 't-1', user_id: 'u-1', device_name: 'Mac2', client_kind: 'hive-connect', runtime_kind: 'unknown', status: 'active', presence_status: 'offline', scopes: [] },
        { id: 'c3', tenant_id: 't-1', user_id: 'u-1', device_name: 'Mac3', client_kind: 'weird_raw_enum', runtime_kind: null, status: 'active', presence_status: 'offline', scopes: [] },
      ],
    });
    renderRoute('/settings/local');
    await screen.findByText('Mac1');
    expect(screen.getByText('能用 Claude Code')).toBeTruthy();
    expect(screen.queryByText(/unknown|weird_raw_enum/)).toBeNull();

    cleanup();
    localBridgeApiMocks.listConnections.mockResolvedValue({ connections: [] });
    renderRoute('/settings/local');
    await screen.findByText('连接一台电脑');
    expect(screen.queryByText(/8 位/)).toBeNull();
    expect(screen.getByText(/HIVE-XXXX-XXXX/)).toBeTruthy();

    // AlwaysAllow: intro references 资料 page, resolves user display name, never leaks UUID
    cleanup();
    const missingUuid = '11111111-2222-3333-4444-555555555555';
    const knownUuid = '22222222-3333-4444-5555-666666666666';
    plazaApiMocks.listUsers.mockResolvedValue([{ id: knownUuid, display_name: '林小满', username: 'lin' }]);
    knowledgeApiMocks.myPersonalGrants.mockResolvedValue({
      grants: [
        { grant_id: 'g-1', resource_type: 'scope', resource_id: 'all', document_id: null, grantee_type: 'user', grantee_id: knownUuid, permission: 'read', requester_user_id: 'u-1', session_id: null, purpose: null, delegation_id: null, sensitivity_ceiling: 'PL2', binding_key: 'b1', expires_at: null, revoked_at: null, revoked_by_user_id: null, active: true, metadata: {}, created_at: '2026-11-29T00:00:00Z' },
        { grant_id: 'g-2', resource_type: 'scope', resource_id: 'all', document_id: null, grantee_type: 'user', grantee_id: missingUuid, permission: 'search', requester_user_id: 'u-1', session_id: null, purpose: null, delegation_id: null, sensitivity_ceiling: 'PL2', binding_key: 'b2', expires_at: null, revoked_at: null, revoked_by_user_id: null, active: true, metadata: {}, created_at: '2026-11-29T00:00:00Z' },
      ],
    });
    renderRoute('/settings/always-allow');
    expect(await screen.findByText(/林小满/)).toBeTruthy();
    expect(screen.queryByText(new RegExp(missingUuid))).toBeNull();
    expect(screen.getByText(/“资料”页/)).toBeTruthy();
    expect(screen.queryByText(/确认卡上点过/)).toBeNull();

    // Display: language description
    cleanup();
    renderRoute('/settings/display');
    expect(screen.getByText('界面显示的语言')).toBeTruthy();
    expect(screen.queryByText('同事会跟着你的语言回复')).toBeNull();

    // Account: no inferred 登录方式 / 账号密码 row
    cleanup();
    renderRoute('/settings/account');
    expect(screen.getByText('李想')).toBeTruthy();
    expect(screen.queryByText('登录方式')).toBeNull();
    expect(screen.queryByText('账号密码')).toBeNull();

    // v3 w3: contract §9 and design.html:2051 restrict model changes to company admins; members (even owners) see 管理员设 lock + hint
    cleanup();
    renderRoute('/agents/agent-weekly/settings/abilities', memberUser);
    await screen.findByText('MiniMax M3');
    expect(screen.queryByRole('button', { name: '更换模型' })).toBeNull();
    expect(screen.getByText('管理员设')).toBeTruthy();
    expect(screen.getByText('公司管理员给它选的。想换，跟管理员说一声。')).toBeTruthy();

    cleanup();
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      action_capabilities: { ...baseAgent.action_capabilities!, can_manage_permissions: true },
    });
    renderRoute('/agents/agent-weekly/settings/abilities', { ...memberUser, role: 'org_admin' });
    await screen.findByText('MiniMax M3');
    expect(screen.getByRole('button', { name: '更换模型' })).toBeTruthy();
    expect(screen.queryByText('管理员设')).toBeNull();
  });

  it('#10 removes dead token cap code and uses assistantScope helper instead of name === 我的助理', async () => {
    renderRoute('/agents/agent-weekly/settings/history');
    await screen.findByText('本月用量');
    // v3 w2: round 1 asserted 没有设上限 here, but a missing member cap does not mean the run is unlimited (company and colleague caps
    // are enforced by quota_guard.py yet unreadable here), so the card says nothing about a limit unless the member has a personal cap.
    // This restores the original assertion: no limit text at all for a member without a cap, and the dead max_tokens_per_month stays ignored.
    expect(screen.queryByText(/上限/)).toBeNull();
    expect(screen.queryByText(/没有设上限/)).toBeNull();
    expect(screen.queryByText(/500\.?0?K/)).toBeNull();

    cleanup();
    renderRoute('/agents/agent-weekly/settings/rules', { ...memberUser, role: 'org_admin' });
    await screen.findByText('周报用表格，一页以内');
    expect(screen.queryByText(/每月用量上限/)).toBeNull();
    expect(screen.queryByText(/每日用量上限/)).toBeNull();

    // An agent named '我的助理' whose id is NOT assistantAgentId must not get assistant ink tone.
    cleanup();
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      id: 'not-bound-assistant',
      name: '我的助理',
    });
    const { container } = renderRoute('/agents/not-bound-assistant/settings/abilities');
    await screen.findByText('我的助理 · 设置');
    expect(container.querySelector('.ui-avatar-ink')).toBeNull();

    // The bound assistant id DOES get the assistant ink tone.
    cleanup();
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      id: 'agent-bound-assistant',
      name: 'My Assistant',
    });
    const bound = renderRoute('/agents/agent-bound-assistant/settings/abilities');
    await screen.findByText('我的助理 · 设置');
    expect(bound.container.querySelector('.ui-avatar-ink')).toBeTruthy();
  });

  it('#11 shows query errors instead of empty state, shows MCP toggle error, matches scheduled task count, and imports Connections.css in ScheduledWork', async () => {
    extensionsApiMocks.getAgentExtensions.mockRejectedValue(new Error('network error'));
    subagentApiMocks.list.mockRejectedValue(new Error('network error'));
    renderRoute('/agents/agent-weekly/settings/abilities');
    const errorMsgs = await screen.findAllByText('没加载出来，稍后再试');
    expect(errorMsgs).toHaveLength(3);
    expect(screen.queryByText('还没有额外安装的技能。')).toBeNull();
    expect(screen.queryByText('还没有配置外部连接。')).toBeNull();
    expect(screen.queryByText('还没有配置可交接的子代理。')).toBeNull();

    // MCP toggle failure shows alert
    cleanup();
    extensionsApiMocks.getAgentExtensions.mockResolvedValue({
      skills: [],
      mcp_servers: [{ id: 'mcp-1', name: '飞书文档', status: 'connected', enabled: true, tool_count: 4, default_tool_mode: 'auto', always_load: false }],
    });
    subagentApiMocks.list.mockResolvedValue({ subagents: [], evolution_auto_approve: false });
    extensionsApiMocks.setAgentMcpAssignment.mockRejectedValueOnce(new Error('切换失败'));
    renderRoute('/agents/agent-weekly/settings/abilities');
    const mcpSwitch = await screen.findByRole('switch', { name: '飞书文档' });
    fireEvent.click(mcpSwitch);
    expect(await screen.findByRole('alert')).toBeTruthy();

    // HistorySection scheduled count matches only user-owned triggers shown by ScheduledWork
    cleanup();
    triggerApiMocks.list.mockResolvedValue([
      { id: 'tr-mine', name: '我的周报任务', type: 'cron', is_enabled: true, config: { created_by: 'u-1', expr: '0 9 * * 1' } },
      { id: 'tr-other', name: '别人的任务', type: 'cron', is_enabled: true, config: { created_by: 'u-other', expr: '0 9 * * 2' } },
    ]);
    renderRoute('/agents/agent-weekly/settings/history');
    await screen.findByText('我的周报任务');
    const statBox = screen.getAllByText('定时任务')[0].closest('.v3-stat') as HTMLElement;
    expect(within(statBox).getByText('1')).toBeTruthy();

    // ScheduledWork.tsx imports Connections.css for .vault-page
    const scheduledSource = readFileSync(resolve(__dirname, '../ScheduledWork.tsx'), 'utf8');
    expect(scheduledSource).toMatch(/import\s+['"]\.\/Connections\.css['"]/);
  });

  it('v3-fix2 #3 blocks 谁能用 dialog and sends no request while permissions query is pending or failed', async () => {
    const adminUser: User = { ...memberUser, role: 'org_admin' };
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      action_capabilities: { ...baseAgent.action_capabilities!, can_manage_permissions: true },
    });

    // 1. Pending permissions query -> loading state next to control, button disabled, dialog never opens
    agentApiMocks.getPermissions.mockReturnValue(new Promise(() => {}));
    renderRoute('/agents/agent-weekly/settings/rules', adminUser);
    await screen.findByText('谁能用');
    const pendingBtn = screen.getByRole('button', { name: '更改使用范围' }) as HTMLButtonElement;
    expect(pendingBtn.disabled).toBe(true);
    const pendingRow = pendingBtn.closest('.v3-li') as HTMLElement;
    expect(within(pendingRow).getByRole('status').textContent).toMatch(/加载/);
    fireEvent.click(pendingBtn);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(agentApiMocks.updatePermissions).not.toHaveBeenCalled();

    // 2. Failed permissions query -> error copy next to control, button disabled, dialog never opens, no request sent
    cleanup();
    agentApiMocks.getPermissions.mockRejectedValue(new Error('network error'));
    renderRoute('/agents/agent-weekly/settings/rules', adminUser);
    await screen.findByText('谁能用');
    const failedBtn = screen.getByRole('button', { name: '更改使用范围' }) as HTMLButtonElement;
    const failedRow = failedBtn.closest('.v3-li') as HTMLElement;
    const errorEl = await within(failedRow).findByRole('alert');
    expect(errorEl.textContent).toBe('没加载出来，稍后再试');
    expect(failedBtn.disabled).toBe(true);
    fireEvent.click(failedBtn);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(agentApiMocks.updatePermissions).not.toHaveBeenCalled();
  });

  it('v3-fix2 #4 shows truthful revoke toast in 以后都允许 without claiming it will ask next time', async () => {
    knowledgeApiMocks.myPersonalGrants.mockResolvedValue({
      grants: [
        {
          grant_id: 'g-revoke-1',
          resource_type: 'scope',
          resource_id: 'all',
          document_id: null,
          grantee_type: 'agent',
          grantee_id: 'agent-weekly',
          permission: 'read',
          requester_user_id: 'u-1',
          session_id: null,
          purpose: 'autonomous_agent',
          delegation_id: null,
          sensitivity_ceiling: 'PL2',
          binding_key: 'b-revoke',
          expires_at: null,
          revoked_at: null,
          revoked_by_user_id: null,
          active: true,
          metadata: {},
          created_at: '2026-11-29T00:00:00Z',
        },
      ],
    });
    knowledgeApiMocks.myPersonalDeleteGrant.mockResolvedValue({ revoked: true, deleted: false });

    renderRoute('/settings/always-allow');
    await screen.findByText('读你的资料');
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));

    const status = await screen.findByRole('status');
    expect(status.textContent).toBe('已撤销。对方不再能查阅这份资料。');
    expect(status.textContent).not.toContain('下次用到时会先问你');
  });

  it('v3-fix2 #6 omits runtime line when runtime_kind or client_kind is hive-connect / hive_connect', async () => {
    localBridgeApiMocks.listConnections.mockResolvedValue({
      connections: [
        { id: 'hc-1', tenant_id: 't-1', user_id: 'u-1', device_name: 'Mac Fallback', client_kind: 'hive-connect', runtime_kind: 'hive-connect', status: 'active', presence_status: 'online', scopes: [] },
        { id: 'hc-2', tenant_id: 't-1', user_id: 'u-1', device_name: 'Mac Underscore', client_kind: 'hive_connect', runtime_kind: 'hive_connect', status: 'active', presence_status: 'offline', scopes: [] },
        { id: 'hc-3', tenant_id: 't-1', user_id: 'u-1', device_name: 'Mac Null Runtime', client_kind: 'hive-connect', runtime_kind: null, status: 'active', presence_status: 'offline', scopes: [] },
        { id: 'hc-4', tenant_id: 't-1', user_id: 'u-1', device_name: 'Mac Codex', client_kind: 'hive-connect', runtime_kind: 'codex', status: 'active', presence_status: 'online', scopes: [] },
      ],
    });
    renderRoute('/settings/local');
    await screen.findByText('Mac Fallback');
    expect(screen.getByText('Mac Underscore')).toBeTruthy();
    expect(screen.getByText('Mac Null Runtime')).toBeTruthy();
    expect(screen.getByText('能用 Codex')).toBeTruthy();
    expect(screen.queryByText(/能用 Hive Connect|Hive Connect/)).toBeNull();
  });

  it('v3-fix2 #7 explains why model is read-only for members without manage access instead of saying unsupported', async () => {
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      owner_user_id: 'u-other',
      is_owner: false,
      access_level: 'use',
      action_capabilities: {
        can_use: true,
        can_manage: false,
        can_manage_schedule: false,
        can_manage_channel: false,
        can_manage_permissions: false,
        can_transfer_ownership: false,
      },
    });
    renderRoute('/agents/agent-weekly/settings/abilities', memberUser);
    await screen.findByText('MiniMax M3');
    // v3 w3: contract §9 and design.html:2051 show the admin-chosen hint for every non-admin viewer
    expect(screen.getByText('公司管理员给它选的。想换，跟管理员说一声。')).toBeTruthy();
    expect(screen.queryByText(/暂不支持在此修改/)).toBeNull();
  });
});
