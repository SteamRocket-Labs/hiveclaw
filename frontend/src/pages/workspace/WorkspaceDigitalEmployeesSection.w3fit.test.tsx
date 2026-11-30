// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../i18n';
import { agentApi } from '../../api/domains/agents';
import { assistantApi } from '../../api/domains/assistant';
import { enterpriseApi } from '../../api/domains/enterprise';
import { usersApi } from '../../api/domains/users';
import { useAuthStore } from '../../stores';
import WorkspaceDigitalEmployeesSection from './WorkspaceDigitalEmployeesSection';

vi.mock('../../api/domains/agents', () => ({
  agentApi: {
    getHrAgent: vi.fn(),
    list: vi.fn(),
    listPendingRetirement: vi.fn(),
    deactivate: vi.fn(),
    restore: vi.fn(),
    transferOwnership: vi.fn(),
    getOwnerCandidates: vi.fn(),
    getPermissions: vi.fn(),
  },
}));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: vi.fn() } }));
vi.mock('../../api/domains/enterprise', () => ({ enterpriseApi: { llmModels: vi.fn() } }));
vi.mock('../../api/domains/users', () => ({ usersApi: { list: vi.fn() } }));
vi.mock('../../components/AppDialogs', () => ({ showAppToast: vi.fn(), requestAppConfirm: vi.fn() }));

describe('WorkspaceDigitalEmployeesSection row More menu (v3 w3 fit)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh');
    useAuthStore.setState({ user: { id: 'admin-1', role: 'org_admin', tenant_id: 'tenant-1' } as never });
    vi.mocked(agentApi.getHrAgent).mockResolvedValue(null as never);
    vi.mocked(assistantApi.get).mockResolvedValue({ state: 'active', agent: { id: 'assistant-1' } } as never);
    vi.mocked(agentApi.list).mockResolvedValue([
      { id: 'weekly-1', name: '周报助手', role_description: '写周报', owner_user_id: 'u-1', deactivated_at: null },
      { id: 'old-1', name: '旧版报价助手', role_description: '报价', owner_user_id: 'u-1', deactivated_at: '2026-11-28T00:00:00Z' },
    ] as never);
    vi.mocked(agentApi.listPendingRetirement).mockResolvedValue([]);
    vi.mocked(agentApi.getPermissions).mockResolvedValue({ scope_type: 'company' } as never);
    vi.mocked(enterpriseApi.llmModels).mockResolvedValue([
      { id: 'm1', label: 'MiniMax M3', enabled: true, is_default: true },
    ] as never);
    vi.mocked(usersApi.list).mockResolvedValue([
      { id: 'u-1', display_name: '李想', email: 'li@example.test' },
    ] as never);
  });

  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it('keeps active rows to one 更多 trigger and exposes every action inside, closing on Escape or outside click', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const activeRow = (await screen.findByText('周报助手')).closest('tr')!;
    const inactiveRow = screen.getByText('旧版报价助手').closest('tr')!;

    // Active row shows only the 更多 button inline; inactive row keeps 恢复 inline alongside 更多.
    expect(within(activeRow).getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent)).toEqual(['更多']);
    expect(within(inactiveRow).getByRole('button', { name: '恢复' })).toBeTruthy();

    // Opening 更多 exposes all row actions (including hidden item 15 查看对话).
    const trigger = within(activeRow).getByRole('button', { name: '更多' });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(within(activeRow).getByRole('link', { name: '详情' }).getAttribute('href')).toBe('/agents/weekly-1');
    expect(within(activeRow).getByRole('link', { name: '查看对话' }).getAttribute('href')).toBe('/agents/weekly-1?manage=true#chat');
    expect(within(activeRow).getByRole('button', { name: '换模型' })).toBeTruthy();
    expect(within(activeRow).getByRole('button', { name: '更换负责人' })).toBeTruthy();
    expect(within(activeRow).getByRole('button', { name: '停用' })).toBeTruthy();

    // Escape closes the menu and returns focus to the trigger.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);

    // Opening the inactive row's menu exposes its secondary actions, and clicking outside closes it.
    const inactiveTrigger = within(inactiveRow).getByRole('button', { name: '更多' });
    fireEvent.click(inactiveTrigger);
    expect(within(inactiveRow).getByRole('link', { name: '查看对话' }).getAttribute('href')).toBe('/agents/old-1?manage=true#chat');
    fireEvent.mouseDown(document.body);
    expect(inactiveTrigger.getAttribute('aria-expanded')).toBe('false');
  });
});
