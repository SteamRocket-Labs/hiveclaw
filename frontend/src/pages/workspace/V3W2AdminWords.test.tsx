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

  it('hides raw JSON, raw URLs, and raw enums (manual/enabled/synced/mcp_server/review_required) on the connection review queue', async () => {
    extensionsMocks.listExternalExtensionCatalog.mockResolvedValue([
      {
        id: 'cat-1',
        snapshot_id: 'snap-1',
        component_name: 'Context7',
        qualified_name: 'context7',
        component_type: 'mcp_server',
        policy: 'allow',
        status: 'enabled',
      },
    ]);
    extensionsMocks.listExternalCapabilityReviews.mockResolvedValue([]);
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
        source_format: 'mcp_server',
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

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <WorkspaceExtensionCatalogSection />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('WRC Context7')).toBeTruthy();
    expect(container.textContent).not.toContain('"entries"');
    expect(container.textContent).not.toContain('manual://workspace');
    expect(container.textContent).not.toContain('https://mcp.context7.com/mcp');
    expect(container.textContent).not.toContain('https://context7.com/docs/resources/all-clients');
    expect(container.textContent).not.toMatch(/\bmanual\b/);
    expect(container.textContent).not.toMatch(/\benabled\b/);
    expect(container.textContent).not.toMatch(/\bsynced\b/);
    expect(container.textContent).not.toContain('mcp_server');
    expect(container.textContent).not.toContain('review_required');
    expect(container.textContent).toContain('外部服务连接');
    expect(container.textContent).toContain('待审核');

    // Admin can still expand the source creation form on demand
    fireEvent.click(screen.getByRole('button', { name: '添加来源' }));
    expect(screen.getByRole('button', { name: '创建源' })).toBeTruthy();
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
