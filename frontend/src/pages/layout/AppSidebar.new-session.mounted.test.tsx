// @vitest-environment jsdom

import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  navigate: vi.fn(),
  getHrAgent: vi.fn(),
  getAssistant: vi.fn(),
  location: {
    pathname: '/agents/agent-1/sessions/session-old',
    search: '',
    hash: '',
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string, values?: Record<string, unknown>) => (fallback ?? _key)
      .replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? '')),
    i18n: { language: 'en' },
  }),
}));

vi.mock('react-router-dom', () => ({
  NavLink: ({ to, children, className, end: _end, ...props }: any) => (
    <a href={String(to)} className={typeof className === 'function' ? className({ isActive: false }) : className} {...props}>
      {children}
    </a>
  ),
  useLocation: () => harness.location,
  useNavigate: () => harness.navigate,
}));

vi.mock('../../api/domains/agents', () => ({
  agentApi: { getHrAgent: harness.getHrAgent },
}));

vi.mock('../../api/domains/assistant', () => ({
  assistantApi: { get: harness.getAssistant },
}));

import AppSidebar from './AppSidebar';
import { avatarGlyph } from '../../components/ui/Avatar';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function renderSidebar(element: React.ReactElement) {
  return render(
    <QueryClientProvider client={queryClient}>
      {element}
    </QueryClientProvider>,
  );
}

const baseProps = {
  isSidebarCollapsed: false,
  onToggleSidebar: vi.fn(),
  tenants: [{ id: 'tenant-1', name: 'Company A' }],
  currentTenant: 'tenant-1',
  onSwitchTenant: vi.fn(),
  isChinese: false,
  onOpenNotifications: vi.fn(),
  unreadCount: 0,
  accountMenuRef: React.createRef<HTMLDivElement>(),
  showAccountMenu: false,
  onToggleAccountMenu: vi.fn(),
  onOpenAccountSettings: vi.fn(),
  onLogout: vi.fn(),
  versionDisplay: null,
};

