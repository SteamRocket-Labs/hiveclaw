// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { InflightBar } from './InflightBar';
import { ShellContext, type InflightItem, type ShellContextValue } from './shellContext';
import { withDelegatedTasks } from './useDelegatedTasks';

vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (_key: string, fallback: string, options?: Record<string, number>) => (
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name) => String(options?.[name] ?? ''))),
}) }));
afterEach(cleanup);

const item = (state: InflightItem['state'], agentId: string, name: string, preview: string): InflightItem => ({
  agentId, agentName: name, isAssistant: false, sessionId: `s-${agentId}`, state, preview, lastMessageAt: null,
});
const items = [
  item('waiting', 'a1', '我的助理', '发到公司广场前确认'),
  item('running', 'a2', '周报助手', '写本周销售周报'),
  item('running', 'a3', '数据核对', '复核合同付款条款'),
];

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}{location.search}{location.hash}</div>;
}

function renderBar(inflight: ShellContextValue['inflight'] | null) {
  const value: ShellContextValue | null = inflight && { rosterEntry: null, openRoster: vi.fn(), inflight };
  return render(
    <MemoryRouter>
      <ShellContext.Provider value={value}>
        <Routes><Route path="*" element={<><InflightBar /><Where /></>} /></Routes>
      </ShellContext.Provider>
    </MemoryRouter>,
  );
}

it('renders nothing when no colleague has work running or waiting (and outside the shell)', () => {
  const none = renderBar({ running: 0, waiting: 0, items: [] });
  expect(none.container.querySelector('.v3-inflight')).toBeNull();
  none.unmount();
  const bare = renderBar(null);
  expect(bare.container.querySelector('.v3-inflight')).toBeNull();
});

it('shows Working N and Waiting for you M, and lists the work across colleagues with the waiting one first', () => {
  renderBar({ running: 2, waiting: 1, items });
  const bar = screen.getByRole('button', { name: /Working 2/ });
  expect(bar.textContent).toContain('Waiting for you 1');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(bar);
  const rows = within(screen.getByRole('dialog', { name: 'In progress' })).getAllByRole('button');
  expect(rows).toHaveLength(3);
  expect(rows[0].textContent).toContain('发到公司广场前确认');
  expect(rows[0].textContent).toContain('Needs your decision');
  expect(rows[1].textContent).toContain('周报助手');
});

it('omits the part that is zero', () => {
  renderBar({ running: 0, waiting: 1, items: [items[0]] });
  const bar = screen.getByRole('button', { name: /Waiting for you 1/ });
  expect(bar.textContent).not.toContain('Working');
});

