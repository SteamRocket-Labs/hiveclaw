// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../i18n';
import { agentApi } from '../../api/domains/agents';
import { assistantApi } from '../../api/domains/assistant';
import { enterpriseApi } from '../../api/domains/enterprise';
import { usersApi } from '../../api/domains/users';
import { requestAppConfirm } from '../../components/AppDialogs';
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
    vi.mocked(agentApi.getOwnerCandidates).mockResolvedValue([
      { id: 'u-2', display_name: '陈舟', email: 'chen@example.test' },
    ] as never);
    vi.mocked(enterpriseApi.llmModels).mockResolvedValue([
      { id: 'm1', label: 'MiniMax M3', enabled: true, is_default: true },
    ] as never);
    vi.mocked(usersApi.list).mockResolvedValue([
      { id: 'u-1', display_name: '李想', email: 'li@example.test' },
    ] as never);
    vi.mocked(requestAppConfirm).mockResolvedValue(false);
  });

  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  function renderSection() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('uses role="menu" and role="menuitem", closes on Escape, outside pointerdown, and blur leaving the menu', async () => {
    renderSection();

    const activeRow = (await screen.findByText('周报助手')).closest('tr')!;
    const inactiveRow = screen.getByText('旧版报价助手').closest('tr')!;

    // Active row shows only the 更多 button inline; inactive row keeps 恢复 inline alongside 更多.
    expect(within(activeRow).getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent)).toEqual(['更多']);
    expect(within(inactiveRow).getByRole('button', { name: '恢复' })).toBeTruthy();

    // Opening 更多 exposes role="menu" with role="menuitem" items (including hidden item 15 查看对话).
    const trigger = within(activeRow).getByRole('button', { name: '更多' });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = within(activeRow).getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: '详情' }).getAttribute('href')).toBe('/agents/weekly-1');
    expect(within(menu).getByRole('menuitem', { name: '查看对话' }).getAttribute('href')).toBe('/agents/weekly-1?manage=true#chat');
    expect(within(menu).getByRole('menuitem', { name: '换模型' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: '更换负责人' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: '停用' })).toBeTruthy();

    // Escape closes the menu and returns focus to the trigger.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);

    // Focus leaving the menu host (e.g. Tab past the last item) closes the menu.
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const lastItem = within(activeRow).getByRole('menuitem', { name: '停用' });
    fireEvent.blur(lastItem, { relatedTarget: document.body });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    // Outside pointerdown (covers touch scroll/tap) closes the menu.
    const inactiveTrigger = within(inactiveRow).getByRole('button', { name: '更多' });
    fireEvent.click(inactiveTrigger);
    expect(within(inactiveRow).getByRole('menuitem', { name: '查看对话' }).getAttribute('href')).toBe('/agents/old-1?manage=true#chat');
    fireEvent.pointerDown(document.body);
    expect(inactiveTrigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('returns focus to that row’s 更多 button after closing 换模型, 更换负责人, or 停用 dialogs', async () => {
    renderSection();

    const activeRow = (await screen.findByText('周报助手')).closest('tr')!;
    const trigger = within(activeRow).getByRole('button', { name: '更多' });

    // 换模型 modal -> cancel -> focus returns to trigger.
    fireEvent.click(trigger);
    fireEvent.click(within(activeRow).getByRole('menuitem', { name: '换模型' }));
    const modelDialog = await screen.findByRole('dialog');
    fireEvent.click(within(modelDialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);

    // 更换负责人 modal -> cancel -> focus returns to trigger.
    fireEvent.click(trigger);
    fireEvent.click(within(activeRow).getByRole('menuitem', { name: '更换负责人' }));
    const ownerDialog = await screen.findByRole('dialog');
    fireEvent.click(within(ownerDialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);

    // 停用 confirm -> cancel -> focus returns to trigger.
    fireEvent.click(trigger);
    fireEvent.click(within(activeRow).getByRole('menuitem', { name: '停用' }));
    await waitFor(() => expect(requestAppConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('gives the 系统保护 item inside a protected row menu a valid disabled menuitem role (Item C)', async () => {
    vi.mocked(agentApi.getHrAgent).mockResolvedValue({ id: 'hr-1', name: '__system_hr__' } as never);
    vi.mocked(agentApi.list).mockResolvedValue([
      { id: 'hr-1', name: '__system_hr__', role_description: 'System HR', owner_user_id: 'u-1', deactivated_at: null },
    ] as never);

    renderSection();

    const hrRow = (await screen.findByText('__system_hr__')).closest('tr')!;
    fireEvent.click(within(hrRow).getByRole('button', { name: '更多' }));

    const menu = within(hrRow).getByRole('menu');
    // Every direct child of role="menu" must carry a valid menu role (no bare span).
    const directChildren = Array.from(menu.children);
    expect(directChildren.length).toBeGreaterThan(0);
    for (const child of directChildren) {
      expect(child.getAttribute('role')).toBe('menuitem');
    }
    const protectedItem = within(menu).getByRole('menuitem', { name: '系统保护' });
    expect((protectedItem as HTMLButtonElement).disabled).toBe(true);
    expect(within(menu).queryByRole('menuitem', { name: '停用' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: '查看对话' })).toBeNull();
  });
});
