// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'org_admin' }));
const apiMocks = vi.hoisted(() => ({
  getStats: vi.fn(),
  getPendingCounts: vi.fn(),
}));

vi.mock('../../stores', () => ({
  useAuthStore: (selector: (state: any) => unknown) => selector({
    user: {
      id: `${auth.role}-1`,
      role: auth.role,
      tenant_id: 'tenant-1',
      tenant_name: '青禾科技',
      display_name: '王敏',
    },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string | Record<string, unknown>, values?: Record<string, unknown>) => {
      if (typeof fallback === 'string') {
        return fallback.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values?.[name] ?? ''));
      }
      return _key;
    },
  }),
}));

vi.mock('../../api/domains/admin', () => ({
  adminApi: {
    getPendingCounts: apiMocks.getPendingCounts,
  },
}));

vi.mock('../../api/domains/enterprise', () => ({
  enterpriseApi: {
    getStats: apiMocks.getStats,
  },
}));

import WorkspaceLayout from './WorkspaceLayout';

function renderLayout(initialPath = '/enterprise/users') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path="/enterprise/*" element={<WorkspaceLayout />}>
              <Route path="*" element={<div data-testid="console-outlet">Console page</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

describe('WorkspaceLayout v3 company console navigation', () => {
  beforeEach(() => {
    auth.role = 'org_admin';
    localStorage.removeItem('current_tenant_id');
    apiMocks.getStats.mockResolvedValue({
      total_users: 12,
      running_agents: 2,
      total_agents: 4,
      pending_approvals: 99,
    });
    apiMocks.getPendingCounts.mockResolvedValue({
      members: 4,
      digital_employees: 2,
      connections: 5,
      knowledge: 7,
      rules: 3,
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders the eight v3 company console nav items in order with exact pending badge counts from getPendingCounts', async () => {
    // v3: RESULT.md §12–13 replaces the legacy SurfaceLayout sidebar with the v3 admin place shell
    // and displays the 8 nav items in order with CountBadges fed by GET /api/admin/pending-counts.
    const { container, qc } = renderLayout('/enterprise/users');

    await waitFor(() => expect(apiMocks.getPendingCounts).toHaveBeenCalledWith('tenant-1'));
    expect(qc.getQueryState(['admin-pending-counts', 'tenant-1'])?.status).toBe('success');

    expect(container.textContent).toContain('Company Console');
    expect(container.textContent).toContain('青禾科技');
    // v3 w2: stats.total_users counts active members only (backend/app/api/enterprise.py:1234)
    expect(await screen.findByText(/12 active members/)).toBeTruthy();

    const nav = screen.getByRole('navigation');
    const links = Array.from(nav.querySelectorAll('a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/enterprise/users',
      '/enterprise/digital-employees',
      '/enterprise/llm',
      '/enterprise/extensions',
      '/enterprise/knowledge',
      '/enterprise/approvals',
      '/enterprise/audit',
      '/enterprise/info',
    ]);

    const badgeTextFor = (href: string) => {
      const link = links.find((a) => a.getAttribute('href') === href);
      return link?.querySelector('.ui-count-badge')?.textContent ?? null;
    };

    expect(badgeTextFor('/enterprise/users')).toBe('4');
    expect(badgeTextFor('/enterprise/digital-employees')).toBe('2');
    expect(badgeTextFor('/enterprise/llm')).toBeNull();
    expect(badgeTextFor('/enterprise/extensions')).toBe('5');
    expect(badgeTextFor('/enterprise/knowledge')).toBe('7');
    expect(badgeTextFor('/enterprise/approvals')).toBe('3');
    expect(badgeTextFor('/enterprise/audit')).toBeNull();
    expect(badgeTextFor('/enterprise/info')).toBeNull();

    // Unlisted legacy routes remain off the main nav
    expect(nav.querySelector('a[href="/enterprise/dashboard"]')).toBeNull();
    expect(nav.querySelector('a[href="/enterprise/invitations"]')).toBeNull();
    expect(nav.querySelector('a[href="/enterprise/runtime-budgets"]')).toBeNull();
    qc.clear();
  });

  it('refetches admin pending counts when navigating between console pages', async () => {
    const { qc } = renderLayout('/enterprise/users');
    await waitFor(() => expect(apiMocks.getPendingCounts).toHaveBeenCalledTimes(1));

    apiMocks.getPendingCounts.mockResolvedValueOnce({
      members: 0,
      digital_employees: 1,
      connections: 0,
      knowledge: 3,
      rules: 1,
    });

    const nav = screen.getByRole('navigation');
    fireEvent.click(within(nav).getByRole('link', { name: /Company Knowledge/ }));

    await waitFor(() => expect(apiMocks.getPendingCounts).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const usersLink = nav.querySelector('a[href="/enterprise/users"]');
      expect(usersLink?.querySelector('.ui-count-badge')).toBeNull();
    });
    expect(nav.querySelector('a[href="/enterprise/knowledge"] .ui-count-badge')?.textContent).toBe('3');
    expect(nav.querySelector('a[href="/enterprise/approvals"] .ui-count-badge')?.textContent).toBe('1');
    qc.clear();
  });

  it('renders the same company console areas for a platform administrator with a truthful platform role indicator', async () => {
    auth.role = 'platform_admin';

    const { container, qc } = renderLayout('/enterprise/users');
    await waitFor(() => expect(apiMocks.getPendingCounts).toHaveBeenCalledTimes(1));

    // v3 fix: SurfaceLayout's nav.superAdmin heading was replaced by the v3 Company Console header
    // subtitle, which distinguishes platform administrators from company administrators.
    expect(container.textContent).toContain('You are a platform admin');
    expect(container.textContent).not.toContain('You are an admin');

    const nav = screen.getByRole('navigation');
    expect(nav.querySelector('a[href="/enterprise/users"]')).not.toBeNull();
    expect(nav.querySelector('a[href="/enterprise/knowledge"]')).not.toBeNull();
    expect(nav.querySelector('a[href="/enterprise/audit"]')).not.toBeNull();
    expect(nav.querySelector('a[href="/enterprise/info"]')).not.toBeNull();
    expect(nav.querySelector('a[href="/enterprise/dashboard"]')).toBeNull();
    qc.clear();
  });

  it.each(['org_admin', 'platform_admin'])('keeps a direct Back to App return for %s', async (role) => {
    auth.role = role;

    const { container, qc } = renderLayout('/enterprise/users');
    await waitFor(() => expect(apiMocks.getPendingCounts).toHaveBeenCalledTimes(1));

    const backLink = container.querySelector('a[data-label-key="nav.backToApp"]');
    expect(backLink).not.toBeNull();
    expect(backLink?.getAttribute('href')).toBe('/');
    expect(backLink?.textContent).toContain('Back to chat');
    qc.clear();
  });
});
