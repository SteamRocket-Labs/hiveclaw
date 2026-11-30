// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh' },
  }),
}));

const extensionsMocks = vi.hoisted(() => ({
  listExternalExtensionCatalog: vi.fn(),
  listExternalCapabilityReviews: vi.fn(),
  listMarketplaceSources: vi.fn(),
  listMarketplaceEntries: vi.fn(),
  dryRunLegacyPackMigration: vi.fn(),
  syncMarketplaceSource: vi.fn(),
  submitMarketplaceEntryForReview: vi.fn(),
  approveExternalCapabilityReview: vi.fn(),
  rejectExternalCapabilityReview: vi.fn(),
  revokeExternalCapabilitySnapshot: vi.fn(),
}));

vi.mock('../../api/domains/extensions', () => ({
  extensionsApi: extensionsMocks,
}));

vi.mock('./WorkspaceToolsSection', () => ({ default: () => <div data-testid="tools-mock" /> }));
vi.mock('./WorkspaceSkillsSection', () => ({ default: () => <div data-testid="skills-mock" /> }));
vi.mock('./WorkspaceAIAssetsSection', () => ({ default: () => <div data-testid="assets-mock" /> }));
vi.mock('./WorkspaceSubagentsSection', () => ({ default: () => <div data-testid="subagents-mock" /> }));
vi.mock('./WorkspaceCapabilityFactorsSection', () => ({ default: () => <div data-testid="factors-mock" /> }));
vi.mock('../../components/TenantFeishuSettings', () => ({ default: () => <div data-testid="feishu-mock" /> }));

import WorkspaceExtensionsSection from './WorkspaceExtensionsSection';

function setupDefaultMocks() {
  extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([
    {
      id: 'rev-1',
      source_format: 'mcp_server',
      source_uri: 'https://mcp.context7.com/mcp',
      normalized_name: 'Context7 文档检索',
      status: 'review_required',
      normalized_manifest: {
        description: '查询公开技术文档与接口说明',
        components: [{ component_type: 'mcp_server', local_name: 'context7' }],
      },
    },
    {
      id: 'rev-2',
      source_format: 'cc_plugin',
      source_uri: 'https://github.com/org/finance-pack',
      normalized_name: '财务报表扩展包',
      status: 'review_required',
      normalized_manifest: {
        description: '核对报表公式并生成摘要',
        components: [
          { component_type: 'skill', local_name: 'ratio-check' },
          { component_type: 'skill', local_name: 'summary-draft' },
          { component_type: 'hook', local_name: 'formula-guard' },
        ],
      },
    },
    {
      id: 'rev-3',
      source_format: 'skill',
      source_uri: 'https://example.com/already-approved',
      normalized_name: '已通过的历史项',
      status: 'approved',
    },
  ]);

  extensionsMocks.listMarketplaceSources.mockResolvedValue([
    {
      id: 'src-1',
      name: 'WRC-REMAINING-20260909-Context7',
      source_type: 'manual',
      source_uri: 'https://context7.com/docs/resources/all-clients',
      status: 'enabled',
      sync_status: 'synced',
    },
  ]);

  extensionsMocks.listMarketplaceEntries.mockResolvedValue([
    {
      id: 'ent-1',
      source_id: 'src-1',
      external_key: 'wrc-context7',
      display_name: 'WRC Context7',
      source_format: 'mcp_server',
      source_uri: 'https://mcp.context7.com/mcp',
      status: 'review_required',
      review_id: 'rev-1',
    },
    {
      id: 'ent-2',
      source_id: 'src-1',
      external_key: 'wrc-docs',
      display_name: 'WRC Docs',
      source_format: 'codex_plugin',
      source_uri: 'https://docs.example.com/extensions/manifest.json',
      status: 'available',
      review_id: null,
    },
  ]);

  extensionsMocks.listExternalExtensionCatalog.mockResolvedValue([
    {
      id: 'cat-1',
      snapshot_id: 'snap-1',
      component_name: 'wrc-context7',
      qualified_name: 'wrc-context7',
      component_type: 'mcp_server',
      policy: 'optional',
      status: 'available',
      source_format: 'cc_plugin',
      source_uri: 'https://mcp.context7.com/mcp',
    },
  ]);

  extensionsMocks.dryRunLegacyPackMigration.mockResolvedValue({
    migration_only: true,
    blocks_new_entrypoint: true,
    runtime_writes: [],
    counts: { plugins: 0, assignments: 0, enabled_assignments: 0 },
  });
}

