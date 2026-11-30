// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import HelloGreeting from './HelloGreeting';
import { AgentIdentityContext } from '../session-workbench/SessionWorkbenchChrome';

vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (_key: string, fallback: string, options?: Record<string, string>) => (
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name) => options?.[name] ?? '')),
}) }));
afterEach(cleanup);

const assistant = { id: 'me', name: '我的助理', role: '你的总助理', isAssistant: true };
const colleague = { id: 'c1', name: '周报助手', role: '每周五把你这周做的事整理成一份周报。', isAssistant: false };

it('falls back to the previous empty state when no colleague identity is provided', () => {
  render(<HelloGreeting inputValue="" onPickExample={vi.fn()} fallback={<p>legacy empty state</p>} />);
  expect(screen.getByText('legacy empty state')).toBeTruthy();
  expect(screen.queryByTestId('hello-greeting')).toBeNull();
});

it('lets 我的助理 greet and offer three examples that only fill the input box', () => {
  const onPickExample = vi.fn();
  const { rerender } = render(
    <AgentIdentityContext.Provider value={assistant}>
      <HelloGreeting inputValue="" onPickExample={onPickExample} />
    </AgentIdentityContext.Provider>,
  );
  expect(screen.getByText('Hi, I am your assistant.')).toBeTruthy();
  const chips = screen.getAllByRole('button');
  expect(chips).toHaveLength(3);
  expect(chips.every((chip) => chip.getAttribute('aria-pressed') === 'false')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: "Write this week's weekly report" }));
  expect(onPickExample).toHaveBeenCalledExactlyOnceWith("Write this week's weekly report");

  // The example that matches the input shows as chosen.
  rerender(
    <AgentIdentityContext.Provider value={assistant}>
      <HelloGreeting inputValue="Write this week's weekly report" onPickExample={onPickExample} />
    </AgentIdentityContext.Provider>,
  );
  expect(screen.getByRole('button', { name: "Write this week's weekly report" }).getAttribute('aria-pressed')).toBe('true');
});

it('introduces another colleague by name and duty, without example tasks', () => {
  render(
    <AgentIdentityContext.Provider value={colleague}>
      <HelloGreeting inputValue="" onPickExample={vi.fn()} />
    </AgentIdentityContext.Provider>,
  );
  expect(screen.getByText('Hi, I am 周报助手.')).toBeTruthy();
  expect(screen.getByText(/每周五把你这周做的事整理成一份周报\. Hand me the work/)).toBeTruthy();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});
