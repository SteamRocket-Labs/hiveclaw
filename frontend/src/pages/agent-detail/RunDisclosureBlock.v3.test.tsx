// @vitest-environment jsdom
// v3 slice ②: how a run reads. One live line while it works, one activity line
// when it is done, plain-word steps behind it, and none of the platform's own
// bookkeeping.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import en from '../../i18n/en.json';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { saveShowProcessDetail } from '../../utils/processDetailPreference';
import { ConversationTurn, formatMessageTime } from './ConversationTurn';
import RunDisclosureBlock from './RunDisclosureBlock';
import type { RunStepSnapshot, RunTimelineSnapshot } from './chatDisclosureReducer';
import { openRun, stepRows, stepSentences } from './runDisclosureTestHelpers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(zh, key, fallback, values) }),
}));

beforeEach(() => { window.localStorage.clear(); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  saveShowProcessDetail(false);
});

function tool(id: string, toolName: string, args: Record<string, unknown>, extra: Partial<RunStepSnapshot> = {}): RunStepSnapshot {
  return {
    id, kind: 'file', title: 'Read file', status: 'done', visibility: 'collapsed', durationMs: 1200,
    details: { toolName, args, result: 'ok' }, ...extra,
  };
}

function reasoning(id: string, text: string): RunStepSnapshot {
  return { id, kind: 'reasoning', title: 'Thinking', status: 'done', visibility: 'collapsed', details: text };
}

function run(steps: RunStepSnapshot[], extra: Partial<RunTimelineSnapshot> = {}): RunTimelineSnapshot {
  return { id: 'run', status: 'done', durationMs: 4000, steps, ...extra };
}

function view(timeline: RunTimelineSnapshot, props: Partial<React.ComponentProps<typeof RunDisclosureBlock>> = {}) {
  return render(<MemoryRouter><RunDisclosureBlock timeline={timeline} {...props} /></MemoryRouter>);
}

const READ_A = tool('read-a', 'read_file', { path: 'workspace/notes/a.md' });
const READ_B = tool('read-b', 'read_file', { path: 'workspace/notes/b.md' });

it('never draws an empty "thought" block for a run with only private reasoning', () => {
  const { container } = view(run([reasoning('r1', ''), reasoning('r2', '   ')]));
  expect(container.querySelector('[data-testid="run-disclosure-block"]')).toBeNull();
  expect(container.textContent).not.toContain('已思考');
  expect(container.textContent).toBe('');
});

it('never shows the platform bookkeeping (skills, tool lookups) as a step, even with detail on', () => {
  saveShowProcessDetail(true);
  const { container } = view(run([
    tool('skill', 'load_skill', { name: 'sales-report' }, { kind: 'tool', title: 'Load skill' }),
    tool('lookup', 'tool_search', { query: 'excel' }, { kind: 'tool', title: 'Loading tools' }),
    READ_A,
  ], { summary: { files: 1, searches: 0, commands: 0 } }));
  openRun(container);
  expect(stepRows(container)).toHaveLength(1);
  expect(container.textContent).not.toMatch(/加载技能|load_skill|tool_search|Load skill|Loading tools/);
});

it('shows the same step once, and a retry that worked leaves no failed twin', () => {
  const failed = { ...READ_A, id: 'read-a-failed', status: 'failed' as const, details: { toolName: 'read_file', args: { path: 'workspace/notes/a.md' }, result: '' } };
  const { container } = view(run([READ_A, { ...READ_A, id: 'read-a-again' }, READ_B, failed, { ...READ_A, id: 'read-a-retry' }],
    { summary: { files: 2, searches: 0, commands: 0 } }));
  openRun(container);
  // a.md was read four times with the same arguments, b.md once.
  // v3 w2: neighbouring reads are one grouped row, so "the same step once" now reads as each file named once in it.
  expect(stepRows(container)).toHaveLength(1);
  expect(stepSentences(container)[0]).toBe('看了 2 份文件：b.md、a.md');
  expect(container.textContent?.match(/a\.md/g)).toHaveLength(1);
  expect(container.querySelector('[data-status="failed"]')).toBeNull();
});

