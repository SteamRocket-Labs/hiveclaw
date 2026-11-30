// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import WorkspaceApprovalsSection from './WorkspaceApprovalsSection';

const { list, resolve, grant, revoke } = vi.hoisted(() => ({ list: vi.fn(), resolve: vi.fn(), grant: vi.fn(), revoke: vi.fn() }));
vi.mock('../../api/domains/enterprise', () => ({ enterpriseApi: { listApprovals: list, resolveApproval: resolve,
  grantApprovalReviewer: grant, revokeApprovalReviewer: revoke } }));
vi.mock('../../stores', () => ({ useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: 'lead' } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }) }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const pending = { id: 'approval', agent_id: 'employee', agent_name: 'Analyst', status: 'pending',
  action_type: 'workspace.file.write', tool_name: 'write_file', details: { path: 'report.md' },
  created_at: '2026-10-18T00:00:00Z' };

it('reviews only the selected team and keeps a denied decision recoverable', async () => {
  list.mockResolvedValue([pending]);
  resolve.mockRejectedValue(new Error('authority revoked'));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <WorkspaceApprovalsSection selectedTenantId="company" businessTeamId="team" />
  </QueryClientProvider>);
  expect(await screen.findByText('report.md')).toBeTruthy();
  expect(list).toHaveBeenCalledWith('company', 'team');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(resolve).toHaveBeenCalledWith('approval', { action: 'approve' });
  expect(screen.getByText('report.md')).toBeTruthy();
  list.mockResolvedValue([]);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(screen.queryByText('report.md')).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  client.clear();
});

it('does not retain another team list while a new team loads', async () => {
  list.mockImplementation((_company, team) => team === 'first' ? Promise.resolve([pending]) : new Promise(() => {}));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const surface = (team: string) => <QueryClientProvider client={client}>
    <WorkspaceApprovalsSection selectedTenantId="company" businessTeamId={team} />
  </QueryClientProvider>;
  const view = render(surface('first'));
  expect(await screen.findByText('report.md')).toBeTruthy();
  view.rerender(surface('second'));
  expect(screen.queryByText('report.md')).toBeNull();
  await waitFor(() => expect(list).toHaveBeenCalledWith('company', 'second'));
  client.clear();
});

it('lets the owner authorize and remove a reviewer for this exact approval', async () => {
  const reviewers = [{ user_id: 'lead', name: 'Blair', grant_id: null as string | null }];
  list.mockResolvedValue([{ ...pending, team_reviewers: reviewers }]);
  grant.mockImplementation(async () => {
    list.mockResolvedValue([{ ...pending, team_reviewers: [{ ...reviewers[0], grant_id: 'grant' }] }]);
    return { id: 'grant', revoked: false };
  });
  revoke.mockImplementation(async () => { list.mockResolvedValue([{ ...pending, team_reviewers: reviewers }]); });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <WorkspaceApprovalsSection selectedTenantId="company" businessTeamId="team" />
  </QueryClientProvider>);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Team reviewer' }), { target: { value: 'lead' } });
  fireEvent.click(screen.getByRole('button', { name: 'Authorize for this approval' }));
  await waitFor(() => expect(grant).toHaveBeenCalledWith('approval', { user_id: 'lead', request_id: expect.any(String) }));
  fireEvent.click(await screen.findByRole('button', { name: /Remove authorization/ }));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('approval', 'grant'));
  expect(await screen.findByRole('combobox', { name: 'Team reviewer' })).toBeTruthy();
  client.clear();
});

it('v3 fix: uses non-danger secondary v3 Button for Reject and invalidates admin-pending-counts on resolve', async () => {
  list.mockResolvedValue([pending]);
  resolve.mockResolvedValue({ status: 'rejected' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
  render(<QueryClientProvider client={client}>
    <WorkspaceApprovalsSection selectedTenantId="company" />
  </QueryClientProvider>);
  const rejectBtn = await screen.findByRole('button', { name: 'Reject' });
  expect(rejectBtn.className).not.toContain('btn-danger');
  expect(rejectBtn.className).toContain('btn-secondary');
  fireEvent.click(rejectBtn);
  await waitFor(() => expect(resolve).toHaveBeenCalledWith('approval', { action: 'reject' }));
  expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-pending-counts'] });
  client.clear();
});

it('v3 w3: a pending row the server flags expired stays listed as history with no Confirm or Reject', async () => {
  // GET /enterprise/approvals returns `expired: true` for a pending row past its deadline or the age cap; the nav number does not count it.
  list.mockResolvedValue([pending, { ...pending, id: 'stale', details: { path: 'old.md' }, expired: true }]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <WorkspaceApprovalsSection selectedTenantId="company" />
  </QueryClientProvider>);
  expect(await screen.findByText('report.md')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Confirm' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Reject' })).toHaveLength(1);
  expect(screen.getByText('Expired')).toBeTruthy();
  expect(screen.queryByText('old.md')).toBeNull();
  client.clear();
});

it('v3 w3: a tool row past its deadline keeps Confirm, Reject and the ask-again notice but offers no reviewer authorization, a row inside its deadline still does', async () => {
  // grant_approval_reviewer refuses a row already past its deadline (409), so the control would only ever fail there.
  const reviewers = [{ user_id: 'lead', name: 'Blair', grant_id: null as string | null }];
  const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
  list.mockResolvedValue([
    { ...pending, id: 'late', details: { path: 'late.md' }, created_at: minutes(-45), expires_at: minutes(-15), team_reviewers: reviewers },
    { ...pending, id: 'fresh', details: { path: 'fresh.md' }, created_at: minutes(-5), expires_at: minutes(25), team_reviewers: reviewers },
  ]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <WorkspaceApprovalsSection selectedTenantId="company" businessTeamId="team" />
  </QueryClientProvider>);
  const card = async (path: string) => {
    const found = (await screen.findByText(path)).closest('.card') as HTMLElement | null;
    if (!found) throw new Error(`no card for ${path}`);
    return found;
  };
  const late = await card('late.md');
  const fresh = await card('fresh.md');

  // The late row is still decided: both buttons and the one-line notice stay.
  expect(within(late).getByRole('button', { name: 'Confirm' })).toBeTruthy();
  expect(within(late).getByRole('button', { name: 'Reject' })).toBeTruthy();
  expect(within(late).getByText(/past its time limit/)).toBeTruthy();
  // But a reviewer cannot be authorized on it any more.
  expect(within(late).queryByRole('combobox', { name: 'Team reviewer' })).toBeNull();
  expect(within(late).queryByRole('button', { name: 'Authorize for this approval' })).toBeNull();

  // A row inside its deadline offers the control and no notice.
  expect(within(fresh).getByRole('combobox', { name: 'Team reviewer' })).toBeTruthy();
  expect(within(fresh).getByRole('button', { name: 'Authorize for this approval' })).toBeTruthy();
  expect(within(fresh).queryByText(/past its time limit/)).toBeNull();
  client.clear();
});
