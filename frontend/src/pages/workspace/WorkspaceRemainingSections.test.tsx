import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import WorkspaceApprovalsSection from './WorkspaceApprovalsSection';
import WorkspaceAuditSection from './WorkspaceAuditSection';
import WorkspaceInvitesSection from './WorkspaceInvitesSection';
import WorkspaceOrgSection from './WorkspaceOrgSection';
import WorkspaceQuotasSection from './WorkspaceQuotasSection';
import WorkspaceSkillsSection from './WorkspaceSkillsSection';
import WorkspaceToolsSection from './WorkspaceToolsSection';
import WorkspaceUsersSection from './WorkspaceUsersSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
      if (typeof fallbackOrOptions === 'string') {
        return fallbackOrOptions.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(options?.[name] ?? ''));
      }
      if (key === 'enterprise.audit.records') {
        return `records:${(fallbackOrOptions as Record<string, unknown> | undefined)?.count ?? options?.count ?? 0}`;
      }
      return key.split('.').pop() ?? key;
    },
  }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    const key = String(queryKey[0]);
    if (key === 'users') return { data: [] };
    if (key === 'approvals') {
      return {
        data: [
          {
            id: 'approval-1',
            action_type: 'workspace.command.escalation',
            agent_id: 'agent-12345678',
            agent_name: 'Deploy Bot',
            created_at: '2026-03-27T09:00:00Z',
            status: 'pending',
            details: {
              reason: 'Release the verified frontend build.',
              command: 'railway up --service frontend',
              requested_by: 'user-internal-123',
              execution_envelope: { bearer_token: 'secret-token' },
            },
          },
          {
            id: 'approval-2',
            action_type: 'local_agent.execute',
            agent_id: 'agent-12345678',
            agent_name: 'Deploy Bot',
            created_at: '2026-03-27T09:05:00Z',
            status: 'approved',
            tool_name: 'write_file',
            execution_status: 'succeeded',
            execution_receipt: { continuation_status: 'needs_reconciliation' },
          },
        ],
      };
    }
    if (key === 'audit-logs') {
      return {
        data: [
          {
            id: 'audit-person',
            action: 'user:offboarded',
            created_at: '2026-03-27T08:00:00Z',
            agent_id: null,
            user_id: 'user-87654321',
            details: { status: 'completed' },
          },
          {
            id: 'audit-1',
            action: 'schedule_tick',
            created_at: '2026-03-27T09:00:00Z',
            agent_id: 'agent-12345678',
            agent_name: 'Schedule assistant',
            details: {
              status: 'completed',
              job_id: 'job-private',
              session_id: 'session-private',
              reason: 'customer recovery note',
              issues: ['customer-private-error'],
              api_key: 'secret-key',
              agent_name: 'Private Employee Agent',
            },
          },
        ],
      };
    }
    if (key === 'security-audit-events') {
      return {
        data: {
          items: [
            {
              id: 'security-audit-1',
              event_type: 'llm_model.test_completed',
              severity: 'info',
              actor_type: 'user',
              actor_id: 'user-1',
              tenant_id: 'tenant-1',
              resource_type: 'llm_model',
              resource_id: 'model-12345678',
              action: 'test_llm_model_completed',
              details: {
                provider: 'zhipu',
                model: 'glm-5.3',
                success: true,
                probe_id: 'probe-safe',
                user_agent: 'private-user-agent',
                execution_identity_label: 'Private Employee',
              },
              created_at: '2026-03-27T09:01:00Z',
            },
          ],
          total: 1,
          page: 1,
          page_size: 200,
        },
      };
    }
    if (key === 'org-departments') {
      return {
        data: [
          { id: 'dept-1', name: 'Engineering', parent_id: null, member_count: 1 },
        ],
      };
    }
    if (key === 'org-members') {
      return {
        data: [
          { id: 'member-1', name: 'Alice', title: 'Engineer', department_path: 'Engineering', email: 'alice@example.com' },
        ],
      };
    }
    if (key === 'feishu-runtime-status') {
      return {
        data: {
          ok: true,
          scope: 'global',
          message: 'Feishu CLI is ready.',
          cli_enabled: true,
          cli_available: true,
          cli_bin: 'lark-cli',
          cardkit_dependency_ready: true,
          cardkit_verified: false,
          cardkit_last_error: 'missing scope',
          cardkit_probe_supported: true,
          cardkit_ready: true,
          tenant_channel_configured: true,
          docs_read_ready: true,
          base_tasks_ready: true,
        },
      };
    }
    return { data: null };
  },
  useMutation: () => ({
    mutate: vi.fn(),
  }),
  useQueryClient: () => ({
    invalidateQueries: vi.fn(),
  }),
}));

