// @vitest-environment jsdom
// v3 wave 3, steps: the live one-line status is plain words, never a run of markdown marks.
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import type { RunTimelineSnapshot } from './chatDisclosureReducer';
import RunDisclosureBlock from './RunDisclosureBlock';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(zh, key, fallback, values) }),
}));
afterEach(cleanup);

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
  expect(text).toBe('已拉取广场最新 20 条：16 条是 E2E 测试占位帖，见 详情页 和 plaza.json，全部 0 赞。');
});

it('the live status line drops a heading mark and a list bullet and keeps the words', () => {
  for (const [raw, plain] of [['## 正在整理 **销售明细**', '正在整理 销售明细'], ['- **第一步** 读取文件', '第一步 读取文件'], ['*斜体* 和 ~~划掉~~', '斜体 和 划掉']]) {
    const { container, unmount } = view(runningWith(raw));
    expect(container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent).toBe(plain);
    unmount();
  }
});

it('a plain status and a snake_case name are left as they are', () => {
  const { container } = view(runningWith('正在读取 sales_run_51.csv，共 5 * 3 项'));
  expect(container.querySelector('[data-testid="run-live-line"] .v3-live-text')?.textContent).toBe('正在读取 sales_run_51.csv，共 5 * 3 项');
});
