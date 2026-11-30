// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThreadItemRenderer } from '../session-workbench/ThreadItemRenderer';
import type { ThreadItem } from '../../api/domains/threadItems.generated';
import { useAuthStore } from '../../stores';
import InlineApprovalCard from './InlineApprovalCard';
import SessionPermissionActions from './SessionPermissionActions';
import type { SessionPermissionRequest } from './chatRuntime';

const translate = (_key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  return (typeof fallback === 'string' ? fallback : _key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'en' } }) }));
const api = vi.hoisted(() => ({ getApproval: vi.fn(), resolveApproval: vi.fn() }));
vi.mock('../../api/domains/chat', () => ({ chatApi: api }));

afterEach(() => { cleanup(); vi.clearAllMocks(); useAuthStore.setState({ user: null }); });

const decision = (action: string, extra: Record<string, unknown> = {}) => ({
  id: 'd1', sequence: 3, item_type: 'approval_decision', event_type: 'permission_resolved', item_status: 'succeeded',
  audience: 'user', content: '', user_summary: '', created_at: '2026-11-29T14:02:00',
  item_data: { permission_request_id: 'p1', action, ...extra },
}) as unknown as ThreadItem;

describe('v3 permission receipt', () => {
  it('turns an allowed decision into one past-tense line that opens to what was decided', () => {
    render(<ThreadItemRenderer item={decision('allow_once')} />);
    const receipt = document.querySelector('details.v3c-receipt-fold') as HTMLDetailsElement;
    expect(receipt).toBeTruthy();
    expect(receipt.open).toBe(false);
    // v3 w3: the label states the decision, so the time part is only the clock
    expect(receipt.querySelector('summary')?.textContent).toBe('Step approved· 14:02');
    expect(receipt.querySelector('summary')?.textContent).not.toContain('You approved');
    expect(receipt.querySelector('.v3c-receipt-body')?.textContent).toContain('Allowed once');
    expect(receipt.classList.contains('is-no')).toBe(false);
  });

  it('marks a declined decision and says nothing was changed', () => {
    render(<ThreadItemRenderer item={decision('deny')} />);
    const receipt = document.querySelector('details.v3c-receipt-fold') as HTMLElement;
    expect(receipt.classList.contains('is-no')).toBe(true);
    // v3 fix: nobody is named when the decider is unknown.
    expect(receipt.textContent).toContain('Declined at 14:02');
    expect(receipt.textContent).not.toContain('You declined');
    expect(receipt.textContent).toContain('Nothing was changed');
  });

  it('does not claim the viewer decided when another approver did, and keeps a plain line without a time', () => {
    const other = decision('allow_session', { approver_id: 'someone-else' });
    const withoutTime = { ...other, created_at: null } as unknown as ThreadItem;
    render(<ThreadItemRenderer item={withoutTime} />);
    // v3 w3 (ask): was Allowed · for this session; the scope is on the fold's scope line (see ApprovalWords.w3.test.tsx).
    expect(document.querySelector('summary')?.textContent).toContain('Step approved');
    expect(document.querySelector('summary')?.textContent).not.toContain(' at ');
  });
});

describe('v3 permission receipt says you only for the viewer', () => {
  const summary = () => document.querySelector('details.v3c-receipt-fold summary')?.textContent || '';

  it('writes you when the approver is the viewer', () => {
    useAuthStore.setState({ user: { id: 'viewer-1' } as never });
    render(<ThreadItemRenderer item={decision('allow_once', { approver_id: 'viewer-1' })} />);
    // v3 w3: the label states the decision, so the time part is only the clock
    expect(summary()).toBe('Step approved· 14:02');
  });

  it('names nobody when the approver is someone else, or is not in the view', () => {
    useAuthStore.setState({ user: { id: 'viewer-1' } as never });
    const { unmount } = render(<ThreadItemRenderer item={decision('allow_once', { approver_id: 'someone-else' })} />);
    // v3 w3: the label states the decision, so the time part is only the clock
    expect(summary()).toBe('Step approved· 14:02');
    expect(summary()).not.toContain('You approved');
    unmount();
    // The member's view has no approver_id at all (backend thread_items clears it): the viewer is not assumed.
    render(<ThreadItemRenderer item={decision('deny')} />);
    expect(summary()).toBe('Not done· Declined at 14:02');
    expect(summary()).not.toContain('You declined');
  });

  it('keeps you for a decline the viewer made', () => {
    useAuthStore.setState({ user: { id: 'viewer-1' } as never });
    render(<ThreadItemRenderer item={decision('deny', { approver_id: 'viewer-1' })} />);
    // v3 w3: the label states the decision, so the time part is only the clock
    expect(summary()).toBe('Not done · you chose Hold off· 14:02');
  });
});

describe('v3 permission card actions', () => {
  const request = { permission_request_id: 'p1', arguments: { content: 'hello' } } as unknown as SessionPermissionRequest;

  it('leads with the primary choice, keeps the other two, and says why it asks', () => {
    const resolve = vi.fn();
    render(<SessionPermissionActions permissionRequest={request} onResolveSessionPermission={resolve} showArgumentDetails={false}
      t={translate as never} />);
    const buttons = screen.getAllByRole('button');
    // v3 w3 (ask): a request with no tool name gets the neutral set (was Allow once / Allow for this session / Deny).
    expect(buttons.map((button) => button.textContent)).toEqual(['Approve this step', 'Approve; this conversation will not ask again about this same step', 'Hold off']);
    expect(buttons[0].className).toContain('btn-primary');
    expect(buttons[1].className).toContain('btn-secondary');
    expect(screen.getByText(/Why we ask/)).toBeTruthy();
    fireEvent.click(buttons[2]);
    expect(resolve).toHaveBeenCalledWith(request, 'deny');
  });
});

