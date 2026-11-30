// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import { readFileSync } from 'node:fs';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { ArtifactCards } from './ArtifactSurface';
import RunDisclosureBlock from './RunDisclosureBlock';
import { buildRunTimelineFromMessages, type RunTimelineSnapshot } from './chatDisclosureReducer';
import { getRuntimeEventMessage } from './chatRuntime';
import { openRun } from './runDisclosureTestHelpers';

const translate = (key: string, fallback?: string, values?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallback, values);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
beforeEach(() => { vi.spyOn(i18n, 't').mockImplementation(translate as never); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); sessionStorage.clear(); });

const phoneRules = [...readFileSync('src/index.css', 'utf8').matchAll(/@media\s*\(max-width:\s*600px\)\s*\{([\s\S]*?)\n\}/g)]
  .map(match => match[1]).join('\n');
function rule(selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return phoneRules.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`))?.[1] || '';
}

it('R15f.1 keeps the full filename and metadata with tappable file actions at 390px', () => {
  const name = 'sales-report-sales-run11-2026-11-20.md';
  const open = vi.fn();
  const download = vi.fn();
  const { container } = render(<ArtifactCards agentId="bot" artifacts={[
    { name, path: `workspace/${name}`, previewKind: 'markdown', size: 8192,
      originalUpload: { id: 'upload', ownerUserId: 'member' } },
  ]} viewerUserId="member" onOpenArtifact={open} onDownloadArtifact={download} />);
  expect(container.querySelector('.chat-artifact-name')?.textContent).toBe(name);
  // X3b item 12 localizes the file type in the Chinese UI.
  expect(container.querySelector('.chat-artifact-meta')?.textContent).toBe('Markdown 文档 · 8 KB');
  expect(phoneRules).not.toMatch(/\.chat-artifact-actions\s*\{[^}]*(?:display:\s*none|visibility:\s*hidden|pointer-events:\s*none)/);
  expect(rule('.chat-artifact-main')).toMatch(/flex-wrap:\s*wrap/);
  expect(rule('.chat-artifact-name')).toMatch(/white-space:\s*normal/);
  expect(rule('.chat-artifact-name')).toMatch(/overflow-wrap:\s*anywhere/);
  expect(rule('.chat-artifact-meta')).toMatch(/flex:\s*0 0 100%/);
  const actions = container.querySelector('.chat-artifact-actions')!;
  fireEvent.click(actions.querySelector('[data-testid="chat-artifact-open"]')!);
  fireEvent.click(actions.querySelectorAll('button')[1]);
  const menu = actions.querySelector('[data-testid="chat-artifact-original-menu"]')!;
  fireEvent.click(menu);
  expect(open).toHaveBeenCalledTimes(1);
  expect(download).toHaveBeenCalledTimes(1);
  expect(menu.getAttribute('aria-expanded')).toBe('true');
});

it('R15f.2 wraps between complete duration and aggregate items at 390px', () => {
  // v3 w3: the line counts the steps the list shows, so the steps are the 1 file and 6 searches the old `summary`
  // field claimed (it listed 18 searches while saying 6).
  const timeline: RunTimelineSnapshot = { id: 'stopped', status: 'cancelled', durationMs: 87_000,
    summary: { files: 1, searches: 6, commands: 0 }, steps: [
      { id: 'read-0', kind: 'file', title: 'Read file', status: 'done', visibility: 'collapsed',
        details: { toolName: 'read_file', args: { path: 'workspace/a.md' } } },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `step-${index}`, kind: 'search' as const, title: 'Search web', status: 'done' as const, visibility: 'collapsed' as const,
      })),
    ] };
  const { container } = render(<RunDisclosureBlock timeline={timeline} />);
  expect(container.querySelector('.run-disclosure-duration')?.textContent).toBe('1 分 27 秒');
  // v3: the step count is not on the line any more (the steps are listed by opening it), and the
  // aggregate reads in colleague words; each item stays whole and the line wraps between items.
  expect(container.querySelector('.run-disclosure-count')).toBeNull();
  expect([...container.querySelectorAll('.v3-act-parts .v3-nw')].map(node => node.textContent))
    .toEqual(['看了 1 份文件', '搜了 6 次网页']);
  const workbench = readFileSync('src/pages/session-workbench/ThreadItemWorkbench.css', 'utf8');
  expect(workbench).toMatch(/\.v3-nw\s*\{[^}]*white-space:\s*nowrap/);
  expect(workbench).toMatch(/\.v3-act-tail\s*\{[^}]*white-space:\s*nowrap/);
  expect(workbench).toMatch(/\.v3-act-line\s*\{[^}]*display:\s*inline-block[^}]*max-width:\s*100%/);
});

const budget = '[Runtime Limit] This turn stopped because the configured token budget was exhausted (1001932/1000000 tokens used).';
const roundLimit = 'I reached the configured tool-round limit (100) before I could finish. The current state has been saved; continue the task to resume from here, or raise max_tool_rounds for this agent.';
function failures(reason: string, childTask = 'task-1') {
  return [
    getRuntimeEventMessage({ id: 'status', type: 'runtime_action_failed', status: 'failed',
      runtime_task_id: 'task-1', action_kind: 'a2a_delegation', target_agent_name: '周报助手',
      message: `周报助手 的委派任务失败：${reason}` })!,
    getRuntimeEventMessage({ id: 'child', type: 'child_session', status: 'failed', runtime_task_id: childTask,
      message: reason, to_agent_name: '周报助手' })!,
  ];
}

it('R15f.4 states the same delegated failure once and retains the employee name', () => {
  const reason = '这次用完了用量预算，没有完成。';
  const messages = failures(reason);
  const before = JSON.stringify(messages);
  const { container } = render(<RunDisclosureBlock timeline={buildRunTimelineFromMessages(messages)} />);
  expect(container.textContent?.split(reason)).toHaveLength(2);
  expect(container.textContent).toContain('周报助手');
  // v3: a failed run opens its steps by itself; the sentence is still stated once.
  openRun(container);
  expect(container.textContent?.split(reason)).toHaveLength(2);
  expect(JSON.stringify(messages)).toBe(before);
});

it('keeps separate tasks and unmatched failure sentences even when their reasons agree', () => {
  const messages = failures('请补充附件。', 'another-task');
  const { container } = render(<RunDisclosureBlock timeline={buildRunTimelineFromMessages(messages)} />);
  expect(container.querySelectorAll('[data-testid="run-disclosure-step"]')).toHaveLength(2);
  expect(container.textContent?.split('请补充附件。')).toHaveLength(3);
});

it.each([
  [budget, '这次用完了用量预算，没有完成。'],
  [roundLimit, '这次已达到运行轮次上限，没有完成。可以重试继续。'],
])('R15f.5 maps the exact old runtime failure at display time: %s', (reason, chinese) => {
  const messages = failures(reason);
  const before = JSON.stringify(messages);
  const { container } = render(<RunDisclosureBlock timeline={buildRunTimelineFromMessages(messages)} />);
  expect(container.textContent).toContain(chinese);
  expect(container.textContent).not.toMatch(/Runtime Limit|1001932|1000000|tool-round limit|max_tool_rounds/);
  expect(container.textContent?.split(chinese)).toHaveLength(2);
  expect(JSON.stringify(messages)).toBe(before);
});

it.each([
  '请补充第 2 份资料。', `${budget} Additional details.`,
  '[Runtime Limit] This turn stopped before the next tool action.',
  'I reached the configured tool-round limit (100) before I could finish. Custom recovery.',
])('leaves other stored failure text intact: %s', reason => {
  const message = getRuntimeEventMessage({ type: 'child_session', status: 'failed', message: reason })!;
  const { container } = render(<RunDisclosureBlock timeline={buildRunTimelineFromMessages([message])} />);
  // v3: a failed run opens its rows by itself; the row opens its stored text.
  openRun(container);
  fireEvent.click(container.querySelector('.v3-step-toggle')!);
  expect(container.querySelector('.md-content')?.textContent).toContain(reason);
  expect(message.content).toBe(reason);
});

function keptResults(): RunTimelineSnapshot {
  const messages = [
    getRuntimeEventMessage({ id: 'integration', type: 'agent_task_notification',
      message: '1 runtime result(s) ready in integration epoch 9 (terminal=1/expected=1). Parent continuation denied: parent_stopped.',
      runtime_result_integration_page: true, item_count: 1, continuation_status: 'denied',
      // X3b item 7 requires typed proof that this preview has a real body.
      result_manifest: { items: [{ terminal_status: 'completed', result_size_bytes: 800, artifact_count: 0 }] } })!,
    getRuntimeEventMessage({ id: 'result', type: 'child_session', status: 'completed',
      message: `**要点一｜${'完成报告'.repeat(44)}**\n\n- 核对资料\n\n查看 [报告](https://example.test/report) 和 \`摘要\`。` })!,
  ];
  return { ...buildRunTimelineFromMessages(messages), durationMs: 3000 };
}

