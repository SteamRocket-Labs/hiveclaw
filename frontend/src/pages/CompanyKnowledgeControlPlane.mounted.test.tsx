// @vitest-environment jsdom
//
// Mounted-query tests for the real CompanyKnowledgeControlPlane page: a real
// QueryClient drives the page while only the API domain boundaries are mocked.
// These tests prove that (1) the access audience selector exposes the exact
// backend-supported `role:platform_admin` key through an explicit operator
// action (no bypass, no automatic grant), and (2) a successful grant or revoke
// makes the mounted review queue and the selected review workspace refetch and
// change without a page reload.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  CompanyKnowledgeAccessRule,
  CompanyKnowledgeReview,
  CompanyKnowledgeReviewWorkspace,
} from '../api/domains/companyKnowledge';
import { companyKnowledgeApi } from '../api/domains/companyKnowledge';
import { agentApi } from '../api/domains/agents';
import { enterpriseApi } from '../api/domains/enterprise';
import '../i18n';

vi.mock('../api/domains/companyKnowledge', () => ({
  companyKnowledgeApi: {
    listIntakes: vi.fn(),
    listSourceContracts: vi.fn(),
    listCompanyImportJobs: vi.fn(),
    getCompanyImportPreview: vi.fn(),
    listLegacyCandidates: vi.fn(),
    listReviews: vi.fn(),
    getReviewWorkspace: vi.fn(),
    listAccessRules: vi.fn(),
    listIdentityOptions: vi.fn(),
    grantAccess: vi.fn(),
    revokeAccess: vi.fn(),
    listPublicationLifecycle: vi.fn(),
    getOntologyStatus: vi.fn(),
    submitLegacy: vi.fn(),
    retryIntake: vi.fn(),
    materializeReview: vi.fn(),
    decideReview: vi.fn(),
    publishReview: vi.fn(),
    recoverAnalysis: vi.fn(),
    uploadCompanyImportFile: vi.fn(),
    createSourceContract: vi.fn(),
    retryCompanyImportJob: vi.fn(),
    cancelCompanyImportJob: vi.fn(),
    createProposalFromImport: vi.fn(),
  },
}));

vi.mock('../api/domains/agents', () => ({
  agentApi: { list: vi.fn() },
}));

vi.mock('../api/domains/enterprise', () => ({
  enterpriseApi: { getOrgMembers: vi.fn() },
}));

import CompanyKnowledgeControlPlane from './CompanyKnowledgeControlPlane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.mocked(companyKnowledgeApi);

const reviewA: CompanyKnowledgeReview = {
  reviewKey: 'review-1',
  title: 'Employee Handbook',
  status: 'submitted',
  kind: 'personal',
  area: 'policies',
  sensitivity: 'personal_data',
  risk: 'normal',
  reason: 'Owner submitted a reviewed policy.',
  createdBy: 'company_member',
  stateVersion: 2,
  needsMaterialization: false,
  materialized: true,
  updatedAt: '2026-07-24T00:00:00Z',
};

const reviewB: CompanyKnowledgeReview = {
  ...reviewA,
  reviewKey: 'review-2',
  title: 'Security Runbook',
  stateVersion: 1,
};

const platformRule: CompanyKnowledgeAccessRule = {
  permissionKey: 'permission-1',
  audience: 'Platform administrators',
  resource: 'All Company Knowledge',
  capabilities: ['find_and_read'],
  effect: 'allow',
  sensitivity: 'personal_data',
  active: true,
  expiresAt: null,
};

let queuedReviews: CompanyKnowledgeReview[] = [];
let accessRules: CompanyKnowledgeAccessRule[] = [];
let workspaceMarker = 'workspace-snapshot-v1';

function workspaceFor(review: CompanyKnowledgeReview, marker: string): CompanyKnowledgeReviewWorkspace {
  return {
    ...review,
    expectedCandidateHash: 'candidate-hash',
    evidenceRefs: [],
    candidateTitle: review.title,
    candidateMarkdown: 'Reviewed content.',
    reason: marker,
    analysis: { job: { id: 'analysis', status: 'completed', error_code: null, can_retry: false, model_execution: 'not_in_progress' },
      override: null, can_override: false, candidate_hash: 'analysis-hash', candidate: {
        entities: [], assertions: [], links: [], covered_source_refs: ['company-evidence://reference'],
        unresolved_conflicts: [], resolved_conflicts: [], duplicate_candidates: [], unresolved_questions: [],
      } },
  };
}

