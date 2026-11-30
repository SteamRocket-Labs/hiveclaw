import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'org_admin' }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string, values?: Record<string, unknown>) => {
      if (!fallback) return _key;
      return fallback.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values?.[name] ?? ''));
    },
  }),
}));

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, className }: any) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

vi.mock('../../stores', () => ({
  useAuthStore: (selector?: any) => {
    const state = { user: { id: 'admin-1', role: auth.role, tenant_id: 'tenant-1' } };
    return typeof selector === 'function' ? selector(state) : state;
  },
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: vi.fn(),
  }),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    if (String(queryKey[0]) === 'hr-agent') {
      return {
        data: { id: 'hr-agent-1', name: '__system_hr__', status: 'running' },
        isLoading: false,
        error: null,
      };
    }
    if (String(queryKey[0]) === 'agents') {
      return {
        data: [
          {
            id: 'hr-agent-1',
            name: '__system_hr__',
            role_description: 'System HR',
            status: 'running',
            creator_id: 'admin-1',
            owner_user_id: 'admin-1',
            created_at: '2026-06-20T00:00:00Z',
            agent_type: 'native',
          },
          {
            id: 'inactive-employee', name: 'Resting analyst', status: 'stopped',
            creator_id: 'admin-1', owner_user_id: 'owner-2', deactivated_at: '2026-11-06T00:00:00Z',
          },
          {
            id: 'agent-1',
            name: 'AI Product Manager',
            role_description: 'Product analysis',
            status: 'idle',
            creator_id: 'admin-1',
            owner_user_id: 'owner-2',
            primary_model_id: 'unknown-model-id',
            created_at: '2026-06-20T00:00:00Z',
            agent_type: 'native',
          },
        ],
        isLoading: false,
        error: null,
      };
    }
    if (String(queryKey[0]) === 'llm-models') {
      return {
        data: [
          { id: 'model-default', provider: 'minimax', model: 'MiniMax-M3', label: 'MiniMax M3', enabled: true, is_default: true },
        ],
        isLoading: false,
        error: null,
      };
    }
    if (String(queryKey[0]) === 'users') {
      return {
        data: [
          {
            id: 'admin-1',
            username: 'admin',
            display_name: 'Company Admin',
            email: 'admin@example.com',
            role: 'org_admin',
            is_active: true,
            tokens_used_today: 0,
            tokens_used_month: 0,
            tokens_used_total: 0,
            agents_count: 1,
          },
          {
            id: 'owner-2',
            username: 'owner',
            display_name: 'Agent Owner',
            email: 'owner@example.com',
            role: 'member',
            is_active: true,
            tokens_used_today: 0,
            tokens_used_month: 0,
            tokens_used_total: 0,
            agents_count: 1,
          },
        ],
        isLoading: false,
        error: null,
      };
    }
    if (String(queryKey[0]) === 'agent-permissions') {
      return { data: queryKey[1] === 'inactive-employee'
        ? { scope_type: 'user', scope_names: [{ id: 'allowed-member', name: 'Authorized analyst' }] }
        : { scope_type: 'company', scope_names: [] } };
    }
    if (String(queryKey[0]) === 'agent-retirement-pending') {
      return {
        data: [
          {
            id: 'deactivated-1',
            name: 'Pending Recall Employee',
            remote_work_count: 1,
            local_work_count: 0,
            inactive_requester_work_count: 0,
          },
          {
            id: 'deactivated-2',
            name: 'Settled Employee',
            remote_work_count: 0,
            local_work_count: 0,
            inactive_requester_work_count: 0,
          },
        ],
        isLoading: false,
        error: null,
      };
    }
    return { data: [], isLoading: false, error: null };
  },
  useMutation: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('../../components/AppDialogs', () => ({
  showAppToast: vi.fn(),
  requestAppConfirm: vi.fn(),
}));

import WorkspaceDigitalEmployeesSection from './WorkspaceDigitalEmployeesSection';
import { AGENT_DETAIL_TABS, getAgentDetailHashTab, isSessionWorkbenchRoute } from '../agent-detail/agentDetailPolicy';

