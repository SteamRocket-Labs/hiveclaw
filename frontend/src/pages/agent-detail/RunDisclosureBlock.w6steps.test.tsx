// @vitest-environment jsdom
// v3 wave 6, steps (run 54 weekly-steps): a finished, successful tool step that keeps its own row folds into an earlier
// row in the same list that reads the same (same tool, same sentence, same detail), wherever that row sits, showing
// 「{{what}}（{{times}} 次）」. Messages use the field names the backend really returns: native memberSummary (`kind`,
// `state`, `found`, `filename`) and `code_execution_result`.
import { cleanup, render } from '@testing-library/react';
import i18n from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { saveShowProcessDetail } from '../../utils/processDetailPreference';
import { buildRunTimelineFromMessages, type RunTimelineSnapshot } from './chatDisclosureReducer';
import type { AgentChatMessage } from './chatRuntime';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun, stepRows, stepSentences } from './runDisclosureTestHelpers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallback, values),
  }),
}));

const originalLanguage = i18n.language;
beforeEach(() => { Object.assign(i18n, { language: 'zh' }); });
afterEach(() => { cleanup(); saveShowProcessDetail(false); Object.assign(i18n, { language: originalLanguage }); });

const at = (second: number) => `2026-11-30T10:22:${String(second).padStart(2, '0')}Z`;

/** A settled member-view tool step: no arguments, typed memberSummary from backend serialization. */
function summarizedStep(
  id: string,
  toolName: string,
  toolMemberSummary: Record<string, unknown>,
  second: number,
  extra: Partial<AgentChatMessage> = {},
): AgentChatMessage {
  return {
    id,
    role: 'tool_call',
    content: '',
    toolName,
    toolStatus: 'done',
    toolResult: '',
    timestamp: at(second),
    toolMemberSummary,
    ...extra,
  } as unknown as AgentChatMessage;
}

function commandStep(id: string, second: number, exitCode = 0): AgentChatMessage {
  return {
    id,
    role: 'tool_call',
    content: '',
    toolName: 'execute_code',
    toolArgs: {},
    toolStatus: 'done',
    toolResult: 'ok',
    timestamp: at(second),
    sessionItem: { payload: { code_execution_result: { exit_code: exitCode, timed_out: false } } },
  } as unknown as AgentChatMessage;
}

const memoryRead = (id: string, second: number) =>
  summarizedStep(id, 'load_memory', { kind: 'memory_read', state: 'done' }, second);
const listFiles = (id: string, second: number) =>
  summarizedStep(id, 'list_files', { kind: 'file_list', state: 'done' }, second);
const readFile = (id: string, filename: string, second: number) =>
  summarizedStep(id, 'read_file', { kind: 'file_read', state: 'done', filename }, second);
const companyKb = (id: string, found: boolean, second: number) =>
  summarizedStep(id, 'search_company_kb', { kind: 'company_kb_search', state: 'done', found }, second);
const personalKb = (id: string, found: boolean, second: number) =>
  summarizedStep(id, 'search_personal_kb', { kind: 'personal_kb_search', state: 'done', found }, second);

/** Run 54 weekly-report sequence (17 tool calls -> previously 13 rows with repeats, now 7 unique rows). */
function run54WeeklyMessages(): AgentChatMessage[] {
  return [
    memoryRead('m1', 1),
    listFiles('l1', 2),
    readFile('r1', 'weekly-report-template.md', 3),
    readFile('r2', 'weekly-report-2026-11-30_2026-12-06.md', 4),
    listFiles('l2', 5),
    commandStep('c1', 6, 0),
    commandStep('c2', 7, 0),
    commandStep('c3', 8, 0),
    companyKb('ck1', false, 9),
    readFile('r3', 'sales-run54-analysis.md', 10),
    readFile('r4', 'weekly-report-2026-11-30_2026-12-06-v3.md', 11),
    companyKb('ck2', false, 12),
    companyKb('ck3', false, 13),
    personalKb('pk1', false, 14),
    companyKb('ck4', false, 15),
    companyKb('ck5', false, 16),
    personalKb('pk2', false, 17),
  ];
}

function finishedTimeline(messages: AgentChatMessage[]): RunTimelineSnapshot {
  return { ...buildRunTimelineFromMessages(messages, { turnStartedAt: at(0) }), status: 'done' };
}

function view(messages: AgentChatMessage[]) {
  return render(<MemoryRouter><RunDisclosureBlock timeline={finishedTimeline(messages)} /></MemoryRouter>);
}

const countsOf = (container: HTMLElement) => (container.querySelector('.v3-act-parts')?.textContent || '').trim();

