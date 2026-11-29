// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import RunDisclosureBlock from './RunDisclosureBlock';
import { buildRunTimelineFromMessages } from './chatDisclosureReducer';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(zh, key, fallback, values) }),
}));

afterEach(cleanup);

// Run13 defect: the member stopped the run while two issued web searches had
// no result. The stopped block must mark them 已中断, and the per-tool count
// must not read them as completed searches.
it('marks calls cut off by the stop as interrupted and counts only returned results', () => {
  const timeline = buildRunTimelineFromMessages([
    { role: 'tool_call', toolName: 'web_search', toolStatus: 'done', content: '',
      toolResult: '{"results":["industry news"]}', eventToolCallId: 'search-returned' },
    { role: 'assistant', eventType: 'assistant_commentary', content: '开始检索，先并行跑几组关键词' },
    { role: 'tool_call', toolName: 'web_search', toolStatus: 'running', content: '', eventToolCallId: 'search-cut-1' },
    { role: 'tool_call', toolName: 'web_search', toolStatus: 'running', content: '', eventToolCallId: 'search-cut-2' },
  ]);
  const stopped = { ...timeline, status: 'cancelled' as const, durationIsFinal: true };

  const { container } = render(<RunDisclosureBlock timeline={stopped} />);

  // Collapsed line: the aggregate count presents only the returned search.
  // v3: the aggregate reads in colleague words ("搜了 1 次网页").
  expect(container.textContent).toContain('搜了 1 次网页');
  expect(container.textContent).not.toContain('搜了 2 次网页');
  expect(container.textContent).not.toContain('搜了 3 次网页');

  // Expanded: the returned search is a plain row; the two cut-off calls are
  // each marked 已中断.
  // v3: the group row, its "本次操作：" label and the per-item status badge are gone; each call is one
  // row and the interrupted ones carry the 已中断 marker.
  fireEvent.click(container.querySelector('.run-disclosure-header')!);
  const rows = Array.from(container.querySelectorAll('[data-testid="run-disclosure-step"]'));
  expect(rows).toHaveLength(3);
  const interrupted = rows.filter((row) => row.querySelector('[aria-label="已中断"]'));
  expect(interrupted).toHaveLength(2);
  expect(rows.filter((row) => !row.querySelector('[aria-label="已中断"]'))).toHaveLength(1);
});
