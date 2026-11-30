// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { useAuthStore } from '../../stores';
import type { User } from '../../types';
import { readShowProcessDetail, saveShowProcessDetail } from '../../utils/processDetailPreference';
import { readThemePreference, saveThemePreference } from '../../utils/themeMode';
import MySettings from './MySettings';

const changeLanguage = vi.fn().mockResolvedValue(undefined);
const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh', changeLanguage },
  }),
}));

const authApiMocks = vi.hoisted(() => ({
  updateMe: vi.fn(),
  changePassword: vi.fn(),
  feishuBindInit: vi.fn(),
  feishuSsoPoll: vi.fn(),
  getMe: vi.fn(),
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

const agentApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  getById: vi.fn(),
}));

const triggerApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  update: vi.fn(),
}));

vi.mock('../../api/domains/auth', () => ({
  authApi: authApiMocks,
  feishuConflictMessage: () => null,
}));

vi.mock('../../api/domains/vault', () => ({
  vaultApi: vaultApiMocks,
}));

vi.mock('../../api/domains/localBridge', () => ({
  localBridgeApi: localBridgeApiMocks,
}));

vi.mock('../../api/domains/knowledge', () => ({
  knowledgeApi: knowledgeApiMocks,
}));

vi.mock('../../api/domains/agents', () => ({
  agentApi: agentApiMocks,
}));

vi.mock('../../api/domains/triggers', () => ({
  triggerApi: triggerApiMocks,
}));

