// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  listAutomaticChecks: vi.fn(),
  approveAutomaticCheck: vi.fn(),
  disableAutomaticCheck: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string, values?: Record<string, unknown>) => {
      if (typeof fallback === 'string') {
        return fallback.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values?.[name] ?? ''));
      }
      return _key;
    },
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));

vi.mock('../../api/domains/enterprise', () => ({
  enterpriseApi: {
    listAutomaticChecks: apiMocks.listAutomaticChecks,
    approveAutomaticCheck: apiMocks.approveAutomaticCheck,
    disableAutomaticCheck: apiMocks.disableAutomaticCheck,
  },
}));

vi.mock('../../components/AppDialogs', () => ({
  showAppToast: vi.fn(),
}));

vi.mock('./WorkspaceGuardPolicySection', () => ({
  default: () => <div data-testid="guard-policy-mock">Guard Policy Mock</div>,
}));

vi.mock('./WorkspaceApprovalsSection', () => ({
  default: () => <div data-testid="approvals-mock">Approvals Mock</div>,
}));

vi.mock('./WorkspaceMemorySection', () => ({
  default: () => <div data-testid="memory-mock">Memory Mock</div>,
}));

import WorkspaceRulesSection from './WorkspaceRulesSection';

const CHECKS = [
  {
    id: 'chk-pending',
    name: 'Finance Outbound Guard',
    event: 'PreToolUse',
    description: 'Require confirmation before sending payment emails.',
    status: 'pending_approval' as const,
    created_by: { id: 'u-1', name: 'Wang Min' },
    created_at: '2026-11-28T09:30:00Z',
  },
  {
    id: 'chk-active',
    name: 'External Share Blocker',
    event: 'PreToolUse',
    description: 'Block uploading files to public links.',
    status: 'approved' as const,
    created_by: { id: 'u-2', name: 'Li Xiang' },
    created_at: '2026-11-27T11:15:00Z',
  },
  {
    id: 'chk-disabled',
    name: 'Draft Reminder Check',
    event: 'PreToolUse',
    description: 'Ask before overwriting CRM drafts.',
    status: 'disabled' as const,
    created_by: null,
    created_at: '2026-11-26T08:00:00Z',
  },
];

beforeEach(() => {
  apiMocks.listAutomaticChecks.mockResolvedValue(CHECKS);
  apiMocks.approveAutomaticCheck.mockImplementation(async (id: string) => {
    const found = CHECKS.find((c) => c.id === id)!;
    return { ...found, status: 'approved' as const };
  });
  apiMocks.disableAutomaticCheck.mockImplementation(async (id: string) => {
    const found = CHECKS.find((c) => c.id === id)!;
    return { ...found, status: 'disabled' as const };
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderRules() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
  return {
    qc,
    invalidateSpy,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <WorkspaceRulesSection selectedTenantId="tenant-1" />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

describe('WorkspaceRulesSection (v3 Rules & Automatic Checks)', () => {
  it('lists automatic checks from the API with truthful status and actions, and invalidates pending counts on approve/disable', async () => {
    // v3 fix: Automatic checks now load from GET /api/enterprise/automatic-checks; the fake
    // "New automatic check" button/dialog and hard-coded built-in/guardrail rows are removed.
    const { container, qc, invalidateSpy } = renderRules();

    expect(screen.getByRole('heading', { name: 'Rules' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'What requires approval' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Automatic checks' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'What to remember & never remember' })).toBeTruthy();
    expect(screen.getByTestId('guard-policy-mock')).toBeTruthy();
    expect(screen.getByTestId('approvals-mock')).toBeTruthy();
    expect(screen.getByTestId('memory-mock')).toBeTruthy();

    // No fake creation button or dialog, no duplicated guardrail rows or hard-coded PL3/PL4 rows
    expect(screen.queryByRole('button', { name: /New automatic check/i })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container.textContent).not.toMatch(/PL3|PL4|Hook/);

    const section = screen.getByTestId('workspace-rules-automatic-checks');
    expect(await within(section).findByText('Finance Outbound Guard')).toBeTruthy();
    expect(within(section).getByText('Require confirmation before sending payment emails.')).toBeTruthy();
    expect(within(section).getByText(/Added by Wang Min/)).toBeTruthy();
    expect(within(section).getByText('Pending your approval')).toBeTruthy();
    expect(within(section).getByText('Active')).toBeTruthy();
    expect(within(section).getByText('Disabled')).toBeTruthy();
    expect(section.querySelectorAll('time')).toHaveLength(3);

    // Approve appears for pending and disabled; Disable appears for approved
    const approveButtons = within(section).getAllByRole('button', { name: 'Approve' });
    const disableButtons = within(section).getAllByRole('button', { name: 'Disable' });
    expect(approveButtons).toHaveLength(2);
    expect(disableButtons).toHaveLength(1);

    fireEvent.click(approveButtons[0]!);
    await waitFor(() => expect(apiMocks.approveAutomaticCheck).toHaveBeenCalledWith('chk-pending', 'tenant-1'));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-pending-counts'] });

    fireEvent.click(disableButtons[0]!);
    await waitFor(() => expect(apiMocks.disableAutomaticCheck).toHaveBeenCalledWith('chk-active', 'tenant-1'));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-pending-counts'] });
    qc.clear();
  });

  it('shows the plain empty state when no automatic checks exist and renders no hard-coded built-in rows', async () => {
    apiMocks.listAutomaticChecks.mockResolvedValue([]);
    const { qc } = renderRules();

    const section = screen.getByTestId('workspace-rules-automatic-checks');
    expect(
      await within(section).findByText(
        'Automatic checks bundled with imported extensions appear here and take effect after you approve them.',
      ),
    ).toBeTruthy();
    expect(within(section).queryByText(/Built-in/i)).toBeNull();
    qc.clear();
  });

  it('keeps internal terms out of v3Admin.rules i18n keys and copy', async () => {
    const zh = (await import('../../i18n/zh.json')).default;
    const en = (await import('../../i18n/en.json')).default;
    const forbidden = /Hook|hook|PL3|PL4|只记一笔|后端|接口/;
    for (const [key, value] of Object.entries(zh.v3Admin.rules)) {
      expect(key).not.toMatch(forbidden);
      expect(value).not.toMatch(forbidden);
    }
    for (const [key, value] of Object.entries(en.v3Admin.rules)) {
      expect(key).not.toMatch(forbidden);
      expect(value).not.toMatch(forbidden);
    }
    expect(zh.v3Admin.rules.checksEmpty).toBe('导入的扩展里带的自动检查会出现在这里，批准后才生效。');
    expect(zh.v3Admin.rules.checkStatusPending).toBe('等你批准');
    expect(zh.v3Admin.rules.checkStatusApproved).toBe('在生效');
    expect(zh.v3Admin.rules.checkStatusDisabled).toBe('已停用');
  });
});
