// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import type { Agent } from '../../types';
import { WorkspaceBusinessTeams } from './WorkspaceBusinessTeams';

const mocks = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), assistantGet: vi.fn() }));
vi.mock('../../api/domains/businessTeams', () => ({
  businessTeamsApi: {
    list: mocks.list, read: mocks.read, create: vi.fn(), install: vi.fn(), update: vi.fn(),
    memberCandidates: vi.fn(async () => ({ tenant_id: 'tenant-1', people: [] })),
    leadCandidates: vi.fn(async () => ({ tenant_id: 'tenant-1', people: [] })),
    addMember: vi.fn(), updateMember: vi.fn(), shareAgent: vi.fn(), unshareAgent: vi.fn(),
  },
}));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: mocks.assistantGet } }));
vi.mock('../../api/domains/chat', () => ({ chatApi: { createSession: vi.fn() } }));
vi.mock('../../api/domains/enterprise', () => ({ enterpriseApi: { listApprovals: vi.fn(), resolveApproval: vi.fn() } }));
const signedIn = { id: 'user-1', role: 'member', tenant_id: 'tenant-1', department_id: null, display_name: 'Avery' };
vi.mock('../../stores', () => ({
  useAuthStore: Object.assign(
    (selector?: (state: { user: typeof signedIn }) => unknown) => (selector ? selector({ user: signedIn }) : { user: signedIn }),
    { getState: () => ({ user: signedIn }) },
  ),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

// The platform default assistant is stored as "My Assistant": the viewer's own, and a colleague's on the team.
const ownAssistant = {
  id: 'own-assistant', name: 'My Assistant', role_description: "The user's assistant", status: 'idle',
  creator_id: 'user-1', owner_user_id: 'user-1', is_owner: true, access_level: 'manage',
  tokens_used_today: 0, tokens_used_month: 0, heartbeat_enabled: false, heartbeat_interval_minutes: 30,
  heartbeat_active_hours: '09:00-18:00', created_at: '2026-10-16T00:00:00Z',
} as unknown as Agent;

const team = {
  id: 'team-1', tenant_id: 'tenant-1', name: 'Delivery', status: 'active', department_name: 'Research',
  created_by_display_name: 'Avery', my_role: 'lead', can_manage: true, member_count: 1, active_registered_count: 1,
  private_sessions: true, affiliations: [],
  members: [{
    id: 'membership-1', role: 'lead', status: 'active', registered: true, authority: true, display_name: 'Avery',
    email: 'avery@example.test', user_id: 'user-1', org_member_id: null, joined_at: '2026-10-16T00:00:00Z', left_at: null,
  }],
  home_employees: [
    { id: 'own-assistant', name: 'My Assistant' },
    { id: 'other-assistant', name: 'My Assistant' },
    { id: 'analyst', name: 'Analyst' },
  ],
};

async function openTeam() {
  mocks.list.mockResolvedValue({ tenant_id: 'tenant-1', caller: { can_create: false }, teams: [team] });
  mocks.read.mockResolvedValue(team);
  mocks.assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'own-assistant' } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><WorkspaceBusinessTeams agents={[ownAssistant]} /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole('button', { name: /Delivery/ }));
  await screen.findByText('归属本团队的员工');
  // The viewer's assistant id arrives with the binding request; the name settles once it has.
  await screen.findAllByText('我的助理');
  return view;
}

it('v3 w3: the team employee list reads a stored "My Assistant" as 我的助理 for the viewer, a neutral 助理 for another, and keeps real names', async () => {
  const { container } = await openTeam();
  const names = Array.from(container.querySelectorAll('.business-team-employees strong')).map((el) => el.textContent);
  expect(names).toEqual(['我的助理', '助理', 'Analyst']);
  expect(container.textContent).not.toContain('My Assistant');
});

it('v3 w3: the share form lists the viewer\'s assistant as 我的助理 and says so in its confirmation line', async () => {
  const { container } = await openTeam();
  const select = container.querySelector('#business-team-employee') as HTMLSelectElement;
  expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['员工', '我的助理']);
  fireEvent.change(select, { target: { value: 'own-assistant' } });
  expect(screen.getByText('Delivery 的成员获得 我的助理 的使用权限。所有权不变，已有对话仍然私有。')).toBeTruthy();
  expect(container.textContent).not.toContain('My Assistant');
});
