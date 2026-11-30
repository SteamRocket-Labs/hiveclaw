// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import WorkspaceExtensionCatalogSection from './WorkspaceExtensionCatalogSection';
import WorkspaceInfoSection from './WorkspaceInfoSection';
import WorkspaceLlmSection from './WorkspaceLlmSection';
import WorkspaceMcpServersView from './WorkspaceMcpServersView';
import WorkspaceModelsBudgetSection from './WorkspaceModelsBudgetSection';
import WorkspaceToolsSection from './WorkspaceToolsSection';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh' },
  }),
}));

const agentListMock = vi.hoisted(() => vi.fn());
const extensionsMocks = vi.hoisted(() => ({
  listEnterpriseMcpServers: vi.fn(),
  listEnterpriseMcpServerTools: vi.fn(),
  listExternalExtensionCatalog: vi.fn(),
  listExternalCapabilityReviews: vi.fn(),
  listMarketplaceSources: vi.fn(),
  listMarketplaceEntries: vi.fn(),
  dryRunLegacyPackMigration: vi.fn(),
}));

vi.mock('../../api/domains/agents', () => ({ agentApi: { list: agentListMock } }));
vi.mock('../../api/domains/extensions', () => ({ extensionsApi: extensionsMocks }));
vi.mock('../assistant/assistantScope', async () => {
  const actual = await vi.importActual<typeof import('../assistant/assistantScope')>('../assistant/assistantScope');
  return {
    ...actual,
    useAssistantAgentId: () => 'agent-my-assistant',
  };
});
vi.mock('./WorkspaceRuntimeBudgetsSection', () => ({ default: () => <div /> }));
vi.mock('./WorkspaceQuotasSection', () => ({ default: () => <div /> }));
vi.mock('./WorkspaceStorageSection', () => ({ default: () => <div /> }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('V3 W2 admin screens plain Chinese copy', () => {
  it('localizes My Assistant in Models & Budget and hides raw provider/model IDs and API URLs in model rows', async () => {
    agentListMock.mockResolvedValue([
      { id: 'agent-my-assistant', name: 'My Assistant', tokens_used_month: 130_400_000, tokens_used_today: 1_000_000 },
    ]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <WorkspaceModelsBudgetSection
            selectedTenantId="t-1"
            models={[
              {
                id: 'm-1',
                provider: 'minimax',
                model: 'MiniMax-M3.1-flash',
                label: 'MiniMax M3 快速版',
                base_url: 'https://api.minimaxi.com/v1',
                enabled: true,
                is_default: true,
                supports_vision: true,
              },
            ]}
            modelPool={
              <WorkspaceLlmSection
                models={[
                  {
                    id: 'm-1',
                    provider: 'minimax',
                    model: 'MiniMax-M3.1-flash',
                    label: 'MiniMax M3 快速版',
                    base_url: 'https://api.minimaxi.com/v1',
                    enabled: true,
                    is_default: true,
                    supports_vision: true,
                  },
                ]}
                providerOptions={[
                  {
                    provider: 'minimax',
                    display_name: 'MiniMax',
                    protocol: 'openai_compatible',
                    supports_tool_choice: true,
                    default_max_tokens: 8192,
                  },
                ]}
                showAddModel={false}
                editingModelId={null}
                modelForm={{
                  provider: 'minimax',
                  model: '',
                  api_key: '',
                  base_url: '',
                  label: '',
                  supports_vision: false,
                  max_output_tokens: '',
                  max_input_tokens: '',
                  temperature: '',
                  reasoning_mode: 'provider_default',
                  reasoning_effort: '',
                  reasoning_budget_tokens: '',
                  reasoning_display: '',
                  preserve_reasoning: false,
                  text_verbosity: '',
                  provider_options: '',
                }}
                onStartCreateModel={vi.fn()}
                onCancelModelForm={vi.fn()}
                onModelFormChange={vi.fn()}
                onTestDraftModel={vi.fn()}
                onCreateModel={vi.fn()}
                onTestExistingModel={vi.fn()}
                onUpdateModel={vi.fn()}
                onToggleModel={vi.fn()}
                onEditModel={vi.fn()}
                onDeleteModel={vi.fn()}
              />
            }
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('我的助理')).toBeTruthy();
    expect(container.textContent).not.toContain('My Assistant');
    expect(container.textContent).toContain('MiniMax M3 快速版');
    expect(container.textContent).not.toContain('minimax/MiniMax-M3.1-flash');
    expect(container.textContent).not.toContain('https://api.minimaxi.com/v1');
  });

  it('uses plain Chinese labels on Company Connections sub-tabs and connection cards without MCP/HTTP/审查元数据 jargon', async () => {
    extensionsMocks.listEnterpriseMcpServers.mockResolvedValue([
      {
        id: 'srv-1',
        name: 'Apify',
        status: 'connected',
        auth_status: 'none',
        tool_count: 7,
        agent_count: 1,
        agents: [{ id: 'a1', name: 'KEN的营销巡航舰', enabled: true }],
        oauth_configured: false,
      },
    ]);

    const { container } = render(<WorkspaceToolsSection selectedTenantId="t-1" defaultView="mcp-servers" />);
    expect(container.textContent).not.toContain('MCP 服务器');

    cleanup();
    const { container: serversContainer } = render(<WorkspaceMcpServersView selectedTenantId="t-1" />);
    expect(await screen.findByText('Apify')).toBeTruthy();
    expect(serversContainer.textContent).toContain('无需单独登录');
    expect(serversContainer.textContent).toContain('7 项能力');
    expect(serversContainer.textContent).toContain('查看并审核能力');
    expect(serversContainer.textContent).not.toContain('HTTP 连接');
    expect(serversContainer.textContent).not.toContain('授权：无');
    expect(serversContainer.textContent).not.toContain('审查元数据');
    expect(serversContainer.textContent).not.toContain('MCP');
  });

  it('hides raw JSON and raw enums on the connection review queue but keeps each outside item\'s address where the admin decides', async () => {
    extensionsMocks.listExternalExtensionCatalog.mockResolvedValue([
      {
        id: 'cat-1',
        snapshot_id: 'snap-1',
        component_name: 'Context7',
        qualified_name: 'context7',
        component_type: 'mcp_server',
        // backend trust_gate.py:342-347 returns only status 'available' rows and :448-449 always writes policy 'optional'.
        policy: 'optional',
        status: 'available',
        source_format: 'cc_plugin',
      },
    ]);
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([
      {
        id: 'rev-2',
        source_format: 'codex_plugin',
        source_uri: 'https://github.com/org/codex-marketplace',
        normalized_name: 'Codex 示例扩展',
        status: 'review_required',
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
        display_name: 'WRC Context7',
        source_uri: 'https://mcp.context7.com/mcp',
        // marketplace_sources.py:351-352: default source_format is cc_plugin (codex_plugin for a Codex directory).
        source_format: 'cc_plugin',
        status: 'review_required',
        review_id: 'rev-1',
      },
      {
        id: 'ent-2',
        display_name: 'WRC Docs',
        source_uri: 'https://example.com/docs-plugin',
        source_format: 'codex_plugin',
        status: 'available',
        review_id: null,
      },
    ]);
    extensionsMocks.dryRunLegacyPackMigration.mockResolvedValue({
      migration_only: true,
      blocks_new_entrypoint: true,
      runtime_writes: [],
      counts: { plugins: 0, assignments: 0, enabled_assignments: 0 },
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // v3 w3: sources, available imports, and approved extensions moved from 待审核 to 更多 › 外部来源与目录 (`view="sources"`).
    const { container } = render(
      <QueryClientProvider client={qc}>
        <WorkspaceExtensionCatalogSection view="sources" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('WRC Context7')).toBeTruthy();
    expect(container.textContent).not.toContain('"entries"');
    expect(container.textContent).not.toContain('manual://workspace');
    // v3 w3: raw https:// URLs stay out of visible text; rows show the host and keep the full URL in `title` and behind 详情.
    expect(container.textContent).not.toContain('https://');
    expect(container.textContent).toContain('mcp.context7.com');
    expect(container.textContent).toContain('context7.com');
    expect(container.querySelector('[title="https://mcp.context7.com/mcp"]')).toBeTruthy();
    expect(container.querySelector('[title="https://context7.com/docs/resources/all-clients"]')).toBeTruthy();
    expect(container.textContent).not.toMatch(/\bmanual\b/);
    expect(container.textContent).not.toMatch(/\benabled\b/);
    expect(container.textContent).not.toMatch(/\bsynced\b/);
    expect(container.textContent).not.toContain('mcp_server');
    expect(container.textContent).not.toContain('cc_plugin');
    expect(container.textContent).not.toContain('codex_plugin');
    expect(container.textContent).not.toContain('review_required');
    expect(container.textContent).toContain('外部服务连接');
    // v3 w3: backend sets entry.status='review_required' and review_id on submit and never clears it after approve/reject; submitted rows read 已提交审核.
    expect(container.textContent).toContain('已提交审核');

    // The approved catalog only ever holds 'available' / 'optional' rows, so the row must not claim "still needs submitting"
    // next to its 撤销 button, nor print a policy label that is identical on every row.
    // v3 w3: plain heading 已批准的扩展 replaced 已审批目录.
    const approvedHeading = screen.getByText('已批准的扩展');
    const approvedPanel = approvedHeading.closest('section') as HTMLElement;
    expect(approvedPanel.textContent).toContain('Context7');
    expect(approvedPanel.textContent).not.toContain('可提交审核');
    expect(approvedPanel.textContent).not.toContain('公司策略');
    expect(approvedPanel.textContent).toContain('撤销');

    // A candidate that can still be submitted says so; one already in review says that instead.
    const rows = Array.from(container.querySelectorAll('.workspace-extension-catalog-row'));
    const docsRow = rows.find((row) => row.textContent?.includes('WRC Docs'))!;
    expect(docsRow.textContent).toContain('可提交审核');
    const queuedRow = rows.find((row) => row.textContent?.includes('WRC Context7') && row.textContent?.includes('mcp.context7.com'))!;
    // v3 w3: once review_id is set, the entry reads 已提交审核 rather than claiming it is still waiting in 待审核.
    expect(queuedRow.textContent).toContain('已提交审核');
    expect(queuedRow.textContent).not.toContain('待审核');

    // Admin can still expand the source creation form on demand
    fireEvent.click(screen.getByRole('button', { name: '添加来源' }));
    // v3 w2: the submit button was 创建源 (engineering word); it now reads 保存来源.
    expect(screen.getByRole('button', { name: '保存来源' })).toBeTruthy();
  });

  it('shows a failed connection sign-in as a failure, never as managed by the company', async () => {
    extensionsMocks.listEnterpriseMcpServers.mockResolvedValue([
      // mcp_server_service.py:1511-1512 sets auth_status 'error' when an OAuth sign-in fails; the column allows none|configured|expired|error.
      { id: 'srv-e', name: 'Notion', status: 'failed', auth_status: 'error', tool_count: 3, agent_count: 0, agents: [], oauth_configured: true },
      { id: 'srv-x', name: 'Linear', status: 'needs_auth', auth_status: 'expired', tool_count: 2, agent_count: 0, agents: [], oauth_configured: true },
      { id: 'srv-u', name: 'Mystery', status: 'brand_new_state', auth_status: 'brand_new_auth', tool_count: 1, agent_count: 0, agents: [], oauth_configured: false },
    ]);

    const { container } = render(<WorkspaceMcpServersView selectedTenantId="t-1" />);
    expect(await screen.findByText('Notion')).toBeTruthy();
    const cards = Array.from(container.querySelectorAll('.ws-tools-card-pad'));
    expect(cards[0]!.textContent).toContain('授权失败');
    expect(cards[0]!.textContent).not.toContain('由公司统一管理');
    expect(cards[1]!.textContent).toContain('授权已过期');
    // Unknown values read as a neutral label that claims no state and never echo the raw value.
    expect(cards[2]!.textContent).not.toContain('brand_new');
    expect(cards[2]!.textContent).not.toContain('已连接');
    expect(cards[2]!.textContent).not.toContain('由公司统一管理');
  });

  it('names whose assistant is the top consumer when it is not the viewer\'s own', async () => {
    // AgentOut.creator_username (schemas.py:150) is filled by the API layer; the platform default assistant is stored as 'My Assistant'.
    agentListMock.mockResolvedValue([
      { id: 'agent-alice', name: 'My Assistant', creator_username: 'alice', tokens_used_month: 90_000_000, tokens_used_today: 0 },
      { id: 'agent-my-assistant', name: 'My Assistant', creator_username: 'me', tokens_used_month: 1_000, tokens_used_today: 0 },
    ]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <WorkspaceModelsBudgetSection selectedTenantId="t-1" models={[]} modelPool={<div />} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('alice的助理')).toBeTruthy();
    expect(container.textContent).not.toContain('My Assistant');
  });

  it('uses plain Chinese copy for digital employees subtitle, company knowledge empty review, and company info intro placeholder', () => {
    expect(zh.workspace.digitalEmployees.description).not.toContain('受治理后台');
    expect(zh.workspace.digitalEmployees.description).not.toContain('租户');
    expect(zh.companyKnowledge.reviewEmpty).not.toContain('已授权审核条目');

    const { container } = render(
      <MemoryRouter>
        <WorkspaceInfoSection
          selectedTenantId="t-1"
          canManageCompanyContent
          canEditCompanyIntro
          companyNameEditor={<div />}
          companyTimezoneEditor={<div />}
          companyIntro=""
          onCompanyIntroChange={vi.fn()}
          onSaveCompanyIntro={vi.fn()}
          companyIntroSaving={false}
          companyIntroSaved={false}
          legacyCompanyFilesCard={<div />}
          themeColorPicker={<div />}
          broadcastSection={<div />}
          onDeleteCompany={vi.fn()}
        />
      </MemoryRouter>,
    );

    const textarea = container.querySelector('textarea');
    expect(textarea?.getAttribute('placeholder')).not.toContain('AI agents for teams');
    expect(textarea?.getAttribute('placeholder')).not.toContain('# Company Name');
    expect(container.textContent).not.toContain('Agent');
    expect(container.textContent).not.toContain('受治理');
  });
});