describe('v3 w6: finished successful tool steps fold when they read the same', () => {
  it('folds run 54 weekly-report sequence into 7 rows in order of first appearance, with no duplicate rows', () => {
    const { container } = view(run54WeeklyMessages());
    // Summary line stays unchanged: knowledge searches never count as web searches.
    expect(countsOf(container)).toBe('看了 4 份文件 · 跑了 3 条命令');
    expect(countsOf(container)).not.toContain('网页');
    openRun(container);
    const rows = stepSentences(container);
    expect(rows).toEqual([
      '读取了记忆',
      '列出了文件夹里的文件（2 次）',
      '看了 2 份文件：weekly-report-template.md、weekly-report-2026-11-30_2026-12-06.md',
      '跑了 3 条命令',
      '查找公司资料，没有找到相关内容（5 次）',
      '看了 2 份文件：sales-run54-analysis.md、weekly-report-2026-11-30_2026-12-06-v3.md',
      '查找个人资料，没有找到相关内容（2 次）',
    ]);
    expect(new Set(rows).size).toBe(rows.length);
  });

  it('keeps a search that found something and one that found nothing as two separate rows', () => {
    const { container } = view([
      companyKb('ck1', false, 1),
      companyKb('ck2', true, 2),
      companyKb('ck3', false, 3),
    ]);
    openRun(container);
    expect(stepSentences(container)).toEqual([
      '查找公司资料，没有找到相关内容（2 次）',
      '查找公司资料，找到了相关内容',
    ]);
  });

  it('folds two identical successful rows with other rows between them into the first with （2 次）', () => {
    const { container } = view([
      listFiles('l1', 1),
      readFile('r1', 'sales.csv', 2),
      memoryRead('m1', 3),
      listFiles('l2', 4),
    ]);
    openRun(container);
    expect(stepSentences(container)).toEqual([
      '列出了文件夹里的文件（2 次）',
      '看了 sales.csv',
      '读取了记忆',
    ]);
  });

  it('keeps every call listed in the detailed view (显示详细过程)', () => {
    saveShowProcessDetail(true);
    const messages = run54WeeklyMessages();
    const { container } = view(messages);
    expect(countsOf(container)).toBe('看了 4 份文件 · 跑了 3 条命令');
    openRun(container);
    expect(stepRows(container)).toHaveLength(messages.length);
  });

  it('keeps non-adjacent failed steps separate while still folding adjacent identical failures', () => {
    const failedKb = (id: string, second: number) =>
      summarizedStep(id, 'search_company_kb', { kind: 'company_kb_search', state: 'not_done' }, second, { eventStatus: 'failed' });
    const { container } = view([
      failedKb('f1', 1),
      readFile('r1', 'a.md', 2),
      failedKb('f2', 3),
      failedKb('f3', 4),
    ]);
    openRun(container);
    expect(stepSentences(container)).toEqual([
      '查找公司资料，这次没有成功',
      '看了 a.md',
      '查找公司资料，这次没有成功（2 次）',
    ]);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(2);
  });

  // v3 w6 review: a success never folds past a failure of the same tool, so the list does not end on a red row when the
  // last try worked.
  it('starts a new row after a failure of the same tool, so the list ends on the try that worked', () => {
    const failedKb = (id: string, second: number) =>
      summarizedStep(id, 'search_company_kb', { kind: 'company_kb_search', state: 'not_done' }, second, { eventStatus: 'failed' });
    const { container } = view([
      companyKb('ck1', false, 1),
      failedKb('f1', 2),
      companyKb('ck2', false, 3),
    ]);
    openRun(container);
    expect(stepSentences(container)).toEqual([
      '查找公司资料，没有找到相关内容',
      '查找公司资料，这次没有成功',
      '查找公司资料，没有找到相关内容',
    ]);
    const rows = container.querySelectorAll('.v3-step');
    expect(rows[rows.length - 1].classList.contains('is-bad')).toBe(false);
  });

  // v3 w6 review: two delegations are two jobs; one row saying a colleague finished "2 times" would be false.
  it('keeps two delegations with different tasks as two rows', () => {
    const delegation = (id: string, taskId: string, second: number) =>
      summarizedStep(id, 'delegate_to_agent', { kind: 'delegation', state: 'done', taskId }, second);
    const { container } = view([delegation('d1', 'task-a', 1), delegation('d2', 'task-b', 2)]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['同事已完成这项工作。', '同事已完成这项工作。']);
  });

  // v3 w6 review: rows fold on the words they show, so two tools that say the same thing are one row.
  it('folds two different tools whose rows read the same', () => {
    const fetched = (id: string, toolName: string, second: number) =>
      summarizedStep(id, toolName, { kind: 'web_fetch', state: 'done', host: 'example.com' }, second);
    const { container } = view([fetched('w1', 'web_fetch', 1), fetched('w2', 'exa_fetch', 2)]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['打开了网页 example.com（2 次）']);
  });

  // v3 w7 (run 55 weekly report): two identical failed commands with only folded searches between them read
  // 「运行命令。失败」 twice, one under the other; the searches sit in the earlier row, so the failures are neighbours.
  it('merges two identical failures that only a folded step sat between', () => {
    const { container } = view([
      companyKb('ck1', false, 1),
      commandStep('c1', 2, 1),
      companyKb('ck2', false, 3),
      commandStep('c2', 4, 1),
      companyKb('ck3', false, 5),
    ]);
    openRun(container);
    const rows = stepSentences(container);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toBe('查找公司资料，没有找到相关内容（3 次）');
    expect(rows[1]).toBe('运行命令。失败（2 次）');
    expect(new Set(rows).size).toBe(rows.length);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  // v3 w7 review: a row the member sees between two identical failures keeps them apart.
  it('keeps two identical failures apart when a drawn row sits between them', () => {
    const { container } = view([commandStep('c1', 1, 1), companyKb('ck1', false, 2), commandStep('c2', 3, 1)]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['运行命令。失败', '查找公司资料，没有找到相关内容', '运行命令。失败']);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(2);
  });

  // v3 w7 review: after a failure drops a tool's fold target, the next success is drawn and separates the next failure.
  it('keeps failures apart when a success after a failure of the same tool is drawn between them', () => {
    const failedKb = (id: string, second: number) =>
      summarizedStep(id, 'search_company_kb', { kind: 'company_kb_search', state: 'not_done' }, second, { eventStatus: 'failed' });
    const { container } = view([companyKb('ck1', false, 1), failedKb('f1', 2), companyKb('ck2', false, 3), failedKb('f2', 4)]);
    openRun(container);
    expect(stepSentences(container)).toEqual([
      '查找公司资料，没有找到相关内容',
      '查找公司资料，这次没有成功',
      '查找公司资料，没有找到相关内容',
      '查找公司资料，这次没有成功',
    ]);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(2);
  });
});
