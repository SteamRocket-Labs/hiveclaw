// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun } from './runDisclosureTestHelpers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(zh, key, fallback, values) }),
}));

afterEach(cleanup);

it.each(['send_message_to_agent', 'save_memory', 'unknown_tool'])(
  'shows a member label for %s even after its details are expanded', (toolName) => {
    const details = { toolName, result: '{"private_field":"PRIVATE_RAW_RESULT"}', rawResult: 'PRIVATE_RAW_RESULT', meta: null };
    const { container } = render(<RunDisclosureBlock timeline={{ id: 'run', status: 'running', steps: [{
      id: 'step', kind: 'tool', title: 'Tool call', status: 'running', visibility: 'visible', details,
    }] }} />);
    // v3: the run's line opens its flat rows; there is no tool group.
    openRun(screen.getByTestId('run-disclosure-block'));
    // v3: a tool step is one plain row (no per-row toggle); the raw payload has nowhere to open.
    const row = container.querySelector('[data-testid="run-disclosure-step"]') as HTMLElement;
    expect(row.querySelector('button')).toBeNull();
    expect(container.querySelector('.run-detail-pre')).toBeNull();
    expect(container.textContent).not.toMatch(/toolName|rawResult|PRIVATE_RAW_RESULT|send_message_to_agent|unknown_tool/);
    expect(container.textContent).toMatch(/处理请求|联系同事|保存记忆/);
    // v3: the running state is the row's marker, not a word inside a second sentence.
    expect(row.querySelector('[role="img"][aria-label="运行中"]')).not.toBeNull();
    expect(details.result).toContain('PRIVATE_RAW_RESULT');
  },
);

it('shows a status sentence once when an unsummarized failure is expanded (X3b item 2)', () => {
  const { container } = render(<RunDisclosureBlock timeline={{ id: 'failed-run', status: 'failed', steps: [{
    id: 'failed-tool', kind: 'tool', title: 'Working', status: 'failed', visibility: 'visible',
    details: { toolName: 'send_message_to_agent', args: { agent_id: 'private-id' },
      result: '对方数字员工暂不可用', rawResult: { internal_error: 'private-error' } },
  }] }} />);
  // v3: a failed run opens its rows by itself; there is no per-step toggle.
  openRun(container);
  expect(container.textContent).not.toContain('对方数字员工暂不可用');
  // X3b item 2 uses the typed failed state instead of raw failure prose.
  expect(screen.getAllByText('联系同事。操作未能完成，结果尚未确认。')).toHaveLength(1);
  expect(container.textContent).not.toContain('对方数字员工暂不可用');
  expect(container.querySelectorAll('p')).toHaveLength(1);
  expect(container.textContent).not.toMatch(/send_message_to_agent|agent_id|rawResult|internal_error|private-/);
});

it('summarizes command execution while keeping raw output internal', () => {
  const { container } = render(<RunDisclosureBlock timeline={{ id: 'command-run', status: 'running', steps: [{
    id: 'cmd', kind: 'command', title: 'Run command', status: 'done', visibility: 'visible',
    details: { command: 'wc -l report.md', output: '106', exit_code: 0 },
  }] }} />);
  // v3: the run's line opens one plain row per step; there is no per-step toggle.
  openRun(container);
  // v3 w2: a command that ran through reads "ran a command" and no longer repeats 成功 (the check says it).
  expect(container.textContent).toContain('运行了一条命令');
  expect(container.textContent).not.toContain('已返回结果');
  expect(container.textContent).not.toMatch(/106|wc -l|exit/);
  expect(container.querySelector('.session-tui-exec-output')).toBeNull();
});

it('does not turn a generic tool payload into command output', () => {
  const { container } = render(<RunDisclosureBlock timeline={{ id: 'generic', status: 'running', steps: [{
    id: 'tool', kind: 'tool', title: 'Working', status: 'running', visibility: 'visible',
    details: { toolName: 'unknown_tool', output: 'PRIVATE_OUTPUT', command: 'PRIVATE_COMMAND' },
  }] }} />);
  // v3: the run's line opens its flat rows; there is no tool group.
  openRun(screen.getByTestId('run-disclosure-block'));
  expect(container.querySelector('.session-tui-exec-output')).toBeNull();
  // v3: no per-row toggle; a tool step is one sentence in the open run.
  expect(container.textContent).not.toMatch(/PRIVATE_OUTPUT|PRIVATE_COMMAND|unknown_tool/);
});
