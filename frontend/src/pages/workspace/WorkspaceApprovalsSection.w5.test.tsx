// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import WorkspaceApprovalsSection from './WorkspaceApprovalsSection';

const { list, assistantGet } = vi.hoisted(() => ({ list: vi.fn(), assistantGet: vi.fn() }));
vi.mock('../../api/domains/enterprise', () => ({ enterpriseApi: { listApprovals: list, resolveApproval: vi.fn() } }));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: assistantGet } }));
vi.mock('../../stores', () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: 'admin', tenant_id: 'company', role: 'org_admin' } }),
}));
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

describe('WorkspaceApprovalsSection status chips (v3 w5 item 5)', () => {
  it('marks settled status chips and approval cards so status labels stay single-line at narrow widths', async () => {
    list.mockResolvedValue([
      {
        id: 'done-1',
        action_type: 'plan_mode.execute',
        agent_id: 'a-1',
        agent_name: 'WRC-FUNCTIONAL-B4-20260909-Analyst',
        created_at: '2026-09-08T15:18:05Z',
        status: 'approved',
        tool_name: 'plan_mode_execute',
        execution_status: 'succeeded',
        details: {},
      },
      {
        id: 'approved-1',
        action_type: 'local_agent.execute',
        agent_id: 'a-2',
        agent_name: 'rocky243deMacBook-Pro.local',
        created_at: '2026-09-08T09:43:31Z',
        status: 'approved',
        execution_status: null,
        details: {},
      },
      {
        id: 'expired-1',
        action_type: 'local_agent.execute',
        agent_id: 'a-2',
        agent_name: 'rocky243deMacBook-Pro.local',
        created_at: '2026-09-07T19:57:37Z',
        status: 'pending',
        expired: true,
        execution_status: null,
        details: {},
      },
    ]);
    assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'own' } });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <WorkspaceApprovalsSection selectedTenantId="company" />
      </QueryClientProvider>,
    );

    const succeededChip = await screen.findByText('执行成功');
    const approvedChip = screen.getByText('已批准');
    const expiredChip = screen.getByText('已过期');

    for (const chip of [succeededChip, approvedChip, expiredChip]) {
      expect(chip.classList.contains('ws-approval-status')).toBe(true);
    }
    expect(container.querySelectorAll('.ws-approval-card')).toHaveLength(3);
    expect(container.querySelectorAll('.ws-approval-main')).toHaveLength(3);

    const layoutCss = readFileSync(resolve(__dirname, '../../surfaces/workspace/WorkspaceLayout.css'), 'utf8');
    expect(layoutCss).toMatch(/\.ws-approval-status[\s\S]*white-space:\s*nowrap/);
    expect(layoutCss).toMatch(/\.ws-approval-status[\s\S]*flex-shrink:\s*0/);
    client.clear();
  });
});