describe('AppSidebar bot-list authority (B3: the bot is the way in)', () => {
  beforeEach(() => {
    harness.location.pathname = '/agents/agent-1/sessions/session-old';
    harness.location.search = '';
    harness.location.hash = '';
    harness.navigate.mockReset();
    harness.getHrAgent.mockReset();
    harness.getHrAgent.mockResolvedValue(null);
    harness.getAssistant.mockReset();
    harness.getAssistant.mockResolvedValue({
      schema: 'hive.assistant_binding.v1',
      agent: { id: 'agent-assistant', name: 'My Assistant' },
      entry: { kind: 'session', path: '/agents/agent-assistant', agent_id: 'agent-assistant', session_id: null },
      candidates: [],
    });
  });

  afterEach(() => cleanup());

  it.each([
    '[E2E] 白鹭-8 助手', '[QA] [E2E] 周报助手', '🤖 AI算力研究员', '  周报助手', '[]',
  ])('draws %s as a shape from its id, never a character of its name', async (name) => {
    const { container } = renderSidebar(<AppSidebar {...baseProps} user={{ id: 'user', role: 'member' }}
      agents={[{ id: 'avatar-test', name, is_owner: true }]} />);
    // v3: the row avatar is the shared Avatar primitive (.ui-avatar, was .agent-avatar)
    // v3 w2: it used to show the first real character of the name (「第」 for every [E2E] colleague); a colleague is a
    // shape chosen from its id now, the same shape the header and the hire card draw (Avatar.test.tsx).
    await waitFor(() => expect(container.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph('avatar-test')));
    expect(container.querySelector('.ui-avatar')?.textContent).toBe('');
    expect(screen.getByTitle(name.trim()).textContent).toContain(name.trim());
  });

  it('draws the assistant row as the ink hexagon, not the first character of its name', async () => {
    const { container } = renderSidebar(<AppSidebar {...baseProps} user={{ id: 'user', role: 'member' }}
      agents={[{ id: 'agent-assistant', name: 'My Assistant', is_owner: true }]} />);
    await waitFor(() => expect(container.querySelector('.ui-avatar-ink')).toBeTruthy());
    expect(container.querySelector('.ui-avatar-ink')?.getAttribute('data-glyph')).toBe('hex');
    expect(container.querySelector('.ui-avatar-ink')?.textContent).toBe('');
  });

  it('does not provision an HR bot to render a creation entry', async () => {
    renderSidebar(
      <AppSidebar {...baseProps} user={{ id: 'platform-user', role: 'platform_admin' }} agents={[]} />,
    );

    await Promise.resolve();
    expect(harness.getHrAgent).not.toHaveBeenCalled();
  });

  it('waits for a selected company before resolving the HR agent for a platform administrator', async () => {
    renderSidebar(
      <AppSidebar {...baseProps} user={{ id: 'platform-user', role: 'platform_admin' }} currentTenant="" agents={[]} />,
    );

    await Promise.resolve();
    expect(harness.getHrAgent).not.toHaveBeenCalled();
  });

  it('orders the bound assistant bot first and drops it nowhere else', async () => {
    renderSidebar(
      <AppSidebar {...baseProps}
        user={{ id: 'user-1', role: 'member' }}
        agents={[
          { id: 'agent-1', name: 'Release Bot', created_at: '2026-03-27T00:00:00Z', status: 'running', agent_type: 'native' },
          { id: 'agent-assistant', name: 'My Assistant', created_at: '2026-03-20T00:00:00Z', status: 'idle', agent_type: 'native' },
        ]} />,
    );

    await waitFor(() => {
      const links = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
      const botLinks = links.filter((href) => href && /^\/agents\//.test(href));
      expect(botLinks[0]).toBe('/agents/agent-assistant#chat');
      expect(botLinks).toContain('/agents/agent-1#chat');
    });
  });

  it('routes employee creation into the ordinary assistant conversation', async () => {
    harness.location.pathname = '/home';
    const { fireEvent } = await import('@testing-library/react');
    renderSidebar(
      <AppSidebar {...baseProps}
        user={{ id: 'user-1', role: 'org_admin' }}
        agents={[]}
        hrAgent={{ id: 'hr-agent-1', name: 'HR Agent', status: 'running' } as any} />,
    );

    // v3: the footer item is New colleague (was "New digital employee"); it still navigates to '/'
    fireEvent.click(screen.getByRole('button', { name: 'New colleague' }));

    expect(harness.navigate).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledWith('/');
  });

  it('opens a fresh conversation with the assistant, its input started, once the assistant is known (v3 w8)', async () => {
    harness.location.pathname = '/knowledge';
    const { fireEvent } = await import('@testing-library/react');
    const { container } = renderSidebar(
      <AppSidebar {...baseProps} user={{ id: 'user-1', role: 'member' }}
        agents={[{ id: 'agent-assistant', name: 'My Assistant', is_owner: true }]} />,
    );
    await waitFor(() => expect(container.querySelector('.ui-avatar-ink')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'New colleague' }));

    expect(harness.navigate).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledWith('/agents/agent-assistant#chat', {
      state: { newSessionDraft: { agent_id: 'agent-assistant', request_id: expect.any(String), draft_text: 'Set up a new colleague for me: ' } },
    });
  });

  it('keeps operator-only rows as manage links without conversation affordances', () => {
    harness.location.pathname = '/agents/operator-agent';
    renderSidebar(
      <AppSidebar {...baseProps}
        user={{ id: 'operator-user', role: 'member' }}
        agents={[{
          id: 'operator-agent',
          name: 'Audited Agent',
          status: 'running',
          agent_type: 'native',
          access_level: 'operator',
        }]} />,
    );

    expect(screen.getAllByRole('link', { name: /Audited Agent/ }).every(
      (link) => link.getAttribute('href') === '/agents/operator-agent?manage=true#chat',
    )).toBe(true);
    expect(screen.queryByRole('button', { name: /Audited Agent/ })).toBeNull();
    expect(screen.queryByTestId('sidebar-agent-sessions-operator-agent')).toBeNull();
  });
});
