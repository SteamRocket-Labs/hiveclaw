// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const oidcMocks = vi.hoisted(() => ({
  getOIDCConfig: vi.fn().mockResolvedValue({ configured: false }),
  updateOIDCConfig: vi.fn().mockResolvedValue(undefined),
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
    getOIDCConfig: oidcMocks.getOIDCConfig,
    updateOIDCConfig: oidcMocks.updateOIDCConfig,
  },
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <WorkspaceUsersSection selectedTenantId="tenant-1" />
    </QueryClientProvider>,
  );
}

describe('WorkspaceUsersSection (v3 Members & Login)', () => {
  it('renders the v3 title, four tabs (Members, Invites, Sign-in Methods, Departments), and switches tabs cleanly', async () => {
    renderSection();

    expect(screen.getByRole('heading', { name: 'Members & Login' })).toBeTruthy();
    expect(screen.getByTestId('user-management-mock')).toBeTruthy();

    // Switch to Invites via primary Invite button
    fireEvent.click(screen.getByRole('button', { name: /Invite members/i }));
    expect(screen.getByTestId('invitation-codes-mock')).toBeTruthy();

    // Switch to Sign-in Methods and configure OIDC via existing API
    fireEvent.click(screen.getByRole('tab', { name: 'Sign-in Methods' }));
    await waitFor(() => expect(oidcMocks.getOIDCConfig).toHaveBeenCalled());
    expect(screen.getByText('Company SSO (OIDC)')).toBeTruthy();

    const configureButtons = screen.getAllByRole('button', { name: 'Configure' });
    fireEvent.click(configureButtons[configureButtons.length - 1]!);
    fireEvent.change(screen.getByLabelText('Identity Provider Issuer URL'), {
      target: { value: 'https://sso.example.com' },
    });
    fireEvent.change(screen.getByLabelText('Client ID'), {
      target: { value: 'hive-client' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save SSO settings' }));
    await waitFor(() => expect(oidcMocks.updateOIDCConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        issuer_url: 'https://sso.example.com',
        client_id: 'hive-client',
      }),
    ));

    // Switch to Departments
    fireEvent.click(screen.getByRole('tab', { name: 'Departments' }));
    expect(screen.getByTestId('workspace-org-mock')).toBeTruthy();
  });
});
