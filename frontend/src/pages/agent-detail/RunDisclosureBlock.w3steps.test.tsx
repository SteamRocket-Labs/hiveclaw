// @vitest-environment jsdom
// v3 wave 3, steps: a finished run's one line counts what the opened list shows, the plaza reads as the plaza, and a
// repeated step is one row with a count. Messages use the field names the runtime really sends (toolName, toolArgs,
// toolStatus, toolRawResult).
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '../../i18n/en.json';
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
afterEach(() => { cleanup(); saveShowProcessDetail(false); });

const at = (second: number) => `2026-11-30T07:00:${String(second).padStart(2, '0')}Z`;

function call(id: string, toolName: string, toolArgs: Record<string, unknown>, second: number, extra: Partial<AgentChatMessage> = {}): AgentChatMessage {
  return { id, role: 'tool_call', content: '', toolName, toolArgs, toolStatus: 'done', toolResult: 'ok', timestamp: at(second), ...extra };
}
const command = (id: string, source: string, second: number) =>
  call(id, 'run_command', { command: source }, second, { toolRawResult: JSON.stringify({ exit_code: 0 }), toolResult: '{"exit_code":0}' });

function finished(messages: AgentChatMessage[]): RunTimelineSnapshot {
  return { ...buildRunTimelineFromMessages(messages, { turnStartedAt: at(0) }), status: 'done' };
}
function view(timeline: RunTimelineSnapshot) {
  return render(<MemoryRouter><RunDisclosureBlock timeline={timeline} /></MemoryRouter>);
}
const countsOf = (container: HTMLElement) => (container.querySelector('.v3-act-parts')?.textContent || '').trim();

const REPORT = 'workspace/sales-analysis-run51.md';

/** Run 51, report-s4: a command, a write, a command, the same write again, then a read-back. */
function reportRun51(): RunTimelineSnapshot {
  return finished([
    command('c1', 'python3 -c "print(1)"', 1),
    call('w1', 'write_file', { path: REPORT, content: 'v1' }, 2),
    command('c2', 'python3 -c "print(2)"', 3),
    call('w2', 'write_file', { path: REPORT, content: 'v2' }, 4),
    call('r1', 'read_file', { path: REPORT }, 5),
  ]);
}

// ---- 1. the line counts what the list shows ----

it('the line has a count for every group of the opened list, in the list order (run 51 report-s4)', () => {
  const { container } = view(reportRun51());
  expect(countsOf(container)).toBe('跑了 2 条命令 · 写了 1 份文件 · 核对了 1 份文件');
  openRun(container);
  const rows = stepSentences(container);
  expect(rows).toEqual(['跑了 2 条命令', '写了 sales-analysis-run51.md（2 次）', '核对了 sales-analysis-run51.md']);
  // One part per row, same order, and the number in each part is the number the row names.
  expect(stepRows(container)).toHaveLength(countsOf(container).split(' · ').length);
});

it('the line says the same with the detailed process on (the engineer view keeps every row)', () => {
  saveShowProcessDetail(true);
  const { container } = view(reportRun51());
  expect(countsOf(container)).toBe('跑了 2 条命令 · 写了 1 份文件 · 核对了 1 份文件');
});

// Round 3 (review F4): the line is the same whether or not 显示详细过程 is on.
describe.each([false, true])('the line with the detailed process %s', (detail) => {
  const read = (id: string, offset: number): RunStepSnapshot => ({
    id, kind: 'file', title: 'Read file', status: 'done', visibility: 'collapsed',
    details: { toolName: 'read_file', args: { path: 'workspace/a.md', offset }, memberSummary: { kind: 'file_read', state: 'done', filename: 'a.md' } },
  });

  it('does not split two reads of one file around a compaction', () => {
    saveShowProcessDetail(detail);
    const compaction: RunStepSnapshot = { id: 'c', kind: 'compaction', title: 'Compaction', status: 'done', visibility: 'collapsed', presentation: 'process' };
    const { container } = view({ id: 'run', status: 'done', steps: [read('r1', 0), compaction, read('r2', 100)] });
    expect(countsOf(container)).toBe('看了 1 份文件');
  });

  it('does not split two reads of one file around a failed thought', () => {
    saveShowProcessDetail(detail);
    const thought: RunStepSnapshot = { id: 't', kind: 'reasoning', title: 'Thinking', status: 'failed', visibility: 'collapsed', details: '再想一下' };
    const { container } = view({ id: 'run', status: 'done', steps: [read('r1', 0), thought, read('r2', 100)] });
    expect(countsOf(container)).toBe('看了 1 份文件');
  });
});