function renderPlane() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <CompanyKnowledgeControlPlane />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  queuedReviews = [reviewA];
  accessRules = [];
  workspaceMarker = 'workspace-snapshot-v1';
  api.listIntakes.mockResolvedValue([]);
  api.listSourceContracts.mockResolvedValue([]);
  api.listCompanyImportJobs.mockResolvedValue([]);
  api.listLegacyCandidates.mockResolvedValue({ candidates: [], excludedSymlinkCount: 0 });
  api.listReviews.mockImplementation(() => Promise.resolve(queuedReviews));
  api.getReviewWorkspace.mockImplementation((review: CompanyKnowledgeReview) =>
    Promise.resolve(workspaceFor(review, workspaceMarker)),
  );
  api.listAccessRules.mockImplementation(() => Promise.resolve(accessRules));
  api.listIdentityOptions.mockResolvedValue({ grantable_users: [], visible_unlinked: [] });
  api.grantAccess.mockResolvedValue(undefined);
  api.revokeAccess.mockResolvedValue(undefined);
  vi.mocked(agentApi.list).mockResolvedValue([]);
  vi.mocked(enterpriseApi.getOrgMembers).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe('Company Knowledge control plane — mounted authority views', () => {
  it('exposes the exact role:platform_admin audience and a successful grant refreshes the mounted review queue and selected workspace', async () => {
    renderPlane();

    // v3: Pending Review is the default tab (admin-s6) with a CountBadge; clicking Review opens the memory-s5 detail view.
    await screen.findByText('Employee Handbook');
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    await screen.findByRole('heading', { name: 'Employee Handbook' });
    await screen.findByText('workspace-snapshot-v1');
    const reviewCallsBeforeGrant = api.listReviews.mock.calls.length;

    // v3: Back to Pending Review then switch to Who Can See (Access) tab.
    fireEvent.click(screen.getByRole('button', { name: /Back to pending/i }));
    fireEvent.click(screen.getByRole('tab', { name: 'Who Can See' }));
    const platformOption = (await screen.findByRole('option', {
      name: 'Platform administrators',
    })) as HTMLOptionElement;
    const audienceSelect = platformOption.closest('select');
    expect(audienceSelect).not.toBeNull();
    expect(api.grantAccess).not.toHaveBeenCalled();

    fireEvent.change(audienceSelect as HTMLSelectElement, { target: { value: platformOption.value } });
    // Server-side effect of the upcoming grant: the review queue gains an item
    // and the selected workspace snapshot advances.
    queuedReviews = [reviewA, reviewB];
    workspaceMarker = 'workspace-snapshot-v2';
    fireEvent.click(screen.getByRole('button', { name: 'Save access rule' }));

    await waitFor(() => expect(api.grantAccess).toHaveBeenCalledTimes(1));
    expect(api.grantAccess.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        audience: expect.objectContaining({ kind: 'role', key: 'role:platform_admin' }),
      }),
    );

    // The mounted review queue and the still-selected workspace refetch in
    // place, without any reload.
    await waitFor(() => expect(api.listReviews.mock.calls.length).toBeGreaterThan(reviewCallsBeforeGrant));
    await waitFor(() => expect(api.getReviewWorkspace.mock.calls.length).toBeGreaterThan(1));

    // Back on the review lane the mounted views already show the new truth.
    fireEvent.click(screen.getByRole('tab', { name: /Pending Review/i }));
    await screen.findByText('Security Runbook');
    fireEvent.click(screen.getAllByRole('button', { name: 'Review' })[0]!);
    await screen.findByText('workspace-snapshot-v2');
    expect(screen.queryByText('workspace-snapshot-v1')).toBeNull();
  });

  it('a successful revoke refreshes the mounted review queue and clears the selected workspace', async () => {
    accessRules = [platformRule];
    renderPlane();

    // v3: Pending Review is default; click Review to open workspace detail.
    await screen.findByText('Employee Handbook');
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    await screen.findByRole('heading', { name: 'Employee Handbook' });
    await screen.findByText('workspace-snapshot-v1');

    fireEvent.click(screen.getByRole('button', { name: /Back to pending/i }));
    fireEvent.click(screen.getByRole('tab', { name: 'Who Can See' }));
    await screen.findByRole('button', { name: 'Remove access' });
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Re-scoping review authority' },
    });

    // Server-side effect of the upcoming revoke: the submitted review is no
    // longer authorized for this operator.
    queuedReviews = [];
    fireEvent.click(screen.getByRole('button', { name: 'Remove access' }));

    await waitFor(() =>
      expect(api.revokeAccess).toHaveBeenCalledWith('permission-1', 'Re-scoping review authority'),
    );
    await waitFor(() => expect(api.listReviews).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.getReviewWorkspace).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('tab', { name: /Pending Review/i }));
    // v3 w2: plain review-empty copy replacing authorized review items / 已授权审核条目 (admin-s6)
    await screen.findByText('No company knowledge is waiting for review.');
    // v3 fix: admin-s6 displays the review queue as a full-width list and opens memory-s5 detail
    // only after clicking Review, so an empty queue has no side-by-side "Select an item..." pane.
    expect(screen.queryByText('Employee Handbook')).toBeNull();
  });

  it('grants an authenticated user id and keeps an unregistered directory person visible but unselectable', async () => {
    api.listIdentityOptions.mockResolvedValue({
      grantable_users: [{ user_id: 'user-real', label: 'Ada' }],
      visible_unlinked: [{ org_member_id: 'member-pat', label: 'Unregistered Pat', reason: 'unregistered' }],
    });
    renderPlane();

    // v3: Who Can See replaces Access tab button.
    fireEvent.click(screen.getByRole('tab', { name: 'Who Can See' }));
    const ada = (await screen.findByRole('option', { name: 'Ada' })) as HTMLOptionElement;
    expect(screen.queryByRole('option', { name: 'Unregistered Pat' })).toBeNull();
    expect(screen.getByText('Unregistered Pat')).toBeTruthy();
    expect(screen.getAllByText(/authenticated account/i).length).toBeGreaterThan(0);

    fireEvent.change(ada.closest('select') as HTMLSelectElement, { target: { value: ada.value } });
    fireEvent.click(screen.getByRole('button', { name: 'Save access rule' }));

    await waitFor(() => expect(api.grantAccess).toHaveBeenCalledTimes(1));
    expect(api.grantAccess.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        audience: expect.objectContaining({ kind: 'user', key: 'user-real' }),
      }),
    );
  });
});