describe('WorkspaceDigitalEmployeesSection', () => {
  beforeEach(() => {
    auth.role = 'org_admin';
  });

  it('renders the standalone admin-only digital employee list with guarded deactivate actions', () => {
    const markup = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);

    expect(markup).toContain('Digital Employee Management');
    expect(markup).toContain('AI Product Manager');
    expect(markup).toContain('Agent Owner');
    expect(markup).toContain('href="/agents/agent-1"');
    expect(markup).toContain('Change owner');
    expect(markup).toContain('Deactivate');
    expect(markup).not.toContain('Delete');
    expect(markup).toContain('System protected');
  });

  it('gives every employee name a full-name title so a clipped name can still be read (v3 w2 repair, minor 6)', () => {
    const html = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);
    const names = html.match(/<b class="ws-employees-name"[^>]*>/g) ?? [];
    expect(names.length).toBeGreaterThan(0);
    for (const tag of names) expect(tag).toMatch(/ title="[^"]+"/);
  });

  it('shrinks the row action buttons only at desktop widths, so phones keep full-size tap targets (minor 6)', () => {
    const css = readFileSync(resolve(__dirname, 'WorkspaceDigitalEmployeesSection.css'), 'utf8');
    const rule = css.indexOf('.ws-employees-actions .btn {');
    expect(rule).toBeGreaterThan(-1);
    const before = css.slice(0, rule);
    const mediaStart = before.lastIndexOf('@media (min-width: 761px)');
    expect(mediaStart).toBeGreaterThan(-1);
    const between = before.slice(mediaStart);
    // the media block opened before the rule is still open there: more '{' than '}' since it began
    expect((between.match(/\{/g) ?? []).length - (between.match(/\}/g) ?? []).length).toBeGreaterThan(0);
  });

  it('describes the governed surface as review and deactivate, never review and remove', () => {
    const markup = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);

    expect(markup).toContain('review and deactivate tenant digital employees');
    expect(markup).not.toContain('review and remove');
  });

  it('shows usage scope, lifecycle and owner for active and deactivated employees', () => {
    const markup = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);
    expect(markup).toContain('Who can use it');
    expect(markup).toContain('Everyone in the company');
    expect(markup).toContain('Active');
    // v3 w2: the name cell now also carries the full name as a title attribute, so cut the row at the visible name text.
    const inactive = markup.split('>Resting analyst</b>')[1].split('</tr>')[0];
    expect(inactive).toContain('Agent Owner');
    expect(inactive).toContain('Deactivated');
    expect(inactive).toContain('Restore');
    expect(inactive).toContain('Owner and company administrators');
    expect(inactive).toContain('Authorized analyst');
    expect(inactive).not.toContain('Everyone in the company');
  });

  it('offers retry deactivation only for deactivated rows with unconfirmed outward work, and links to the employee page', () => {
    const markup = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);

    expect(markup).toContain('Pending Recall Employee');
    expect(markup).toContain('Settled Employee');
    expect(markup).toContain('Retry deactivation');
    expect(markup).toContain('href="/agents/deactivated-1"');
    expect(markup).toContain('href="/agents/deactivated-2"');
    const settled = markup.split('Settled Employee')[1].split('</li>')[0];
    expect(settled).not.toContain('Retry deactivation');
  });

  it('states the committed deactivation first in the retirement-pending copy', async () => {
    const en = (await import('../../i18n/en.json')).default;
    const zh = (await import('../../i18n/zh.json')).default;
    // A committed deactivation with unsettled outward work must not read like
    // a failed, retry-looking retirement (G1 round 2 review).
    expect(en.workspace.digitalEmployees.retirementPending.startsWith('Deactivated')).toBe(true);
    expect(zh.workspace.digitalEmployees.retirementPending.startsWith('已停用')).toBe(true);
  });

  it('mounts the same selected-company employee management for a platform administrator (PDEC-013)', () => {
    auth.role = 'platform_admin';

    const markup = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);

    expect(markup).not.toContain('Only company administrators can manage digital employees here.');
    expect(markup).toContain('AI Product Manager');
    expect(markup).toContain('Deactivate');
    expect(markup).toContain('Change owner');
    expect(markup).toContain('System protected');
  });

  it('hidden item 15: gives an admin an entry to a colleague’s conversations that opens the existing admin session browser, and says viewing is audited', () => {
    const markup = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);

    // v3 w2: the name cell now also carries the full name as a title attribute (words slice), so cut the row at the visible name text.
    const active = markup.split('>AI Product Manager</b>')[1].split('</tr>')[0];
    expect(active).toContain('View conversations');
    expect(active).toContain('href="/agents/agent-1?manage=true#chat"');
    expect(active).toContain('href="/agents/agent-1"'); // Detail is unchanged
    const inactive = markup.split('>Resting analyst</b>')[1].split('</tr>')[0];
    expect(inactive).toContain('href="/agents/inactive-employee?manage=true#chat"');
    // the protected system employee has no entry
    const protectedRow = markup.split('href="/agents/hr-agent-1"')[1].split('</tr>')[0];
    expect(protectedRow).not.toContain('View conversations');
    expect(markup).toContain('Viewing is recorded in the audit log.');

    // The link lands on the chat tab in management mode, which is where AgentDetail lists every
    // person's conversations for an administrator (not the personal chat workbench).
    const target = new URL('/agents/agent-1?manage=true#chat', 'http://hive.test');
    expect(getAgentDetailHashTab(target.hash, AGENT_DETAIL_TABS)).toBe('chat');
    expect(isSessionWorkbenchRoute('chat', target.search)).toBe(false);
  });

  it('hidden item 15: platform administrators get the same entry; plain members never see it', () => {
    auth.role = 'platform_admin';
    expect(renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />))
      .toContain('href="/agents/agent-1?manage=true#chat"');

    auth.role = 'member';
    const memberMarkup = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);
    expect(memberMarkup).not.toContain('View conversations');
    expect(memberMarkup).not.toContain('manage=true');
    expect(memberMarkup).not.toContain('recorded in the audit log');
  });

  it('keeps plain members out of the company employee management surface', () => {
    auth.role = 'member';

    const markup = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);

    expect(markup).toContain('Only company administrators can manage digital employees here.');
    expect(markup).not.toContain('AI Product Manager');
    expect(markup).not.toContain('Deactivate');
  });

  it('v3 fix items 8 & 11: shows Company default for empty or unknown primary_model_id and drops false admin-only switch copy', async () => {
    const markup = renderToStaticMarkup(<WorkspaceDigitalEmployeesSection selectedTenantId="tenant-1" />);
    // v3 w2: cut at the visible name text; the same name now also appears first in the title attribute.
    const agentRow = markup.split('>AI Product Manager</b>')[1].split('</tr>')[0];
    expect(agentRow).toContain('Company default');
    expect(agentRow).not.toContain('MiniMax M3');

    const zh = (await import('../../i18n/zh.json')).default;
    expect(zh.v3Admin.employees.companyDefaultModel).toBe('公司默认');
    expect(zh.v3Admin.employees.changeModelDesc).not.toContain('只有管理员可以切换');
  });
});
