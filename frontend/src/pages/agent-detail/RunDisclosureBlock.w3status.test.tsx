// @vitest-environment jsdom
// v3 wave 3, steps: the live one-line status is plain words, never a run of markdown marks.
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { saveShowProcessDetail } from '../../utils/processDetailPreference';
import type { RunStepSnapshot, RunTimelineSnapshot } from './chatDisclosureReducer';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun, stepSentences } from './runDisclosureTestHelpers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(zh, key, fallback, values) }),
}));
afterEach(() => { cleanup(); saveShowProcessDetail(false); });

function view(timeline: RunTimelineSnapshot) {
  return render(<MemoryRouter><RunDisclosureBlock timeline={timeline} /></MemoryRouter>);
}


function runningWith(text: string): RunTimelineSnapshot {
  return {
    id: 'run', status: 'running',
    steps: [{ id: 'say', kind: 'reasoning', title: 'Thinking', status: 'done', visibility: 'collapsed', details: text }],
  };
}

it('the live status line shows bold, code and a link as plain words', () => {
  const { container } = view(runningWith('已拉取广场最新 20 条：**16 条是 E2E 测试占位帖**，见 [详情页](https://example.com/p) 和 `plaza.json`，全部 __0 赞__。'));
  const text = container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent;
  // v3 w4 round 3: every `__` goes with the other marks (a half-cut pair cannot be told from a whole one), so `__0 赞__` is
  // `0 赞` (it stayed as written in w3, round 3 of that wave).
  expect(text).toBe('已拉取广场最新 20 条：16 条是 E2E 测试占位帖，见 详情页 和 plaza.json，全部 0 赞。');
});

it('the live status line drops a heading mark and a list bullet and keeps the words', () => {
  for (const [raw, plain] of [['## 正在整理 **销售明细**', '正在整理 销售明细'], ['- **第一步** 读取文件', '第一步 读取文件'],
    // v3 w3: *x* is also a product, a glob or a multiplication (单价*数量*折扣), so a single-star pair stays; ~~x~~ still goes.
    ['*斜体* 和 ~~划掉~~', '*斜体* 和 划掉']]) {
    const { container, unmount } = view(runningWith(raw));
    expect(container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent).toBe(plain);
    unmount();
  }
});

it('an indented heading, quote or bullet loses its mark too, and a line that is only a mark is skipped', () => {
  for (const [raw, plain] of [['好的\n  - **第二步** 核对数字', '好的'], ['---\n  - **第二步** 核对数字', '第二步 核对数字'],
    ['---\n  ## 标题', '标题'], ['>\n  > 引用内容', '引用内容'], ['---\n正在整理明细', '正在整理明细'], ['>\n> 正在整理明细', '正在整理明细']]) {
    const { container, unmount } = view(runningWith(raw));
    expect(container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent).toBe(plain);
    unmount();
  }
});

it('a plain status and a snake_case name are left as they are', () => {
  const { container } = view(runningWith('正在读取 sales_run_51.csv，共 5 * 3 项'));
  expect(container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent).toBe('正在读取 sales_run_51.csv，共 5 * 3 项');
});

// ---- Round 3 (review F3): only real markdown is stripped ----

const SAFE_WORDS = [
  '正在核对 单价*数量*折扣 是否一致',
  '营收=单价*销量，毛利=营收*毛利率',
  '计算 (a+b)*(c+d)*(e+f)',
  '共 10 *（3+2）* 5',
  '查找 *.csv、*.md 文件',
  '*.csv、*.md',
  '-5 度以下的行',
];

it.each(SAFE_WORDS)('the live status line leaves %s as it is', (words) => {
  const { container } = view(runningWith(words));
  expect(container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent).toBe(words);
});

// v3 w4 round 3: these were left as written in w3. A `**` or `__` that is half of a pair cut by the stream cannot be told
// from a whole pair, so the live line drops every one of them; a literal 2**10, a ** glob or __init__.py loses its marks
// there (accepted: the line is read, not copied; a tool step's own file name is still shown as it is, tested below).
it.each([
  ['计算 2**10 = 1024', '计算 210 = 1024'],
  ['扫描 **/*.ts', '扫描 /*.ts'],
  ['**/*.ts', '/*.ts'],
  ['正在读取 __init__.py', '正在读取 init.py'],
  ['__init__.py', 'init.py'],
  ['正在读取 report-__v2__.md', '正在读取 report-v2.md'],
])('the live status line drops the marks of %s', (words, plain) => {
  const { container } = view(runningWith(words));
  expect(container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent).toBe(plain);
});

it('the live status line strips a link, a link with parentheses in its address, and a pasted bare link', () => {
  for (const [raw, plain] of [
    ['已拉取广场最新 20 条：**16 条是 E2E 测试占位帖**，见 [详情页](https://x/y)', '已拉取广场最新 20 条：16 条是 E2E 测试占位帖，见 详情页'],
    ['见 [Python](https://en.wikipedia.org/wiki/Python_(programming_language)) 词条', '见 Python 词条'],
    ['打开 <https://example.com/a> 看看', '打开 https://example.com/a 看看'],
    // v3 w4 round 3: it stayed as written in w3; now every `**` goes.
    ['**加粗 ** 不是加粗，** 也不是', '加粗  不是加粗， 也不是'],
  ]) {
    const { container, unmount } = view(runningWith(raw));
    expect(container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent).toBe(plain);
    unmount();
  }
});

const readStep = (summary: string, status: RunStepSnapshot['status']): RunStepSnapshot => ({
  id: 'r', kind: 'file', title: 'Read file', status, summary, visibility: 'collapsed',
  details: { toolName: 'read_file', args: { path: `workspace/${summary}` }, memberSummary: { kind: 'file_read', state: 'done', filename: summary } },
});

it('a tool step\'s one-line detail is a file name, not markdown: the live line keeps __init__.py', () => {
  const { container } = view({ id: 'run', status: 'running', steps: [readStep('__init__.py', 'running')] });
  expect(container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent).toContain('__init__.py');
});

it('an opened row names a file once, as it is written, with no second mangled copy of its name', () => {
  saveShowProcessDetail(true);
  const { container } = view({ id: 'run', status: 'done', steps: [readStep('report-__v2__.md', 'done')] });
  openRun(container);
  expect(stepSentences(container)).toEqual(['读取了文件「report-__v2__.md」']);
});
