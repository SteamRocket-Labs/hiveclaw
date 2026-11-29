// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
  }),
}));

vi.mock('../../api/domains/governance', () => ({
  governanceApi: {
    getGuardPolicy: vi.fn().mockResolvedValue({
      id: 'gp-1',
      tenant_id: 'tenant-1',
      version: 2,
      zone_guard: { tool_rules: [] },
      egress_guard: {
        tool_rules: [{ rule_id: 'control_plane_default', tools: ['*'], decision: 'require_approval', reason: 'Outbound approval' }],
      },
    }),
  },
}));

vi.mock('./WorkspaceGuardPolicySection', () => ({
  default: () => <div data-testid="guard-policy-mock">Guard Policy Mock</div>,
  readGuardrailControls: () => ({ allActions: 'inherit', externalActions: 'require_approval', additionalRuleCount: 0 }),
}));

vi.mock('./WorkspaceApprovalsSection', () => ({
  default: () => <div data-testid="approvals-mock">Approvals Mock</div>,
}));

vi.mock('./WorkspaceMemorySection', () => ({
  default: () => <div data-testid="memory-mock">Memory Mock</div>,
}));

import WorkspaceRulesSection from './WorkspaceRulesSection';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WorkspaceRulesSection (v3 Rules & read-only Automatic Checks)', () => {
  it('renders approval rules, read-only automatic checks with backend-gap reason, and memory rules', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <WorkspaceRulesSection selectedTenantId="tenant-1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByRole('heading', { name: 'Rules' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'What requires approval' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Automatic checks' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'What to remember & never remember' })).toBeTruthy();
    expect(screen.getByTestId('guard-policy-mock')).toBeTruthy();
    expect(screen.getByTestId('approvals-mock')).toBeTruthy();
    expect(screen.getByTestId('memory-mock')).toBeTruthy();

    // Read-only automatic checks reason is shown honestly (no fake creation form)
    expect(screen.getByText('Creating custom automatic checks is not available yet')).toBeTruthy();

    // Clicking New automatic check shows the read-only explanation modal (admin-s8)
    fireEvent.click(screen.getByRole('button', { name: /New automatic check/i }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Got it' })).toBeTruthy();
  });
});
