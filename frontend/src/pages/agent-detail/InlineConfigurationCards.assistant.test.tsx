// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import InlineChannelConfigurationCard from './InlineChannelConfigurationCard';
import InlineMcpConfigurationCard from './InlineMcpConfigurationCard';
import InlineRoleConfigurationCard from './InlineRoleConfigurationCard';

const api = vi.hoisted(() => ({ getSessionChannelConfiguration: vi.fn(), getSessionRoleConfiguration: vi.fn(), getSessionMcpConfiguration: vi.fn() }));
vi.mock('../../api/domains/tools', () => ({ toolsApi: api }));
vi.mock('../../components/ChannelConfig', () => ({ default: () => null }));
vi.mock('../../components/TenantFeishuSettings', () => ({ default: () => null }));
vi.mock('../../components/EmployeeRoleEditor', () => ({ default: () => null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

// What the session configuration endpoints return when the colleague being configured is the default assistant.
const onAnswer = vi.fn();

it('v3 w3: the channel configuration card names the default assistant 我的助理, not the stored English name', async () => {
  api.getSessionChannelConfiguration.mockResolvedValue({
    state: 'waiting', target_agent_id: 'assistant', target_agent_name: 'My Assistant',
    configuration: { id: 'configuration', updated_at: '2026-10-16T00:00:00+00:00', channel_type: 'feishu', scope: 'employee' },
  });
  const { container } = render(
    <InlineChannelConfigurationCard agentId="source" sessionId="work" questionId="question" channelType="feishu"
      question="连接飞书？" onAnswer={onAnswer} />,
  );
  await screen.findByText('我的助理');
  expect(container.textContent).not.toContain('My Assistant');
});

it('v3 w3: the role configuration card names the default assistant 我的助理, not the stored English name', async () => {
  api.getSessionRoleConfiguration.mockResolvedValue({
    state: 'ready', target_agent_id: 'assistant', target_agent_name: 'My Assistant', role_description: '帮我整理资料',
    role_revision: 'a'.repeat(64), receipt_ref: 'recorded-review',
  });
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <InlineRoleConfigurationCard agentId="source" sessionId="work" questionId="question" question="确认职责？" onAnswer={onAnswer} />
    </QueryClientProvider>,
  );
  await screen.findByText('我的助理');
  expect(container.textContent).not.toContain('My Assistant');
});

it('D9: the MCP connect card names the default assistant 我的助理 in the line saying who cannot see the value', async () => {
  api.getSessionMcpConfiguration.mockResolvedValue({
    state: 'waiting', target_agent_id: 'assistant', target_agent_name: 'My Assistant', server: { id: 'server', name: '文档', host: 'docs.example.test' },
    authorization: 'required', usage: { enabled: true, default_tool_mode: 'auto', always_load: false }, revision: 'revision', usable_tool_count: 1, can_authorize: false,
  });
  const { container } = render(<InlineMcpConfigurationCard agentId="source" sessionId="work" questionId="question" onAnswer={onAnswer} />);
  await screen.findByText('这个账号用来连 docs.example.test，我的助理看不到它的值。');
  expect(container.textContent).not.toContain('My Assistant');
});
