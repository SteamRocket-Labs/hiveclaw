// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../i18n/en.json';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';

const langState = vi.hoisted(() => ({ current: 'zh' as 'zh' | 'en' }));

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(langState.current === 'en' ? en : zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: langState.current },
  }),
}));

const extensionsMocks = vi.hoisted(() => ({
  listExternalExtensionCatalog: vi.fn(),
  listExternalCapabilityReviews: vi.fn(),
  listMarketplaceSources: vi.fn(),
  listMarketplaceEntries: vi.fn(),
  dryRunLegacyPackMigration: vi.fn(),
  createMarketplaceSource: vi.fn(),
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

import WorkspaceExtensionCatalogSection from './WorkspaceExtensionCatalogSection';
import WorkspaceExtensionsSection from './WorkspaceExtensionsSection';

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

function renderCatalog(view: 'pending' | 'sources') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <WorkspaceExtensionCatalogSection view={view} />
      </QueryClientProvider>,
    ),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  langState.current = 'zh';
});

describe('V3W3-TIDY Round 2 Item A: visible address identifies publisher safely', () => {
  it('distinguishes github publishers, preserves http://, strips user:password@, reveals manual:// in title & 详情, shows npm once, and middle-truncates long github paths', async () => {
    const longGithub =
      'https://github.com/very-long-organization-name/enterprise-extensions/blob/main/packages/finance/manifest.json';
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([
      {
        id: 'r-evil',
        source_format: 'cc_plugin',
        source_uri: 'https://github.com/evil-org/notion-official',
        normalized_name: 'Pack Evil',
        status: 'review_required',
      },
      {
        id: 'r-official',
        source_format: 'cc_plugin',
        source_uri: 'https://github.com/makenotion/notion-mcp',
        normalized_name: 'Pack Official',
        status: 'review_required',
      },
      {
        id: 'r-http',
        source_format: 'mcp_server',
        source_uri: 'http://mcp.notion.so/sse',
        normalized_name: 'Plain HTTP',
        status: 'review_required',
      },
      {
        id: 'r-spoof',
        source_format: 'mcp_server',
        source_uri: 'https://mcp.notion.so@evil.example/x',
        normalized_name: 'Spoofed Userinfo',
        status: 'review_required',
      },
      {
        id: 'r-secret',
        source_format: 'mcp_server',
        source_uri: 'https://user:secret@mcp.notion.so/sse',
        normalized_name: 'Credentialed URL',
        status: 'review_required',
      },
      {
        id: 'r-manual',
        source_format: 'cc_plugin',
        source_uri: 'manual://evil.example/whatever',
        normalized_name: 'Manual Entry',
        status: 'review_required',
      },
      {
        id: 'r-npm',
        source_format: 'cc_plugin',
        source_uri: 'npm:@scope/pkg',
        normalized_name: 'NPM Package',
        status: 'review_required',
      },
      {
        id: 'r-long',
        source_format: 'cc_plugin',
        source_uri: longGithub,
        normalized_name: 'Long GitHub Path',
        status: 'review_required',
      },
    ]);

    const { container, qc } = renderCatalog('pending');
    expect(await screen.findByText('Pack Evil')).toBeTruthy();

    const rows = Array.from(container.querySelectorAll('[data-testid="pending-review-row"]')) as HTMLElement[];
    const rowOf = (name: string) => rows.find((r) => r.textContent?.includes(name))!;

    // 1. Two github.com publishers read differently with owner/repo visible.
    const evilHost = rowOf('Pack Evil').querySelector('.workspace-extension-uri-host')!;
    const officialHost = rowOf('Pack Official').querySelector('.workspace-extension-uri-host')!;
    expect(evilHost.textContent).toBe('来自 github.com/evil-org/notion-official');
    expect(officialHost.textContent).toBe('来自 github.com/makenotion/notion-mcp');
    expect(evilHost.textContent).not.toBe(officialHost.textContent);

    // 2. http: keeps http:// in visible text.
    const httpHost = rowOf('Plain HTTP').querySelector('.workspace-extension-uri-host')!;
    expect(httpHost.textContent).toBe('来自 http://mcp.notion.so/sse');

    // 3. https://mcp.notion.so@evil.example/x shows real host evil.example, never mcp.notion.so.
    const spoofRow = rowOf('Spoofed Userinfo');
    const spoofHost = spoofRow.querySelector('.workspace-extension-uri-host')!;
    expect(spoofHost.textContent).toBe('来自 evil.example/x');
    expect(spoofRow.innerHTML).not.toContain('mcp.notion.so');

    // 4. https://user:secret@mcp.notion.so/sse never shows secret anywhere (visible, title, or 详情).
    const secretRow = rowOf('Credentialed URL');
    const secretHost = secretRow.querySelector('.workspace-extension-uri-host')!;
    expect(secretHost.textContent).toBe('来自 mcp.notion.so/sse');
    expect(secretHost.getAttribute('title')).toBe('https://mcp.notion.so/sse');
    const secretDetailsBtn = within(secretRow).getByRole('button', { name: '详情' });
    fireEvent.click(secretDetailsBtn);
    expect(secretRow.innerHTML).not.toContain('secret');
    expect(secretRow.textContent).toContain('https://mcp.notion.so/sse');

    // 5. manual://evil.example/whatever reads 手动配置, full address in title and 详情.
    const manualRow = rowOf('Manual Entry');
    const manualHost = manualRow.querySelector('.workspace-extension-uri-host')!;
    expect(manualHost.textContent).toBe('来自 手动配置');
    expect(manualHost.getAttribute('title')).toBe('manual://evil.example/whatever');
    fireEvent.click(within(manualRow).getByRole('button', { name: '详情' }));
    expect(manualRow.textContent).toContain('manual://evil.example/whatever');

    // 6. npm:@scope/pkg appears once (no redundant 详情).
    const npmRow = rowOf('NPM Package');
    const npmHost = npmRow.querySelector('.workspace-extension-uri-host')!;
    expect(npmHost.textContent).toBe('来自 npm:@scope/pkg');
    expect(within(npmRow).queryByRole('button', { name: '详情' })).toBeNull();
    expect(npmRow.textContent?.split('npm:@scope/pkg').length).toBe(2);

    // 7. Very long github path shortens in the middle with … keeping host and last part.
    const longRow = rowOf('Long GitHub Path');
    const longHost = longRow.querySelector('.workspace-extension-uri-host')!;
    const displayedLong = (longHost.textContent ?? '').replace(/^来自 /, '');
    expect(displayedLong.length).toBeLessThanOrEqual(48);
    expect(displayedLong).toContain('…');
    expect(displayedLong.startsWith('github.com/')).toBe(true);
    expect(displayedLong.endsWith('manifest.json')).toBe(true);
    expect(longHost.getAttribute('title')).toBe(longGithub);
    fireEvent.click(within(longRow).getByRole('button', { name: '详情' }));
    expect(longRow.textContent).toContain(longGithub);

    qc.clear();
  });
});

