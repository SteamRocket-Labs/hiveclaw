// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { buildRunTimelineFromMessages } from './chatDisclosureReducer';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun, stepSentences } from './runDisclosureTestHelpers';

vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, fallback?: string, values?: Record<string, unknown>) => translateFromCatalog(zh, key, fallback, values),
}) }));
afterEach(cleanup);

it.each([
  ['delegate_to_agent', '委派工作'],
  ['check_async_task', '查看同事进度'],
  ['list_async_tasks', '查看同事进度'],
  ['task_output', '读取任务结果'],
  ['read_runtime_result', '读取任务结果'],
  ['send_message_to_agent', '联系同事'],
  ['send_agent_session_message', '补充同事任务说明'],
])('distinguishes the member action for %s', (toolName, title) => {
  const timeline = buildRunTimelineFromMessages([{ role: 'tool_call', content: '', toolName, toolStatus: 'done' }]);
  const { container } = render(<RunDisclosureBlock timeline={timeline} />);
  fireEvent.click(container.querySelector('.run-disclosure-header')!);
  // v3: the row is one plain sentence that opens with the member action's name; there is no separate title span.
  expect(stepSentences(container)).toHaveLength(1);
  expect(stepSentences(container)[0]).toContain(title);
});

it.each(['pending', 'running'])('does not claim a returned result for a %s delegate', status => {
  const result = JSON.stringify({ ok: true, operation: 'delegate', status,
    task_id: 'private-task-id', child_session_id: 'private-session-id' });
  const timeline = buildRunTimelineFromMessages([{ role: 'tool_call', content: '', toolName: 'delegate_to_agent',
    toolStatus: 'done', toolResult: result, toolRawResult: result }]);
  const { container } = render(<RunDisclosureBlock timeline={timeline} />);
  fireEvent.click(container.querySelector('.run-disclosure-header')!);
  // v3: the run's line opens its flat rows; there is no per-step or tool-group toggle.
  openRun(container);
  expect(container.textContent).toContain('同事正在处理');
  expect(container.textContent).not.toMatch(/已返回结果|private-/);
});

it.each(['check_async_task', 'list_async_tasks', 'task_output'].flatMap(reader =>
  ['pending', 'running'].map(status => [reader, status])))('shows working progress for %s on a %s colleague', (reader, status) => {
  const task = { task_id: 'private-task-id', task_type: 'delegation', status, result: null };
  const result = JSON.stringify(reader === 'list_async_tasks' ? [task]
    : reader === 'task_output' ? { ok: true, task } : task);
  const timeline = buildRunTimelineFromMessages([{ role: 'tool_call', content: '', toolName: reader,
    toolStatus: 'done', toolResult: result, toolRawResult: result }]);
  const { container } = render(<RunDisclosureBlock timeline={timeline} />);
  fireEvent.click(container.querySelector('.run-disclosure-header')!);
  // v3: the run's line opens its flat rows; there is no per-step or tool-group toggle.
  openRun(container);
  expect(container.textContent).toContain('同事正在处理，结果回来后会在这里继续。');
  expect(container.textContent).not.toMatch(/已返回结果|private-/);
});