it('does not merge two calls that have no arguments to tell them apart', () => {
  const { container } = view(run([
    tool('c1', 'run_command', {}, { kind: 'command', title: 'Run command' }),
    tool('c2', 'run_command', {}, { kind: 'command', title: 'Run command' }),
  ], { summary: { files: 0, searches: 0, commands: 2 } }));
  openRun(container);
  expect(stepRows(container)).toHaveLength(2);
});

it('while running, one live line with the shimmer says what the colleague is doing', () => {
  const { container } = view(run([
    READ_A,
    tool('read-b', 'read_file', { path: 'workspace/notes/b.md' }, { status: 'running', startedAt: new Date().toISOString(), durationMs: undefined }),
  ], { status: 'running', durationMs: undefined }));
  const lines = container.querySelectorAll('[data-testid="run-live-line"]');
  expect(lines).toHaveLength(1);
  const text = lines[0].querySelector('.v3-live-text');
  expect(text?.classList.contains('ui-shimmer')).toBe(true);
  expect(text?.textContent).toMatch(/^正在/);
  // No block title, no step count while it works.
  expect(container.querySelector('.run-disclosure-header')).toBeNull();
  expect(container.querySelector('[data-testid="run-disclosure-step"]')).toBeNull();
});

it('a run that has not done anything yet reads as thinking', () => {
  const { container } = view(run([], { status: 'running', durationMs: undefined }));
  expect(container.querySelector('[data-testid="run-live-line"] .ui-shimmer')?.textContent).toBe('思考中…');
});

it('after completion the process folds into one activity line that opens the steps', () => {
  // v3 w3: the line counts the steps the list shows, so the write the old fixture only claimed in `summary` is a step.
  const WRITE = tool('write-r', 'write_file', { path: 'workspace/out/report.md' });
  const { container } = view(run([READ_A, READ_B, WRITE], { summary: { files: 2, writes: 1, searches: 0, commands: 0 } }));
  const lines = container.querySelectorAll('.v3-act-line');
  expect(lines).toHaveLength(1);
  expect(lines[0].textContent).toContain('完成');
  expect(lines[0].textContent).toContain('看了 2 份文件');
  expect(lines[0].textContent).toContain('写了 1 份文件');
  // Closed until the member opens it.
  expect(lines[0].getAttribute('aria-expanded')).toBe('false');
  expect(stepRows(container)).toHaveLength(0);
  fireEvent.click(lines[0]);
  expect(lines[0].getAttribute('aria-expanded')).toBe('true');
  // v3 w2: the two reads are one grouped row, not one row per call.
  // v3 w3: and the write is the second row (it was only a number in the fixture's summary before).
  expect(stepRows(container)).toHaveLength(2);
  expect(stepSentences(container)).toEqual(['看了 2 份文件：a.md、b.md', '写了 report.md']);
  // Plain words, no tool id or arguments.
  expect(stepSentences(container).every((sentence) => sentence.length > 0)).toBe(true);
  expect(container.textContent).not.toMatch(/read_file|workspace\/notes/);
  fireEvent.click(lines[0]);
  expect(stepRows(container)).toHaveLength(0);
});

it('counts one file as one, and English reads "1 file" not "1 files"', () => {
  const { container } = view(run([READ_A], { summary: { files: 1, searches: 0, commands: 0 } }));
  expect(container.querySelector('.v3-act-parts')?.textContent).toBe('看了 1 份文件');
  expect(translateFromCatalog(en, 'v3Messages.activity.files', 'Read {{count}} files', { count: 1 })).toBe('Read 1 file');
  expect(translateFromCatalog(en, 'v3Messages.activity.files', 'Read {{count}} files', { count: 3 })).toBe('Read 3 files');
});

