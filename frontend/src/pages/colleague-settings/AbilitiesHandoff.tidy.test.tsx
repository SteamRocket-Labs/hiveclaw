// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { useAuthStore } from '../../stores';
import type { Agent, User } from '../../types';
import ColleagueSettings from './ColleagueSettings';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh' },
  }),
}));

const agentApiMocks = vi.hoisted(() => ({
  getById: vi.fn(),
  getPermissions: vi.fn(),
  update: vi.fn(),
}));

const enterpriseApiMocks = vi.hoisted(() => ({
  llmModels: vi.fn(),
}));

const extensionsApiMocks = vi.hoisted(() => ({
  getAgentExtensions: vi.fn(),
  setAgentMcpAssignment: vi.fn(),
}));

const subagentApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
}));

const fileApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
}));

vi.mock('../../api/domains/agents', () => ({ agentApi: agentApiMocks }));
vi.mock('../../api/domains/enterprise', () => ({ enterpriseApi: enterpriseApiMocks }));
vi.mock('../../api/domains/extensions', () => ({ extensionsApi: extensionsApiMocks }));
vi.mock('../../api/domains/subagents', () => ({ subagentApi: subagentApiMocks }));
vi.mock('../../api/domains/files', () => ({ fileApi: fileApiMocks }));
vi.mock('../agent-detail/AgentSubagentsSection', () => ({
  default: ({ agentId }: { agentId: string }) => <div data-testid="handoff-editor-panel" data-agent-id={agentId} />,
}));
vi.mock('../assistant/assistantScope', () => ({
  useAssistantAgentId: () => 'agent-me',
  assistantNameForDisplay: (name: string, label: string) => (name === 'My Assistant' ? label : name),
  PLATFORM_ASSISTANT_ROLE: 'platform_assistant',
}));

const memberUser: User = {
  id: 'u-1',
  username: 'test123',
  email: 'test123@example.com',
  display_name: 'test123',
  role: 'member',
  tenant_id: 't-1',
  tenant_name: 'rocky的实验室',
  is_active: true,
  created_at: '2026-11-01T00:00:00Z',
};

const ownedAgent: Agent = {
  id: 'agent-51',
  name: '第五十一轮助手',
  role_description: '整理周报',
  status: 'idle',
  creator_id: 'u-1',
  owner_user_id: 'u-1',
  access_level: 'manage',
  is_owner: true,
  action_capabilities: {
    can_use: true,
    can_manage: true,
    can_manage_schedule: true,
    can_manage_channel: true,
    can_manage_permissions: false,
    can_transfer_ownership: false,
  },
  primary_model_id: 'm-1',
  tokens_used_today: 0,
  tokens_used_month: 0,
  heartbeat_enabled: false,
  heartbeat_interval_minutes: 60,
  heartbeat_active_hours: '09:00-18:00',
  created_at: '2026-11-01T00:00:00Z',
};

function renderAbilities(agent: Agent, user: User = memberUser) {
  agentApiMocks.getById.mockResolvedValue(agent);
  useAuthStore.setState({ user });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/agents/${agent.id}/settings/abilities`]}>
          <Routes>
            <Route path="/agents/:id/settings/:section" element={<ColleagueSettings />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  agentApiMocks.getPermissions.mockResolvedValue({
    scope_type: 'user',
    access_level: 'manage',
    is_owner: true,
    can_manage_permissions: false,
  });
  enterpriseApiMocks.llmModels.mockResolvedValue([
    { id: 'm-1', label: 'MiniMax M3', provider: 'minimax', model: 'm3', enabled: true },
  ]);
  extensionsApiMocks.getAgentExtensions.mockResolvedValue({
    skills: [],
    mcp_servers: [],
  });
  subagentApiMocks.list.mockResolvedValue({
    subagents: [
      { name: 'critic', scope: 'builtin', type: 'critic', description: 'Verify work', allowed_tools: [] },
      { name: 'explorer', scope: 'builtin', type: 'explorer', description: 'Explore workspace', allowed_tools: [] },
      { name: 'general-purpose', scope: 'builtin', type: 'general-purpose', description: 'General worker', allowed_tools: [] },
    ],
    evolution_auto_approve: false,
  });
  fileApiMocks.list.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe('V3W3-TIDY Item 2: Colleague Settings › 它能用什么 › 能交给谁', () => {
  it('shows no 子代理/subagent/agent text to the owner and keeps a working plain action to adjust who it hands to', async () => {
    const { container, qc } = renderAbilities(ownedAgent);

    const handoffHeading = await screen.findByRole('heading', { name: '能交给谁' });
    const handoffSection = handoffHeading.closest('section') as HTMLElement;

    expect(await within(handoffSection).findByText('核查助手')).toBeTruthy();
    expect(within(handoffSection).getByText('资料检索助手')).toBeTruthy();
    expect(within(handoffSection).getByText('通用协作助手')).toBeTruthy();

    // No 子代理 / subagent / agent jargon anywhere on the member's page.
    expect(container.textContent).not.toMatch(/子代理|sub-?agent|\bagent\b/i);

    // Owner has one plain action to open the handoff management panel and can close it again.
    const adjustBtn = within(handoffSection).getByRole('button', { name: '调整' });
    fireEvent.click(adjustBtn);
    expect(await within(handoffSection).findByTestId('handoff-editor-panel')).toBeTruthy();
    fireEvent.click(within(handoffSection).getByRole('button', { name: '收起' }));
    expect(within(handoffSection).queryByTestId('handoff-editor-panel')).toBeNull();

    qc.clear();
  });

  it('uses plain Chinese without 子代理 when no handoff colleagues are configured', async () => {
    subagentApiMocks.list.mockResolvedValue({ subagents: [], evolution_auto_approve: false });
    const { container, qc } = renderAbilities(ownedAgent);

    const handoffHeading = await screen.findByRole('heading', { name: '能交给谁' });
    const handoffSection = handoffHeading.closest('section') as HTMLElement;

    expect(await within(handoffSection).findByText('还没有设置可以交接的同事。')).toBeTruthy();
    expect(container.textContent).not.toMatch(/子代理|sub-?agent|\bagent\b/i);

    qc.clear();
  });

  it('shows the handoff list but no change action to a member who is neither the owner nor an admin', async () => {
    const sharedAgent: Agent = {
      ...ownedAgent,
      creator_id: 'u-other',
      owner_user_id: 'u-other',
      is_owner: false,
      access_level: 'use',
      action_capabilities: {
        can_use: true,
        can_manage: false,
        can_manage_schedule: false,
        can_manage_channel: false,
        can_manage_permissions: false,
        can_transfer_ownership: false,
      },
    };
    const { container, qc } = renderAbilities(sharedAgent);

    const handoffHeading = await screen.findByRole('heading', { name: '能交给谁' });
    const handoffSection = handoffHeading.closest('section') as HTMLElement;

    expect(await within(handoffSection).findByText('核查助手')).toBeTruthy();
    expect(within(handoffSection).getByText('资料检索助手')).toBeTruthy();
    expect(within(handoffSection).queryAllByRole('button')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/子代理|sub-?agent|\bagent\b/i);

    qc.clear();
  });
});
