// @vitest-environment jsdom
// G8 run, shots/17-A-audit-D.png: offboarding L wrote two rows that read only 「操作记录」, one per digital employee handed
// over. They are the resource-registry rows agent_ownership_service writes as action `ai_asset.owner_transfer`.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import WorkspaceAuditSection from './WorkspaceAuditSection';

const mocks = vi.hoisted(() => ({ logs: vi.fn(), users: vi.fn(), security: vi.fn() }));
vi.mock('../../api/domains/enterprise', () => ({
  enterpriseApi: { getAuditLogs: mocks.logs, getSecurityAuditEvents: mocks.security },
}));
vi.mock('../../api/domains/users', () => ({ usersApi: { list: mocks.users } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
  }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('labels the owner-transfer resource row instead of 操作记录 (G8 item 6)', async () => {
  mocks.users.mockResolvedValue([{ id: 'admin-1', display_name: '管理员 A', email: 'a@example.com' }]);
  mocks.security.mockResolvedValue({ items: [] });
  mocks.logs.mockResolvedValue([
    { id: 'handover-1', user_id: 'admin-1', agent_id: 'bot-1', agent_name: 'L 的报价助手', action: 'agent:handover',
      created_at: '2026-12-01T03:13:22Z', details: {} },
    { id: 'asset-1', user_id: 'admin-1', agent_id: 'bot-1', agent_name: 'L 的报价助手', action: 'ai_asset.owner_transfer',
      created_at: '2026-12-01T03:13:22Z', details: { asset_id: 'asset-1' } },
  ]);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={qc}>
      <WorkspaceAuditSection selectedTenantId="tenant-1" />
    </QueryClientProvider>,
  );
  await screen.findByText('资源负责人已更新');
  expect(screen.getByText('更换数字员工负责人')).toBeTruthy();
  expect(container.textContent).not.toContain('操作记录');
  expect(container.textContent).not.toContain('ai_asset.owner_transfer');
  qc.clear();
});