vi.mock('../../components/FileBrowser', () => ({
  default: ({ title }: { title?: string }) => <div>{title || 'File Browser Mock'}</div>,
}));

vi.mock('../UserManagement', () => ({
  default: () => <div>User Management Mock</div>,
}));

vi.mock('../InvitationCodes', () => ({
  default: () => <div>Invitation Codes Mock</div>,
}));

describe('Workspace remaining sections', () => {
  it('renders the approvals and audit sections as standalone workspace modules', () => {
    const approvalsMarkup = renderToStaticMarkup(
      <WorkspaceApprovalsSection selectedTenantId="tenant-1" />,
    );
    const auditMarkup = renderToStaticMarkup(
      <WorkspaceAuditSection selectedTenantId="tenant-1" />,
    );

    expect(approvalsMarkup).toContain('Run one workspace command');
    expect(approvalsMarkup).toContain('Release the verified frontend build.');
    expect(approvalsMarkup).toContain('Send work to a connected local employee');
    expect(approvalsMarkup).toContain('Succeeded');
    expect(approvalsMarkup).toContain('Continuation needs attention');
    expect(approvalsMarkup).not.toContain('workspace.command.escalation');
    expect(approvalsMarkup).not.toContain('local_agent.execute');
    expect(approvalsMarkup).not.toContain('user-internal-123');
    expect(approvalsMarkup).not.toContain('secret-token');
    expect(approvalsMarkup).not.toContain('execution_envelope');
    expect(auditMarkup).toContain('Scheduled task check');
    expect(auditMarkup).toContain('Schedule assistant');
    expect(auditMarkup).toContain('Model test');
    expect(auditMarkup).toContain('glm-5.3');
    expect(auditMarkup).toContain('Completed');
    expect(auditMarkup).toContain('records:3');
    expect(auditMarkup).toContain('Member offboarded');
    expect(auditMarkup).not.toMatch(/schedule_tick|test_llm_model_completed|llm_model.test_completed|probe_id=|user:offboarded|user-876/);
    expect(auditMarkup).not.toContain('job-private');
    expect(auditMarkup).not.toContain('session-private');
    expect(auditMarkup).not.toContain('customer recovery note');
    expect(auditMarkup).not.toContain('customer-private-error');
    expect(auditMarkup).not.toContain('secret-key');
    expect(auditMarkup).not.toContain('Private Employee');
    expect(auditMarkup).not.toContain('private-user-agent');
  });

  it('renders the org, quotas, and tools sections outside of EnterpriseSettings', () => {
    const orgMarkup = renderToStaticMarkup(
      <WorkspaceOrgSection selectedTenantId="tenant-1" />,
    );
    const quotasMarkup = renderToStaticMarkup(<WorkspaceQuotasSection />);
    const toolsMarkup = renderToStaticMarkup(
      <WorkspaceToolsSection selectedTenantId="tenant-1" />,
    );

    expect(orgMarkup).toContain('Engineering');
    expect(orgMarkup).toContain('Feishu Runtime Status');
    expect(orgMarkup).toContain('Base / Tasks');
    expect(orgMarkup).toContain('CardKit Dependencies');
    expect(orgMarkup).toContain('CardKit Verified');
    expect(quotasMarkup).toContain('Employee Token Quotas');
    expect(quotasMarkup).not.toContain('minHeartbeatInterval');
    expect(quotasMarkup).toContain('defaultMaxTriggers');
    // v3 w2: plain connection tab labels replacing Extensions & Add-ons / MCP Servers (admin-s5)
    expect(toolsMarkup).toContain('Available connections');
    expect(toolsMarkup).toContain('Connected services');
    expect(toolsMarkup).not.toContain('Plugins');
    expect(toolsMarkup).not.toContain('Feishu Runtime Status');
  });

  it('renders users, invitations, and skills as independent workspace sections', () => {
    const usersMarkup = renderToStaticMarkup(
      <WorkspaceUsersSection selectedTenantId="tenant-1" />,
    );
    const invitesMarkup = renderToStaticMarkup(<WorkspaceInvitesSection />);
    const skillsMarkup = renderToStaticMarkup(<WorkspaceSkillsSection />);

    expect(usersMarkup).toContain('User Management Mock');
    expect(invitesMarkup).toContain('Invitation Codes Mock');
    expect(skillsMarkup).toContain('Skill Registry');
    expect(skillsMarkup).toContain('Skill Files');
  });
});
