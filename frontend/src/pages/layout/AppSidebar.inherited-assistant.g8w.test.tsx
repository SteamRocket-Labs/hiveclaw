// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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

afterEach(cleanup);

// G8 run, member S after an offboarding handover (shots/12-S-roster-D.png): two colleagues both read 「我的助理」.
describe('the roster names an inherited assistant apart from the viewer\'s own (G8 item 1)', () => {
  it('shows 我的助理 once, for the bound assistant, and 助理 for the one handed over', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/agents/a-me#chat']}>
          <AppSidebar
            user={{ id: 'member-s', role: 'member', display_name: '接任测试 S', tenant_id: 't-1', tenant_name: 'Default' }}
            isSidebarCollapsed={false}
            onToggleSidebar={vi.fn()}
            agents={[
              { id: 'a-me', name: 'My Assistant', status: 'idle', agent_type: 'native', created_at: '2026-11-30T00:00:00Z' },
              { id: 'a-quote', name: 'L 的报价助手', status: 'idle', agent_type: 'native', created_at: '2026-11-29T00:00:00Z' },
              { id: 'a-inherited', name: 'My Assistant', status: 'idle', agent_type: 'native', created_at: '2026-11-28T00:00:00Z' },
            ]}
            tenants={[{ id: 't-1', name: 'Default', is_active: true }]}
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

    await waitFor(() => {
      const names = Array.from(document.querySelectorAll('.v3-roster-name')).map((node) => node.textContent);
      expect(names).toEqual(['我的助理', 'L 的报价助手', '助理']);
    });
    expect(document.querySelector('a[href^="/agents/a-inherited"]')?.getAttribute('aria-label')).toBe('打开 助理');
    client.clear();
  });
});
