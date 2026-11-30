// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import AppSidebar from './AppSidebar';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));

vi.mock('../../api/domains/assistant', () => ({
  assistantApi: {
    get: vi.fn().mockResolvedValue({ state: 'active', agent: { id: 'a-me', name: 'My Assistant' } }),
  },
}));

vi.mock('./useSidebarConversations', () => ({
  useSidebarConversations: () => ({ data: [] }),
}));

afterEach(() => {
  cleanup();
});

describe('AppSidebar paired computer names (v3 w5 item 3)', () => {
  it('shows the short computer name next to the 本地 badge without .local in the admin roster', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/agents/a-me#chat']}>
          <AppSidebar
            user={{ id: 'admin-1', role: 'org_admin', display_name: 'test123admin', tenant_id: 't-1', tenant_name: 'rocky的实验室' }}
            isSidebarCollapsed={false}
            onToggleSidebar={vi.fn()}
            agents={[
              { id: 'a-me', name: 'My Assistant', status: 'idle', agent_type: 'native', created_at: '2026-11-30T00:00:00Z' },
              { id: 'a-mac', name: 'rocky243deMacBook-Pro.local', status: 'running', agent_type: 'local_agent', created_at: '2026-11-29T00:00:00Z' },
            ]}
            tenants={[{ id: 't-1', name: 'rocky的实验室', is_active: true }]}
            currentTenant="t-1"
            onSwitchTenant={vi.fn()}
            isChinese
            onOpenNotifications={vi.fn()}
            unreadCount={0}
            accountMenuRef={createRef<HTMLDivElement>()}
            showAccountMenu={false}
            onToggleAccountMenu={vi.fn()}
            onOpenAccountSettings={vi.fn()}
            onLogout={vi.fn()}
            versionDisplay={null}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const macName = await screen.findByText('rocky243deMacBook-Pro');
    const row = macName.closest('a')!;
    expect(row.textContent).toContain('本地');
    expect(row.getAttribute('title')).not.toContain('.local');
    expect(row.getAttribute('aria-label')).not.toContain('.local');
    expect(container.textContent).not.toContain('.local');
    client.clear();
  });
});
