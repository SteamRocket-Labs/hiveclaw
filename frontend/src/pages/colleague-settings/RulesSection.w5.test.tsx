// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { useAuthStore } from '../../stores';
import { translateFromCatalog } from '../../test/i18nMock';
import type { Agent, User } from '../../types';
import RulesSection from './RulesSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));

const api = vi.hoisted(() => ({
  getApprovals: vi.fn(),
  getCompanyRules: vi.fn(),
  listOwn: vi.fn(),
  getActionPolicy: vi.fn(),
}));

vi.mock('../../api/domains/agents', () => ({
  agentApi: {
    getApprovals: api.getApprovals,
    getCompanyRules: api.getCompanyRules,
  },
}));
vi.mock('../../api/domains/memory', () => ({
  memoryApi: {
    listOwn: api.listOwn,
    deleteOwn: vi.fn(),
  },
}));
vi.mock('../../api/domains/autonomy', () => ({
  autonomyApi: {
    getActionPolicy: api.getActionPolicy,
  },
}));
vi.mock('../assistant/assistantScope', () => ({
  useAssistantAgentId: () => 'agent-me',
  useAssistantTenant: (fallback: string | null) => fallback || 't-1',
  useSharedAssistantName: () => (name: string) => name,
}));

const member = {
  id: 'u-1',
  username: 'test123',
  email: 'test123@example.com',
  display_name: 'test123',
  role: 'member',
  tenant_id: 't-1',
  is_active: true,
  created_at: '2026-10-01T00:00:00Z',
} as User;

const colleague: Agent = {
  id: 'agent-53',
  name: '[E2E] 第五十三轮助手',
  role_description: '每周销售数据整理',
  status: 'idle',
  creator_id: 'u-1',
  owner_user_id: 'u-1',
  access_level: 'manage',
  is_owner: true,
  primary_model_id: 'm-1',
  tokens_used_today: 0,
  tokens_used_month: 0,
  heartbeat_enabled: false,
  heartbeat_interval_minutes: 60,
  heartbeat_active_hours: '09:00-18:00',
  created_at: '2026-11-30T00:00:00Z',
};

function mountRules() {
  useAuthStore.setState({ user: member });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RulesSection agent={colleague} canManage canManagePermissions />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.listOwn.mockResolvedValue([]);
  api.getCompanyRules.mockResolvedValue([]);
  api.getApprovals.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
  vi.clearAllMocks();
});

describe('RulesSection action policy loading and error states (v3 w5 item 4)', () => {
  it('shows no permission level while the action policy request is still loading, then shows the real levels once loaded', async () => {
    let resolvePolicy!: (value: unknown) => void;
    api.getActionPolicy.mockReturnValue(
      new Promise((resolve) => {
        resolvePolicy = resolve;
      }),
    );

    mountRules();

    const section = (await screen.findByRole('heading', { name: '什么时候问你' })).closest('section')!;
    expect(section.textContent).not.toContain('每次问你');
    expect(section.textContent).not.toContain('直接做');
    expect(section.textContent).not.toContain('从不执行');
    expect(section.textContent).toContain('加载中');

    resolvePolicy({
      schema: 'hive.owner_action_policy.v1',
      actions: {
        'tool.external_effect': 'confirm_first',
        'tool.local_write': 'full_authority',
        'tool.local_read': 'full_authority',
      },
      version: 1,
      revision_id: null,
      content_hash: 'h',
      source: 'default',
      valid: true,
      error_code: null,
      can_manage: true,
    });

    expect(await screen.findByText('每次问你')).toBeTruthy();
    expect(screen.getAllByText('直接做')).toHaveLength(2);
  });

  it('says plainly that the policy could not be read when the request fails, without showing any permission level', async () => {
    api.getActionPolicy.mockRejectedValue(new Error('network down'));

    mountRules();

    const section = (await screen.findByRole('heading', { name: '什么时候问你' })).closest('section')!;
    const alert = await screen.findByRole('alert');
    expect(section.contains(alert)).toBe(true);
    expect(alert.textContent).toMatch(/没能读|未能读|无法读|读不到/);
    expect(section.textContent).not.toContain('每次问你');
    expect(section.textContent).not.toContain('直接做');
    expect(section.textContent).not.toContain('从不执行');
  });
});
