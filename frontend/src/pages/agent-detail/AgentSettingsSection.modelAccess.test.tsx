// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/core/errors';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { useAuthStore } from '../../stores';
import type { User } from '../../types';
import AgentSettingsSection from './AgentSettingsSection';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: 'zh' },
  }),
}));

const agentApiMocks = vi.hoisted(() => ({
  update: vi.fn(),
  getPermissions: vi.fn(),
  updatePermissions: vi.fn(),
  listOperatorCandidates: vi.fn(),
  listOperatorGrants: vi.fn(),
}));

const triggerApiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));

vi.mock('../../api/domains/agents', () => ({ agentApi: agentApiMocks }));
vi.mock('../../api/domains/triggers', () => ({ triggerApi: triggerApiMocks }));
vi.mock('../../api/domains/plans', () => ({ planApi: { createRecommendation: vi.fn() } }));
vi.mock('../../components/ChannelConfig', () => ({ default: () => <div data-testid="channel-config" /> }));
vi.mock('../../components/CommandEnvironment', () => ({ default: () => <div data-testid="cmd-env" /> }));
vi.mock('./AgentActionPolicyCard', () => ({ default: () => <div data-testid="action-policy" /> }));
vi.mock('../assistant/assistantScope', () => ({
  useAssistantAgentId: () => 'agent-me',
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

const adminUser: User = {
  ...memberUser,
  id: 'u-admin',
  username: 'admin1',
  display_name: '管理员',
  role: 'org_admin',
};

const llmModels = [
  { id: 'm-1', label: 'MiniMax M3', provider: 'minimax', model: 'm3', enabled: true },
  { id: 'm-2', label: 'Claude Sonnet', provider: 'anthropic', model: 'claude-sonnet', enabled: true },
];

const baseAgent = {
  id: 'agent-weekly',
  name: '周报助手',
  agent_type: 'native',
  access_level: 'manage',
  is_owner: true,
  action_capabilities: {
    can_use: true,
    can_manage: true,
    can_manage_schedule: true,
    can_manage_channel: true,
    can_manage_permissions: true,
    can_transfer_ownership: true,
  },
  primary_model_id: 'm-1',
  fallback_model_id: '',
  max_triggers: 20,
  min_poll_interval_min: 5,
  webhook_rate_limit: 5,
  default_session_permission_mode: 'default' as const,
  smart_model_routing: null,
  execution_mode: 'standard' as const,
  security_zone: 'standard',
  tokens_used_today: 1000,
  tokens_used_month: 20000,
  welcome_message: '',
};

function Harness({
  user,
  agent = baseAgent,
  initialForm,
}: {
  user: User;
  agent?: typeof baseAgent;
  initialForm?: Partial<{
    primary_model_id: string;
    fallback_model_id: string;
    max_triggers: number;
    min_poll_interval_min: number;
    webhook_rate_limit: number;
    default_session_permission_mode: 'default' | 'auto' | 'bypassPermissions';
    smart_model_routing_enabled: boolean;
    execution_mode: 'standard' | 'coordinator' | 'coordinator_strict';
    security_zone: string;
  }>;
}) {
  const [settingsForm, setSettingsForm] = React.useState({
    primary_model_id: agent.primary_model_id || '',
    fallback_model_id: agent.fallback_model_id || '',
    max_triggers: agent.max_triggers,
    min_poll_interval_min: agent.min_poll_interval_min,
    webhook_rate_limit: agent.webhook_rate_limit,
    default_session_permission_mode: agent.default_session_permission_mode,
    smart_model_routing_enabled: false,
    execution_mode: agent.execution_mode,
    security_zone: agent.security_zone,
    ...initialForm,
  });
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState('');
  const [wmDraft, setWmDraft] = React.useState('');
  const [wmSaved, setWmSaved] = React.useState(false);

  useAuthStore.setState({ user });
  const [client] = React.useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));

  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AgentSettingsSection
          agentId={agent.id}
          agent={agent}
          llmModels={llmModels}
          canManage
          canManagePermissions={Boolean(agent.action_capabilities?.can_manage_permissions)}
          settingsForm={settingsForm}
          onSettingsFormChange={setSettingsForm}
          settingsSaving={saving}
          settingsSaved={saved}
          settingsError={error}
          onSetSettingsSaving={setSaving}
          onSetSettingsSaved={setSaved}
          onSetSettingsError={setError}
          onResetSettingsInit={vi.fn()}
          wmDraft={wmDraft}
          wmSaved={wmSaved}
          onSetWmDraft={setWmDraft}
          onSetWmSaved={setWmSaved}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  agentApiMocks.getPermissions.mockResolvedValue({ scope_type: 'user', scope_ids: [], access_level: 'manage' });
  agentApiMocks.listOperatorCandidates.mockResolvedValue([]);
  agentApiMocks.listOperatorGrants.mockResolvedValue([]);
  agentApiMocks.update.mockResolvedValue({ ...baseAgent, max_triggers: 15 });
  triggerApiMocks.list.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe('AgentSettingsSection model access (v3 w3 item 4)', () => {
  it('shows the model read-only with 管理员设 lock and no model dropdown for a non-admin member owner', () => {
    const { container } = render(<Harness user={memberUser} />);

    expect(screen.getByText('MiniMax M3')).toBeTruthy();
    expect(screen.getByText('管理员设')).toBeTruthy();
    expect(screen.getByText('公司管理员给它选的。想换，跟管理员说一声。')).toBeTruthy();

    // Neither primary nor fallback model dropdown is rendered for a member.
    const modelCard = screen.getByText('AI 模型').closest('.card');
    expect(modelCard).toBeTruthy();
    expect(modelCard!.querySelectorAll('select')).toHaveLength(0);
    expect(container.querySelectorAll('option[value="m-2"]')).toHaveLength(0);
  });

  it('saves max_triggers for a member without sending primary_model_id or fallback_model_id even if form model is stale', async () => {
    // Simulate an admin having switched the colleague to m-2 on the server while member still has m-1 in settingsForm.
    const { container } = render(
      <Harness
        user={memberUser}
        agent={{ ...baseAgent, primary_model_id: 'm-2' }}
        initialForm={{ primary_model_id: 'm-1', max_triggers: 20 }}
      />,
    );

    const maxTriggersInput = screen.getByDisplayValue('20');
    fireEvent.change(maxTriggersInput, { target: { value: '15' } });
    fireEvent.click(container.querySelector('.agent-settings-save-btn') as HTMLButtonElement);

    await waitFor(() => {
      expect(agentApiMocks.update).toHaveBeenCalledTimes(1);
    });
    const [calledAgentId, sentBody] = agentApiMocks.update.mock.calls[0];
    expect(calledAgentId).toBe('agent-weekly');
    expect(sentBody.max_triggers).toBe(15);
    expect('primary_model_id' in sentBody).toBe(false);
    expect('fallback_model_id' in sentBody).toBe(false);
  });

  it('shows a plain Chinese sentence instead of server English text when save receives 403', async () => {
    agentApiMocks.update.mockRejectedValueOnce(
      new ApiError(403, 'Company administrator access is required to change colleague models'),
    );
    const { container } = render(<Harness user={memberUser} />);

    const maxTriggersInput = screen.getByDisplayValue('20');
    fireEvent.change(maxTriggersInput, { target: { value: '12' } });
    fireEvent.click(container.querySelector('.agent-settings-save-btn') as HTMLButtonElement);

    const errMsg = await screen.findByText(/没有权限保存这项修改/);
    expect(errMsg).toBeTruthy();
    expect(screen.queryByText(/Company administrator access/i)).toBeNull();
  });

  it('lets a scoped company admin change the model and sends only the changed model field', async () => {
    agentApiMocks.update.mockResolvedValue({ ...baseAgent, primary_model_id: 'm-2' });
    const { container } = render(<Harness user={adminUser} />);

    const modelCard = screen.getByText('AI 模型').closest('.card') as HTMLElement;
    const selects = modelCard.querySelectorAll('select');
    expect(selects).toHaveLength(2);
    expect(screen.queryByText('管理员设')).toBeNull();

    fireEvent.change(selects[0], { target: { value: 'm-2' } });
    fireEvent.click(container.querySelector('.agent-settings-save-btn') as HTMLButtonElement);

    await waitFor(() => {
      expect(agentApiMocks.update).toHaveBeenCalledTimes(1);
    });
    const [, sentBody] = agentApiMocks.update.mock.calls[0];
    expect(sentBody.primary_model_id).toBe('m-2');
    expect('fallback_model_id' in sentBody).toBe(false);
  });
});
