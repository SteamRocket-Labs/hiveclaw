// @vitest-environment jsdom
// v3 wave 2, process: a finished run's opened list is grouped past-tense steps (not narration, not one row per
// call), a run with nothing to report draws no row, and a stop says where it got to, what it kept and how to go on.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { saveShowProcessDetail } from '../../utils/processDetailPreference';
import { buildRunTimelineFromMessages, type RunTimelineSnapshot } from './chatDisclosureReducer';
import type { AgentChatMessage } from './chatRuntime';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun, stepRows, stepSentences } from './runDisclosureTestHelpers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(zh, key, fallback, values) }),
}));
afterEach(() => { cleanup(); saveShowProcessDetail(false); });

const at = (second: number) => `2026-11-29T09:00:${String(second).padStart(2, '0')}Z`;

function call(id: string, toolName: string, toolArgs: Record<string, unknown>, second: number, extra: Partial<AgentChatMessage> = {}): AgentChatMessage {
  return { id, role: 'tool_call', content: '', toolName, toolArgs, toolStatus: 'done', toolResult: 'ok', timestamp: at(second), ...extra };
}
const said = (id: string, content: string, second: number): AgentChatMessage =>
  ({ id, role: 'assistant', eventType: 'assistant_commentary', content, timestamp: at(second) });

/** The run-50 shape: narration around two reads, a command, a write and a read-back. */
function reportRun(): RunTimelineSnapshot {
  return buildRunTimelineFromMessages([
    said('n1', "I'll read the sales data and build the analysis report.", 1),
    call('r1', 'read_file', { path: 'workspace/uploads/sales-run50.csv' }, 2),
    said('n2', '正在读取 sales-run50.csv 并汇总各地区、产品与订单结构。', 3),
    call('r2', 'read_file', { path: 'workspace/uploads/price-list.csv' }, 4),
    call('c1', 'run_command', { command: 'python3 workspace/analyze.py --in sales-run50.csv' }, 5,
      { toolRawResult: JSON.stringify({ exit_code: 0, output: 'PRIVATE_STDOUT' }), toolResult: '{"exit_code":0}' }),
    said('n3', '数据读取完成，共 20 条订单。正在生成报告。', 6),
    call('w1', 'write_file', { path: 'workspace/reports/sales-run50-analysis.md' }, 7),
    call('r3', 'read_file', { path: 'workspace/reports/sales-run50-analysis.md' }, 8),
  ], { turnStartedAt: at(0) });
}

function view(timeline: RunTimelineSnapshot, props: Partial<React.ComponentProps<typeof RunDisclosureBlock>> = {}) {
  return render(<MemoryRouter><RunDisclosureBlock timeline={timeline} {...props} /></MemoryRouter>);
}

it('a finished run opens into grouped past-tense steps, one row per purpose', () => {
  const { container } = view({ ...reportRun(), status: 'done' });
  openRun(container);
  expect(stepSentences(container)).toEqual([
    '看了 2 份文件：sales-run50.csv、price-list.csv',
    // The shell command is never shown; only the script it ran is named.
    '跑了 analyze.py',
    '写了 sales-run50-analysis.md',
    // Reading back a file the run itself wrote is a check, not another look.
    '核对了 sales-run50-analysis.md',
  ]);
});

it('does not list the colleague\'s narration as steps, in any language', () => {
  const { container } = view({ ...reportRun(), status: 'done' });
  openRun(container);
  const text = container.textContent || '';
  expect(text).not.toContain("I'll read the sales data");
  expect(text).not.toContain('正在读取');
  expect(text).not.toContain('数据读取完成');
  expect(container.querySelector('[data-testid="run-disclosure-commentary"], [data-testid="run-disclosure-prose"]')).toBeNull();
});