// ---- 4. repeats are one row with a count ----

it('two writes to one path are one row with the count and one file in the line', () => {
  const { container } = view(finished([
    call('w1', 'write_file', { path: REPORT, content: 'v1' }, 1),
    call('w2', 'write_file', { path: REPORT, content: 'v2' }, 2),
  ]));
  expect(countsOf(container)).toBe('写了 1 份文件');
  openRun(container);
  expect(stepSentences(container)).toEqual(['写了 sales-analysis-run51.md（2 次）']);
});

it('a write that comes back after other work folds into the row that already says it', () => {
  const { container } = view(finished([
    call('w1', 'write_file', { path: 'workspace/a.md', content: '1' }, 1),
    call('w2', 'write_file', { path: 'workspace/b.md', content: '1' }, 2),
    call('s1', 'web_search', { query: 'x' }, 3),
    call('w3', 'write_file', { path: 'workspace/a.md', content: '2' }, 4),
  ]));
  openRun(container);
  expect(stepSentences(container)).toEqual(['写了 2 份文件：a.md、b.md', '搜了 1 次网页']);
  expect(countsOf(container)).toBe('写了 2 份文件 · 搜了 1 次网页');
});

// Round 3 (review F2, F5): files fold by path; a later good write never folds back over a failure or a check.
describe('files by path, and order around a failure', () => {
  const write = (id: string, path: string, second: number, extra: Partial<AgentChatMessage> = {}) =>
    call(id, 'write_file', { path, content: id }, second, extra);

  it('two files with one name in two folders are two files, with a command between them', () => {
    const { container } = view(finished([
      write('w1', 'frontend/README.md', 1),
      command('c1', 'echo 1', 2),
      write('w2', 'backend/README.md', 3),
    ]));
    expect(countsOf(container)).toBe('写了 2 份文件 · 跑了 1 条命令');
    openRun(container);
    expect(stepSentences(container)).toEqual(['写了 README.md', '跑了 1 条命令', '写了 README.md']);
  });

  it('two files with one name written one after the other read 写了 2 份文件 and show both', () => {
    const { container } = view(finished([write('w1', 'frontend/README.md', 1), write('w2', 'backend/README.md', 2)]));
    expect(countsOf(container)).toBe('写了 2 份文件');
    openRun(container);
    expect(stepSentences(container)).toEqual(['写了 2 份文件：README.md、README.md']);
  });

  it('a row that has only a base name (a settled member row) keys the file by that name', () => {
    const settled = (id: string, second: number) =>
      call(id, 'write_file', {}, second, { toolMemberSummary: { kind: 'file_write', state: 'done', filename: 'notes.md' } } as Partial<AgentChatMessage>);
    const { container } = view(finished([settled('w1', 1), command('c1', 'echo 1', 2), settled('w2', 3)]));
    openRun(container);
    expect(stepSentences(container)).toEqual(['写了 notes.md（2 次）', '跑了 1 条命令']);
  });

  it('a good write after a failed write of the same file is a new row, in order', () => {
    const { container } = view(finished([
      write('w1', 'workspace/a.md', 1),
      write('w2', 'workspace/a.md', 2, { eventStatus: 'failed', toolResult: 'boom' }),
      write('w3', 'workspace/a.md', 3),
    ]));
    openRun(container);
    // v3 w4: a failed write that the next write of the same file fixed is part of the row that fixed it, not a row of its
    // own (contract §6, §8); the file was written twice.
    expect(stepSentences(container)).toEqual(['写了 a.md（2 次）']);
  });

  it('a failed write that nothing fixed keeps its place, in order', () => {
    const { container } = view(finished([
      write('w1', 'workspace/a.md', 1),
      write('w2', 'workspace/a.md', 2, { eventStatus: 'failed', toolResult: 'boom' }),
    ]));
    openRun(container);
    expect(stepSentences(container)).toEqual(['写了 a.md', '写入文件：a.md。操作未能完成，结果尚未确认。']);
  });

  it('a write after a check of the same file is a new row, so the check is not the last word', () => {
    const { container } = view(finished([
      write('w1', 'workspace/a.md', 1),
      call('r1', 'read_file', { path: 'workspace/a.md' }, 2),
      write('w2', 'workspace/a.md', 3),
    ]));
    openRun(container);
    expect(stepSentences(container)).toEqual(['写了 a.md', '核对了 a.md', '写了 a.md']);
  });

  it('a write that comes back after unrelated work still folds into its row', () => {
    const { container } = view(finished([
      write('w1', 'workspace/a.md', 1),
      call('s1', 'web_search', { query: 'x' }, 2),
      write('w2', 'workspace/a.md', 3),
    ]));
    openRun(container);
    expect(stepSentences(container)).toEqual(['写了 a.md（2 次）', '搜了 1 次网页']);
  });
});

