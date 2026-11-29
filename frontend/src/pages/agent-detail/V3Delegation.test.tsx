// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import DelegationCard, { isDelegationCardMessage } from './DelegationCard';
import type { AgentChatMessage } from './chatRuntime';

const translate = (_key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  return (typeof fallback === 'string' ? fallback : _key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'en' } }) }));
afterEach(cleanup);

const delegation = (state: 'in_progress' | 'done' | 'not_done', extra: Partial<AgentChatMessage> = {}) => ({
  role: 'tool_call', content: '', toolName: 'delegate_to_agent', toolArgs: { agent_name: 'Data Check', agent_id: 'a-1' },
  toolMemberSummary: { kind: 'delegation', state, taskId: 't1' }, ...extra,
}) as AgentChatMessage;

describe('v3 delegation card', () => {
  it('only picks delegations that carry a member summary', () => {
    expect(isDelegationCardMessage(delegation('done'))).toBe(true);
    expect(isDelegationCardMessage({ ...delegation('done'), toolMemberSummary: undefined })).toBe(false);
    expect(isDelegationCardMessage({ ...delegation('done'), toolName: 'read_file' })).toBe(false);
  });

  it('shows who, what they are doing, and a working pill', () => {
    render(<DelegationCard message={delegation('in_progress')} />);
    const card = screen.getByTestId('delegation-card');
    expect(card.dataset.state).toBe('run');
    expect(card.textContent).toContain('Data Check');
    expect(card.textContent).toContain('The colleague is working');
    expect(screen.getByText('Working')).toBeTruthy();
  });

  it('marks a finished review done', () => {
    render(<DelegationCard message={delegation('done')} />);
    expect(screen.getByText('Done')).toBeTruthy();
    expect(screen.queryByTestId('delegation-retry')).toBeNull();
  });

  it('offers to ask again only when the colleague did not finish and the member may write', () => {
    const retry = vi.fn();
    const { rerender } = render(<DelegationCard message={delegation('not_done')} />);
    expect(screen.queryByTestId('delegation-retry')).toBeNull();
    rerender(<DelegationCard message={delegation('not_done')} onRetry={retry} />);
    expect(screen.getByTestId('delegation-card').textContent).toContain('did not finish');
    fireEvent.click(screen.getByTestId('delegation-retry'));
    expect(retry).toHaveBeenCalledWith('Data Check');
  });

  it('falls back to a generic name when the call carries none', () => {
    render(<DelegationCard message={delegation('done', { toolArgs: {} })} />);
    expect(screen.getByTestId('delegation-card').textContent).toContain('A colleague');
  });
});
