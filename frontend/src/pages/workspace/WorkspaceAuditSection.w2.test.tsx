// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import WorkspaceAuditSection from './WorkspaceAuditSection';

const mocks = vi.hoisted(() => ({
  logs: vi.fn(),
  users: vi.fn(),
  security: vi.fn(),
}));

vi.mock('../../api/domains/enterprise', () => ({
  enterpriseApi: {
    getAuditLogs: mocks.logs,
    getSecurityAuditEvents: mocks.security,
  },
}));
vi.mock('../../api/domains/users', () => ({ usersApi: { list: mocks.users } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WorkspaceAuditSection actors and action labels (v3 w2 item 5)', () => {
  it('labels system/background events as 系统 and preserves 未知成员 only for truly unknown user IDs', async () => {
    mocks.users.mockResolvedValue([
      { id: 'admin-1', display_name: 'test123admin', email: 'admin@example.com' },
    ]);
    mocks.logs.mockResolvedValue([
      {
        id: 'hb-1',
        user_id: null,
        agent_id: 'bot-1',
        agent_name: '[E2E] 第二十一轮助手',
        action: 'heartbeat_fire',
        created_at: '2026-11-29T10:28:46Z',
        details: {},
      },
      {
        id: 'deleted-actor-1',
        user_id: 'deleted-user-99',
        agent_id: 'bot-1',
        agent_name: '[E2E] 第二十一轮助手',
        action: 'agent.owner_action_policy.updated',
        created_at: '2026-11-29T10:20:00Z',
        details: {},
      },
    ]);
    mocks.security.mockResolvedValue({
      items: [
        {
          // backend/app/tools/governance_resolver.py:383-392: actor_type 'system' (actor_id even carries an employee id).
          id: 'sec-sys-1',
          event_type: 'governance_hook.malformed',
          actor_type: 'system',
          actor_id: 'bot-1',
          action: 'governance_hook_skipped',
          created_at: '2026-11-29T10:25:00Z',
          details: {},
        },
      ],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <WorkspaceAuditSection selectedTenantId="tenant-1" />
      </QueryClientProvider>,
    );

    await screen.findByText('定期工作');
    const rows = Array.from(container.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(3);

    // Row 0: heartbeat_fire (null user_id) -> 系统, NOT 未知成员
    expect(rows[0]!.textContent).toContain('系统');
    expect(rows[0]!.textContent).not.toContain('未知成员');

    // Row 1: a genuine system writer (actor_type 'system', no actor_id) -> 系统, never 未知成员
    expect(rows[1]!.textContent).toContain('系统');
    expect(rows[1]!.textContent).not.toContain('未知成员');
    expect(rows[1]!.textContent).not.toContain('操作记录');

    // Row 2: non-empty unknown user_id -> stays 未知成员, action has plain label
    expect(rows[2]!.textContent).toContain('未知成员');
    expect(rows[2]!.textContent).toContain('修改行动边界');
  });

  it('names the digital employee for rows its own runtime wrote (actor_type agent), never 未知成员', async () => {
    mocks.users.mockResolvedValue([{ id: 'admin-1', display_name: 'test123admin', email: 'admin@example.com' }]);
    mocks.logs.mockResolvedValue([
      {
        id: 'hb-1',
        user_id: null,
        agent_id: 'bot-1',
        agent_name: '[E2E] 第二十一轮助手',
        action: 'heartbeat_fire',
        created_at: '2026-11-29T10:28:46Z',
        details: {},
      },
    ]);
    mocks.security.mockResolvedValue({
      items: [
        {
          // backend/app/services/dream_runtime.py:179-186: actor_type 'agent', actor_id = the employee id.
          id: 'sec-agent-1',
          event_type: 'memory.dream_queued',
          severity: 'info',
          actor_type: 'agent',
          actor_id: 'bot-1',
          action: 'enqueue_dream_runtime_task',
          resource_type: 'runtime_task',
          resource_id: 'task-1',
          created_at: '2026-11-29T10:25:00Z',
          details: { dream_mode: 'light' },
        },
        {
          // backend/app/tools/governance.py:1783-1787: capability.denied, same actor shape, an employee this page has no name for.
          id: 'sec-agent-2',
          event_type: 'capability.denied',
          severity: 'warn',
          actor_type: 'agent',
          actor_id: 'bot-unseen',
          action: 'capability_denied',
          resource_type: 'tool',
          resource_id: null,
          created_at: '2026-11-29T10:20:00Z',
          details: { tool: 'send_email', capability: 'external_send' },
        },
      ],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <WorkspaceAuditSection selectedTenantId="tenant-1" />
      </QueryClientProvider>,
    );

    await screen.findByText('定期工作');
    const rows = Array.from(container.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(3);

    // The employee's own name when the page already has it (the heartbeat row carries agent_name for bot-1).
    expect(rows[1]!.textContent).toContain('操作人：[E2E] 第二十一轮助手');
    expect(rows[1]!.textContent).not.toContain('未知');
    expect(rows[1]!.textContent).not.toContain('系统');

    // An employee the page cannot name reads 数字员工, not 未知成员 and not a repeated 未知数字员工 line.
    expect(rows[2]!.textContent).toContain('操作人：数字员工');
    expect(rows[2]!.textContent).not.toContain('未知');
    expect(rows[2]!.textContent).not.toContain('系统');
  });

  it('maps real backend audit action codes and security event types to plain Chinese labels while falling back safely for unknown codes', async () => {
    mocks.users.mockResolvedValue([
      { id: 'admin-1', display_name: 'test123admin', email: 'admin@example.com' },
    ]);
    mocks.logs.mockResolvedValue([
      { id: 'a1', user_id: 'admin-1', action: 'mcp.metadata.reviewed', created_at: '2026-11-29T10:34:00Z', details: {} },
      { id: 'a2', user_id: 'admin-1', action: 'trigger_fired', created_at: '2026-11-29T10:33:00Z', details: {} },
      { id: 'a3', user_id: 'admin-1', action: 'brand_new_future_action', created_at: '2026-11-29T10:32:00Z', details: {} },
    ]);
    mocks.security.mockResolvedValue({
      items: [
        {
          id: 's1',
          event_type: 'session.scoped_business_admin_access',
          actor_type: 'user',
          actor_id: 'admin-1',
          action: 'chat_session_collection:read',
          created_at: '2026-11-29T10:35:00Z',
          details: {},
        },
        {
          id: 's2',
          event_type: 'agent.created',
          actor_type: 'user',
          actor_id: 'admin-1',
          action: 'create_agent',
          created_at: '2026-11-29T10:34:30Z',
          details: {},
        },
        {
          id: 's3',
          event_type: 'llm_model.updated',
          actor_type: 'user',
          actor_id: 'admin-1',
          action: 'update_llm_model',
          created_at: '2026-11-29T10:34:20Z',
          details: {},
        },
        {
          id: 's4',
          event_type: 'approval.resolved',
          actor_type: 'user',
          actor_id: 'admin-1',
          action: 'approve',
          created_at: '2026-11-29T10:34:10Z',
          details: {},
        },
      ],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <WorkspaceAuditSection selectedTenantId="tenant-1" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('查看对话记录')).toBeTruthy();
    expect(screen.getByText('新建数字员工')).toBeTruthy();
    expect(screen.getByText('修改模型配置')).toBeTruthy();
    expect(screen.getByText('处理审批请求')).toBeTruthy();
    expect(screen.getByText('审核连接能力')).toBeTruthy();
    expect(screen.getByText('运行定时任务')).toBeTruthy();
    // Only the genuinely unknown future action falls back to 操作记录
    expect(screen.getAllByText('操作记录')).toHaveLength(1);
    expect(container.textContent).not.toContain('brand_new_future_action');
    expect(container.textContent).not.toContain('chat_session_collection:read');
  });
});
