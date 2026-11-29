// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ThreadItem } from '../../api/domains/threadItems.generated';
import DetailedRecordDrawer, { openDetailedRecord, recordRows, stepSource } from './DetailedRecordDrawer';
import FailureFollowUp, { isFailureCard, stepsDoneBefore } from './FailureFollowUp';
import type { AgentChatMessage } from './chatRuntime';

const translate = (_key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  return (typeof fallback === 'string' ? fallback : _key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'en' } }) }));

afterEach(cleanup);

const call = (id: string, toolName: string, toolArgs: Record<string, unknown>, extra: Partial<AgentChatMessage> = {}) =>
  ({ role: 'tool_call', id, content: '', toolName, toolArgs, toolStatus: 'done', timestamp: '2026-11-29T09:18:02', ...extra }) as AgentChatMessage;
const user = { role: 'user', id: 'u', content: 'go' } as AgentChatMessage;
const timeline = [
  user,
  call('c1', 'read_file', { path: 'uploads/sales.csv' }, { toolMeta: { kind: 'runtime_step', durationMs: 200, status: 'done' } as never }),
  call('c2', 'run_python', { code: 'print(1)', description: 'sum by region' }, { toolMeta: { kind: 'runtime_step', durationMs: 3100, status: 'failed' } as never }),
];

describe('v3 detailed record', () => {
  it('turns tool calls into rows with source, duration and result', () => {
    const rows = recordRows(timeline);
    expect(rows.map((row) => [row.tool, row.source, row.durationMs, row.state])).toEqual([
      ['read_file', 'uploads/sales.csv', 200, 'ok'], ['run_python', 'print(1)', 3100, 'bad']]);
    expect(stepSource({ blob: 'x'.repeat(300) }).length).toBeLessThanOrEqual(111);
    expect(stepSource(undefined)).toBe('');
  });

  it('opens over the page on request, lists the steps, and closes with Escape', () => {
    render(<DetailedRecordDrawer messages={timeline} sessionId="s1" />);
    expect(screen.queryByTestId('detailed-record-drawer')).toBeNull();
    act(() => openDetailedRecord());
    const drawer = screen.getByRole('dialog', { name: 'Detailed record' });
    expect(drawer.querySelectorAll('.v3c-raw li')).toHaveLength(2);
    expect(drawer.textContent).toContain('uploads/sales.csv');
    expect(drawer.textContent).toContain('0.2 s');
    expect(drawer.querySelector('[data-state="bad"] .s')?.textContent).toBe('✗');
    expect(drawer.textContent).toContain('2 steps');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('detailed-record-drawer')).toBeNull();
  });

  it('says so when there is nothing to list', () => {
    render(<DetailedRecordDrawer messages={[user]} />);
    act(() => openDetailedRecord());
    expect(screen.getByText('This conversation has no recorded steps yet.')).toBeTruthy();
  });
});

describe('v3 failure card follow-up', () => {
  const failure = (code: string, retryable = false) => ({
    id: 'f', sequence: 1, item_type: 'error', event_type: 'runtime_failure', item_status: 'failed', audience: 'user', content: '', user_summary: '',
    item_data: { code, retryable }, metadata: {},
  }) as unknown as ThreadItem;

  it('counts the steps finished since the member last wrote', () => {
    expect(stepsDoneBefore([...timeline, { role: 'event', content: '' } as AgentChatMessage], 3)).toBe(1);
    expect(stepsDoneBefore([user], 1)).toBe(0);
  });

  it('states what was done, whether the member must act, and opens the record', () => {
    const open = vi.fn();
    window.addEventListener('hc:detailed-record', open);
    render(<FailureFollowUp item={failure('model_missing')} stepsDone={2} />);
    expect(screen.getByTestId('failure-follow-up').textContent).toContain('2 steps were finished');
    expect(screen.getByTestId('failure-follow-up').textContent).toContain('Needs you');
    fireEvent.click(screen.getByTestId('failure-open-record'));
    expect(open).toHaveBeenCalledTimes(1);
    window.removeEventListener('hc:detailed-record', open);
  });

  // v3: the card no longer says "nothing changed" when no step finished: the step that failed may have had effects, and the card cannot know.
  it('tells a retryable stop that nothing is required and, with no finished step, says only that', () => {
    render(<FailureFollowUp item={failure('retryable', true)} stepsDone={0} />);
    expect(screen.getByTestId('failure-follow-up').textContent).toContain('No step was finished');
    expect(screen.getByTestId('failure-follow-up').textContent).not.toContain('changed');
    expect(screen.getByTestId('failure-follow-up').textContent).toContain('you can try again');
  });

  it('only decorates runtime failures', () => {
    expect(isFailureCard(failure('x'))).toBe(true);
    expect(isFailureCard({ ...failure('x'), event_type: 'something_else' } as unknown as ThreadItem)).toBe(false);
    const { container } = render(<FailureFollowUp item={{ ...failure('x'), item_type: 'warning' } as unknown as ThreadItem} stepsDone={1} />);
    expect(container.innerHTML).toBe('');
  });
});