describe('V3W3-TIDY Round 2 Item B: no requester line from non-existent backend fields', () => {
  it('renders no requester text and removes reviewRequester keys from catalogs', async () => {
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([
      {
        id: 'r-1',
        source_format: 'mcp_server',
        source_uri: 'https://mcp.notion.so/sse',
        normalized_name: 'Notion',
        status: 'review_required',
        requested_by_name: '李想',
        created_by_name: '陈舟',
      } as any,
    ]);

    const { container, qc } = renderCatalog('pending');
    expect(await screen.findByText('Notion')).toBeTruthy();
    expect(container.textContent).not.toContain('李想');
    expect(container.textContent).not.toContain('陈舟');
    expect('reviewRequester' in zh.enterprise.extensions).toBe(false);
    expect('reviewRequester' in en.enterprise.extensions).toBe(false);
    qc.clear();
  });
});

describe('V3W3-TIDY Round 2 Item C: single query source, error recovery, no governance_projection fallback', () => {
  it('fetches reviews once across tab badge and pending view, and drops list and badge together on approve', async () => {
    let reviews = [
      {
        id: 'rev-1',
        source_format: 'mcp_server',
        source_uri: 'https://mcp.notion.so/sse',
        normalized_name: 'Notion',
        status: 'review_required',
      },
      {
        id: 'rev-2',
        source_format: 'cc_plugin',
        source_uri: 'https://github.com/org/finance-pack',
        normalized_name: '财务报表扩展包',
        status: 'review_required',
      },
    ];
    extensionsMocks.listExternalCapabilityReviews.mockImplementation(async () => [...reviews]);
    extensionsMocks.approveExternalCapabilityReview.mockImplementation(async (id: string) => {
      reviews = reviews.filter((r) => r.id !== id);
      return { id, status: 'approved' };
    });

    const { qc } = renderConnections('/enterprise/extensions?view=catalog');
    expect(await screen.findByText('Notion')).toBeTruthy();

    // Shared query key: only 1 fetch on initial mount (not 2).
    expect(extensionsMocks.listExternalCapabilityReviews).toHaveBeenCalledTimes(1);
    const pendingTab = screen.getByRole('tab', { name: /待审核/ });
    expect(pendingTab.querySelector('.ui-count-badge')?.textContent).toBe('2');

    const notionRow = screen.getByText('Notion').closest('[data-testid="pending-review-row"]') as HTMLElement;
    fireEvent.click(within(notionRow).getByRole('button', { name: '通过' }));

    await waitFor(() => {
      expect(screen.queryByText('Notion')).toBeNull();
      expect(pendingTab.querySelector('.ui-count-badge')?.textContent).toBe('1');
    });
    expect(screen.getAllByTestId('pending-review-row')).toHaveLength(1);
    qc.clear();
  });

  it('shows an error state with retry instead of the empty sentence when the review list fails to load', async () => {
    extensionsMocks.listExternalCapabilityReviews.mockRejectedValueOnce(new Error('network down'));

    const { qc } = renderConnections('/enterprise/extensions?view=catalog');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toContain('目前没有等待你审核的申请。');
    expect(screen.queryByText('目前没有等待你审核的申请。')).toBeNull();

    extensionsMocks.listExternalCapabilityReviews.mockResolvedValueOnce([
      {
        id: 'rev-1',
        source_format: 'mcp_server',
        source_uri: 'https://mcp.notion.so/sse',
        normalized_name: 'Notion',
        status: 'review_required',
      },
    ]);

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('Notion')).toBeTruthy();
    const pendingTab = screen.getByRole('tab', { name: /待审核/ });
    await waitFor(() => expect(pendingTab.querySelector('.ui-count-badge')?.textContent).toBe('1'));
    qc.clear();
  });

  it('does not fall back to governance_projection.components_by_type when normalized_manifest.components is absent', async () => {
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([
      {
        id: 'rev-gov',
        source_format: 'cc_plugin',
        source_uri: 'https://github.com/org/pack',
        normalized_name: 'Gov Only Pack',
        status: 'review_required',
        governance_projection: { components_by_type: { skill: 4, hook: 2 } },
      },
    ]);

    const { container, qc } = renderCatalog('pending');
    expect(await screen.findByText('Gov Only Pack')).toBeTruthy();
    expect(container.textContent).not.toContain('4 个技能');
    expect(container.textContent).not.toContain('含自动检查');
    qc.clear();
  });
});