describe('v3 company approval card', () => {
  const renderCard = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <InlineApprovalCard agentId="a" sessionId="s" approvalId="x" /></QueryClientProvider>);

  it('asks while waiting: names the request, offers approve and reject, says why', async () => {
    api.getApproval.mockResolvedValue({ id: 'x', status: 'pending', execution_status: 'pending', can_resolve: true,
      action_type: 'agent.message.send', details: { reason: 'Send the first task' } });
    renderCard();
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy();
    expect(document.querySelector('.v3c-ask')).toBeTruthy();
    expect(screen.getByText(/Why we ask/)).toBeTruthy();
    expect(document.querySelector('details.v3c-receipt-fold')).toBeNull();
  });

  it('collapses a decision to one receipt line that still holds the exact request', async () => {
    api.getApproval.mockResolvedValue({ id: 'x', status: 'approved', execution_status: 'succeeded', tool_name: 'send_email', can_resolve: false,
      resolved_at: '2026-11-29T14:02:00', details: { reason: 'Send the first task' } });
    renderCard();
    expect(await screen.findByText('Succeeded')).toBeTruthy();
    const receipt = document.querySelector('details.v3c-receipt-fold') as HTMLDetailsElement;
    expect(receipt.open).toBe(false);
    // v3 fix: resolved_by is missing here, so the receipt does not claim the viewer decided.
    expect(receipt.querySelector('summary')?.textContent).toContain('Approved at 14:02');
    expect(receipt.querySelector('summary')?.textContent).not.toContain('You approved');
    expect(receipt.querySelector('.v3c-receipt-body')?.textContent).toContain('Company approval');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('writes you only when the decider is the viewer', async () => {
    useAuthStore.setState({ user: { id: 'viewer-1' } as never });
    api.getApproval.mockResolvedValue({ id: 'x', status: 'approved', execution_status: 'succeeded', tool_name: 'send_email', can_resolve: false,
      resolved_at: '2026-11-29T14:02:00', resolved_by: 'viewer-1', details: { reason: 'Send the first task' } });
    const { unmount } = renderCard();
    await screen.findByText('Succeeded');
    expect(document.querySelector('details.v3c-receipt-fold summary')?.textContent).toContain('You approved at 14:02');
    unmount();
    api.getApproval.mockResolvedValue({ id: 'x', status: 'approved', execution_status: 'succeeded', tool_name: 'send_email', can_resolve: false,
      resolved_at: '2026-11-29T14:02:00', resolved_by: 'someone-else', details: { reason: 'Send the first task' } });
    renderCard();
    await screen.findByText('Succeeded');
    expect(document.querySelector('details.v3c-receipt-fold summary')?.textContent).toContain('Approved at 14:02');
    expect(document.querySelector('details.v3c-receipt-fold summary')?.textContent).not.toContain('You approved');
  });

  it('shows only the clock when the company approval label itself states Approved or Rejected', async () => {
    useAuthStore.setState({ user: { id: 'viewer-1' } as never });
    api.getApproval.mockResolvedValue({ id: 'x', status: 'approved', can_resolve: false,
      resolved_at: '2026-11-29T14:02:00', resolved_by: 'viewer-1', details: { reason: 'Send the first task' } });
    const { unmount } = renderCard();
    await screen.findByText('Approved');
    expect(document.querySelector('details.v3c-receipt-fold summary')?.textContent).toBe('Approved· 14:02');
    unmount();
    api.getApproval.mockResolvedValue({ id: 'x', status: 'rejected', can_resolve: false,
      resolved_at: '2026-11-29T14:02:00', resolved_by: 'viewer-1', details: { reason: 'Send the first task' } });
    renderCard();
    await screen.findByText('Rejected');
    expect(document.querySelector('details.v3c-receipt-fold summary')?.textContent).toBe('Rejected· 14:02');
  });

  it('keeps the waiting card when one poll fails: buttons wait and the retry note shows until the next poll works', async () => {
    const pending = { id: 'x', status: 'pending', execution_status: 'pending', can_resolve: true, action_type: 'agent.message.send',
      details: { reason: 'Send the first task' } };
    api.getApproval.mockResolvedValue(pending);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><InlineApprovalCard agentId="a" sessionId="s" approvalId="x" /></QueryClientProvider>);
    expect((await screen.findByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(false);

    api.getApproval.mockRejectedValueOnce(new Error('network'));
    await act(async () => { await client.refetchQueries({ queryKey: ['session-approval'] }); });
    expect(await screen.findByText('Approval status could not load.')).toBeTruthy();
    // Still the waiting card, not a receipt, and it cannot be decided on stale data.
    expect(document.querySelector('.v3c-ask')).toBeTruthy();
    expect(document.querySelector('details.v3c-receipt-fold')).toBeNull();
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Reject' }) as HTMLButtonElement).disabled).toBe(true);

    // The next poll works: the note goes and the buttons come back.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('Approval status could not load.')).toBeNull());
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(false);
    expect(document.querySelector('.v3c-ask')).toBeTruthy();
  });

  it('opens by itself when the execution failed, because it needs a look', async () => {
    api.getApproval.mockResolvedValue({ id: 'x', status: 'approved', execution_status: 'failed', tool_name: 'send_email', can_resolve: false });
    renderCard();
    await screen.findByText('Failed');
    expect((document.querySelector('details.v3c-receipt-fold') as HTMLDetailsElement).open).toBe(true);
  });
});
