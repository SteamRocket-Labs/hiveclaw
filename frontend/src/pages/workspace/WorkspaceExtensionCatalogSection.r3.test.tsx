// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
}));

vi.mock('../../api/domains/extensions', () => ({
  extensionsApi: extensionsMocks,
}));

import WorkspaceExtensionCatalogSection from './WorkspaceExtensionCatalogSection';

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

describe('V3W3-TIDY Round 3 Item A: never shorten addresses, handle git+https/http, decode paths, strip query/fragment everywhere', () => {
  it('shows full owners on long github/raw/api URLs, handles git+https with userinfo, decodes percent paths, and never leaks query tokens', async () => {
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([
      {
        id: 'r-long-gh',
        source_format: 'cc_plugin',
        source_uri: 'https://github.com/evil-org-with-a-long-name-xx/notion-official',
        normalized_name: 'Long GitHub Owner',
        status: 'review_required',
      },
      {
        id: 'r-raw',
        source_format: 'cc_plugin',
        source_uri: 'https://raw.githubusercontent.com/makenotion/notion-mcp/main/marketplace.json',
        normalized_name: 'Raw GitHub Owner',
        status: 'review_required',
      },
      {
        id: 'r-api',
        source_format: 'cc_plugin',
        source_uri: 'https://api.github.com/repos/evil-org/notion-official/contents/manifest.json',
        normalized_name: 'API GitHub Owner',
        status: 'review_required',
      },
      {
        id: 'r-git-https',
        source_format: 'cc_plugin',
        source_uri: 'git+https://user:tok@github.com/org/repo.git',
        normalized_name: 'Git Plus HTTPS',
        status: 'review_required',
      },
      {
        id: 'r-git-http',
        source_format: 'cc_plugin',
        source_uri: 'git+http://user:tok@example.com/org/repo.git',
        normalized_name: 'Git Plus HTTP',
        status: 'review_required',
      },
      {
        id: 'r-pct',
        source_format: 'cc_plugin',
        source_uri: 'https://github.com/org/%E4%B8%AD%E6%96%87/pack?token=abc123#frag',
        normalized_name: 'Percent Encoded With Token',
        status: 'review_required',
      },
    ]);

    const { container, qc } = renderCatalog('pending');
    expect(await screen.findByText('Long GitHub Owner')).toBeTruthy();

    const rows = Array.from(container.querySelectorAll('[data-testid="pending-review-row"]')) as HTMLElement[];
    const rowOf = (name: string) =>
      rows.find((r) => r.querySelector('.workspace-extension-catalog-name')?.textContent === name)!;

    // 1. All three long addresses show their owner intact (no middle shortening).
    expect(rowOf('Long GitHub Owner').querySelector('.workspace-extension-uri-host')?.textContent).toBe(
      '来自 github.com/evil-org-with-a-long-name-xx/notion-official',
    );
    expect(rowOf('Raw GitHub Owner').querySelector('.workspace-extension-uri-host')?.textContent).toBe(
      '来自 raw.githubusercontent.com/makenotion/notion-mcp/main/marketplace.json',
    );
    expect(rowOf('API GitHub Owner').querySelector('.workspace-extension-uri-host')?.textContent).toBe(
      '来自 api.github.com/repos/evil-org/notion-official/contents/manifest.json',
    );

    // 2. git+https://user:tok@github.com/org/repo.git shows github.com/org/repo.git and never tok anywhere.
    const gitHttpsRow = rowOf('Git Plus HTTPS');
    expect(gitHttpsRow.querySelector('.workspace-extension-uri-host')?.textContent).toBe('来自 github.com/org/repo.git');
    fireEvent.click(within(gitHttpsRow).getByRole('button', { name: '详情' }));
    expect(gitHttpsRow.innerHTML).not.toContain('tok');

    // 3. git+http:// keeps http:// in visible text and never leaks tok.
    const gitHttpRow = rowOf('Git Plus HTTP');
    expect(gitHttpRow.querySelector('.workspace-extension-uri-host')?.textContent).toBe('来自 http://example.com/org/repo.git');
    expect(gitHttpRow.innerHTML).not.toContain('tok');

    // 4. Percent-encoded path is decoded; ?token=abc123 and #frag appear nowhere (visible, title, or 详情).
    const pctRow = rowOf('Percent Encoded With Token');
    expect(pctRow.querySelector('.workspace-extension-uri-host')?.textContent).toBe('来自 github.com/org/中文/pack');
    fireEvent.click(within(pctRow).getByRole('button', { name: '详情' }));
    expect(pctRow.innerHTML).not.toContain('token=abc123');
    expect(pctRow.innerHTML).not.toContain('abc123');
    expect(pctRow.innerHTML).not.toContain('#frag');

    qc.clear();
  });
});

describe('V3W3-TIDY Round 3 Item B: imported entry with review_id shows 已提交审核, not 待审核', () => {
  it('shows 已提交审核 and never 待审核 when an imported entry has review_id and status review_required', async () => {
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

    const { container, qc } = renderCatalog('sources');
    expect(await screen.findByText('WRC Context7')).toBeTruthy();
    const row = container.querySelector('.workspace-extension-catalog-row') as HTMLElement;
    expect(row.textContent).toContain('已提交审核');
    expect(row.textContent).not.toContain('待审核');
    qc.clear();
  });
});

describe('V3W3-TIDY Round 3 Item C: componentCounts uses i18next _one/_other plural keys', () => {
  it('defines i18next plural keys skill_one / skill_other instead of custom skillOne / skillOther', () => {
    const enCounts = en.enterprise.extensions.componentCounts as Record<string, string>;
    const zhCounts = zh.enterprise.extensions.componentCounts as Record<string, string>;
    expect(enCounts.skill_one).toBe('{{count}} Skill');
    expect(enCounts.skill_other).toBe('{{count}} Skills');
    expect(enCounts.hook_one).toBe('{{count}} Automatic check');
    expect(enCounts.hook_other).toBe('{{count}} Automatic checks');
    expect(zhCounts.skill).toBe('{{count}} 个技能');
    expect('skillOne' in enCounts).toBe(false);
  });
});
