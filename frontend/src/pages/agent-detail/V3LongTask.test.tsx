// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { autonomyApi } from '../../api/domains/autonomy';
import ChatWorkLedgerDock from './ChatWorkLedgerDock';

const translate = (_key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  return (typeof fallback === 'string' ? fallback : _key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'en' } }) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const ledger = (statuses: string[]) => ({
  schema: 'agent_work_ledger_view.v1', session_id: 's', status: 'running',
  todo_items: statuses.map((status, index) => ({ id: String(index + 1), title: `step ${index + 1}`, status, required: false })),
}) as never;
const mount = (live: boolean) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
  <ChatWorkLedgerDock agentId="a" sessionId="s" live={live} /></QueryClientProvider>);

describe('v3 long task card', () => {
  it('marks done, now and todo steps and tells the member they can go and do something else', async () => {
    vi.spyOn(autonomyApi, 'getSessionWorkLedger').mockResolvedValue(ledger(['completed', 'in_progress', 'pending']));
    mount(true);
    await screen.findByText('step 2');
    expect(document.querySelectorAll('.v3c-plan-ic.is-done')).toHaveLength(1);
    expect(document.querySelectorAll('.v3c-plan-dot.is-now')).toHaveLength(1);
    expect(document.querySelectorAll('.v3c-plan-dot.is-todo')).toHaveLength(1);
    expect(screen.getByText(/You can go and do something else/)).toBeTruthy();
  });

  it('drops the leave line once every step is done', async () => {
    vi.spyOn(autonomyApi, 'getSessionWorkLedger').mockResolvedValue(ledger(['completed', 'completed']));
    mount(true);
    await screen.findByText('step 2');
    expect(screen.queryByText(/You can go and do something else/)).toBeNull();
  });
});

describe('v3 long task card names what a step waits for', () => {
  const withBlockers = (items: Array<{ id: string; title: string; status: string; blockedBy?: string[] }>) => ({
    schema: 'agent_work_ledger_view.v1', session_id: 's', status: 'running',
    todo_items: items.map((item) => ({ required: false, ...item })),
  }) as never;

  it('says which unfinished step it waits for, in that step\'s own words, never "blocked by #2"', async () => {
    vi.spyOn(autonomyApi, 'getSessionWorkLedger').mockResolvedValue(withBlockers([
      { id: '1', title: 'find the weekly data', status: 'completed' },
      { id: '2', title: 'work out the week-on-week change', status: 'in_progress' },
      { id: '3', title: 'write the report', status: 'pending', blockedBy: ['1', '2'] },
    ]));
    mount(true);
    await screen.findByText('write the report');
    // The finished step (1) is not waited for; the one still running (2) is.
    expect(screen.getByText('Waiting for work out the week-on-week change')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/blocked by|#\d/);
  });

  it('says "an earlier step" for a step the list does not hold, and nothing once every blocker is done', async () => {
    vi.spyOn(autonomyApi, 'getSessionWorkLedger').mockResolvedValue(withBlockers([
      { id: '1', title: 'find the weekly data', status: 'completed' },
      { id: '2', title: 'check the numbers', status: 'pending', blockedBy: ['9'] },
      { id: '3', title: 'write the report', status: 'pending', blockedBy: ['1'] },
    ]));
    mount(true);
    await screen.findByText('write the report');
    expect(screen.getAllByText(/Waiting for/)).toHaveLength(1);
    expect(screen.getByText('Waiting for an earlier step')).toBeTruthy();
  });
});

