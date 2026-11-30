// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import type { Agent } from '../../types';
import AgentActionPolicyCard from '../agent-detail/AgentActionPolicyCard';
import { buildComposerRuntimePresentation } from '../agent-detail/chatRuntime';
import { commandDescriptionForDisplay } from '../agent-detail/sessionCommandPanelPresentation';
import LibraryCompanyTab from '../personal-knowledge/LibraryCompanyTab';
import LibraryMineTab from '../personal-knowledge/LibraryMineTab';
import AbilitiesSection from './AbilitiesSection';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh' },
  }),
}));

const autonomyMocks = vi.hoisted(() => ({
  getActionPolicy: vi.fn(),
  getActionPolicyHistory: vi.fn(),
}));
const enterpriseMocks = vi.hoisted(() => ({ llmModels: vi.fn() }));
const extensionsMocks = vi.hoisted(() => ({ getAgentExtensions: vi.fn(), setAgentMcpAssignment: vi.fn() }));
const subagentMocks = vi.hoisted(() => ({ list: vi.fn() }));
const fileMocks = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock('../../api/domains/autonomy', () => ({ autonomyApi: autonomyMocks }));
vi.mock('../../api/domains/enterprise', () => ({ enterpriseApi: enterpriseMocks }));
vi.mock('../../api/domains/extensions', () => ({ extensionsApi: extensionsMocks }));
vi.mock('../../api/domains/subagents', () => ({ subagentApi: subagentMocks }));
vi.mock('../../api/domains/files', () => ({ fileApi: fileMocks }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const baseAgent: Agent = {
  id: 'agent-1',
  name: '第十五轮助手',
  role_description: '整理周报',
  status: 'idle',
  creator_id: 'u-1',
  owner_user_id: 'u-1',
  access_level: 'manage',
  is_owner: true,
  primary_model_id: 'm-1',
  tokens_used_today: 1000,
  tokens_used_month: 20000,
  heartbeat_enabled: false,
  heartbeat_interval_minutes: 60,
  heartbeat_active_hours: '09:00-18:00',
  created_at: '2026-11-01T00:00:00Z',
};

describe('V3 W2 member surfaces plain Chinese copy', () => {
  it('renders action boundaries and options in Chinese without English fallback labels', async () => {
    autonomyMocks.getActionPolicy.mockResolvedValue({
      schema: 'hive.owner_action_policy.v1',
      actions: {
        'tool.external_effect': 'confirm_first',
        'tool.local_read': 'full_authority',
        'tool.local_write': 'unknown_zone_value',
      },
      version: 1,
      revision_id: null,
      content_hash: 'h',
      source: 'default',
      valid: true,
      error_code: null,
      can_manage: true,
    });
    autonomyMocks.getActionPolicyHistory.mockResolvedValue({ items: [] });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <AgentActionPolicyCard agentId="agent-1" canManage />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('对外发送与外部操作')).toBeTruthy();
    expect(container.textContent).toContain('查看内部资料');
    expect(container.textContent).toContain('改动工作区与内部状态');
    expect(container.textContent).toContain('每次问你');
    expect(container.textContent).toContain('直接做');
    expect(container.textContent).toContain('始终禁止');
    expect(container.textContent).not.toContain('External actions');
    expect(container.textContent).not.toContain('Ask first');
    expect(container.textContent).not.toContain('Do directly');
    expect(container.textContent).not.toContain('Internal read-only work');
    expect(container.textContent).not.toContain('Internal changes');
  });

  it('localizes built-in skills and built-in helpers by stable id while keeping user-typed names', async () => {
    enterpriseMocks.llmModels.mockResolvedValue([
      { id: 'm-1', label: 'MiniMax M3', provider: 'minimax', model: 'MiniMax-M3.1-flash', enabled: true },
    ]);
    extensionsMocks.getAgentExtensions.mockResolvedValue({
      // Workspace skills: id = name = SKILL.md frontmatter name, source 'workspace' (backend mcp_server_service.py:228-252).
      // Installed non-workspace skills: id = normalized key, source = install kind (mcp_server_service.py:255-275).
      skills: [
        { id: 'DingTalk Integration', name: 'DingTalk Integration', folder_name: 'dingtalk-integration', source: 'workspace', status: 'available' },
        { id: 'Email Guide', name: 'Email Guide', folder_name: 'email-guide', source: 'workspace', status: 'available' },
        { id: 'Feishu Integration', name: 'Feishu Integration', folder_name: 'feishu-integration', source: 'workspace', status: 'available' },
        { id: 'MCP Tool Installer', name: 'MCP Tool Installer', folder_name: 'mcp-installer', source: 'workspace', status: 'available' },
        { id: 'Advanced Web Research', name: 'Advanced Web Research', folder_name: 'web-research', source: 'workspace', status: 'available' },
        { id: 'My Custom Playbook', name: 'My Custom Playbook', folder_name: 'my-custom-playbook', source: 'workspace', status: 'available' },
        // A person renamed the shipped skill in place: it must keep the name they typed.
        { id: 'Quarterly Mail Playbook', name: 'Quarterly Mail Playbook', folder_name: 'email-guide', source: 'workspace', status: 'available' },
        // A ClawHub install whose key equals a shipped id: not a platform skill, shown as installed.
        { id: 'skill-creator', name: 'skill-creator', source: 'clawhub_skill', status: 'installed' },
      ],
      mcp_servers: [],
    });
    subagentMocks.list.mockResolvedValue({
      subagents: [
        { name: 'critic', scope: 'builtin', type: 'critic', description: 'Use this agent to verify that work is correct before reporting completion.', allowed_tools: [] },
        { name: 'explorer', scope: 'builtin', type: 'explorer', description: 'Fast read-only agent specialized for exploring codebases, workspaces, and the web.', allowed_tools: [] },
        { name: 'general-purpose', scope: 'builtin', type: 'general-purpose', description: 'Default general-purpose session-local worker.', allowed_tools: [] },
        { name: 'Custom Reviewer', scope: 'agent', type: 'critic', description: 'My custom review helper', allowed_tools: [] },
      ],
      evolution_auto_approve: false,
    });
    fileMocks.list.mockResolvedValue([]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <AbilitiesSection agent={baseAgent} canManage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('钉钉协作')).toBeTruthy();
    expect(container.textContent).toContain('邮件收发');
    expect(container.textContent).toContain('飞书协作');
    expect(container.textContent).toContain('连接安装助手');
    expect(container.textContent).toContain('深度网页检索');
    expect(container.textContent).toContain('My Custom Playbook');
    // v3 w2 repair: only the shipped skill (workspace source, shipped folder, original name) is relabelled.
    expect(container.textContent).toContain('Quarterly Mail Playbook');
    expect(container.textContent).not.toContain('技能创建助手');
    expect(container.textContent).toContain('skill-creator');
    // The install kind is a backend value (SKILL_INSTALL_KINDS); the row says where it came from in plain words.
    expect(container.textContent).toContain('从 ClawHub 安装');
    expect(container.textContent).not.toContain('clawhub_skill');
    expect(container.textContent).not.toContain('Advanced Web Research');
    expect(container.textContent).not.toContain('DingTalk Integration');
    expect(container.textContent).not.toContain('Email Guide');
    expect(container.textContent).not.toContain('Feishu Integration');
    expect(container.textContent).not.toContain('MCP Tool Installer');

    expect(container.textContent).toContain('核查助手');
    expect(container.textContent).toContain('资料检索助手');
    expect(container.textContent).toContain('通用协作助手');
    expect(container.textContent).toContain('Custom Reviewer');
    expect(container.textContent).toContain('My custom review helper');
    expect(container.textContent).not.toContain('Use this agent to verify');
    expect(container.textContent).not.toContain('Fast read-only agent');
    expect(container.textContent).not.toContain('Default general-purpose');
  });

  it('localizes slash skill descriptions instead of showing English backend templates', () => {
    const builtinDesc = commandDescriptionForDisplay(
      {
        name: 'skill-creator',
        description: 'Use the skill-creator Skill with this request.',
        category: 'skill',
        source: 'skill',
        aliases: [],
        execution_mode: 'runtime',
        permission_mode: 'inherit',
        bridge_safe: true,
        remote_safe: true,
      },
      translate as any,
    );
    expect(builtinDesc).not.toContain('Use the');
    expect(builtinDesc).not.toContain('Skill');
    expect(builtinDesc).toContain('技能');

    // minor 11: the HR colleague's own skill entry names the id create_employee; show a plain description instead.
    const hrDesc = commandDescriptionForDisplay(
      {
        name: 'create_employee',
        description: 'Use the create_employee Skill with this request.',
        category: 'skill',
        source: 'skill',
        aliases: [],
        execution_mode: 'runtime',
        permission_mode: 'inherit',
        bridge_safe: true,
        remote_safe: true,
      },
      translate as any,
    );
    expect(hrDesc).not.toContain('create_employee');
    expect(hrDesc).toContain('数字员工');

    // A third-party skill keyed skill-creator but named otherwise is not the platform's skill.
    const thirdParty = commandDescriptionForDisplay(
      {
        name: 'skill-creator',
        description: 'Use the Fancy Builder Skill with this request.',
        category: 'skill',
        source: 'skill',
        aliases: [],
        execution_mode: 'runtime',
        permission_mode: 'inherit',
        bridge_safe: true,
        remote_safe: true,
      },
      translate as any,
    );
    expect(thirdParty).toContain('Fancy Builder');
    expect(thirdParty).not.toContain('创建、修改和优化');

    const customDesc = commandDescriptionForDisplay(
      {
        name: 'sales-audit',
        description: 'Use the Sales Audit Skill with this request.',
        category: 'skill',
        source: 'skill',
        aliases: [],
        execution_mode: 'runtime',
        permission_mode: 'inherit',
        bridge_safe: true,
        remote_safe: true,
      },
      translate as any,
    );
    expect(customDesc).not.toContain('Use the');
    expect(customDesc).toContain('Sales Audit');
  });

  it('avoids 段落/部分索引 jargon in LibraryMineTab and omits search copy when no search ran in LibraryCompanyTab', () => {
    const { container: mineContainer } = render(
      <LibraryMineTab
        documents={[
          {
            document_id: 'doc-1',
            title: 'sales-run33',
            source_kind: 'chat_attachment',
            status: 'degraded',
            segment_count: 1,
            created_at: '2026-11-19T10:00:00Z',
            updated_at: '2026-11-19T10:00:00Z',
          } as any,
        ]}
        intakes={[]}
        recentSubmissions={{}}
        freshDocumentIds={new Set()}
        submittedNotice={false}
        jobs={[]}
        activeSearch=""
        searchResults={[]}
        searchLoading={false}
        searchError={null}
        onRetrySearch={vi.fn()}
        onOpenDocument={vi.fn()}
        onPromoteDocument={vi.fn()}
        onRetryIntake={vi.fn()}
        onArchiveDocument={vi.fn()}
        onRestoreDocument={vi.fn()}
        onOpenUpload={vi.fn()}
        onOpenGrants={vi.fn()}
      />,
    );

    expect(mineContainer.textContent).not.toContain('1 段落');
    expect(mineContainer.textContent).not.toContain('部分索引');

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container: companyContainer } = render(
      <QueryClientProvider client={qc}>
        <LibraryCompanyTab
          documents={[]}
          isLoading={false}
          error={null}
          onRetry={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(companyContainer.textContent).not.toContain('匹配此次搜索');
  });

  it('prefers model display name on composer chip and falls back to model id when no display name exists', () => {
    const withDisplay = buildComposerRuntimePresentation({
      model: { id: 'm1', label: 'MiniMax M3 快速版', name: 'MiniMax-M3.1-flash' },
    } as any);
    expect(withDisplay.modelLabel).toBe('MiniMax M3 快速版');

    const withoutDisplay = buildComposerRuntimePresentation({
      model: { id: 'm1', label: null, name: 'MiniMax-M3.1-flash' },
    } as any);
    expect(withoutDisplay.modelLabel).toBe('MiniMax-M3.1-flash');
  });
});