function renderConnections(initialPath = '/enterprise/extensions?view=catalog') {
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
});

describe('V3W3-TIDY Item 1: Company Connections 待审核 and 更多 › 外部来源与目录', () => {
  it('shows only the intro and pending review items on 待审核, matches tab count to list length, and hides raw https URLs', async () => {
    setupDefaultMocks();
    const { container, qc } = renderConnections('/enterprise/extensions?view=catalog');

    expect(await screen.findByText('Context7 文档检索')).toBeTruthy();
    expect(screen.getByText('财务报表扩展包')).toBeTruthy();
    expect(screen.queryByText('已通过的历史项')).toBeNull();

    // Intro line sits at the top of the pending tab.
    const catalogView = screen.getByTestId('workspace-extensions-catalog-view');
    expect(catalogView.textContent).toContain('成员申请的连接、从外面导入的技能和扩展包，你批了才能用。');

    // None of the moved blocks or stat tiles appear on 待审核.
    expect(catalogView.textContent).not.toContain('WRC-REMAINING-20260909-Context7');
    expect(catalogView.textContent).not.toContain('WRC Context7');
    expect(catalogView.textContent).not.toContain('wrc-context7');
    expect(screen.queryByTestId('legacy-pack-migration-panel')).toBeNull();
    expect(catalogView.textContent).not.toContain('审核队列');
    expect(catalogView.textContent).not.toContain('能力来源');
    expect(catalogView.textContent).not.toContain('可选能力');
    expect(catalogView.textContent).not.toContain('已审批目录');
    expect(catalogView.textContent).not.toContain('旧插件迁移演练');

    // Pending rows match the tab count badge (2).
    const pendingRows = catalogView.querySelectorAll('[data-testid="pending-review-row"]');
    expect(pendingRows).toHaveLength(2);
    const pendingTab = screen.getByRole('tab', { name: /待审核/ });
    await waitFor(() => expect(pendingTab.querySelector('.ui-count-badge')?.textContent).toBe('2'));

    // What it is, what it would do, host (without https://), and actions are shown.
    expect(pendingRows[0]!.textContent).toContain('外部服务连接');
    expect(pendingRows[0]!.textContent).toContain('mcp.context7.com');
    expect(pendingRows[0]!.textContent).toContain('查询公开技术文档与接口说明');
    expect(within(pendingRows[0] as HTMLElement).getByRole('button', { name: '通过' })).toBeTruthy();
    expect(within(pendingRows[0] as HTMLElement).getByRole('button', { name: '拒绝' })).toBeTruthy();

    // No raw https:// visible text anywhere on the page; full URL stays in title.
    expect(container.textContent).not.toContain('https://');
    expect(pendingRows[0]!.querySelector('[title="https://mcp.context7.com/mcp"]')).toBeTruthy();

    qc.clear();
  });

  it('shows a single-line empty state and zero badge on 待审核 when nothing is waiting', async () => {
    setupDefaultMocks();
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([]);
    const { qc } = renderConnections('/enterprise/extensions?view=catalog');

    const catalogView = screen.getByTestId('workspace-extensions-catalog-view');
    expect(await within(catalogView).findByText('目前没有等待你审核的申请。')).toBeTruthy();
    expect(catalogView.querySelectorAll('[data-testid="pending-review-row"]')).toHaveLength(0);
    const pendingTab = screen.getByRole('tab', { name: /待审核/ });
    expect(pendingTab.querySelector('.ui-count-badge')).toBeNull();

    qc.clear();
  });

  it('moves sources, available imports, approved extensions, and collapsed legacy migration check to 更多 in order without visible https URLs or jargon', async () => {
    setupDefaultMocks();
    const { container, qc } = renderConnections('/enterprise/extensions?view=catalog');

    await screen.findByText('Context7 文档检索');

    // Navigate to 更多 -> 外部来源与目录
    fireEvent.click(screen.getByRole('tab', { name: '更多' }));
    fireEvent.click(screen.getByRole('tab', { name: '外部来源与目录' }));

    const sourcesView = screen.getByTestId('workspace-extensions-sources-view');
    expect(await within(sourcesView).findByText('WRC-REMAINING-20260909-Context7')).toBeTruthy();
    expect(within(sourcesView).getByText('WRC Context7')).toBeTruthy();
    expect(within(sourcesView).getByText('wrc-context7')).toBeTruthy();

    // Exact section order: 外部来源 -> 可导入的扩展 -> 已批准的扩展 -> 旧版插件迁移检查
    const panels = Array.from(sourcesView.querySelectorAll('[data-panel-kind]')).map((el) =>
      el.getAttribute('data-panel-kind'),
    );
    expect(panels).toEqual(['sources', 'entries', 'approved', 'legacy-migration']);

    // Actions remain usable.
    expect(within(sourcesView).getByRole('button', { name: '添加来源' })).toBeTruthy();
    expect(within(sourcesView).getByRole('button', { name: '同步' })).toBeTruthy();
    expect(within(sourcesView).getAllByRole('button', { name: '提交审核' }).length).toBeGreaterThan(0);
    expect(within(sourcesView).getByRole('button', { name: '撤销' })).toBeTruthy();

    // Host shown instead of raw URL; full URL in title and behind 详情.
    expect(container.textContent).not.toContain('https://');
    expect(sourcesView.textContent).toContain('context7.com');
    expect(sourcesView.textContent).toContain('mcp.context7.com');
    expect(sourcesView.querySelector('[title="https://context7.com/docs/resources/all-clients"]')).toBeTruthy();
    expect(sourcesView.querySelector('[title="https://mcp.context7.com/mcp"]')).toBeTruthy();
    const detailBtns = within(sourcesView).getAllByRole('button', { name: '详情' });
    fireEvent.click(detailBtns[0]!);
    expect(sourcesView.textContent).toContain('https://context7.com/docs/resources/all-clients');
    fireEvent.click(within(sourcesView).getByRole('button', { name: '收起' }));
    expect(sourcesView.textContent).not.toContain('https://');

    // Plain words instead of engineering terms.
    expect(sourcesView.textContent).not.toContain('能力来源');
    expect(sourcesView.textContent).not.toContain('可选能力');
    expect(sourcesView.textContent).not.toContain('已关联审核');
    expect(sourcesView.textContent).not.toContain('待改动的运行配置');
    expect(sourcesView.textContent).not.toContain('旧插件迁移演练');
    // v3 w3: backend never clears entry.status='review_required' after approve/reject; an entry with review_id shows 已提交审核, not 待审核.
    expect(sourcesView.textContent).toContain('已提交审核');
    expect(sourcesView.textContent).not.toContain('待审核');

    // Legacy migration collapses to one line with action behind a disclosure when all counts are 0 and new entries are stopped.
    const migrationPanel = screen.getByTestId('legacy-pack-migration-panel');
    expect(migrationPanel.textContent).toContain('没有需要迁移的旧插件，已停止新增。');
    expect(within(migrationPanel).queryByRole('button', { name: '重新检查' })).toBeNull();
    fireEvent.click(within(migrationPanel).getByRole('button', { name: '查看检查与操作' }));
    expect(within(migrationPanel).getByRole('button', { name: '重新检查' })).toBeTruthy();

    qc.clear();
  });
});