it('writes the steps of a finished run in the past tense, with no shell text and no redundant 成功', () => {
  const { container } = view({ ...reportRun(), status: 'done' });
  openRun(container);
  const text = container.textContent || '';
  expect(text).not.toMatch(/正在|成功|运行命令/);
  expect(text).not.toMatch(/python3|--in|PRIVATE_STDOUT|workspace\//);
});

it('shows no step twice: the same read in a row is one name, and a file is not both read and narrated', () => {
  const timeline = buildRunTimelineFromMessages([
    said('n1', '正在读取 a.csv。', 1),
    call('r1', 'read_file', { path: 'workspace/a.csv' }, 2),
    call('r2', 'read_file', { path: 'workspace/a.csv', offset: 10 }, 3),
  ], { turnStartedAt: at(0) });
  const { container } = view({ ...timeline, status: 'done' });
  openRun(container);
  expect(stepSentences(container)).toEqual(['看了 a.csv']);
  expect(container.textContent?.match(/a\.csv/g)).toHaveLength(1);
});

it('names files from the backend\'s typed summary when the settled event carries no arguments', () => {
  const read = (id: string, filename: string, second: number) => call(id, 'read_file', {}, second,
    { toolMemberSummary: { kind: 'file_read', state: 'done', filename } });
  const timeline = buildRunTimelineFromMessages([read('a', 'one.pdf', 1), read('b', 'two.pdf', 2), read('c', 'three.pdf', 3), read('d', 'four.pdf', 4)]);
  const { container } = view({ ...timeline, status: 'done' });
  openRun(container);
  // Four files: three names, the rest folded into 等, and the count says how many there are.
  expect(stepSentences(container)).toEqual(['看了 4 份文件：one.pdf、two.pdf、three.pdf 等']);
});

it('keeps a failed step on its own row instead of folding it into a group', () => {
  const timeline = buildRunTimelineFromMessages([
    call('r1', 'read_file', { path: 'workspace/a.csv' }, 1),
    call('r2', 'read_file', { path: 'workspace/b.csv' }, 2, { eventStatus: 'failed', toolResult: '' }),
  ]);
  const { container } = view({ ...timeline, status: 'failed' });
  // A failed run opens itself, down to the step that went wrong.
  const rows = stepRows(container);
  expect(rows.map((row) => row.getAttribute('data-status'))).toEqual(['done', 'failed']);
  expect(stepSentences(container)[0]).toBe('看了 a.csv');
});

it('the detailed-process view keeps every call and the narration, for people who want the engineer\'s view', () => {
  saveShowProcessDetail(true);
  const { container } = view({ ...reportRun(), status: 'done' });
  openRun(container);
  expect(container.textContent).toContain("I'll read the sales data");
  expect(stepRows(container).length).toBeGreaterThan(4);
});

it('a finished run with only narration, bookkeeping or a card draws no summary row', () => {
  const hireCard = call('card', 'preview_agent_blueprint', {}, 3, { toolMeta: { kind: 'hr_preview' } as never });
  for (const messages of [
    [said('n1', '好，我来替它拟一张名片。', 1)],
    [said('n1', '好，我来替它拟一张名片。', 1), call('skill', 'load_skill', { name: 'hire' }, 2), hireCard],
    [call('lookup', 'tool_search', { query: 'hire' }, 1), call('skill', 'load_skill', { name: 'hire' }, 2)],
  ]) {
    const timeline = buildRunTimelineFromMessages(messages, { turnStartedAt: at(0) });
    const { container, unmount } = view({ ...timeline, status: 'done', durationMs: 20_000 });
    expect(container.querySelector('[data-testid="run-disclosure-block"]')).toBeNull();
    expect(container.textContent).toBe('');
    unmount();
  }
});

it('a finished run that did something still draws its summary row', () => {
  const timeline = buildRunTimelineFromMessages([said('n1', '我来读一下。', 1), call('r1', 'read_file', { path: 'workspace/a.csv' }, 2)]);
  const { container } = view({ ...timeline, status: 'done', durationMs: 20_000 });
  expect(container.querySelector('.v3-act-line')?.textContent).toContain('完成');
  expect(container.querySelector('.v3-act-line')?.textContent).toContain('看了 1 份文件');
});

it('a stopped run says it stopped, what it kept, and offers to carry on through the existing send', () => {
  const timeline = buildRunTimelineFromMessages([
    call('r1', 'read_file', { path: 'workspace/uploads/a.csv' }, 1),
    call('w1', 'write_file', { path: 'workspace/reports/draft.md' }, 2),
    call('w2', 'write_file', { path: 'workspace/reports/second.md' }, 3),
    call('r2', 'read_file', { path: 'workspace/uploads/b.csv' }, 4, { toolStatus: 'running', toolResult: '' }),
  ]);
  const onContinue = vi.fn();
  const { container } = view({ ...timeline, status: 'cancelled', durationMs: 14_000 }, { onContinue });
  const line = container.querySelector('.v3-act-line');
  expect(line?.textContent).toContain('已停止');
  expect(line?.querySelector('.v3-act-st')?.classList.contains('is-stop')).toBe(true);
  // What it kept is real data: the files it had already written.
  expect(container.querySelector('.v3-stop-note')?.textContent).toBe('留下了 draft.md、second.md');
  // What it had done sits folded behind the line.
  expect(stepRows(container)).toHaveLength(0);
  openRun(container);
  expect(stepSentences(container)[0]).toBe('看了 a.csv');
  // 接着做 sends one short message in the same conversation; nothing is sent until it is pressed.
  expect(onContinue).not.toHaveBeenCalled();
  fireEvent.click(container.querySelector('[data-testid="run-stop-continue"]') as HTMLElement);
  expect(onContinue).toHaveBeenCalledTimes(1);
  expect(onContinue).toHaveBeenCalledWith('请接着刚才停下的地方做完。');
});

it('a stop with nothing finished says so, and offers no continue without a send to call', () => {
  const timeline = buildRunTimelineFromMessages([
    call('r1', 'read_file', { path: 'workspace/uploads/a.csv' }, 1, { toolStatus: 'running', toolResult: '' }),
  ]);
  const { container } = view({ ...timeline, status: 'cancelled', durationMs: 14_000 });
  expect(container.querySelector('.v3-stop-note')?.textContent).toBe('停下时还没有做完任何一步。');
  expect(container.querySelector('[data-testid="run-stop-continue"]')).toBeNull();
  expect(container.textContent).not.toContain('留下了');
});

it('only a stopped run offers to carry on', () => {
  const { container } = view({ ...reportRun(), status: 'done' }, { onContinue: vi.fn() });
  expect(container.querySelector('[data-testid="run-stop-continue"]')).toBeNull();
  expect(container.querySelector('[data-testid="run-stop-footer"]')).toBeNull();
});

// v3 w2 item 5: the summary line and the opened list count the same things.
const countsOf = (container: HTMLElement) => (container.querySelector('.v3-act-parts')?.textContent || '').trim();

it('the summary line counts what the opened list says: a read-back of a written file is not another look', () => {
  const { container } = view({ ...reportRun(), status: 'done' });
  // Run 50 said 看了 3 份文件 above a list of 看了 2 份 and 核对了 1 份.
  // v3 w3: every row of the list has its count in the line, in the list's order, so the read-back is 核对了 1 份文件
  // (it was missing) and the command comes before the write, as in the list.
  expect(countsOf(container)).toBe('看了 2 份文件 · 跑了 1 条命令 · 写了 1 份文件 · 核对了 1 份文件');
  openRun(container);
  expect(stepSentences(container)).toEqual([
    '看了 2 份文件：sales-run50.csv、price-list.csv', '跑了 analyze.py', '写了 sales-run50-analysis.md', '核对了 sales-run50-analysis.md',
  ]);
});

it('counts files once per name in a row, in the summary and in the list', () => {
  const timeline = buildRunTimelineFromMessages([
    call('r1', 'read_file', { path: 'workspace/a.csv' }, 1),
    call('r2', 'read_file', { path: 'workspace/a.csv', offset: 10 }, 2),
    call('r3', 'read_file', { path: 'workspace/b.csv' }, 3),
  ]);
  expect(timeline.summary).toEqual({ files: 2, searches: 0, commands: 0 });
  const { container } = view({ ...timeline, status: 'done' });
  expect(countsOf(container)).toBe('看了 2 份文件');
  openRun(container);
  expect(stepSentences(container)).toEqual(['看了 2 份文件：a.csv、b.csv']);
});

it('does not count a call that did not finish as something the run did', () => {
  const timeline = buildRunTimelineFromMessages([
    call('r1', 'read_file', { path: 'workspace/a.csv' }, 1),
    call('c1', 'run_command', { command: 'python3 workspace/x.py' }, 2, { eventStatus: 'failed', toolResult: '{"exit_code":1}' }),
    call('c2', 'run_command', { command: 'python3 workspace/y.py' }, 3, { toolResult: '' }),
  ]);
  // The failed and the unconfirmed command keep their own rows in the list, so the summary leaves them out.
  expect(timeline.summary).toEqual({ files: 1, searches: 0, commands: 0 });
});

it('a file the run wrote and then read is not counted as read, and a read before the write still is', () => {
  const timeline = buildRunTimelineFromMessages([
    call('r0', 'read_file', { path: 'workspace/notes.md' }, 1),
    call('w1', 'write_file', { path: 'workspace/notes.md' }, 2),
    call('r1', 'read_file', { path: 'workspace/notes.md' }, 3),
  ]);
  expect(timeline.summary).toEqual({ files: 1, searches: 0, commands: 0, writes: 1 });
});

// Repair round: the summary groups the steps the list shows, a skill script is a command, a stop keeps only real writes.
it('a note, bookkeeping or a colleague\'s own call between two reads of one file splits nothing, in the summary or the list', () => {
  const timeline = buildRunTimelineFromMessages([
    call('r1', 'read_file', { path: 'workspace/a.csv' }, 1),
    said('n1', '正在核对前面的数据。', 2),
    call('skill', 'load_skill', { name: 'report' }, 3),
    call('todo', 'task_create', { title: '写周报' }, 4),
    call('r2', 'read_file', { path: 'workspace/a.csv', offset: 50 }, 5),
  ]);
  expect(timeline.summary).toEqual({ files: 1, searches: 0, commands: 0 });
  const { container } = view({ ...timeline, status: 'done' });
  expect(countsOf(container)).toBe('看了 1 份文件');
  openRun(container);
  expect(stepSentences(container)).toEqual(['看了 a.csv']);
});

it('a failed step still separates groups, so a read before and after it counts twice (pinned by x3b)', () => {
  const timeline = buildRunTimelineFromMessages([
    call('r1', 'read_file', { path: 'workspace/a.csv' }, 1),
    call('r2', 'read_file', { path: 'workspace/b.csv' }, 2, { eventStatus: 'failed', toolResult: '' }),
    call('r3', 'read_file', { path: 'workspace/a.csv', offset: 5 }, 3),
  ]);
  expect(timeline.summary).toEqual({ files: 2, searches: 0, commands: 0 });
});

it('a skill script counts and reads as a command: 跑了 <script>, no 成功, no output', () => {
  const timeline = buildRunTimelineFromMessages([
    call('s1', 'run_skill_tool', { skill: 'report', script: 'scripts/build.py', args: ['--in', 'a.csv'] }, 1,
      { toolRawResult: JSON.stringify({ exit_code: 0, output: 'PRIVATE_STDOUT' }), toolResult: '{"exit_code":0}' }),
  ]);
  expect(timeline.summary).toEqual({ files: 0, searches: 0, commands: 1 });
  const { container } = view({ ...timeline, status: 'done' });
  expect(countsOf(container)).toBe('跑了 1 条命令');
  openRun(container);
  expect(stepSentences(container)).toEqual(['跑了 build.py']);
  expect(container.textContent).not.toMatch(/成功|PRIVATE_STDOUT|--in/);
});

it('a stop keeps only files the run really wrote: not a deleted one, not one whose result is unconfirmed', () => {
  const timeline = buildRunTimelineFromMessages([
    call('w1', 'write_file', { path: 'workspace/reports/draft.md' }, 1),
    call('d1', 'fs_write', { mode: 'delete', path: 'workspace/reports/old.md' }, 2),
    call('w2', 'write_file', { path: 'workspace/reports/maybe.md' }, 3,
      { toolMemberSummary: { kind: 'file_write', state: 'unknown', filename: 'maybe.md' } }),
    call('r2', 'read_file', { path: 'workspace/uploads/b.csv' }, 4, { toolStatus: 'running', toolResult: '' }),
  ]);
  expect(timeline.summary?.writes).toBe(1);
  const { container } = view({ ...timeline, status: 'cancelled', durationMs: 9_000 });
  expect(container.querySelector('.v3-stop-note')?.textContent).toBe('留下了 draft.md');
});
