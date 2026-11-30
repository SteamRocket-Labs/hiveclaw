// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import zh from '../i18n/zh.json';
import { translateFromCatalog } from '../test/i18nMock';
import UserManagement from './UserManagement';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
  }),
}));

const usersMocks = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../api/domains/users', () => ({ usersApi: usersMocks }));
vi.mock('../api/domains/externalPrincipals', () => ({
  externalPrincipalsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../stores', () => ({
  useAuthStore: () => ({
    user: { id: 'admin-1', role: 'org_admin', tenant_id: 't-1', display_name: 'test123admin' },
    setUser: vi.fn(),
  }),
}));
vi.mock('./ExternalPrincipalBindingsPanel', () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Admin member count truthfulness (v3 w2 item 4)', () => {
  it('breaks down active and inactive members so the table total reconciles with the header active count', async () => {
    usersMocks.list.mockResolvedValue([
      { id: 'u-1', username: 'admin', display_name: 'Admin', email: 'a@example.com', role: 'org_admin', is_active: true, agents_count: 1, tokens_used_month: 0 },
      { id: 'u-2', username: 'member', display_name: 'Member', email: 'm@example.com', role: 'member', is_active: true, agents_count: 2, tokens_used_month: 0 },
      { id: 'u-3', username: 'former', display_name: 'Former', email: 'f@example.com', role: 'member', is_active: false, agents_count: 0, tokens_used_month: 0 },
    ]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <UserManagement />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('共 3 人（在用 2，已停用 1）')).toBeTruthy();
    expect(zh.v3Admin.shell.memberCount).toBe('在用 {{count}} 人');
  });

  it('shows 在用 N 人 when every member is active', async () => {
    usersMocks.list.mockResolvedValue([
      { id: 'u-1', username: 'admin', display_name: 'Admin', email: 'a@example.com', role: 'org_admin', is_active: true, agents_count: 1, tokens_used_month: 0 },
      { id: 'u-2', username: 'member', display_name: 'Member', email: 'm@example.com', role: 'member', is_active: true, agents_count: 2, tokens_used_month: 0 },
    ]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <UserManagement />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('在用 2 人')).toBeTruthy();
  });
});