it('shows tool, arguments and duration only when detailed process is on', () => {
  const timeline = run([READ_A], { summary: { files: 1, searches: 0, commands: 0 } });
  const off = view(timeline);
  openRun(off.container);
  expect(off.container.querySelector('[data-testid="run-step-technical"]')).toBeNull();
  // The plain sentence may name the file; the tool id, the path argument and the timing stay out.
  expect(off.container.textContent).not.toMatch(/read_file|workspace\/notes|1\.2 秒/);
  off.unmount();

  saveShowProcessDetail(true);
  const on = view(timeline);
  openRun(on.container);
  const technical = on.container.querySelector('[data-testid="run-step-technical"]');
  expect(technical).not.toBeNull();
  expect(technical?.textContent).toContain('read_file');
  expect(technical?.textContent).toContain('workspace/notes/a.md');
  expect(technical?.textContent).toContain('1.2 秒');
});

it('detailed process keeps the steps open while the colleague is still working', () => {
  saveShowProcessDetail(true);
  const { container } = view(run([READ_A], { status: 'running', durationMs: undefined }));
  expect(container.querySelector('[data-testid="run-live-line"]')).not.toBeNull();
  expect(stepRows(container)).toHaveLength(1);
  expect(container.querySelector('[data-testid="run-step-technical"]')).not.toBeNull();
});

it('a stopped run is one 已停止 line that keeps what was done', () => {
  const { container } = view(run([READ_A, READ_B], { status: 'cancelled', summary: { files: 2, searches: 0, commands: 0 } }));
  const lines = container.querySelectorAll('.v3-act-line');
  expect(lines).toHaveLength(1);
  expect(lines[0].querySelector('.v3-act-st')?.classList.contains('is-stop')).toBe(true);
  expect(lines[0].textContent).toContain('已停止');
  expect(lines[0].textContent).toContain('看了 2 份文件');
  expect(container.textContent?.split('已停止').length).toBe(2);
  openRun(container);
  // v3 w2: what was done is one grouped row.
  expect(stepRows(container)).toHaveLength(1);
  expect(stepSentences(container)[0]).toBe('看了 2 份文件：a.md、b.md');
});

it('a run that stopped on its own says it was not finished', () => {
  const { container } = view(run([READ_A], { status: 'interrupted' }));
  expect(container.querySelector('.v3-act-st')?.classList.contains('is-bad')).toBe(true);
  expect(container.textContent).toContain('没做完');
});

it('a finished run with nothing to report adds no empty line', () => {
  const { container } = view(run([]));
  expect(container.textContent).toBe('');
});

const STUCK_START = '2026-11-29T09:00:00.000Z';

function stuckRun(): RunTimelineSnapshot {
  return run([
    tool('slow', 'read_file', { path: 'workspace/notes/big.xlsx' }, { status: 'running', startedAt: STUCK_START, durationMs: undefined }),
  ], { status: 'running', durationMs: undefined });
}

it('a step with no result for two minutes asks whether to wait or stop, in plain words', () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(STUCK_START) + 3 * 60_000);
  const onStop = vi.fn();
  const { container } = view(stuckRun(), { onStop });
  const card = container.querySelector('[data-testid="run-stuck"]');
  expect(card).not.toBeNull();
  expect(card?.textContent).toContain('没有进展');
  expect(card?.textContent).toContain('继续等');
  expect(card?.textContent).toContain('先停下');
  // The card stands in for the live line; there is never both.
  expect(container.querySelector('[data-testid="run-live-line"]')).toBeNull();
  fireEvent.click(Array.from(card!.querySelectorAll('button')).find((button) => button.textContent === '先停下')!);
  expect(onStop).toHaveBeenCalledTimes(1);
});

it('"keep waiting" puts the live line back and the card stays away for another two minutes', () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(STUCK_START) + 3 * 60_000);
  const { container } = view(stuckRun());
  fireEvent.click(Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '继续等')!);
  expect(container.querySelector('[data-testid="run-stuck"]')).toBeNull();
  expect(container.querySelector('[data-testid="run-live-line"]')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(container.querySelector('[data-testid="run-stuck"]')).toBeNull();
  act(() => { vi.advanceTimersByTime(90_000); });
  expect(container.querySelector('[data-testid="run-stuck"]')).not.toBeNull();
});