describe('V3W3-TIDY Round 2 Item D: all moved and pending actions call their backend APIs with expected arguments', () => {
  it('clicks approve, reject, sync, add source, submit for review, revoke, and run migration check from their real tabs', async () => {
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([
      {
        id: 'rev-1',
        source_format: 'mcp_server',
        source_uri: 'https://mcp.notion.so/sse',
        normalized_name: 'Notion',
        status: 'review_required',
      },
      {
        id: 'rev-2',
        source_format: 'cc_plugin',
        source_uri: 'https://github.com/org/finance-pack',
        normalized_name: '财务报表扩展包',
        status: 'review_required',
      },
    ]);
    extensionsMocks.approveExternalCapabilityReview.mockResolvedValue({ id: 'rev-1', status: 'approved' });
    extensionsMocks.rejectExternalCapabilityReview.mockResolvedValue({ review_id: 'rev-2', status: 'rejected' });
    extensionsMocks.listMarketplaceSources.mockResolvedValue([
      {
        id: 'src-1',
        name: 'Context7 Source',
        source_type: 'manual',
        source_uri: 'https://context7.com/docs/resources/all-clients',
        status: 'enabled',
        sync_status: 'synced',
      },
    ]);
    extensionsMocks.listMarketplaceEntries.mockResolvedValue([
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
      },
    ]);
    extensionsMocks.dryRunLegacyPackMigration.mockResolvedValue({
      migration_only: true,
      blocks_new_entrypoint: true,
      runtime_writes: [],
      counts: { plugins: 0, assignments: 0, enabled_assignments: 0 },
    });
    extensionsMocks.syncMarketplaceSource.mockResolvedValue({ source_id: 'src-1', sync_status: 'synced' });
    extensionsMocks.createMarketplaceSource.mockResolvedValue({ id: 'src-new', name: '团队扩展源' });
    extensionsMocks.submitMarketplaceEntryForReview.mockResolvedValue({ entry: {}, review: {} });
    extensionsMocks.revokeExternalCapabilitySnapshot.mockResolvedValue({ snapshot_id: 'snap-1', status: 'revoked' });

    const { qc } = renderConnections('/enterprise/extensions?view=catalog');
    expect(await screen.findByText('Notion')).toBeTruthy();

    // 1. Approve
    const notionRow = screen.getByText('Notion').closest('[data-testid="pending-review-row"]') as HTMLElement;
    fireEvent.click(within(notionRow).getByRole('button', { name: '通过' }));
    await waitFor(() => expect(extensionsMocks.approveExternalCapabilityReview).toHaveBeenCalledWith('rev-1'));

    // 2. Reject
    const financeRow = screen.getByText('财务报表扩展包').closest('[data-testid="pending-review-row"]') as HTMLElement;
    fireEvent.click(within(financeRow).getByRole('button', { name: '拒绝' }));
    await waitFor(() =>
      expect(extensionsMocks.rejectExternalCapabilityReview).toHaveBeenCalledWith('rev-2', {
        reason: 'Rejected from workspace catalog review',
      }),
    );

    // Open 更多 › 外部来源与目录
    fireEvent.click(screen.getByRole('tab', { name: '更多' }));
    fireEvent.click(screen.getByRole('tab', { name: '外部来源与目录' }));
    const sourcesView = screen.getByTestId('workspace-extensions-sources-view');
    expect(await within(sourcesView).findByText('Context7 Source')).toBeTruthy();

    // 3. Sync source
    fireEvent.click(within(sourcesView).getByRole('button', { name: '同步' }));
    await waitFor(() => expect(extensionsMocks.syncMarketplaceSource).toHaveBeenCalledWith('src-1'));

    // 4. Add source
    fireEvent.click(within(sourcesView).getByRole('button', { name: '添加来源' }));
    fireEvent.change(within(sourcesView).getByPlaceholderText('来源名称'), { target: { value: '团队扩展源' } });
    fireEvent.click(within(sourcesView).getByRole('button', { name: '保存来源' }));
    await waitFor(() =>
      expect(extensionsMocks.createMarketplaceSource).toHaveBeenCalledWith({
        name: '团队扩展源',
        source_type: 'manual',
        source_uri: 'manual://workspace',
        status: 'enabled',
        config: { entries: [] },
      }),
    );

    // 5. Submit for review
    fireEvent.click(within(sourcesView).getByRole('button', { name: '提交审核' }));
    await waitFor(() => expect(extensionsMocks.submitMarketplaceEntryForReview).toHaveBeenCalledWith('ent-2'));

    // 6. Revoke approved extension
    fireEvent.click(within(sourcesView).getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(extensionsMocks.revokeExternalCapabilitySnapshot).toHaveBeenCalledWith('snap-1'));

    // 7. Run legacy migration check behind disclosure
    const migrationPanel = screen.getByTestId('legacy-pack-migration-panel');
    const callsBefore = extensionsMocks.dryRunLegacyPackMigration.mock.calls.length;
    fireEvent.click(within(migrationPanel).getByRole('button', { name: '查看检查与操作' }));
    fireEvent.click(within(migrationPanel).getByRole('button', { name: '重新检查' }));
    await waitFor(() => expect(extensionsMocks.dryRunLegacyPackMigration).toHaveBeenCalledTimes(callsBefore + 1));

    qc.clear();
  });
});

