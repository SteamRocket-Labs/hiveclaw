// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { useAuthStore } from '../../stores';
import WorkspaceAuditSection from './WorkspaceAuditSection';

const mocks = vi.hoisted(() => ({
  logs: vi.fn(),
  users: vi.fn(),
  agents: vi.fn(),
  assistantGet: vi.fn(),
}));

vi.mock('../../api/domains/enterprise', () => ({
  enterpriseApi: {
    getAuditLogs: mocks.logs,
    getSecurityAuditEvents: vi.fn().mockResolvedValue({ items: [] }),
  },
}));
vi.mock('../../api/domains/users', () => ({ usersApi: { list: mocks.users } }));
vi.mock('../../api/domains/agents', () => ({ agentApi: { list: mocks.agents } }));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: mocks.assistantGet } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('WorkspaceAuditSection display names (v3 w5 item 2)', () => {
  it('shows 人事助理 for __system_hr__, 已配对的电脑「<short name>」 for paired computers, and keeps 我的助理 for the default assistant', async () => {
    useAuthStore.setState({ user: { id: 'admin', tenant_id: 'company', role: 'org_admin' } as never });
    mocks.users.mockResolvedValue([{ id: 'admin', display_name: 'test123admin' }]);
    mocks.assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'own-assistant' } });
    mocks.agents.mockResolvedValue([
      { id: 'own-assistant', name: 'My Assistant', agent_type: 'native' },
      { id: 'local-mac', name: 'rocky243deMacBook-Pro.local', agent_type: 'local_agent' },
      { id: 'local-codex', name: 'Codex E2E Local Agent', agent_type: 'local_agent' },
    ]);
    mocks.logs.mockResolvedValue([
      {
        id: 'hr-row',
        user_id: null,
        agent_id: 'hr-agent',
        agent_name: '__system_hr__',
        action: 'heartbeat_fire',
        created_at: '2026-11-30T08:17:57Z',
        details: {},
      },
      {
        id: 'mac-row',
        user_id: null,
        agent_id: 'local-mac',
        agent_name: 'rocky243deMacBook-Pro.local',
        action: 'heartbeat_fire',
        created_at: '2026-11-30T08:17:56Z',
        details: {},
      },
      {
        id: 'codex-row',
        user_id: null,
        agent_id: 'local-codex',
        agent_name: 'Codex E2E Local Agent',
        action: 'heartbeat_fire',
        created_at: '2026-11-30T08:17:55Z',
        details: {},
      },
      {
        id: 'assistant-row',
        user_id: null,
        agent_id: 'own-assistant',
        agent_name: 'My Assistant',
        action: 'heartbeat_fire',
        created_at: '2026-11-30T08:17:54Z',
        details: {},
      },
    ]);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <WorkspaceAuditSection selectedTenantId="company" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('人事助理')).toBeTruthy();
    expect(await screen.findByText('已配对的电脑「rocky243deMacBook-Pro」')).toBeTruthy();
    expect(screen.getByText('已配对的电脑「Codex E2E Local Agent」')).toBeTruthy();
    expect(screen.getByText('我的助理')).toBeTruthy();
    expect(container.textContent).not.toContain('__system_hr__');
    expect(container.textContent).not.toContain('.local');
    expect(container.textContent).not.toContain('My Assistant');
    client.clear();
  });

  // v3 w5 review: the rows render before the agent list; a host name must not show .local while it loads or if it fails.
  const macRow = {
    id: 'mac-row', user_id: null, agent_id: 'local-mac', agent_name: 'rocky243deMacBook-Pro.local',
    action: 'heartbeat_fire', created_at: '2026-11-30T08:17:56Z', details: {},
  };
  const renderWithAgents = (agents: () => Promise<unknown>) => {
    useAuthStore.setState({ user: { id: 'admin', tenant_id: 'company', role: 'org_admin' } as never });
    mocks.users.mockResolvedValue([{ id: 'admin', display_name: 'test123admin' }]);
    mocks.assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'own-assistant' } });
    mocks.agents.mockImplementation(agents);
    mocks.logs.mockResolvedValue([macRow]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <WorkspaceAuditSection selectedTenantId="company" />
      </QueryClientProvider>,
    );
    return { ...view, client };
  };

  it('while the agent list has not arrived, the computer shows its short name, never .local', async () => {
    const { container, client } = renderWithAgents(() => new Promise(() => {}));
    expect(await screen.findByText('rocky243deMacBook-Pro')).toBeTruthy();
    expect(container.textContent).not.toContain('.local');
    client.clear();
  });

  it('when the agent list fails, the computer still shows its short name, never .local', async () => {
    const { container, client } = renderWithAgents(() => Promise.reject(new Error('down')));
    expect(await screen.findByText('rocky243deMacBook-Pro')).toBeTruthy();
    expect(container.textContent).not.toContain('.local');
    client.clear();
  });
});
