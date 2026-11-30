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

describe('WorkspaceDigitalEmployeesSection paired computers (v3 w5 item 1)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh');
    useAuthStore.setState({ user: { id: 'admin-1', role: 'org_admin', tenant_id: 'tenant-1' } as never });
    vi.mocked(agentApi.getHrAgent).mockResolvedValue(null as never);
    vi.mocked(assistantApi.get).mockResolvedValue({ state: 'active', agent: { id: 'assistant-1' } } as never);
    vi.mocked(agentApi.list).mockResolvedValue([
      {
        id: 'local-mac',
        name: 'rocky243deMacBook-Pro.local',
        agent_type: 'local_agent',
        role_description: 'Local runtime connected through Hive Connect.',
        owner_user_id: 'u-rocky',
        creator_id: 'u-rocky',
        deactivated_at: null,
        tokens_used_month: 0,
      },
      {
        id: 'local-codex',
        name: 'Codex E2E Local Agent',
        agent_type: 'local_agent',
        role_description: 'Local runtime connected through Hive Connect.',
        owner_user_id: 'u-rocky',
        creator_id: 'u-rocky',
        deactivated_at: null,
        tokens_used_month: 0,
      },
      {
        id: 'emp-1',
        name: 'AI产品经理',
        agent_type: 'native',
        role_description: '聚焦 AI 产品经理工作',
        owner_user_id: 'u-rocky',
        creator_id: 'u-rocky',
        deactivated_at: null,
        tokens_used_month: 1600000,
      },
    ] as never);
    vi.mocked(agentApi.listPendingRetirement).mockResolvedValue([]);
    vi.mocked(agentApi.getPermissions).mockResolvedValue({ scope_type: 'user', scope_names: [] } as never);
    vi.mocked(enterpriseApi.llmModels).mockResolvedValue([
      { id: 'm1', label: 'MiniMax-M3.1-flash', enabled: true, is_default: true },
    ] as never);
    vi.mocked(usersApi.list).mockResolvedValue([
      { id: 'u-rocky', display_name: 'rocky243', email: 'lurocky14@gmail.com' },
    ] as never);
    vi.mocked(requestAppConfirm).mockResolvedValue(true);
    vi.mocked(agentApi.deactivate).mockResolvedValue({} as never);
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

  it('displays paired computers as 已配对的电脑「<short name>」 with a Chinese owner line, no English description, and keeps deactivate working', async () => {
    const { container } = renderSection();

    const macName = await screen.findByText('已配对的电脑「rocky243deMacBook-Pro」');
    const codexName = screen.getByText('已配对的电脑「Codex E2E Local Agent」');
    const macRow = macName.closest('tr')!;
    const codexRow = codexName.closest('tr')!;

    expect(container.textContent).not.toContain('.local');
    expect(container.textContent).not.toContain('Local runtime connected through Hive Connect.');
    expect(macRow.textContent).toContain('rocky243配对的电脑');
    expect(codexRow.textContent).toContain('rocky243配对的电脑');

    // Ordinary digital employees keep their own name and duty.
    expect(screen.getByText('AI产品经理')).toBeTruthy();
    expect(screen.getByText('聚焦 AI 产品经理工作')).toBeTruthy();

    // Admin can still open ⋯ and deactivate a paired computer, with the Chinese display name in confirmation.
    fireEvent.click(within(macRow).getByRole('button', { name: '更多' }));
    fireEvent.click(within(macRow).getByRole('menuitem', { name: '停用' }));
    await waitFor(() => expect(requestAppConfirm).toHaveBeenCalledTimes(1));
    expect(vi.mocked(requestAppConfirm).mock.calls[0][0].message).toContain('已配对的电脑「rocky243deMacBook-Pro」');
    expect(vi.mocked(requestAppConfirm).mock.calls[0][0].message).not.toContain('.local');
    await waitFor(() => expect(agentApi.deactivate).toHaveBeenCalledWith('local-mac'));
  });
});
