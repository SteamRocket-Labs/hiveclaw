// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { useAuthStore } from '../../stores';
import WorkspaceAuditSection from './WorkspaceAuditSection';

const mocks = vi.hoisted(() => ({ logs: vi.fn(), users: vi.fn(), assistantGet: vi.fn() }));
vi.mock('../../api/domains/enterprise', () => ({ enterpriseApi: {
  getAuditLogs: mocks.logs, getSecurityAuditEvents: vi.fn().mockResolvedValue({ items: [] }),
} }));
vi.mock('../../api/domains/users', () => ({ usersApi: { list: mocks.users } }));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: mocks.assistantGet } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

// Audit rows as GET /enterprise/audit-logs returns them: the platform default assistant is stored as "My Assistant".
const logs = [
  { id: 'own', user_id: 'admin', agent_id: 'own-assistant', agent_name: 'My Assistant', action: 'agent:handover',
    created_at: '2026-11-06T12:00:00Z', details: {} },
  { id: 'other', user_id: 'admin', agent_id: 'other-assistant', agent_name: 'My Assistant', action: 'agent:handover',
    created_at: '2026-11-06T11:00:00Z', details: {} },
];

it('v3 w3: the audit page names the stored "My Assistant" 我的助理 for the viewer\'s own and a neutral 助理 for anyone else\'s', async () => {
  useAuthStore.setState({ user: { id: 'admin', tenant_id: 'company', role: 'org_admin' } as never });
  mocks.users.mockResolvedValue([{ id: 'admin', display_name: '公司管理员' }]);
  mocks.logs.mockResolvedValue(logs);
  mocks.assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'own-assistant' } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><WorkspaceAuditSection selectedTenantId="company" /></QueryClientProvider>);
  await screen.findByText('我的助理');
  expect(container.textContent).not.toContain('My Assistant');
  // The other member's default assistant is neither mine nor English: the neutral label.
  expect(screen.getAllByText('助理')).toHaveLength(1);
  expect(screen.getAllByText('我的助理')).toHaveLength(1);
  client.clear();
});
