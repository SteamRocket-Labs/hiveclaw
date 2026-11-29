// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const reviewMocks = vi.hoisted(() => ({
  listExternalCapabilityReviews: vi.fn(),
  toolsDefaultView: '' as string | undefined,
}));

vi.mock('../../api/domains/extensions', () => ({
  extensionsApi: {
    listExternalCapabilityReviews: reviewMocks.listExternalCapabilityReviews,
  },
}));

vi.mock('./WorkspaceExtensionCatalogSection', () => ({ default: () => <div data-testid="catalog-mock" /> }));
vi.mock('./WorkspaceAIAssetsSection', () => ({ default: () => <div data-testid="ai-assets" /> }));
vi.mock('./WorkspaceToolsSection', () => ({
  default: ({ defaultView }: { defaultView?: string }) => {
    reviewMocks.toolsDefaultView = defaultView;
    return <div data-testid="tools-mock" data-default-view={defaultView || ''} />;
  },
}));
vi.mock('./WorkspaceSkillsSection', () => ({ default: () => <div data-testid="skills-mock" /> }));
vi.mock('./WorkspaceSubagentsSection', () => ({ default: () => <div data-testid="subagents-mock" /> }));
vi.mock('./WorkspaceCapabilityFactorsSection', () => ({ default: () => <div data-testid="factors-mock" /> }));
vi.mock('../../components/TenantFeishuSettings', () => ({ default: () => <div data-testid="feishu-mock" /> }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key.split('.').pop() ?? key,
  }),
}));

import WorkspaceExtensionsSection from './WorkspaceExtensionsSection';

function renderSection(initialPath = '/enterprise/extensions') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialPath]}>
          <WorkspaceExtensionsSection selectedTenantId="tenant-1" />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  reviewMocks.toolsDefaultView = undefined;
});

describe('WorkspaceExtensionsSection (v3 Company Connections)', () => {
  it('renders Connections as default without the assets view or Local Bridge tab, and counts review_required items', async () => {
    reviewMocks.listExternalCapabilityReviews.mockResolvedValue([
      { id: 'r1', status: 'review_required', normalized_name: 'Notion' },
      { id: 'r2', status: 'review_required', normalized_name: 'Linear' },
      { id: 'r3', status: 'approved', normalized_name: 'Slack' },
      { id: 'r4', status: 'blocked', normalized_name: 'Blocked Tool' },
      // Fake statuses that backend never sends must NOT be counted
      { id: 'r5', status: 'pending', normalized_name: 'Legacy' },
    ]);

    const { container, qc } = renderSection();

    expect(screen.getByTestId('workspace-extensions-section')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Company Connections' })).toBeTruthy();

    // v3 fix: Connections (mcp) is the default tab; AI Assets is under the More tab and not shown by default.
    expect(screen.getByTestId('workspace-extensions-mcp-view')).toBeTruthy();
    expect(screen.queryByTestId('workspace-extensions-assets-view')).toBeNull();
    expect(screen.queryByTestId('ai-assets')).toBeNull();

    // No broken MCP table; WorkspaceToolsSection defaults directly to WorkspaceMcpServersView ('mcp-servers').
    expect(container.querySelector('table.ui-table')).toBeNull();
    expect(screen.getByTestId('tools-mock').getAttribute('data-default-view')).toBe('mcp-servers');

    // Local Bridge tab is removed (per-user backend endpoint gap).
    expect(screen.queryByRole('tab', { name: /Local Bridge/i })).toBeNull();

    // Pending Review badge counts only review_required (2).
    const pendingTab = screen.getByRole('tab', { name: /Pending Review/i });
    await waitFor(() => expect(pendingTab.querySelector('.ui-count-badge')?.textContent).toBe('2'));
    expect(screen.getByRole('tab', { name: 'Connections' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Skills' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Chat Apps' })).toBeTruthy();
    qc.clear();
  });

  it('opens directly on the Connections tab when linked with ?view=mcp (G4b)', () => {
    reviewMocks.listExternalCapabilityReviews.mockResolvedValue([]);
    const { qc } = renderSection('/enterprise/extensions?view=mcp');
    expect(screen.getByTestId('workspace-extensions-mcp-view')).toBeTruthy();
    expect(screen.queryByTestId('workspace-extensions-assets-view')).toBeNull();
    qc.clear();
  });

  it('reaches AI Assets, Sub-agents, and Factor Intake via the More tab and highlights the open view', () => {
    reviewMocks.listExternalCapabilityReviews.mockResolvedValue([]);
    const { qc } = renderSection('/enterprise/extensions');

    const moreTab = screen.getByRole('tab', { name: 'More' });
    expect(moreTab.getAttribute('aria-selected')).toBe('false');

    fireEvent.click(moreTab);
    expect(moreTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Connections' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('tab', { name: 'AI Assets' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('workspace-extensions-assets-view')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Sub-agents' }));
    expect(moreTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Sub-agents' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('workspace-extensions-subagents-view')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Factor Intake' }));
    expect(moreTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Factor Intake' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('workspace-extensions-factors-view')).toBeTruthy();
    qc.clear();
  });

  it('keeps legacy subviews reachable via URL query (?view=assets, ?view=subagents, ?view=factors) and highlights More', () => {
    reviewMocks.listExternalCapabilityReviews.mockResolvedValue([]);

    const r1 = renderSection('/enterprise/extensions?view=assets');
    expect(screen.getByTestId('workspace-extensions-assets-view')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'More' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'AI Assets' }).getAttribute('aria-selected')).toBe('true');
    r1.qc.clear();
    cleanup();

    const r2 = renderSection('/enterprise/extensions?view=factors');
    expect(screen.getByTestId('workspace-extensions-factors-view')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'More' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Factor Intake' }).getAttribute('aria-selected')).toBe('true');
    r2.qc.clear();
  });
});