describe('V3W3-TIDY Round 2 Item E: CSS scoping, en wording/plurals, dedicated collapse key, and dedup', () => {
  it('keeps single-line ellipsis on .workspace-extension-catalog-sub for Factor Intake', () => {
    const css = readFileSync(resolve(__dirname, 'WorkspaceExtensionCatalogSection.css'), 'utf8');
    const match = css.match(/\.workspace-extension-catalog-sub\s*\{[^}]*\}/);
    expect(match?.[0]).toContain('white-space: nowrap');
    expect(match?.[0]).toContain('text-overflow: ellipsis');
    expect(match?.[0]).toContain('overflow: hidden');
  });

  it('uses descriptive en legacyMigrationDetails, dedicated collapse key, and proper English plurals', async () => {
    expect(en.enterprise.extensions.legacyMigrationDetails).not.toBe('Details');
    expect((en.enterprise.extensions as Record<string, unknown>).collapse).toBe('Collapse');
    expect((zh.enterprise.extensions as Record<string, unknown>).collapse).toBe('收起');

    langState.current = 'en';
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([
      {
        id: 'r-en',
        source_format: 'cc_plugin',
        source_uri: 'https://github.com/org/finance-pack',
        normalized_name: 'Finance Pack',
        status: 'review_required',
        normalized_manifest: {
          components: [
            { component_type: 'skill', local_name: 'a' },
            { component_type: 'skill', local_name: 'b' },
            { component_type: 'hook', local_name: 'h1' },
          ],
        },
      },
    ]);

    const { container, qc } = renderCatalog('pending');
    expect(await screen.findByText('Finance Pack')).toBeTruthy();
    expect(container.textContent).toContain('2 Skills');
    expect(container.textContent).toContain('1 Automatic check');
    qc.clear();
  });

  it('omits repeated single-service component count and shows one status on submitted entries', async () => {
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([
      {
        id: 'r-mcp',
        source_format: 'mcp_server',
        source_uri: 'https://mcp.notion.so/sse',
        normalized_name: 'Notion',
        status: 'review_required',
        normalized_manifest: {
          components: [{ component_type: 'mcp_server', local_name: 'notion' }],
        },
      },
    ]);

    const pending = renderCatalog('pending');
    expect(await screen.findByText('Notion')).toBeTruthy();
    expect(pending.container.textContent).toContain('外部服务连接');
    expect(pending.container.textContent).not.toContain('1 个外部服务连接');
    pending.qc.clear();
    cleanup();

    extensionsMocks.listExternalExtensionCatalog.mockResolvedValue([]);
    extensionsMocks.listMarketplaceSources.mockResolvedValue([]);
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
    ]);
    extensionsMocks.dryRunLegacyPackMigration.mockResolvedValue({
      migration_only: true,
      blocks_new_entrypoint: true,
      runtime_writes: [],
      counts: { plugins: 0, assignments: 0, enabled_assignments: 0 },
    });

    const sources = renderCatalog('sources');
    expect(await screen.findByText('WRC Context7')).toBeTruthy();
    const row = sources.container.querySelector('.workspace-extension-catalog-row') as HTMLElement;
    expect(row.textContent).toContain('待审核');
    expect(row.textContent).not.toContain('已提交审核');
    sources.qc.clear();
  });
});
