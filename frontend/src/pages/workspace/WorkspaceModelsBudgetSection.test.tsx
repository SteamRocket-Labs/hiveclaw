// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string, values?: Record<string, unknown>) => {
      if (typeof fallback === 'string') {
        return fallback.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values?.[name] ?? ''));
      }
      return _key;
    },
  }),
}));

vi.mock('./WorkspaceRuntimeBudgetsSection', () => ({
  default: () => <div data-testid="runtime-budgets-mock">Runtime Budgets Mock</div>,
}));

vi.mock('./WorkspaceQuotasSection', () => ({
  default: () => <div data-testid="quotas-mock">Quotas Mock</div>,
}));

vi.mock('../../api/domains/agents', () => ({
  agentApi: {
    list: vi.fn().mockResolvedValue([
      { id: 'a1', name: 'Data Checker', tokens_used_month: 250000, primary_model_id: 'm1' },
      { id: 'a2', name: 'Weekly Bot', tokens_used_month: 40000, primary_model_id: 'm1' },
    ]),
  },
}));

import WorkspaceModelsBudgetSection from './WorkspaceModelsBudgetSection';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WorkspaceModelsBudgetSection (v3 Models & Budget)', () => {
  it('renders usage summary stats, model pool slot, and expandable runtime/quota limits', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <WorkspaceModelsBudgetSection
            selectedTenantId="tenant-1"
            stats={{ total_users: 5, running_agents: 2, total_agents: 2, pending_approvals: 0, tokens_used_today: 12000, tokens_used_month: 290000 }}
            models={[
              { id: 'm1', provider: 'anthropic', model: 'claude', label: 'Claude', enabled: true, is_default: true },
              { id: 'm2', provider: 'deepseek', model: 'deepseek-v3', label: 'DeepSeek V3', enabled: false },
            ]}
            modelPool={<div data-testid="llm-pool-mock">LLM Pool Mock</div>}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByRole('heading', { name: 'Models & Budget' })).toBeTruthy();
    expect(screen.getByTestId('llm-pool-mock')).toBeTruthy();
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(await screen.findByText('Data Checker')).toBeTruthy();

    const expandButtons = screen.getAllByRole('button', { name: 'Configure' });
    fireEvent.click(expandButtons[0]!);
    expect(screen.getByTestId('runtime-budgets-mock')).toBeTruthy();

    fireEvent.click(expandButtons[1]!);
    expect(screen.getByTestId('quotas-mock')).toBeTruthy();

    // v3 fix item 8: truthful copy (no false member-cannot-switch claim, accurate active-employees usage label)
    expect(screen.getByText('Active employees this month')).toBeTruthy();
    expect(screen.queryByText(/Tokens this month/i)).toBeNull();
    const zh = (await import('../../i18n/zh.json')).default;
    expect(zh.v3Admin.models.subtitle).not.toContain('不能切换');
    expect(zh.v3Admin.models.statMonthTokens).toContain('在用数字员工');
    expect(zh.v3Admin.models.statMonthTokens).not.toMatch(/Token/i);
  });
});