it('R15f.6 labels kept results without claiming completion or displaying a growing duration', () => {
  vi.useFakeTimers();
  const timeline = keptResults();
  const view = render(<RunDisclosureBlock timeline={timeline} />);
  expect(view.container.querySelector('.run-disclosure-title')?.textContent).toBe('收到任务结果');
  expect(view.container.querySelector('.run-disclosure-duration')).toBeNull();
  act(() => { vi.advanceTimersByTime(90_000); });
  view.rerender(<RunDisclosureBlock timeline={{ ...timeline, durationMs: 93_000 }} />);
  expect(view.container.querySelector('.run-disclosure-title')?.textContent).toBe('收到任务结果');
  expect(view.container.querySelector('.run-disclosure-duration')).toBeNull();
});

it('R15f.6 renders the kept result preview without raw markdown even past the preview clipping point', () => {
  const { container } = render(<RunDisclosureBlock timeline={keptResults()} />);
  fireEvent.click(container.querySelector('.run-disclosure-header')!);
  // v3: the preview is the row's own text (clipped to three lines by CSS), not a separate summary span.
  const preview = container.querySelectorAll('[data-testid="run-disclosure-step"]')[1];
  expect(preview?.textContent).toContain('要点一｜完成报告');
  expect(preview?.textContent).not.toMatch(/\*\*|`|\[报告\]|https:\/\//);
});

it('retains the completed run label and duration for ordinary successful work', () => {
  const { container } = render(<RunDisclosureBlock timeline={{ id: 'done', status: 'done', durationMs: 3000,
    steps: [{ id: 'result', kind: 'event', title: 'Runtime event', status: 'done', visibility: 'collapsed' }] }} />);
  expect(container.querySelector('.run-disclosure-title')?.textContent).toBe('完成');
  expect(container.querySelector('.run-disclosure-duration')?.textContent).toBe('3 秒');
});
