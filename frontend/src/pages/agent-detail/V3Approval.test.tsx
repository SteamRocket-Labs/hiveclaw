// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThreadItemRenderer } from '../session-workbench/ThreadItemRenderer';
import type { ThreadItem } from '../../api/domains/threadItems.generated';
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

afterEach(() => { cleanup(); vi.clearAllMocks(); });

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
    expect(receipt.querySelector('summary')?.textContent).toContain('Allowed · this time');
    expect(receipt.querySelector('summary')?.textContent).toContain('You approved at 14:02');
    expect(receipt.querySelector('.v3c-receipt-body')?.textContent).toContain('Allowed once');
    expect(receipt.classList.contains('is-no')).toBe(false);
  });

  it('marks a declined decision and says nothing was changed', () => {
    render(<ThreadItemRenderer item={decision('deny')} />);
    const receipt = document.querySelector('details.v3c-receipt-fold') as HTMLElement;
    expect(receipt.classList.contains('is-no')).toBe(true);
    expect(receipt.textContent).toContain('You declined at 14:02');
    expect(receipt.textContent).toContain('Nothing was changed');
  });

  it('does not claim the viewer decided when another approver did, and keeps a plain line without a time', () => {
    const other = decision('allow_session', { approver_id: 'someone-else' });
    const withoutTime = { ...other, created_at: null } as unknown as ThreadItem;
    render(<ThreadItemRenderer item={withoutTime} />);
    expect(document.querySelector('summary')?.textContent).toContain('Allowed · for this session');
    expect(document.querySelector('summary')?.textContent).not.toContain(' at ');
  });
});

describe('v3 permission card actions', () => {
  const request = { permission_request_id: 'p1', arguments: { content: 'hello' } } as unknown as SessionPermissionRequest;

  it('leads with the primary choice, keeps the other two, and says why it asks', () => {
    const resolve = vi.fn();
    render(<SessionPermissionActions permissionRequest={request} onResolveSessionPermission={resolve} showArgumentDetails={false}
      t={translate as never} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['Allow once', 'Allow for this session', 'Deny']);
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
    expect(receipt.querySelector('summary')?.textContent).toContain('You approved at 14:02');
    expect(receipt.querySelector('.v3c-receipt-body')?.textContent).toContain('Company approval');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('opens by itself when the execution failed, because it needs a look', async () => {
    api.getApproval.mockResolvedValue({ id: 'x', status: 'approved', execution_status: 'failed', tool_name: 'send_email', can_resolve: false });
    renderCard();
    await screen.findByText('Failed');
    expect((document.querySelector('details.v3c-receipt-fold') as HTMLDetailsElement).open).toBe(true);
  });
});
