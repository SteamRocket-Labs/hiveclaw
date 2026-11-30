// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentIdentityContext, SessionWorkbenchHeader } from './SessionWorkbenchChrome';
import { ShellContext, type ShellContextValue } from '../layout/shellContext';
import { avatarGlyph } from '../../components/ui/Avatar';
import type { SessionWorkbenchHeaderModel } from './timelineModel';

vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (_key: string, fallback: string, options?: Record<string, string>) => (
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name) => options?.[name] ?? '')),
  i18n: { language: 'zh' },
}) }));
afterEach(cleanup);

const identity = { id: 'agent-7', name: '周报助手', role: '每周五把你这周做的事整理成一份周报', isAssistant: false };
const model = (status: SessionWorkbenchHeaderModel['status']): SessionWorkbenchHeaderModel => ({ title: 'Session', status, modelLabel: 'Claude' });
const shell = (overrides: Partial<ShellContextValue> = {}): ShellContextValue => ({
  rosterEntry: null, openRoster: vi.fn(), inflight: { running: 0, waiting: 0, items: [] }, ...overrides,
});

function renderHeader(status: SessionWorkbenchHeaderModel['status'], value: ShellContextValue | null = null, manageHref: string | null = '/agents/agent-7?tab=settings') {
  return render(
    <MemoryRouter>
      <ShellContext.Provider value={value}>
        <AgentIdentityContext.Provider value={identity}>
          <SessionWorkbenchHeader model={model(status)} manageHref={manageHref}
            history={{ agentId: 'agent-7', sessions: [], activeSessionId: null }} />
        </AgentIdentityContext.Provider>
      </ShellContext.Provider>
    </MemoryRouter>,
  );
}

it('shows who you are talking to: avatar, name, one line of duty, history and the colleague settings link', () => {
  const { container } = renderHeader('idle');
  // v3 w2: a colleague's avatar is a shape chosen from its id, not the first character of its name.
  expect(container.querySelector('.ui-avatar')?.textContent).toBe('');
  expect(container.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph('agent-7'));
  expect(container.querySelector('.swb-header-title')?.textContent).toBe('周报助手');
  expect(container.querySelector('.swb-header-role')?.textContent).toBe(identity.role);
  expect(screen.getByRole('button', { name: 'History' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Settings for 周报助手' }).getAttribute('href')).toBe('/agents/agent-7/settings');
  // The model label lives in the composer, not here; an idle conversation shows no run state.
  expect(container.textContent).not.toContain('Claude');
  expect(container.querySelector('.swb-header-status')).toBeNull();
});

it('offers the settings link only to people who can manage the colleague', () => {
  renderHeader('idle', null, null);
  expect(screen.queryByRole('link', { name: 'Settings for 周报助手' })).toBeNull();
});

it.each([
  // The mocked t returns each key's fallback, so these are the shared runtimeStatus fallbacks.
  ['running', 'is-run', 'Running'],
  ['waiting', 'is-wait', 'Waiting for you'],
  ['failed', 'is-quiet', 'Failed'],
] as const)('shows the %s state beside the name', (status, tone, label) => {
  const { container } = renderHeader(status);
  const chip = container.querySelector('.swb-header-status');
  expect(chip?.className).toContain(tone);
  expect(chip?.textContent).toBe(label);
});

it('goes back to the colleague list on phones and opens the side panel when there is one colleague', () => {
  const openRoster = vi.fn();
  const phone = renderHeader('idle', shell({ rosterEntry: 'list', openRoster }));
  fireEvent.click(screen.getByRole('button', { name: 'Back to colleagues' }));
  expect(openRoster).toHaveBeenCalledTimes(1);
  phone.unmount();

  const solo = renderHeader('idle', shell({ rosterEntry: 'menu', openRoster }));
  fireEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
  expect(openRoster).toHaveBeenCalledTimes(2);
  solo.unmount();

  // Two or more colleagues on desktop: the list is already on the page, so there is no extra control.
  renderHeader('idle', shell({ rosterEntry: null }));
  expect(screen.queryByRole('button', { name: 'Back to colleagues' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open sidebar' })).toBeNull();
});

it('keeps the guidance a recorded blocker supplied and drops the generic waiting line', () => {
  const { container, rerender } = renderHeader('failed');
  expect(container.querySelector('.swb-header-guidance')).toBeNull();
  rerender(
    <MemoryRouter>
      <AgentIdentityContext.Provider value={identity}>
        <SessionWorkbenchHeader model={{ ...model('failed'), guidance: '先把表格连接重新授权' }} />
      </AgentIdentityContext.Provider>
    </MemoryRouter>,
  );
  expect(container.querySelector('.swb-header-guidance')?.textContent).toBe('先把表格连接重新授权');
});