it('keeps an unknown analysis read-only until an explicit authorized exception is recorded', async () => {
  let current = workspaceFor(reviewA, 'analysis-held');
  current = { ...current, analysis: {
    job: { id: 'analysis-held', status: 'held', error_code: 'company_analysis_provider_execution_unknown', can_retry: false, model_execution: 'unknown' },
    candidate: null, candidate_hash: null, override: null, can_override: true,
  } };
  api.getReviewWorkspace.mockImplementation(async () => current);
  api.recoverAnalysis.mockImplementation(async (_workspace, reason) => {
    current = { ...current, stateVersion: current.stateVersion + 1, analysis: { ...current.analysis!,
      override: { reason: reason! }, can_override: false } };
  });
  renderPlane();
  // v3: Pending Review is default; click Review to open workspace detail.
  await screen.findByText('Employee Handbook');
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  await screen.findByText(/The model request has an unknown outcome/);
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh analysis' }));
  await waitFor(() => expect(api.getReviewWorkspace.mock.calls.length).toBeGreaterThan(1));
  expect(api.recoverAnalysis).not.toHaveBeenCalled();
  const confirm = screen.getByRole('button', { name: 'Record exception and allow review' }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Reason for skipping analysis'), { target: { value: 'Reviewed complete original evidence manually' } });
  fireEvent.click(confirm);
  await waitFor(() => expect(api.recoverAnalysis).toHaveBeenCalledTimes(1));
  expect(api.recoverAnalysis.mock.calls[0]).toEqual([
    expect.objectContaining({ reviewKey: reviewA.reviewKey, stateVersion: reviewA.stateVersion }),
    'Reviewed complete original evidence manually',
  ]);
  await screen.findByRole('button', { name: 'Approve' });
  await screen.findByText(/The original may be published; graph projection remains skipped/);
  expect(api.decideReview).not.toHaveBeenCalled();
});

it('v3 fix items 1, 9, 11: aligns pending count, formats queue time locally, explains disabled decision buttons, and restores ontology error-retry', async () => {
  const { formatLibraryDate } = await import('./personal-knowledge/libraryHelpers');
  queuedReviews = [
    { ...reviewA, status: 'submitted', updatedAt: '2026-07-24T00:00:00Z' },
    { ...reviewB, reviewKey: 'review-approved', title: 'Approved Policy', status: 'approved' },
    { ...reviewB, reviewKey: 'review-changes', title: 'Needs Edit Policy', status: 'changes_requested' },
  ];
  api.listPublicationLifecycle.mockResolvedValue([]);
  api.getOntologyStatus
    .mockRejectedValueOnce(new Error('ontology unavailable'))
    .mockResolvedValueOnce({
      engineStatus: 'available',
      installedPacks: [],
      releases: [],
    });

  const { container } = renderPlane();
  await screen.findByText('Employee Handbook');

  // Item 1: pending badge counts submitted + in_review + approved + publish_failed (2, excluding changes_requested)
  const pendingTab = screen.getByRole('tab', { name: /Pending Review/i });
  expect(pendingTab.querySelector('.ui-count-badge')?.textContent).toBe('2');

  // Item 11a: queue time uses formatLibraryDate in local time, not raw sliced ISO string
  const timeEl = container.querySelector('time[dateTime="2026-07-24T00:00:00Z"]');
  expect(timeEl?.textContent).toBe(formatLibraryDate('2026-07-24T00:00:00Z'));
  expect(container.textContent).not.toContain('2026-07-24 00:00');

  // Item 9 / v3-fix2 item 1: reason required for Approve/Request changes/Reject with copy matching actual button labels
  fireEvent.click(screen.getAllByRole('button', { name: 'Review' })[0]!);
  await screen.findByRole('heading', { name: 'Employee Handbook' });
  // v3 fix: match actual button label Reject (companyKnowledge.reject)
  const reasonBox = screen.getByPlaceholderText(/required for approve, request changes, and reject/i);
  expect(reasonBox).toBeTruthy();
  const reasonHint = screen.getByTestId('review-reason-required-hint');
  expect(reasonHint.textContent).toMatch(/Approve.*Request changes.*Reject/);
  expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Request changes' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Reject' }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.change(reasonBox, { target: { value: 'Verified policy accuracy' } });
  expect(screen.queryByTestId('review-reason-required-hint')).toBeNull();
  expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(false);

  // Item 11b: ontology failure shows error-and-retry state on Published tab
  fireEvent.click(screen.getByRole('button', { name: /Back to pending/i }));
  fireEvent.click(screen.getByRole('tab', { name: 'Published' }));
  await screen.findByRole('heading', { name: 'Company model status' });
  const retryBtn = await screen.findByRole('button', { name: 'Try Again' });
  fireEvent.click(retryBtn);
  await waitFor(() => expect(api.getOntologyStatus).toHaveBeenCalledTimes(2));

  const zh = (await import('../i18n/zh.json')).default;
  const en = (await import('../i18n/en.json')).default;
  // v3 fix: align placeholder and hint with actual button labels 批准/要求修改/拒绝 (companyKnowledge.approve/requestChanges/reject)
  expect(zh.v3Admin.knowledge.decisionReasonPlaceholder).toBe('写一句理由（批准、要求修改、拒绝都要写）');
  expect(zh.v3Admin.knowledge.decisionReasonHint).toBe('请先填写理由，再点击批准、要求修改或拒绝。');
  expect(en.v3Admin.knowledge.decisionReasonPlaceholder).toBe('Add a short reason (required for Approve, Request changes, and Reject)');
  expect(en.v3Admin.knowledge.decisionReasonHint).toBe('Enter a reason first to enable Approve, Request changes, or Reject.');
});