it('a step that has only just started is not stuck', () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(STUCK_START) + 30_000);
  const { container } = view(stuckRun());
  expect(container.querySelector('[data-testid="run-stuck"]')).toBeNull();
  expect(container.querySelector('[data-testid="run-live-line"]')).not.toBeNull();
});

function saveMemory(result: string, status: RunStepSnapshot['status'] = 'done', content = '每周一早上先看销售日报'): RunStepSnapshot {
  return tool('mem', 'save_memory', { content }, { kind: 'tool', title: 'Save memory', status, details: { toolName: 'save_memory', args: { content }, result } });
}

// v3 fix: the memory line is read from the backend's typed `remembered` field, not from the Chinese words
// of the receipt, so a saved memory is a step whose details carry that field.
function savedMemory(text = '每周一早上先看销售日报', status: RunStepSnapshot['status'] = 'done'): RunStepSnapshot {
  const step = saveMemory(`已记住：${text}`, status, text);
  return { ...step, details: { ...(step.details as object), remembered: { text } } };
}

it('a saved memory is one quiet line with an edit link to the colleague rules', () => {
  const { container } = view(run([savedMemory()]), { agentId: 'agent-7' });
  const notes = container.querySelectorAll('[data-testid="run-memory-note"]');
  expect(notes).toHaveLength(1);
  expect(notes[0].textContent).toContain('已记住：每周一早上先看销售日报');
  const link = notes[0].querySelector('a');
  expect(link?.getAttribute('href')).toBe('/agents/agent-7/settings/rules');
  expect(link?.textContent).toBe('改');
  // The save is not also a step row.
  expect(stepRows(container)).toHaveLength(0);
});

it('claims no memory unless the backend returned its own receipt', () => {
  for (const result of ['[Held] medium: needs review', '[Rejected] high: cannot store', '[Error] content is required', '']) {
    const { container, unmount } = view(run([saveMemory(result)]), { agentId: 'agent-7' });
    expect(container.querySelector('[data-testid="run-memory-note"]')).toBeNull();
    unmount();
  }
  // v3 fix: the failed save now carries the typed field too, so this still proves a failed step adds no line.
  const failed = view(run([savedMemory('x', 'failed')]), { agentId: 'agent-7' });
  expect(failed.container.querySelector('[data-testid="run-memory-note"]')).toBeNull();
});

it('without a colleague to link to, the memory line has no edit link', () => {
  const { container } = view(run([savedMemory()]));
  expect(container.querySelector('[data-testid="run-memory-note"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="run-memory-note"] a')).toBeNull();
});

it('groups what one colleague said under one name and one time', () => {
  const { container } = render(
    <ConversationTurn id="a1" name="小蜂" time="09:19"><p>第一段</p><p>第二段</p></ConversationTurn>,
  );
  expect(container.querySelectorAll('[data-testid="conversation-turn"]')).toHaveLength(1);
  expect(container.querySelectorAll('.session-tui-message-sender')).toHaveLength(1);
  expect(container.querySelector('.v3-turn-time')?.textContent).toBe('09:19');
  expect(container.querySelectorAll('.v3-turn-body p')).toHaveLength(2);
});

it('formats a message time as the clock today, the weekday this week, the date before', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 29, 12, 0, 0));
  // v3 fix: the message time is always 24-hour (like the receipt times), so the expected clock is 24-hour too.
  const clock = new Date(2026, 10, 29, 9, 19).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  expect(formatMessageTime(new Date(2026, 10, 29, 9, 19).toISOString())).toBe(clock);
  expect(formatMessageTime(new Date(2026, 10, 27, 9, 19).toISOString())).toContain(clock);
  expect(formatMessageTime(new Date(2026, 10, 27, 9, 19).toISOString())).not.toBe(clock);
  const older = formatMessageTime(new Date(2026, 9, 3, 9, 19).toISOString());
  expect(older).toContain(clock);
  expect(older.length).toBeGreaterThan(clock.length + 1);
  expect(formatMessageTime(undefined)).toBe('');
  expect(formatMessageTime('not a date')).toBe('');
});
