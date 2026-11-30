// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  getOIDCConfig: vi.fn(),
  getLoginSettings: vi.fn(),
  updateLoginSettings: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string, values?: Record<string, unknown>) => {
      if (typeof fallback === 'string') {
        return fallback.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values?.[name] ?? ''));
      }
      return _key;
    },
  }),
}));

vi.mock('../../api/domains/enterprise', () => ({
  enterpriseApi: {
    getOIDCConfig: apiMocks.getOIDCConfig,
    getLoginSettings: apiMocks.getLoginSettings,
    updateLoginSettings: apiMocks.updateLoginSettings,
  },
}));

vi.mock('../../components/AppDialogs', () => ({
  showAppToast: vi.fn(),
}));

vi.mock('../UserManagement', () => ({
  default: () => <div data-testid="user-management-mock">User Management Mock</div>,
}));

vi.mock('../InvitationCodes', () => ({
  default: () => <div data-testid="invitation-codes-mock">Invitation Codes Mock</div>,
}));

vi.mock('./WorkspaceOrgSection', () => ({
  default: () => <div data-testid="workspace-org-mock">Workspace Org Mock</div>,
}));

vi.mock('../../components/TenantFeishuSettings', () => ({
  default: () => <div data-testid="tenant-feishu-mock">Tenant Feishu Mock</div>,
}));

import WorkspaceUsersSection from './WorkspaceUsersSection';

beforeEach(() => {
  apiMocks.getOIDCConfig.mockResolvedValue({ configured: false });
  apiMocks.getLoginSettings.mockResolvedValue({ invite_code_join_enabled: true });
  apiMocks.updateLoginSettings.mockImplementation(async (data) => data);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <WorkspaceUsersSection selectedTenantId="tenant-1" />
      </QueryClientProvider>,
    ),
  };
}

describe('WorkspaceUsersSection (v3 Members & Login)', () => {
  it('renders four tabs, shows read-only SSO status without edit form or secrets, and toggles invitation-code join', async () => {
    apiMocks.getOIDCConfig.mockResolvedValue({
      configured: true,
      display_name: 'Okta Enterprise',
      issuer_url: 'https://sso.example.com',
      client_id: 'hive-client',
      client_secret_set: true,
      client_secret: 'TOP_SECRET_SHOULD_NEVER_RENDER',
    });

    const { container, qc } = renderSection();

    expect(screen.getByRole('heading', { name: 'Members & Login' })).toBeTruthy();
    expect(screen.getByTestId('user-management-mock')).toBeTruthy();

    // Switch to Invites via primary Invite button
    fireEvent.click(screen.getByRole('button', { name: /Invite members/i }));
    expect(screen.getByTestId('invitation-codes-mock')).toBeTruthy();

    // Switch to Sign-in Methods
    // v3 fix: OIDC edit form removed (backend requires client_secret and old UI never wrote it);
    // show read-only SSO status and wire the invitation-code join switch instead.
    fireEvent.click(screen.getByRole('tab', { name: 'Sign-in Methods' }));
    await waitFor(() => expect(apiMocks.getOIDCConfig).toHaveBeenCalled());
    await waitFor(() => expect(apiMocks.getLoginSettings).toHaveBeenCalledWith('tenant-1'));

    expect(screen.getByText('Company SSO')).toBeTruthy();
    expect(await screen.findByText('SSO enabled · Okta Enterprise')).toBeTruthy();

    // No OIDC edit form or client secret ever renders
    expect(container.textContent).not.toContain('TOP_SECRET_SHOULD_NEVER_RENDER');
    expect(screen.queryByLabelText('Client Secret')).toBeNull();
    expect(screen.queryByLabelText('Identity Provider Issuer URL')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save SSO settings' })).toBeNull();

    // Invitation-code switch renders with explanatory note and sends { invite_code_join_enabled }
    expect(screen.getByText('Allow joining with invitation codes')).toBeTruthy();
    expect(screen.getByText(/invitation codes can no longer be used to join/i)).toBeTruthy();
    const toggle = screen.getByRole('switch', { name: 'Allow joining with invitation codes' });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(apiMocks.updateLoginSettings).toHaveBeenCalledWith(
        { invite_code_join_enabled: false },
        'tenant-1',
      ),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));

    // Switch to Departments
    fireEvent.click(screen.getByRole('tab', { name: 'Departments' }));
    expect(screen.getByTestId('workspace-org-mock')).toBeTruthy();
    qc.clear();
  });

  it('shows read-only unconfigured SSO status and falls back to issuer_url when display_name is absent', async () => {
    const r1 = renderSection();
    fireEvent.click(screen.getByRole('tab', { name: 'Sign-in Methods' }));
    await waitFor(() => expect(apiMocks.getOIDCConfig).toHaveBeenCalled());
    expect(screen.getAllByText('SSO is not enabled').length).toBeGreaterThan(0);
    r1.qc.clear();
    cleanup();

    apiMocks.getOIDCConfig.mockResolvedValue({
      configured: true,
      display_name: '',
      issuer_url: 'https://id.qinghe.example',
      client_id: 'cid',
      client_secret_set: true,
    });
    const r2 = renderSection();
    fireEvent.click(screen.getByRole('tab', { name: 'Sign-in Methods' }));
    expect(await screen.findByText('SSO enabled · https://id.qinghe.example')).toBeTruthy();
    r2.qc.clear();
  });

  it('v3-fix2 #5 omits invitation-code switch while loading or failed, shows error with retry, and sends no update request', async () => {
    // 1. Pending load -> no switch rendered yet, no update request sent
    apiMocks.getLoginSettings.mockReturnValueOnce(new Promise(() => {}));
    const pendingView = renderSection();
    fireEvent.click(screen.getByRole('tab', { name: 'Sign-in Methods' }));
    await waitFor(() => expect(apiMocks.getLoginSettings).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('switch', { name: 'Allow joining with invitation codes' })).toBeNull();
    expect(apiMocks.updateLoginSettings).not.toHaveBeenCalled();
    pendingView.qc.clear();
    cleanup();

    // 2. Failed load -> shows error + retry, shows no switch, sends no update request; retry recovers switch
    apiMocks.getLoginSettings
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce({ invite_code_join_enabled: false });
    const failedView = renderSection();
    fireEvent.click(screen.getByRole('tab', { name: 'Sign-in Methods' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not load. Try again later.');
    expect(screen.queryByRole('switch', { name: 'Allow joining with invitation codes' })).toBeNull();
    expect(apiMocks.updateLoginSettings).not.toHaveBeenCalled();

    const retryBtn = screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retryBtn);

    const toggle = await screen.findByRole('switch', { name: 'Allow joining with invitation codes' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(apiMocks.updateLoginSettings).not.toHaveBeenCalled();

    const zh = (await import('../../i18n/zh.json')).default;
    expect(zh.v3Admin.users.loginInviteCodeLoadFailed).toBe('没加载出来，稍后再试');
    failedView.qc.clear();
  });
});
