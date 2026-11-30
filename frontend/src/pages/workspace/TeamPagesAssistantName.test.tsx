// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import TeamBusinessTasks from './TeamBusinessTasks';
import TeamRuntimeBudgets from './TeamRuntimeBudgets';

const mocks = vi.hoisted(() => ({ runs: vi.fn(), tasks: vi.fn(), assistantGet: vi.fn() }));
vi.mock('../../api/domains/runtimeBudgets', () => ({ runtimeBudgetApi: { listTeamRuns: mocks.runs } }));
vi.mock('../../api/domains/teamTasks', () => ({ teamTasksApi: { list: mocks.tasks } }));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: mocks.assistantGet } }));
vi.mock('../../stores', () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: 'member', tenant_id: 'tenant', role: 'member' } }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

// Rows as the team endpoints return them: the platform default assistant is stored as "My Assistant".
const OWN = { agent_id: 'own-assistant', agent_name: 'My Assistant' };
const OTHER = { agent_id: 'other-assistant', agent_name: 'My Assistant' };

function mount(component: React.ReactNode) {
  mocks.assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'own-assistant' } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{component}</QueryClientProvider>);
}

it('v3 w3: the team budget list reads the stored "My Assistant" as 我的助理 for the viewer and a neutral 助理 for others', async () => {
  const usage = { tokens: { used: 0, reserved: 0 } };
  const limits = { max_tokens: 10 };
  mocks.runs.mockResolvedValue({
    runs: [
      { id: 'run-1', ...OWN, status: 'running', user_status: 'running', approval_episode_id: null, limits, usage, increase_requests: [] },
      { id: 'run-2', ...OTHER, status: 'running', user_status: 'running', approval_episode_id: null, limits, usage, increase_requests: [] },
    ],
    next_offset: null,
  });
  const { container } = mount(<TeamRuntimeBudgets teamId="team" tenantId="tenant" />);
  await screen.findByText('我的助理');
  expect(screen.getAllByText('助理')).toHaveLength(1);
  expect(container.textContent).not.toContain('My Assistant');
});

it('v3 w3: the team task list reads the stored "My Assistant" as 我的助理 for the viewer', async () => {
  mocks.tasks.mockResolvedValue({
    tasks: [{ id: 'task-1', ...OWN, title: '周报', description: null, status: 'doing', priority: 'normal', can_handover: false,
      responsible_name: '李雷', created_by_name: '韩梅梅', work_context: null }],
    assignees: [],
  });
  const { container } = mount(<TeamBusinessTasks teamId="team" scopeKey="tenant:member" />);
  await screen.findByText(/我的助理 · /);
  expect(container.textContent).not.toContain('My Assistant');
});