it('opens the colleague conversation when a row is clicked and closes on Escape', () => {
  renderBar({ running: 2, waiting: 1, items });
  fireEvent.click(screen.getByRole('button', { name: /Working 2/ }));
  fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button')[1]);
  expect(screen.getByTestId('where').textContent).toBe('/agents/a2?session_id=s-a2#chat');
  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /Working 2/ }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

// v3 fix: S5. The list is a dialog: focus goes in when it opens, Escape closes it and focus goes back to the bar.
it('moves focus into the list when it opens, and Escape returns focus to the bar', () => {
  renderBar({ running: 2, waiting: 1, items });
  const bar = screen.getByRole('button', { name: /Working 2/ });
  bar.focus();
  fireEvent.click(bar);
  const dialog = screen.getByRole('dialog', { name: 'In progress' });
  expect(dialog.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(bar);
});

// v3 fix: S5. A long list scrolls inside the popover instead of running off the top of the window.
// jsdom does not lay out, so this reads the rule; the shell e2e checks it in a real browser with many colleagues.
it('caps the list height and scrolls it on its own', () => {
  const css = readFileSync(join(process.cwd(), 'src/pages/layout/InflightBar.css'), 'utf8');
  const block = /\.v3-inflight-pop\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(block).toMatch(/max-height:/);
  expect(block).toMatch(/overflow-y:\s*auto/);
});

// Run 59: a task the open conversation handed to a colleague is a row of its own (name, label, state), and opens the colleague.
const task = (taskId: string, agentId: string, name: string, label: string | null): InflightItem => ({
  agentId, agentName: name, isAssistant: false, sessionId: '', taskId, state: 'running', preview: label, lastMessageAt: null,
});

it('lists one row per handed-off task, two to the same colleague included, and opens the colleague\'s conversation', () => {
  const tasks = [task('t1', 'c1', '周报助手', '写本周销售周报'), task('t2', 'c1', '周报助手', '复核合同付款条款'), task('t3', 'c2', '数据核对', null)];
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  renderBar({ running: 3, waiting: 0, items: tasks });
  fireEvent.click(screen.getByRole('button', { name: /Working 3/ }));
  const rows = within(screen.getByRole('dialog')).getAllByRole('button');
  expect(rows).toHaveLength(3);
  expect(rows[0].textContent).toContain('写本周销售周报');
  expect(rows[0].textContent).toContain('周报助手');
  expect(rows[0].textContent).toContain('Working');
  expect(rows[1].textContent).toContain('复核合同付款条款');
  expect(rows[2].textContent).toContain('数据核对'); // no label: the state word stands in, as for any row without a preview
  expect(errors).not.toHaveBeenCalled(); // no duplicate key for two tasks of one colleague
  errors.mockRestore();
  fireEvent.click(rows[1]);
  expect(screen.getByTestId('where').textContent).toBe('/agents/c1#chat');
});

it('does not navigate from a task row that names no colleague', () => {
  renderBar({ running: 1, waiting: 0, items: [task('t1', '', '', '写本周销售周报')] });
  fireEvent.click(screen.getByRole('button', { name: /Working 1/ }));
  fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button')[0]);
  expect(screen.getByTestId('where').textContent).toBe('/');
});

// The sidebar calls the open conversation running because of its handoffs, so the tasks replace that row; nothing else changes.
it('replaces the open conversation\'s own running row with its tasks, and keeps every other row', () => {
  const open = { agentId: 'a1', sessionId: 's-a1' };
  const own = { ...item('running', 'a1', '我的助理', 'T11-T15 已派出'), isAssistant: true };
  const waiting = { ...item('waiting', 'a1', '我的助理', '发到公司广场前确认'), isAssistant: true };
  const elsewhere = item('running', 'a2', '周报助手', '写本周销售周报');
  const older = { ...item('running', 'a1', '我的助理', '更早的一场'), sessionId: 'an-older-conversation' };
  const tasks = [task('t1', 'c1', '数据核对', '核对'), task('t2', 'c2', '翻译', '翻译')];

  expect(withDelegatedTasks([own, elsewhere], tasks, open)).toEqual([elsewhere, ...tasks]);
  expect(withDelegatedTasks([waiting, elsewhere, older], tasks, open)).toEqual([waiting, elsewhere, older, ...tasks]);
  const none = [own, elsewhere];
  expect(withDelegatedTasks(none, [], open)).toBe(none);
  expect(withDelegatedTasks(none, tasks, null)).toBe(none);
});

// Run 62: the colleague's session for a task is the member's own and the sidebar lists it as that colleague's latest
// conversation (or the assistant's, as its peer), so the same task showed twice. The task row stands for that session.
it('drops a sidebar row that is a handed-off task\'s own colleague session, and keeps that colleague\'s other work', () => {
  const open = { agentId: 'a1', sessionId: 's-a1' };
  const handed = { ...task('t15', 'c1', '周报助手', 'T15 写周报'), childSessionId: 'child-t15' };
  const colleagueRow = { ...item('running', 'c1', '周报助手', 'T15 写周报'), sessionId: 'child-t15' };
  const peerRow = { ...item('running', 'a1', '我的助理', 'T15 写周报'), isAssistant: true, sessionId: 'child-t15' };
  const colleagueElsewhere = { ...item('running', 'c1', '周报助手', '成员自己和周报助手的另一场'), sessionId: 'member-and-c1' };
  const waitingThere = { ...item('waiting', 'c1', '周报助手', '等你确认'), sessionId: 'child-t15' };

  expect(withDelegatedTasks([colleagueRow, peerRow, colleagueElsewhere], [handed], open)).toEqual([colleagueElsewhere, handed]);
  expect(withDelegatedTasks([waitingThere], [handed], open)).toEqual([waitingThere, handed]);
});
