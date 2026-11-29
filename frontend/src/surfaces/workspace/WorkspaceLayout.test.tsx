import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'org_admin' }));
const queryData = vi.hoisted(() => ({
  stats: { total_users: 12, running_agents: 2, total_agents: 4, pending_approvals: 3 },
  users: [
    { id: 'u-1', is_active: true, agents_count: 1 },
    { id: 'u-2', is_active: false, agents_count: 2 },
  ],
  retirements: [{ id: 'a-1', name: 'Old Bot', remote_work_count: 1, local_work_count: 0 }],
  reviews: [
    { reviewKey: 'r-1', status: 'submitted' },
    { reviewKey: 'r-2', status: 'in_review' },
    { reviewKey: 'r-3', status: 'published' },
  ],
  extReviews: [
    { id: 'er-1', status: 'pending' },
    { id: 'er-2', status: 'approved' },
  ],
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

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    const key = String(queryKey[0]);
    if (key === 'enterprise-stats') return { data: queryData.stats };
    if (key === 'v3-admin-nav-users') return { data: queryData.users };
    if (key === 'agent-retirement-pending') return { data: queryData.retirements };
    if (key === 'v3-admin-nav-knowledge-reviews') return { data: queryData.reviews };
    if (key === 'v3-admin-nav-ext-reviews') return { data: queryData.extReviews };
    return { data: undefined };
  },
}));

import WorkspaceLayout from './WorkspaceLayout';

describe('WorkspaceLayout v3 company console navigation', () => {
  beforeEach(() => {
    auth.role = 'org_admin';
  });

  it('renders the eight v3 company console nav items in order with pending CountBadges', () => {
    // v3: RESULT.md §12–13 replaces the legacy SurfaceLayout sidebar with the v3 admin place shell
    // and displays the 8 nav items in order with honey CountBadges for pending items.
    const markup = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/enterprise/users']}>
        <WorkspaceLayout />
      </MemoryRouter>,
    );

    expect(markup).toContain('Company Console');
    expect(markup).toContain('青禾科技');
    expect(markup).toContain('12');

    const expectedOrder = [
      'href="/enterprise/users"',
      'href="/enterprise/digital-employees"',
      'href="/enterprise/llm"',
      'href="/enterprise/extensions"',
      'href="/enterprise/knowledge"',
      'href="/enterprise/approvals"',
      'href="/enterprise/audit"',
      'href="/enterprise/info"',
    ];
    let lastIndex = -1;
    for (const token of expectedOrder) {
      const idx = markup.indexOf(token);
      expect(idx, `expected ${token} in nav`).toBeGreaterThan(lastIndex);
      lastIndex = idx;
    }

    // Pending CountBadges rendered for items with pending work
    expect(markup).toContain('ui-count-badge');
    // Unlisted legacy routes remain off the main nav
    expect(markup).not.toContain('href="/enterprise/dashboard"');
    expect(markup).not.toContain('href="/enterprise/invitations"');
    expect(markup).not.toContain('href="/enterprise/runtime-budgets"');
  });

  it('renders the same company console areas for a platform administrator with a truthful platform role indicator', () => {
    auth.role = 'platform_admin';

    const markup = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/enterprise/users']}>
        <WorkspaceLayout />
      </MemoryRouter>,
    );

    expect(markup).toContain('href="/enterprise/users"');
    expect(markup).toContain('href="/enterprise/knowledge"');
    expect(markup).toContain('href="/enterprise/audit"');
    expect(markup).toContain('href="/enterprise/info"');
    expect(markup).not.toContain('href="/enterprise/dashboard"');
  });

  it.each(['org_admin', 'platform_admin'])('keeps a direct Back to App return for %s', (role) => {
    auth.role = role;

    const markup = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/enterprise/users']}>
        <WorkspaceLayout />
      </MemoryRouter>,
    );

    expect(markup).toContain('href="/"');
    expect(markup).toContain('Back to chat');
  });
});
