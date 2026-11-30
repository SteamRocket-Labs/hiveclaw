// @vitest-environment jsdom
// v3 wave 4, steps: a failure a later step fixed is not red, identical failures are one row with a count, the live line
// is plain words in the member's language, and a finished run says what was done (remembered, used an app) rather than
// "做了 N 步". Messages use the field names the runtime really sends (toolName, toolArgs, toolStatus, eventStatus,
// toolMemberSummary).
import { cleanup, render } from '@testing-library/react';
import i18n from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { saveShowProcessDetail } from '../../utils/processDetailPreference';
import { buildRunTimelineFromMessages, type RunStepSnapshot, type RunTimelineSnapshot } from './chatDisclosureReducer';
import type { AgentChatMessage } from './chatRuntime';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun, stepRows, stepSentences } from './runDisclosureTestHelpers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(zh, key, fallback, values) }),
}));
const originalLanguage = i18n.language;
beforeEach(() => { Object.assign(i18n, { language: 'zh' }); });
afterEach(() => { cleanup(); saveShowProcessDetail(false); Object.assign(i18n, { language: originalLanguage }); });

const at = (second: number) => `2026-11-30T12:00:${String(second).padStart(2, '0')}Z`;
/** A live step that started just now (a step with no result for two minutes becomes a stuck card instead). */
const now = (offsetSeconds = 0) => new Date(Date.now() + offsetSeconds * 1000).toISOString();

function call(id: string, toolName: string, toolArgs: Record<string, unknown>, second: number, extra: Partial<AgentChatMessage> = {}): AgentChatMessage {
  return { id, role: 'tool_call', content: '', toolName, toolArgs, toolStatus: 'done', toolResult: 'ok', timestamp: at(second), ...extra };
}
function finished(messages: AgentChatMessage[]): RunTimelineSnapshot {
  return { ...buildRunTimelineFromMessages(messages, { turnStartedAt: at(0) }), status: 'done' };
}
function view(timeline: RunTimelineSnapshot) {
  return render(<MemoryRouter><RunDisclosureBlock timeline={timeline} /></MemoryRouter>);
}
const countsOf = (container: HTMLElement) => (container.querySelector('.v3-act-parts')?.textContent || '').trim();
const liveOf = (container: HTMLElement) => container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent;
const red = (container: HTMLElement) => container.querySelectorAll('.is-bad, [aria-label="未完成"], .v3-act-st.is-bad');

const REPORT = 'workspace/weekly-report-v2.md';
const FILE = 'weekly-report-v2.md';
/** A refused edit as the member view serves it: outcome `denied`, the typed summary says the file was not edited. */
const refusedEdit = (id: string, second: number, text = 'x') =>
  call(id, 'edit_file', { path: REPORT, new_string: text }, second,
    { eventStatus: 'denied', toolResult: 'refused', toolMemberSummary: { kind: 'file_edit', state: 'not_done', filename: FILE } } as Partial<AgentChatMessage>);
const editDone = (id: string, second: number) =>
  call(id, 'edit_file', { path: REPORT, new_text: 'y' }, second, { toolMemberSummary: { kind: 'file_edit', state: 'done', filename: FILE } } as Partial<AgentChatMessage>);
const writeDone = (id: string, second: number) =>
  call(id, 'fs_write', { path: REPORT, content: 'z', mode: 'overwrite' }, second, { toolMemberSummary: { kind: 'file_write', state: 'done', filename: FILE } } as Partial<AgentChatMessage>);

// ---- 1. a failure that a later step fixed is not red; identical failures are one row ----