const baseUser: User = {
  id: 'u-1',
  username: 'lixiang',
  email: 'lixiang@example.com',
  display_name: '李想',
  role: 'member',
  tenant_id: 't-1',
  tenant_name: '青禾科技',
  feishu_user_id: 'ou_12345',
  is_active: true,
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
          <Route path="/settings" element={<MySettings />} />
          <Route path="/settings/:section" element={<MySettings />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  saveShowProcessDetail(false);
  saveThemePreference('system');
  vi.clearAllMocks();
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
  agentApiMocks.list.mockResolvedValue([
    { id: 'a-1', name: '我的助理', access_level: 'manage' },
    { id: 'a-2', name: '周报助手', access_level: 'manage' },
  ]);
  triggerApiMocks.list.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe('MySettings', () => {
  it('renders all 7 sections in order and hides company console for ordinary members', () => {
    renderAt('/settings');
    const nav = screen.getByRole('navigation', { name: '设置分区' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      '账户',
      '显示',
      '连接',
      '保险箱',
      '本机连接',
      '以后都允许',
      '定时任务',
    ]);
    expect(within(nav).queryByRole('link', { name: '公司后台' })).toBeNull();
  });

  it('shows company console link pointing to /enterprise/users for admins', () => {
    renderAt('/settings', { ...baseUser, role: 'org_admin' });
    const nav = screen.getByRole('navigation', { name: '设置分区' });
    const consoleLink = within(nav).getByRole('link', { name: '公司后台' });
    expect(consoleLink.getAttribute('href')).toBe('/enterprise/users');
  });

  it('shows account info with Feishu binding row and supports password change', async () => {
    authApiMocks.changePassword.mockResolvedValue(undefined);
    renderAt('/settings/account');
    expect(screen.getByText('李想')).toBeTruthy();
    expect(screen.getByText('飞书')).toBeTruthy();
    expect(screen.getByText(/ou_12345/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '改密码' }));
    const dialog = screen.getByRole('dialog');
    const inputs = within(dialog).getAllByLabelText(/密码/);
    fireEvent.change(inputs[0], { target: { value: 'oldpass' } });
    fireEvent.change(inputs[1], { target: { value: 'newpass123' } });
    fireEvent.change(inputs[2], { target: { value: 'newpass123' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /修改密码|保存|改密码/ }));
    await waitFor(() => {
      expect(authApiMocks.changePassword).toHaveBeenCalledWith({
        old_password: 'oldpass',
        new_password: 'newpass123',
      });
    });
  });

  it('persists theme preference and showProcessDetail switch (off by default) in Display', () => {
    renderAt('/settings/display');
    const detailSwitch = screen.getByRole('switch', { name: '显示详细过程' });
    expect(detailSwitch.getAttribute('aria-checked')).toBe('false');
    expect(readShowProcessDetail()).toBe(false);

    fireEvent.click(detailSwitch);
    expect(detailSwitch.getAttribute('aria-checked')).toBe('true');
    expect(readShowProcessDetail()).toBe(true);

    const themeSelect = screen.getByLabelText('外观') as HTMLSelectElement;
    expect(themeSelect.value).toBe('system');
    fireEvent.change(themeSelect, { target: { value: 'dark' } });
    expect(readThemePreference()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    fireEvent.change(themeSelect, { target: { value: 'system' } });
    expect(readThemePreference()).toBe('system');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
  });

  // v3 fix: the brand menu dropped its language action; this is where the language is chosen now.
  it('switches the interface language from the Display section', () => {
    renderAt('/settings/display');
    const languageSelect = screen.getByLabelText('语言') as HTMLSelectElement;
    expect(languageSelect.value).toBe('zh');
    fireEvent.change(languageSelect, { target: { value: 'en' } });
    expect(changeLanguage).toHaveBeenCalledWith('en');
  });

  it('shows personal and company connections grouped from /api/vault', async () => {
    vaultApiMocks.list.mockResolvedValue([
      {
        kind: 'mcp',
        id: 'c-1',
        name: 'GitHub',
        scope: 'personal',
        configured: true,
        read_only: false,
        fields: [{ key: 'access_token', label: '' }],
        bots: [{ id: 'a-1', name: '我的助理' }],
        removal: { fallback: 'configuration' },
      },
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
    renderAt('/settings/connections');
    await screen.findByText('GitHub');
    expect(screen.getByText('用你自己账号的')).toBeTruthy();
    expect(screen.getByText('公司接好的')).toBeTruthy();
    expect(screen.getByText('飞书文档')).toBeTruthy();
  });

  it('guides pairing when no local computers exist and approves pairing code modal', async () => {
    localBridgeApiMocks.approvePairing.mockResolvedValue({ status: 'approved' });
    renderAt('/settings/local');
    await screen.findByText('连接一台电脑');
    expect(screen.getByText('hive-connect login')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '我已经运行了' }));
    const dialog = screen.getByRole('dialog');
    // v3 fix: backend pairing codes follow HIVE-XXXX-XXXX
    fireEvent.change(within(dialog).getByLabelText('配对码'), { target: { value: 'HIVE-HQ7K-29PX' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认连接' }));

    await waitFor(() => {
      expect(localBridgeApiMocks.approvePairing).toHaveBeenCalledWith('HIVE-HQ7K-29PX');
    });
  });

  it('renders connected local computers with presence and revokes on disconnect', async () => {
    localBridgeApiMocks.listConnections.mockResolvedValue({
      connections: [
        {
          id: 'conn-1',
          tenant_id: 't-1',
          user_id: 'u-1',
          device_name: '李想的 MacBook Pro',
          client_kind: 'hive-connect', // v3 fix: use real backend client_kind/runtime_kind values
          runtime_kind: 'claude_code',
          status: 'active',
          presence_status: 'online',
          scopes: [],
          expires_at: '2026-12-29T00:00:00Z',
        },
      ],
    });
    localBridgeApiMocks.revokeConnection.mockResolvedValue({
      status: 'revoked',
      connection_id: 'conn-1',
      work_control: {
        schema: 'hive.local_connection_control.v1',
        connection_id: 'conn-1',
        actor_user_id: 'u-1',
        request_counts: { cancelled_before_dispatch: 0, needs_reconciliation: 0 },
        host_execution_state: 'unknown',
        stop_confirmation: 'unavailable',
        next_action: '',
        recorded_at: '2026-11-29T09:00:00Z',
      },
    });
    renderAt('/settings/local');
    await screen.findByText('李想的 MacBook Pro');
    expect(screen.getByText('在线')).toBeTruthy();
    // v3 fix: disconnect opens LocalAgentDeviceControls confirmation with running-work warning and receipt check
    fireEvent.click(screen.getByRole('button', { name: '断开' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: '撤销此设备的访问权限' }));
    await waitFor(() => {
      expect(localBridgeApiMocks.revokeConnection).toHaveBeenCalledWith('conn-1', {
        expected_user_id: 'u-1',
        expected_tenant_id: 't-1',
      });
    });
  });

  it('lists and revokes standing personal grants in Always Allow', async () => {
    knowledgeApiMocks.myPersonalGrants.mockResolvedValue({
      grants: [
        {
          grant_id: 'g-1',
          resource_type: 'scope',
          resource_id: 'all',
          document_id: null,
          grantee_type: 'agent',
          grantee_id: 'a-1',
          permission: 'read',
          requester_user_id: 'u-1',
          session_id: null,
          purpose: 'autonomous_agent',
          delegation_id: null,
          sensitivity_ceiling: 'PL2_pii',
          binding_key: 'bk-1',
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
    renderAt('/settings/always-allow');
    await screen.findByText('读你的资料');
    expect(screen.getByText(/我的助理/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    await waitFor(() => {
      expect(knowledgeApiMocks.myPersonalDeleteGrant).toHaveBeenCalledWith('g-1');
    });
  });

  it('renders scheduled work inside /settings/scheduled', async () => {
    triggerApiMocks.list.mockImplementation(async (agentId: string) =>
      agentId === 'a-2'
        ? [
            {
              id: 'tr-1',
              name: '每周一 9:00 写销售周报',
              type: 'cron',
              is_enabled: true,
              config: { created_by: 'u-1', expr: '0 9 * * 1' },
            },
          ]
        : [],
    );
    renderAt('/settings/scheduled');
    await screen.findByText('每周一 9:00 写销售周报');
  });
});
