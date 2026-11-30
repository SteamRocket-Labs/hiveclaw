// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { useAuthStore } from '../../stores';
import type { Agent, User } from '../../types';
import ColleagueSettings from './ColleagueSettings';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh' },
  }),
}));

const agentApiMocks = vi.hoisted(() => ({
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
vi.mock('../assistant/assistantScope', () => ({
  useAssistantAgentId: () => 'agent-me',
  useAssistantTenant: (fallback: string | null) => fallback || 't-1',
  assistantNameForDisplay: (name: string, label: string) => (name === 'My Assistant' ? label : name), // v3 fix: ColleagueSettings uses assistantScope helper instead of hard-coded name check
  // v3 w4 r2: RulesSection and ScheduledWork now use useSharedAssistantName
  useSharedAssistantName: () => (name: string, agentId?: string | null, ownerName?: string | null) =>
    name !== 'My Assistant' ? name : agentId === 'agent-me' ? '我的助理' : ownerName ? `${ownerName}的助理` : '助理',
  PLATFORM_ASSISTANT_ROLE: 'platform_assistant',
}));

const baseUser: User = {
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

const baseAgent: Agent = {
  id: 'agent-weekly',
  name: '周报助手',
  role_description: '每周一整理销售数据，写好周报草稿给你看',
  role_revision: 'rev-1',
  status: 'idle',
  creator_id: 'u-1',
  owner_user_id: 'u-1',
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
  heartbeat_enabled: false,
  heartbeat_interval_minutes: 240,
  heartbeat_active_hours: '09:00-18:00',
  created_at: '2026-11-01T00:00:00Z',
};

function renderAt(path: string, user: User = baseUser) {
  localStorage.setItem('current_tenant_id', user.tenant_id || 't-1');
  useAuthStore.setState({ user });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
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
  agentApiMocks.getById.mockResolvedValue(baseAgent);
  agentApiMocks.getPermissions.mockResolvedValue({
    scope_type: 'user',
    access_level: 'manage',
    is_owner: true,
    can_manage_permissions: false,
  });
  agentApiMocks.getChannelCapabilities.mockResolvedValue([]);
  agentApiMocks.getApprovals.mockResolvedValue([]);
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
  fileApiMocks.list.mockResolvedValue([{ name: 'report.md', is_dir: false }]);
  taskApiMocks.list.mockResolvedValue([
    { id: 't-1', agent_id: 'agent-weekly', title: '写本周销售周报', status: 'done', created_at: '2026-11-29T09:25:00Z' },
  ]);
  triggerApiMocks.list.mockResolvedValue([
    { id: 'tr-1', name: '每周一 9:00 写销售周报', type: 'cron', is_enabled: true, config: { created_by: 'u-1', expr: '0 9 * * 1' } },
  ]);
  chatApiMocks.listSessions.mockResolvedValue([{ id: 's-1', title: '本周周报' }]);
  activityApiMocks.list.mockResolvedValue([]);
  memoryApiMocks.listOwn.mockResolvedValue([
    { id: 'mem-1', content: '周报用表格，一页以内' },
  ]);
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
    egress_guard: { tool_rules: [{ rule_id: 'r-1', reason: '外发内容不能有身份证号', decision: 'deny' }] },
  });
  // v3 w2: company rules come from GET /agents/{id}/company-rules (name + one line), the same shape the backend returns
  agentApiMocks.getCompanyRules.mockResolvedValue([
    { name: '对外发送的操作', description: '发到公司以外的消息、文件和命令要先经过批准。' },
    { name: '外发内容不能有身份证号', description: '命中时会拦下操作。' },
  ]);
});

afterEach(() => {
  cleanup();
});

describe('ColleagueSettings', () => {
  it('renders 3 sections in order and shows abilities details', async () => {
    renderAt('/agents/agent-weekly/settings');
    await screen.findByText('周报助手 · 设置');
    const nav = screen.getByRole('navigation', { name: '同事设置分区' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      '它能用什么',
      '它做过什么',
      '规则',
    ]);

    expect(await screen.findByText('MiniMax M3')).toBeTruthy();
    expect(await screen.findByText('读销售台账')).toBeTruthy();
    expect(await screen.findByText('飞书文档')).toBeTruthy();
    expect(await screen.findByText('数据核对')).toBeTruthy();

    const mcpSwitch = screen.getByRole('switch', { name: '飞书文档' });
    fireEvent.click(mcpSwitch);
    await waitFor(() => {
      expect(extensionsApiMocks.setAgentMcpAssignment).toHaveBeenCalledWith('agent-weekly', 'mcp-1', {
        enabled: false,
        default_tool_mode: 'auto',
        always_load: false,
      });
    });
  });

  it('shows history stats, scheduled tasks, recent work, and conversations', async () => {
    renderAt('/agents/agent-weekly/settings/history');
    await screen.findByText('本月用量');
    expect(await screen.findByText('写本周销售周报')).toBeTruthy();
    expect(await screen.findByText('每周一 9:00 写销售周报')).toBeTruthy();
    expect(screen.getByText(/1 段/)).toBeTruthy();
  });

  it('shows rules with per-item memory deletion, action boundaries, and read-only company rules without calling admin guard API for members', async () => {
    renderAt('/agents/agent-weekly/settings/rules');
    await screen.findByText('周报用表格，一页以内');
    // v3 fix: 你交代的规矩 was removed because backend has no separate rules field (it overwrote role_description)
    expect(screen.queryByText('你交代的规矩')).toBeNull();
    expect(screen.getByText('什么时候问你')).toBeTruthy();
    // v3 w2: 公司规定 is always listed (an empty list says so), read from the member endpoint; members still never run the admin guard query
    expect(screen.getByText('公司规定')).toBeTruthy();
    expect(await screen.findByText('对外发送的操作')).toBeTruthy();
    expect(governanceApiMocks.getGuardPolicy).not.toHaveBeenCalled();

    // v3 fix: deleting a memory now asks for confirmation first
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const confirmDialog = screen.getByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '删除' }));
    await waitFor(() => {
      expect(memoryApiMocks.deleteOwn).toHaveBeenCalledWith('agent-weekly', 'mem-1');
    });
  });

  it('loads admin guard rules and allows updating access visibility when permitted', async () => {
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      action_capabilities: { ...baseAgent.action_capabilities!, can_manage_permissions: true },
    });
    agentApiMocks.getPermissions.mockResolvedValue({
      scope_type: 'user',
      access_level: 'manage',
      is_owner: true,
      can_manage_permissions: true,
    });
    agentApiMocks.updatePermissions.mockResolvedValue(undefined);

    renderAt('/agents/agent-weekly/settings/rules', { ...baseUser, role: 'org_admin' });
    // v3 w2: the rule text now arrives through the company-rules endpoint, not the admin guard-policy query
    await screen.findByText('外发内容不能有身份证号');

    fireEvent.click(screen.getByRole('button', { name: '更改使用范围' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /全公司都能用/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(agentApiMocks.updatePermissions).toHaveBeenCalledWith('agent-weekly', {
        scope_type: 'company',
        scope_ids: [],
        access_level: 'use',
      });
    });
  });

  it('lists each company rule that applies, read only, one line each, for a member who only uses the colleague', async () => {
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
    renderAt('/agents/agent-weekly/settings/rules');
    const section = await screen.findByTestId('colleague-company-rules');
    expect(await within(section).findByText('对外发送的操作')).toBeTruthy();
    expect(within(section).getByText('发到公司以外的消息、文件和命令要先经过批准。')).toBeTruthy();
    expect(within(section).getByText('外发内容不能有身份证号')).toBeTruthy();
    expect(within(section).getByText('命中时会拦下操作。')).toBeTruthy();
    expect(within(section).getAllByText('公司')).toHaveLength(2);
    // read only: nothing to click or edit inside the list
    expect(within(section).queryAllByRole('button')).toHaveLength(0);
    expect(within(section).queryAllByRole('switch')).toHaveLength(0);
    expect(within(section).queryAllByRole('textbox')).toHaveLength(0);
    expect(agentApiMocks.getCompanyRules).toHaveBeenCalledWith('agent-weekly');
    expect(governanceApiMocks.getGuardPolicy).not.toHaveBeenCalled();
  });

  it('says plainly that no company rule applies when the list is empty, and never invents one', async () => {
    agentApiMocks.getCompanyRules.mockResolvedValue([]);
    renderAt('/agents/agent-weekly/settings/rules');
    const section = await screen.findByTestId('colleague-company-rules');
    expect(await within(section).findByText('目前没有适用于这位同事的公司规定。')).toBeTruthy();
    expect(within(section).getByText('公司规定')).toBeTruthy();
    expect(within(section).queryByText('公司')).toBeNull();
    expect(screen.queryByText('公司自动检查与安全规则')).toBeNull();
  });

  it('says so when the company rules cannot be loaded instead of showing an empty list', async () => {
    agentApiMocks.getCompanyRules.mockRejectedValue(new Error('boom'));
    renderAt('/agents/agent-weekly/settings/rules');
    const section = await screen.findByTestId('colleague-company-rules');
    expect(await within(section).findByRole('alert')).toBeTruthy();
    expect(within(section).getByText('公司规定没能加载，请稍后再试。')).toBeTruthy();
    expect(within(section).queryByText('目前没有适用于这位同事的公司规定。')).toBeNull();
  });

  it('hides management controls when the user cannot manage the colleague', async () => {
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
    renderAt('/agents/agent-weekly/settings/abilities');
    await screen.findByText('MiniMax M3');
    expect(screen.queryByRole('button', { name: '改' })).toBeNull();
    expect(screen.queryByRole('button', { name: '添加技能' })).toBeNull();
  });

  it('v3 w2: the Role row says one line of duty, with the full text one tap away', async () => {
    // What run 50 stored for a hired colleague: role_description is the generated prompt, bio is never written.
    const prompt = '你是「[E2E] 第五十轮助手」，面向销售团队的每周销售数据整理数字员工。职责范围：在用户已授权的数据源与数据范围内，收集、清洗并汇总每周销售数据。工作方式：以可回溯的事实为先。';
    agentApiMocks.getById.mockResolvedValue({ ...baseAgent, name: '[E2E] 第五十轮助手', role_description: prompt });
    const { container } = renderAt('/agents/agent-weekly/settings/abilities');
    const shortLine = await screen.findByText('面向销售团队的每周销售数据整理数字员工');
    expect(shortLine.closest('.v3-kv')?.textContent).toContain('职责');
    // The full text is there to open, closed by default, and is the stored text word for word.
    const full = container.querySelector('details.v3-duty-full') as HTMLDetailsElement;
    expect(full.open).toBe(false);
    expect(within(full).getByText('完整说明')).toBeTruthy();
    expect(full.textContent).toContain(prompt);
    // The avatar in the page head is a shape, not the first character of the name.
    expect(container.querySelector('.ui-avatar')?.textContent).toBe('');
    expect(container.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBeTruthy();
  });

  it('v3 w2: a short duty that is already one line has no extra full-text control', async () => {
    const { container } = renderAt('/agents/agent-weekly/settings/abilities');
    await screen.findByText('每周一整理销售数据，写好周报草稿给你看');
    expect(container.querySelector('details.v3-duty-full')).toBeNull();
  });

  it('v3 w2: a one-sentence duty that differs from the stored text only by its full stop has no full-text control', async () => {
    agentApiMocks.getById.mockResolvedValue({ ...baseAgent, role_description: '把用户提供的要点整理成一段中文周报。' });
    const { container } = renderAt('/agents/agent-weekly/settings/abilities');
    await screen.findByText('把用户提供的要点整理成一段中文周报');
    expect(container.querySelector('details.v3-duty-full')).toBeNull();
    cleanup();
    agentApiMocks.getById.mockResolvedValue({ ...baseAgent, role_description: 'Prepares weekly sales summaries.' });
    const english = renderAt('/agents/agent-weekly/settings/abilities');
    await screen.findByText('Prepares weekly sales summaries');
    expect(english.container.querySelector('details.v3-duty-full')).toBeNull();
  });

  it('v3 w3: shows model name with admin lock and hint (and no change action) for a member, even when owning the colleague', async () => {
    renderAt('/agents/agent-weekly/settings/abilities', baseUser);
    await screen.findByText('MiniMax M3');
    expect(screen.getByText('管理员设')).toBeTruthy();
    expect(screen.getByText('公司管理员给它选的。想换，跟管理员说一声。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '更换模型' })).toBeNull();
  });

  it('v3 w3: shows 更换模型 control for a company admin and hides the lock', async () => {
    // Scoped admin projection from GET /agents/:id has access_level="manage" and can_manage_permissions=true.
    agentApiMocks.getById.mockResolvedValue({
      ...baseAgent,
      action_capabilities: { ...baseAgent.action_capabilities!, can_manage_permissions: true },
    });
    for (const role of ['org_admin', 'platform_admin'] as const) {
      renderAt('/agents/agent-weekly/settings/abilities', { ...baseUser, role });
      await screen.findByText('MiniMax M3');
      expect(screen.getByRole('button', { name: '更换模型' })).toBeTruthy();
      expect(screen.getByText('从公司已启用的模型里选择，或跟随公司默认。')).toBeTruthy();
      expect(screen.queryByText('管理员设')).toBeNull();
      expect(screen.queryByText('公司管理员给它选的。想换，跟管理员说一声。')).toBeNull();
      cleanup();
    }
  });
});