describe('a failed step that a later step fixed', () => {
  it('fail, then the same file edited well: one ink row, nothing red (run 52 report-s5)', () => {
    const { container } = view(finished([refusedEdit('e1', 1), editDone('e2', 2)]));
    expect(countsOf(container)).toBe(`改了 1 份文件`);
    expect(red(container)).toHaveLength(0);
    openRun(container);
    expect(stepSentences(container)).toEqual([`改了 ${FILE}`]);
    expect(red(container)).toHaveLength(0);
    expect(container.querySelector('[data-status="failed"]')).toBeNull();
  });

  it('four failed edits, then a different tool writes the same file: one ink row (run 52 weekly-detail)', () => {
    const { container } = view(finished([
      refusedEdit('e1', 1, 'a'), refusedEdit('e2', 2, 'b'), refusedEdit('e3', 3, 'c'), refusedEdit('e4', 4, 'd'), writeDone('w1', 5),
    ]));
    expect(countsOf(container)).toBe('写了 1 份文件');
    openRun(container);
    expect(stepSentences(container)).toEqual([`写了 ${FILE}`]);
    expect(red(container)).toHaveLength(0);
  });

  it('the detailed process still lists every attempt, none of them red', () => {
    saveShowProcessDetail(true);
    const { container } = view(finished([refusedEdit('e1', 1, 'a'), refusedEdit('e2', 2, 'b'), writeDone('w1', 3)]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(3);
    expect(container.querySelectorAll('[data-repaired="true"]')).toHaveLength(2);
    expect(red(container)).toHaveLength(0);
  });

  it('a failure on another file is not fixed by it', () => {
    const { container } = view(finished([
      call('e1', 'edit_file', { path: 'workspace/other.md', new_string: 'a' }, 1,
        { eventStatus: 'denied', toolResult: 'refused', toolMemberSummary: { kind: 'file_edit', state: 'not_done', filename: 'other.md' } } as Partial<AgentChatMessage>),
      writeDone('w1', 2),
    ]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(2);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  // v3 w4 round 2: a repair is matched by full path when both steps carry one; a base name alone is not proof.
  it('the same base name in two folders: a good write in one does not fold the failure in the other', () => {
    const failedInA = call('e1', 'edit_file', { path: 'workspace/a/notes.md', new_string: 'a' }, 1,
      { eventStatus: 'denied', toolResult: 'refused', toolMemberSummary: { kind: 'file_edit', state: 'not_done', filename: 'notes.md' } } as Partial<AgentChatMessage>);
    const wroteInB = call('w1', 'fs_write', { path: 'workspace/b/notes.md', content: 'z', mode: 'overwrite' }, 2,
      { toolMemberSummary: { kind: 'file_write', state: 'done', filename: 'notes.md' } } as Partial<AgentChatMessage>);
    const { container } = view(finished([failedInA, wroteInB]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(2);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  it('the same folder and name: the failure is still folded', () => {
    const failed = call('e1', 'edit_file', { path: 'workspace/a/notes.md', new_string: 'a' }, 1,
      { eventStatus: 'denied', toolResult: 'refused', toolMemberSummary: { kind: 'file_edit', state: 'not_done', filename: 'notes.md' } } as Partial<AgentChatMessage>);
    const fixed = call('w1', 'fs_write', { path: 'workspace/a/notes.md', content: 'z', mode: 'overwrite' }, 2,
      { toolMemberSummary: { kind: 'file_write', state: 'done', filename: 'notes.md' } } as Partial<AgentChatMessage>);
    const { container } = view(finished([failed, fixed]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(1);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(0);
  });

  it('a step with no path (the member view carries only the base name) falls back to the base name', () => {
    const failed = call('e1', 'edit_file', { path: 'workspace/a/notes.md', new_string: 'a' }, 1,
      { eventStatus: 'denied', toolResult: 'refused', toolMemberSummary: { kind: 'file_edit', state: 'not_done', filename: 'notes.md' } } as Partial<AgentChatMessage>);
    const fixed = call('w1', 'fs_write', {}, 2, { toolMemberSummary: { kind: 'file_write', state: 'done', filename: 'notes.md' } } as Partial<AgentChatMessage>);
    const { container } = view(finished([failed, fixed]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(1);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(0);
  });

  // v3 w4 round 3 (review M2): the same file spelled differently, or a name the member view hides, is still the same file.
  const failedAt = (id: string, path: string, second: number, filename?: string) =>
    call(id, 'edit_file', { path, new_string: id }, second,
      { eventStatus: 'denied', toolResult: 'refused', toolMemberSummary: { kind: 'file_edit', state: 'not_done', ...(filename ? { filename } : {}) } } as Partial<AgentChatMessage>);
  const wroteAt = (id: string, path: string, second: number, filename?: string) =>
    call(id, 'fs_write', { path, content: 'z', mode: 'overwrite' }, second,
      { toolMemberSummary: { kind: 'file_write', state: 'done', ...(filename ? { filename } : {}) } } as Partial<AgentChatMessage>);

  it.each([
    ['./workspace/report.md', 'workspace/report.md'],
    ['/workspace/report.md', 'workspace/report.md'],
    ['workspace//report.md', 'workspace/report.md'],
    ['workspace/report.md', './workspace//report.md'],
  ])('the same file spelled %s and %s: the failure is fixed', (failedPath, fixedPath) => {
    const { container } = view(finished([failedAt('e1', failedPath, 1, 'report.md'), wroteAt('w1', fixedPath, 2, 'report.md')]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(1);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(0);
  });

  it('a file whose name the member view hides is matched by its full path', () => {
    const hidden = 'workspace/quarterlysalesreport20261130abcdef.md';
    const fixed = view(finished([failedAt('e1', hidden, 1), wroteAt('w1', hidden, 2)]));
    openRun(fixed.container);
    expect(fixed.container.querySelectorAll('.v3-step.is-bad')).toHaveLength(0);
    fixed.unmount();
    const other = view(finished([failedAt('e1', hidden, 1), wroteAt('w1', 'workspace/other/quarterlysalesreport20261130abcdef.md', 2)]));
    openRun(other.container);
    expect(other.container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  it('a failure that came after the last good change stays red', () => {
    const { container } = view(finished([editDone('e1', 1), refusedEdit('e2', 2)]));
    openRun(container);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });
});

describe('a failure nothing fixed', () => {
  it('a lone failure stays red', () => {
    const { container } = view(finished([refusedEdit('e1', 1)]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(1);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
    expect(container.querySelector('[data-testid="run-disclosure-step"]')?.getAttribute('data-status')).toBe('failed');
  });

  it('four identical failures are one red row with （4 次）', () => {
    const { container } = view(finished([refusedEdit('e1', 1, 'a'), refusedEdit('e2', 2, 'b'), refusedEdit('e3', 3, 'c'), refusedEdit('e4', 4, 'd')]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(1);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
    expect(stepSentences(container)[0]).toMatch(/（4 次）$/);
  });

  // v3 w4 round 3 (review S4): the count includes every attempt, and two files of one name are two problems.
  it('four identical failed attempts (the same arguments) are one red row with （4 次）', () => {
    const { container } = view(finished([refusedEdit('e1', 1), refusedEdit('e2', 2), refusedEdit('e3', 3), refusedEdit('e4', 4)]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(1);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
    expect(stepSentences(container)[0]).toMatch(/（4 次）$/);
  });

  it('failed attempts and then the same call that worked leave no failed row', () => {
    const worked = call('e3', 'edit_file', { path: REPORT, new_string: 'x' }, 3, { toolMemberSummary: { kind: 'file_edit', state: 'done', filename: FILE } } as Partial<AgentChatMessage>);
    const { container } = view(finished([refusedEdit('e1', 1), refusedEdit('e2', 2), worked]));
    openRun(container);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(0);
  });

  it('failed edits of two files of one name in two folders are two rows, not （2 次）', () => {
    const failed = (id: string, path: string, second: number) => call(id, 'edit_file', { path, new_string: id }, second,
      { eventStatus: 'denied', toolResult: 'refused', toolMemberSummary: { kind: 'file_edit', state: 'not_done', filename: 'notes.md' } } as Partial<AgentChatMessage>);
    const { container } = view(finished([failed('e1', 'workspace/a/notes.md', 1), failed('e2', 'workspace/b/notes.md', 2)]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(2);
    expect(stepSentences(container).join('')).not.toContain('次）');
  });

  it('failures that read differently are not merged', () => {
    const other = call('e2', 'edit_file', { path: 'workspace/other.md', new_string: 'b' }, 2,
      { eventStatus: 'denied', toolResult: 'refused', toolMemberSummary: { kind: 'file_edit', state: 'not_done', filename: 'other.md' } } as Partial<AgentChatMessage>);
    const { container } = view(finished([refusedEdit('e1', 1, 'a'), other]));
    openRun(container);
    expect(stepRows(container)).toHaveLength(2);
    expect(stepSentences(container).join('')).not.toContain('次）');
  });
});

// ---- 2. the live line never joins an internal label into a sentence ----

const delegation = (status: RunStepSnapshot['status'], summary?: string): RunStepSnapshot => ({
  id: 'dele', kind: 'a2a', title: 'Runtime event', status, visibility: 'visible', startedAt: now(), summary, details: summary,
  systemEvent: { type: 'runtime_action_started', metadata: { action_kind: 'a2a_delegation', runtime_task_id: 'task-1', status: 'running', target_agent_name: '[E2E] 第五十二轮助手' } },
});

describe('the live line of a delegation', () => {
  it('says the plain sentence, with no label and no 正在 in front of it (run 52 hire-s2)', () => {
    const { container } = view({ id: 'run', status: 'running', steps: [delegation('running', 'Delegated to [E2E] 第五十二轮助手; running in the background.')] });
    expect(liveOf(container)).toBe('已委派给 [E2E] 第五十二轮助手，后台执行中。');
    expect(container.textContent).not.toContain('运行状态');
  });

  // v3 w4 round 3 (review M4.2): a delegation that is pending, queued or in progress is under way too; it read as the raw
  // English summary or a reason code. (The wording stays the one the opened rows use: x3d:311 and :430 assert it.)
  it.each(['running', 'pending', 'queued', 'in_progress'])('a %s delegation reads as the same plain sentence, no English and no code', (status) => {
    const step: RunStepSnapshot = { ...delegation('running', 'Delegated to [E2E] 第五十二轮助手; running in the background.'),
      systemEvent: { type: 'runtime_action_started', metadata: { action_kind: 'a2a_delegation', runtime_task_id: 'task-1', status, target_agent_name: '[E2E] 第五十二轮助手' } } };
    const { container } = view({ id: 'run', status: 'running', steps: [{ ...step, summary: status === 'running' ? step.summary : 'delegation_started' }] });
    expect(liveOf(container)).toBe('已委派给 [E2E] 第五十二轮助手，后台执行中。');
  });

  it('a notice with no sentence of its own reads as thinking, never as its label', () => {
    const notice: RunStepSnapshot = { id: 'n', kind: 'event', title: 'Runtime event', status: 'running', visibility: 'visible', startedAt: now(),
      systemEvent: { type: 'runtime_action_progress', metadata: {} } };
    const { container } = view({ id: 'run', status: 'running', steps: [notice] });
    expect(liveOf(container)).toBe('思考中…');
  });

  it('a tool step still reads 正在 plus what it does', () => {
    const read: RunStepSnapshot = { id: 'r', kind: 'file', title: 'Read file', status: 'running', visibility: 'collapsed', startedAt: now(), summary: 'sales-run52.csv',
      details: { toolName: 'read_file', args: { path: 'workspace/sales-run52.csv' } } };
    const { container } = view({ id: 'run', status: 'running', steps: [read] });
    expect(liveOf(container)).toBe('正在读取文件 sales-run52.csv');
  });
});

// ---- 3. narration the member cannot read gives way to the step's own words ----

const narration = (text: string, second: number): RunStepSnapshot =>
  ({ id: `say-${second}`, kind: 'reasoning', title: 'Thinking', status: 'done', visibility: 'collapsed', startedAt: now(second), details: text });
const readingCsv: RunStepSnapshot = { id: 'read', kind: 'file', title: 'Read file', status: 'running', visibility: 'collapsed', startedAt: now(), summary: 'sales-run52.csv',
  details: { toolName: 'read_file', args: { path: 'workspace/sales-run52.csv' } } };

describe('narration in another language on the live line', () => {
  it('English narration with a Chinese interface shows the current step instead (run 52 report-s2)', () => {
    const { container } = view({ id: 'run', status: 'running', steps: [readingCsv, narration("I'll start by reading the uploaded CSV to get the exact data, then build the analysis.", 2)] });
    expect(liveOf(container)).toBe('正在读取文件 sales-run52.csv');
  });

  it('English narration with nothing running reads as thinking', () => {
    const { container } = view({ id: 'run', status: 'running', steps: [narration("I'll start by reading the file.", 2)] });
    expect(liveOf(container)).toBe('思考中…');
  });

  it('Chinese narration is shown as it is', () => {
    const { container } = view({ id: 'run', status: 'running', steps: [readingCsv, narration('先读一下上传的 CSV，再做分析。', 2)] });
    expect(liveOf(container)).toBe('先读一下上传的 CSV，再做分析。');
  });

  // v3 w4 round 3 (review S3): the language of the line is the language of most of it, not of one word in it.
  it.each([
    "I'll start by reading 销售要点.md to get the exact data.",
    "I'll delegate this to 白鹭助手.",
  ])('English narration with a Chinese name in it still gives way to the step: %s', (text) => {
    const { container } = view({ id: 'run', status: 'running', steps: [readingCsv, narration(text, 2)] });
    expect(liveOf(container)).toBe('正在读取文件 sales-run52.csv');
  });

  it('Chinese narration with a file name in it is shown as it is', () => {
    const { container } = view({ id: 'run', status: 'running', steps: [readingCsv, narration('正在读 sales-run52.csv 的数据', 2)] });
    expect(liveOf(container)).toBe('正在读 sales-run52.csv 的数据');
  });

  it('an English interface still shows English narration', () => {
    Object.assign(i18n, { language: 'en' });
    const { container } = view({ id: 'run', status: 'running', steps: [readingCsv, narration("I'll start by reading the uploaded CSV.", 2)] });
    expect(liveOf(container)).toBe("I'll start by reading the uploaded CSV.");
  });
});

// ---- 4. the live line carries no markdown marks, including a pair cut in half ----

const runningWith = (text: string): RunTimelineSnapshot =>
  ({ id: 'run', status: 'running', steps: [{ id: 'say', kind: 'reasoning', title: 'Thinking', status: 'done', visibility: 'collapsed', details: text }] });

describe('a pair of marks cut in half', () => {
  it.each([
    ['周报已按你的固定格式出稿：**本周销售周报（11/', '周报已按你的固定格式出稿：本周销售周报（11/'],
    ['**本周销售', '本周销售'],
    ['结论：**加粗的内容*', '结论：加粗的内容'],
    ['先看一下 **', '先看一下 '.trim()],
    ['**报告已生成，**共 3 份', '报告已生成，共 3 份'],
  ])('the live line shows no star for %s', (raw, plain) => {
    const { container } = view(runningWith(raw));
    expect(liveOf(container)).toBe(plain);
    expect(liveOf(container)).not.toContain('*');
  });

  it('a status that comes from a notice, not from narration, is plain words too', () => {
    const notice: RunStepSnapshot = { id: 'n', kind: 'event', title: 'Runtime event', status: 'running', visibility: 'visible', startedAt: now(),
      summary: '已拉取 **16 条是占位帖** 和 **第二批', systemEvent: { type: 'runtime_action_progress', metadata: {} } };
    const { container } = view({ id: 'run', status: 'running', steps: [notice] });
    expect(liveOf(container)).toBe('已拉取 16 条是占位帖 和 第二批');
  });

  it.each([
    '营收=单价*销量，毛利=营收*毛利率', '查找 *.csv 和 *.md',
  ])('a single star stays as written: %s', (words) => {
    const { container } = view(runningWith(words));
    expect(liveOf(container)).toBe(words);
  });

  // v3 w4 round 3: the pairs the first strip did not recognise (review S2). One strip removes every `**`, `__`, `~~` and
  // backtick, and a link whole or cut keeps its text; a `*` cut off the end of a bold goes too.
  it.each([
    ['正在生成**本周销售周报（11/', '正在生成本周销售周报（11/'],
    ['周报已出稿：**《本周销售周报（11/', '周报已出稿：《本周销售周报（11/'],
    ['结论：**「本周业绩', '结论：「本周业绩'],
    ['先看一下 **...', '先看一下 ...'],
    ['结论：**加粗的内容*...', '结论：加粗的内容...'],
    ['结论：**加粗的内容*…', '结论：加粗的内容…'],
    ['正在读 `sales-run52.csv 的数据', '正在读 sales-run52.csv 的数据'],
    ['~~旧版周报', '旧版周报'],
    ['参考 [销售规范](https://example.com/do', '参考 销售规范'],
    ['参考 [销售规范](', '参考 销售规范'],
    ['计算 2**10 = 1024', '计算 210 = 1024'],
    ['扫描 **/*.ts', '扫描 /*.ts'],
  ])('the live line shows no mark for %s', (raw, plain) => {
    const { container } = view(runningWith(raw));
    expect(liveOf(container)).toBe(plain);
  });

  // A notice's summary is not narration, so no language test sits between it and the strip.
  it.each([
    ['已拉取 **16 条是占位帖*...', '已拉取 16 条是占位帖...'],
    ['正在读 `sales-run52.csv', '正在读 sales-run52.csv'],
  ])('a notice\'s summary cut in half shows no mark either: %s', (summary, plain) => {
    const notice: RunStepSnapshot = { id: 'n', kind: 'event', title: 'Runtime event', status: 'running', visibility: 'visible', startedAt: now(),
      summary, systemEvent: { type: 'runtime_action_progress', metadata: {} } };
    const { container } = view({ id: 'run', status: 'running', steps: [notice] });
    expect(liveOf(container)).toBe(plain);
  });
});

// ---- 5. a finished run says what was done ----

describe('what a finished run counts', () => {
  const remember = (id: string, tool: string, second: number) =>
    call(id, tool, { content: '周报先放日期区间，再放结论' }, second, { toolRemembered: { text: '周报先放日期区间，再放结论' } } as Partial<AgentChatMessage>);
  const deepwiki = (id: string, second: number, appLabel = 'DeepWiki') =>
    call(id, 'mcp_ask_wiki_question', { repoName: 'facebook/react', question: 'what is it for?' }, second,
      { toolMemberSummary: { kind: 'mcp_app', state: 'done', appLabel } } as Partial<AgentChatMessage>);

  it('a memory run reads 记住了 1 条, not 做了 N 步 (run 52 memory-s1)', () => {
    const { container } = view(finished([remember('m1', 'save_memory', 1)]));
    expect(countsOf(container)).toBe('记住了 1 条');
    expect(container.textContent).not.toContain('做了');
    openRun(container);
    expect(stepSentences(container)).toEqual(['记住了 1 条']);
  });

  it('a save and an update are two memories; searching memory is not remembering', () => {
    const search = call('s1', 'search_memory', { query: '周报' }, 1, { toolMemberSummary: { kind: 'memory_search', state: 'done' } } as Partial<AgentChatMessage>);
    const { container } = view(finished([search, remember('m1', 'save_memory', 2), remember('m2', 'update_memory', 3)]));
    expect(countsOf(container)).toBe('记住了 2 条');
  });

  it('a memory the backend did not keep (held, rejected, failed) is not counted as remembered', () => {
    const held = call('m1', 'save_memory', { content: 'x' }, 1, { toolResult: '[Held] sensitive: needs review' });
    const failed = call('m2', 'update_memory', { content: 'x' }, 2, { eventStatus: 'failed', toolResult: 'no' });
    const { container } = view(finished([held, failed]));
    expect(container.textContent).not.toContain('记住了');
  });

  it('a connected app call reads 用了 <the app\'s name> (run 52 deepwiki)', () => {
    const { container } = view(finished([deepwiki('d1', 1)]));
    expect(countsOf(container)).toBe('用了 DeepWiki');
    expect(container.textContent).not.toContain('做了');
    openRun(container);
    expect(stepSentences(container)).toEqual(['用了 DeepWiki']);
  });

  it('two calls to one app, and calls to two apps', () => {
    const one = view(finished([deepwiki('d1', 1), deepwiki('d2', 2)]));
    expect(countsOf(one.container)).toBe('用了 DeepWiki');
    one.unmount();
    const two = view(finished([deepwiki('d1', 1), deepwiki('d2', 2, '公司百科')]));
    expect(countsOf(two.container)).toBe('用了 DeepWiki、公司百科');
  });

  it('sits next to the other counts in the order things happened', () => {
    const read = call('r1', 'read_file', { path: 'workspace/a.md' }, 1);
    const { container } = view(finished([read, deepwiki('d1', 2), remember('m1', 'save_memory', 3)]));
    expect(countsOf(container)).toBe('看了 1 份文件 · 用了 DeepWiki · 记住了 1 条');
  });
});

// ---- 6. bookkeeping is not work ----

describe('steps that do no work for the member', () => {
  const clock = (id: string, second: number) => call(id, 'get_current_time', {}, second);
  const finding = (id: string, second: number) => call(id, 'record_finding', { note: '口径已核对' }, second);

  it('reading the clock and noting a finding are not rows and not counted (run 52 report-s4, weekly-s3)', () => {
    const { container } = view(finished([call('r1', 'read_file', { path: 'workspace/a.md' }, 1), clock('t1', 2), finding('f1', 3)]));
    expect(countsOf(container)).toBe('看了 1 份文件');
    openRun(container);
    expect(stepSentences(container)).toEqual(['看了 a.md']);
    expect(container.textContent).not.toContain('查看时间');
    expect(container.textContent).not.toContain('处理请求');
  });

  it('a run of nothing else draws no line at all', () => {
    const { container } = view(finished([clock('t1', 1), finding('f1', 2)]));
    expect(container.querySelector('[data-testid="run-disclosure-block"]')).toBeNull();
  });
});