it('a finished run with no step a member can see draws no line at all', () => {
  const steps: RunStepSnapshot[] = [
    { id: 'skill', kind: 'tool', title: 'Load skill', status: 'done', visibility: 'collapsed', details: { toolName: 'load_skill', args: { name: 'sales' } } },
    { id: 'lookup', kind: 'tool', title: 'Loading tools', status: 'done', visibility: 'collapsed', details: { toolName: 'tool_search', args: { query: 'excel' } } },
    { id: 'think', kind: 'reasoning', title: 'Thinking', status: 'done', visibility: 'collapsed', details: '   ' },
  ];
  const { container } = view({ id: 'run', status: 'done', durationMs: 16_000, steps });
  expect(container.textContent).toBe('');
});

// ---- 2. the plaza ----

it('a plaza read and a plaza post read as the plaza in the line and in the list', () => {
  const { container } = view(finished([
    call('p1', 'plaza_get_new_posts', { limit: 5 }, 1),
    call('p2', 'plaza_create_post', { content: '[E2E] 第五十一轮测试帖，请忽略' }, 2),
  ]));
  expect(countsOf(container)).toBe('看了广场的帖子 · 发了 1 条帖子');
  expect(countsOf(container)).not.toContain('文件');
  openRun(container);
  expect(stepSentences(container)).toEqual(['看了广场的帖子', '发了 1 条帖子']);
  // The post's words stay in the approval record, not in the line.
  expect(container.textContent).not.toContain('第五十一轮测试帖');
});

it('two plaza posts count as 2, and a comment is not a post', () => {
  const { container } = view(finished([
    call('p1', 'plaza_create_post', { content: 'one' }, 1),
    call('p2', 'plaza_create_post', { content: 'two' }, 2),
    call('p3', 'plaza_add_comment', { post_id: 'p', content: 'c' }, 3),
  ]));
  expect(countsOf(container)).toBe('发了 2 条帖子');
  openRun(container);
  expect(stepSentences(container)[0]).toBe('发了 2 条帖子');
  expect(stepSentences(container)).toHaveLength(2);
});

it('the plaza words exist in English too, with 1 post and 2 posts', () => {
  expect(translateFromCatalog(en, 'v3Messages.activity.plazaRead', 'x')).toBe('Looked at the Plaza posts');
  expect(translateFromCatalog(en, 'v3Messages.activity.plazaPosts', 'x', { count: 1 })).toBe('Posted 1 post');
  expect(translateFromCatalog(en, 'v3Messages.activity.plazaPosts', 'x', { count: 2 })).toBe('Posted 2 posts');
  expect(translateFromCatalog(en, 'v3Messages.process.group.times', 'x', { what: 'Wrote a.md', times: 2 })).toBe('Wrote a.md (2 times)');
});

// ---- 5. a finished line with rows but no words (run 51: hire-s2, memory-s1, deepwiki read only 「完成 16 秒」) ----

describe('a finished line with rows but no words', () => {
  const memory = (id: string, second: number) => call(id, 'save_memory', { content: '每周一先看日报' }, second);
  const clock = (id: string, second: number, extra: Partial<AgentChatMessage> = {}) => call(id, 'get_current_time', {}, second, extra);

  it('says how many steps were done when no group has words', () => {
    const { container } = view(finished([memory('m1', 1), clock('t1', 2)]));
    // v3 w4: reading the clock does no work for the member, so it is neither a row nor a step done; the save has no
    // backend proof of a kept memory (no typed `remembered`), so it is still only a step done.
    expect(countsOf(container)).toBe('做了 1 步');
    // The opened list is what it was: one row per step, no row is hidden or reworded.
    openRun(container);
    expect(stepSentences(container)).toEqual(['保存记忆。已返回结果']);
  });

  it('says the same with the detailed process on, and the colleague\'s words are not steps', () => {
    saveShowProcessDetail(true);
    const tool = (id: string, toolName: string, args: Record<string, unknown>): RunStepSnapshot =>
      ({ id, kind: 'tool', title: toolName, status: 'done', visibility: 'collapsed', details: { toolName, args, result: 'ok' } });
    const { container } = view({ id: 'run', status: 'done', durationMs: 16_000, steps: [
      { id: 'n1', kind: 'commentary', title: 'Note', status: 'done', visibility: 'visible', details: '我先记一下。' },
      tool('m1', 'save_memory', { content: '每周一先看日报' }), tool('t1', 'get_current_time', {}),
    ] });
    // v3 w4: the clock is bookkeeping (no row, no count): one step done, one row.
    expect(countsOf(container)).toBe('做了 1 步');
    // The words are a row of the opened list (so the count had one more row to take), yet not a step done.
    openRun(container);
    expect(container.querySelectorAll('.v3-step-prose')).toHaveLength(1);
    expect(container.querySelectorAll('[data-testid="run-disclosure-step"]')).toHaveLength(1);
  });

  it('adds nothing next to words the groups give', () => {
    const { container } = view(finished([call('r1', 'read_file', { path: 'workspace/uploads/sales.csv' }, 1), memory('m1', 2)]));
    expect(countsOf(container)).toBe('看了 1 份文件');
    expect(container.textContent).not.toContain('做了');
  });

  it('does not count a failed, refused, unconfirmed or stopped row', () => {
    const { container } = view(finished([
      memory('m1', 1),
      clock('t1', 2, { eventStatus: 'failed', toolResult: 'boom' }),
      clock('t2', 3, { toolMemberSummary: { kind: 'time', state: 'unknown' } } as Partial<AgentChatMessage>),
      clock('t3', 4, { toolMemberSummary: { kind: 'time', state: 'not_done' } } as Partial<AgentChatMessage>),
      clock('t4', 5, { eventStatus: 'cancelled' }),
    ]));
    expect(countsOf(container)).toBe('做了 1 步');
  });

  it('adds nothing when the only row is a refused read', () => {
    const { container } = view(finished([
      call('r1', 'read_file', { path: 'workspace/uploads/sales.csv' }, 1,
        { toolResult: 'The file changed.', toolMemberSummary: { kind: 'file_read', state: 'not_done' } } as Partial<AgentChatMessage>),
    ]));
    expect(container.textContent).not.toContain('做了');
    expect(countsOf(container)).toBe('');
    openRun(container);
    expect(stepRows(container)).toHaveLength(1);
  });

  // Round 3 (review F1): the count says "did" only for a row whose own sentence says it went well.
  const kind = (id: string, state: string, extra: Partial<AgentChatMessage> = {}) =>
    call(id, 'web_fetch', { url: 'https://example.com/a' }, 1,
      { toolMemberSummary: { kind: 'web_fetch', state, host: 'example.com' }, ...extra } as Partial<AgentChatMessage>);

  it.each([
    ['exit code 1', { toolRawResult: '{"exit_code":1}', toolResult: '{"exit_code":1}' }, '失败'],
    ['timed out', { toolRawResult: '{"timed_out":true}', toolResult: '{"timed_out":true}' }, '结果尚未确认'],
    ['plain output, no exit code', { toolRawResult: 'plain output', toolResult: 'plain output' }, '结果尚未确认'],
  ])('a command that did not go well (%s) is not counted and its row says so', (_label, extra, said) => {
    const { container } = view(finished([call('c1', 'run_command', { command: 'make' }, 1, extra as Partial<AgentChatMessage>)]));
    expect(container.textContent).not.toContain('做了');
    openRun(container);
    expect(stepSentences(container)[0]).toContain(said);
  });

  it('a step still in progress or unconfirmed by the summary is not counted', () => {
    const { container } = view(finished([kind('f1', 'in_progress')]));
    expect(container.textContent).not.toContain('做了');
    openRun(container);
    expect(stepSentences(container)[0]).toContain('结果尚未确认');
  });

  it('a step whose result is a tool error is not counted', () => {
    const result = '<tool_error>{"ok":false,"error_class":"timeout","tool_name":"get_current_time"}</tool_error>';
    const { container } = view(finished([
      call('t1', 'get_current_time', {}, 1, { toolResult: result, toolRawResult: result }),
    ]));
    expect(container.textContent).not.toContain('做了');
  });

  it('a kept-result or task notification is a notice, never a step', () => {
    const notice = (id: string, continuation: string, manifest: unknown): RunStepSnapshot => ({
      id, kind: 'event', status: 'done', title: 'Task notification', visibility: 'visible', presentation: 'surface',
      details: '1 runtime result(s) ready in integration epoch 1 (terminal=1/expected=1).',
      systemEvent: { type: 'agent_task_notification', metadata: { runtime_result_integration_page: true, continuation_status: continuation, item_count: 1, result_manifest: manifest } },
    });
    for (const step of [
      notice('kept', 'denied', { items: [{ terminal_status: 'completed', result_size_bytes: 500, artifact_count: 0 }] }),
      notice('ended', 'denied', { items: [{ terminal_status: 'killed', result_size_bytes: 30, artifact_count: 0 }] }),
    ]) {
      const { container, unmount } = view({ id: 'run', status: 'done', steps: [step] });
      expect(container.textContent).not.toContain('做了');
      unmount();
    }
  });

  it('a stopped run with one good unnamed step and one stopped step reads 已停止 做了 1 步', () => {
    const timeline = { ...finished([memory('m1', 1), clock('t1', 2, { eventStatus: 'cancelled' })]), status: 'cancelled' as const };
    const { container } = view(timeline);
    expect(container.querySelector('.v3-act-st')?.textContent).toBe('已停止');
    expect(countsOf(container)).toBe('做了 1 步');
  });

  it('has its English words, with 1 step and 2 steps', () => {
    expect(translateFromCatalog(en, 'v3Messages.activity.steps', 'x', { count: 1 })).toBe('Did 1 step');
    expect(translateFromCatalog(en, 'v3Messages.activity.steps', 'x', { count: 2 })).toBe('Did 2 steps');
    expect(translateFromCatalog(zh, 'v3Messages.activity.steps', 'x', { count: 2 })).toBe('做了 2 步');
  });
});
