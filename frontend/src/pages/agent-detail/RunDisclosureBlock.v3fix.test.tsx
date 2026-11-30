// @vitest-environment jsdom
// v3 fix slice (messages): repairs found by the independent review. Every case that is about step
// state, duration or the memory line starts from native Session V2 events, projected the way the real
// conversation projects them, and not from a hand-built legacy runtime_step.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '../../api/core';
import { memoryApi } from '../../api/domains/memory';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { saveShowProcessDetail } from '../../utils/processDetailPreference';
import rows from '../../test/fixtures/x3dRun19Rows.json';
import { formatMessageTime } from './ConversationTurn';
import { openDetailedRecord } from './DetailedRecordDrawer';
import { buildRunTimelineFromMessages } from './chatDisclosureReducer';
import type { RunTimelineSnapshot } from './chatDisclosureReducer';
import type { ChatTranscriptEventPayload } from './chatRuntime';
import { nativeRunEvent, nativeToolPair, projectNative } from './nativeRunTestHelpers';
import { hydrateSessionTranscriptEvents } from './sessionEventConsumer';
import { buildThreadTimeline } from '../session-workbench/timelineModel';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun, stepRows } from './runDisclosureTestHelpers';

vi.mock('./DetailedRecordDrawer', () => ({ openDetailedRecord: vi.fn() }));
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

function view(timeline: RunTimelineSnapshot, props: Partial<React.ComponentProps<typeof RunDisclosureBlock>> = {}) {
  return render(<MemoryRouter><RunDisclosureBlock timeline={timeline} {...props} /></MemoryRouter>);
}

function nativeTimeline(events: ReturnType<typeof nativeToolPair>): RunTimelineSnapshot {
  const timeline = buildRunTimelineFromMessages(projectNative(events));
  if (!timeline) throw new Error('native_fixture_built_no_timeline');
  return timeline;
}

// ---- item 1 (1.1): a native tool step has a duration -------------------------------------------

it('gives a native tool step the time between its call and its result', () => {
  const timeline = nativeTimeline(nativeToolPair({
    sequence: 1, callAt: '01:00:05.000', resultAt: '01:00:07.500', tool: 'read_file', args: { path: 'workspace/uploads/sales.csv' },
  }));
  expect(timeline.steps.find((step) => (step.details as { toolName?: string }).toolName === 'read_file')?.durationMs).toBe(2500);
  // A call that has not returned has no duration yet.
  const running = nativeTimeline(nativeToolPair({
    sequence: 1, callAt: '01:00:05.000', tool: 'read_file', args: { path: 'workspace/uploads/sales.csv' },
  }));
  expect(running.steps.find((step) => (step.details as { toolName?: string }).toolName === 'read_file')?.durationMs).toBeUndefined();
});

it('prefers the duration the result itself reports over the clock difference', () => {
  const timeline = nativeTimeline(nativeToolPair({
    sequence: 1, callAt: '01:00:05.000', resultAt: '01:00:07.500', tool: 'read_file', args: { path: 'workspace/uploads/sales.csv' },
    resultPayload: { duration_ms: 1800 },
  }));
  expect(timeline.steps.find((step) => (step.details as { toolName?: string }).toolName === 'read_file')?.durationMs).toBe(1800);
});

it('shows the native step duration next to the tool and its arguments when the member asks for detail', () => {
  saveShowProcessDetail(true);
  const timeline = nativeTimeline(nativeToolPair({
    sequence: 1, callAt: '01:00:05.000', resultAt: '01:00:07.500', tool: 'read_file', args: { path: 'workspace/uploads/sales.csv' },
  }));
  const { container } = view({ ...timeline, status: 'done' });
  openRun(container);
  const technical = container.querySelector('[data-testid="run-step-technical"]');
  expect(technical?.textContent).toContain('read_file');
  expect(technical?.textContent).toContain('2.5 秒');
});

// ---- item 8 (1.6): the memory line reads the typed field ----------------------------------------

it('shows the memory line from the typed remembered field of a native save_memory result', () => {
  const timeline = nativeTimeline(nativeToolPair({
    sequence: 1, callAt: '01:00:05', resultAt: '01:00:06', tool: 'save_memory', args: { content: '每周一先看日报' },
    // The receipt text is deliberately not the Chinese "已记住" prose: only the typed field may decide.
    resultPayload: { content: 'Saved memory [user] (user): 每周一先看日报',
      remembered: { memory_id: 'mem-1', text: '每周一先看日报', agent_id: 'agent-7' } },
  }));
  const { container } = view({ ...timeline, status: 'done' }, { agentId: 'agent-7' });
  const note = container.querySelector('[data-testid="run-memory-note"]');
  expect(note?.textContent).toContain('已记住：每周一先看日报');
  expect(note?.querySelector('a')?.getAttribute('href')).toBe('/agents/agent-7/settings/rules');
});

it('claims no memory from the receipt words alone, or from a result without the typed field', () => {
  for (const [tool, content] of [['save_memory', '已记住：X'], ['reconcile_memory_write', '已记住：X'],
    ['update_memory', 'Updated memory [project]: X'], ['update_memory', '[Held] medium: needs review'],
    ['save_memory', '[Held] medium: needs review'], ['save_memory', '[Rejected] high: cannot store']] as const) {
    const timeline = nativeTimeline(nativeToolPair({
      sequence: 1, callAt: '01:00:05', resultAt: '01:00:06', tool, args: { content: 'X' }, resultPayload: { content },
    }));
    const { container, unmount } = view({ ...timeline, status: 'done' }, { agentId: 'agent-7' });
    expect(container.querySelector('[data-testid="run-memory-note"]'), `${tool}: ${content}`).toBeNull();
    unmount();
  }
});

it('shows the memory line with 改 and 忘掉 for update_memory and survives reload from stored events', () => {
  const events = nativeToolPair({
    sequence: 1,
    callAt: '01:00:05',
    resultAt: '01:00:06',
    tool: 'update_memory',
    args: { memory_id: 'mem-old', content: '原始参数文本' },
    resultPayload: {
      content: 'Updated memory [project]: 周报先放日期区间，再放结论',
      remembered: { memory_id: 'mem-updated', text: '周报先放日期区间，再放结论', agent_id: 'agent-7' },
    },
  });
  // v3 w4: round 2 gates 忘掉 on viewerOwnsSession so non-owners never see an unusable button.
  const live = view({ ...nativeTimeline(events), status: 'done' }, { agentId: 'agent-7', viewerOwnsSession: true });
  const liveNote = live.container.querySelector('[data-testid="run-memory-note"]');
  expect(liveNote?.textContent).toContain('已记住：周报先放日期区间，再放结论');
  expect(liveNote?.textContent).not.toContain('原始参数文本');
  expect(liveNote?.querySelector('a')?.getAttribute('href')).toBe('/agents/agent-7/settings/rules');
  expect(liveNote?.querySelector('a')?.textContent).toBe('改');
  expect(liveNote?.querySelector('button')?.textContent).toBe('忘掉');
  live.unmount();

  // Reload from stored Session V2 transcript events (same projection used on reopen).
  const storedEvents = [
    nativeRunEvent(1, '01:00:00', 'running'),
    ...nativeToolPair({
      sequence: 2,
      callAt: '01:00:05',
      resultAt: '01:00:06',
      tool: 'update_memory',
      args: { memory_id: 'mem-old', content: '原始参数文本' },
      resultPayload: {
        content: 'Updated memory [project]: 周报先放日期区间，再放结论',
        remembered: { memory_id: 'mem-updated', text: '周报先放日期区间，再放结论', agent_id: 'agent-7' },
      },
    }),
    nativeRunEvent(4, '01:00:07', 'completed'),
  ] as unknown as Record<string, unknown>[];
  // v3 w4: round 2 gates 忘掉 on viewerOwnsSession so non-owners never see an unusable button.
  const reloaded = renderNativeRuns(storedEvents, { viewerOwnsSession: true });
  const reloadedNote = reloaded.container.querySelector('[data-testid="run-memory-note"]');
  expect(reloadedNote?.textContent).toContain('已记住：周报先放日期区间，再放结论');
  expect(reloadedNote?.querySelector('a')?.getAttribute('href')).toBe('/agents/agent-7/settings/rules');
  expect(reloadedNote?.querySelector('a')?.textContent).toBe('改');
  expect(reloadedNote?.querySelector('button')?.textContent).toBe('忘掉');
});

it('forgetting an updated memory calls deleteOwn with the updated memory id and marks the line forgotten', async () => {
  const deleteSpy = vi.spyOn(memoryApi, 'deleteOwn').mockResolvedValue(undefined);
  try {
    const timeline = nativeTimeline(nativeToolPair({
      sequence: 1,
      callAt: '01:00:05',
      resultAt: '01:00:06',
      tool: 'update_memory',
      args: { memory_id: 'mem-old', content: '周报先放日期区间，再放结论' },
      resultPayload: {
        content: 'Updated memory [project]: 周报先放日期区间，再放结论',
        remembered: { memory_id: 'mem-updated', text: '周报先放日期区间，再放结论', agent_id: 'agent-7' },
      },
    }));
    // v3 w4: round 2 gates 忘掉 on viewerOwnsSession.
    const { container } = view({ ...timeline, status: 'done' }, { agentId: 'agent-7', viewerOwnsSession: true });
    const forgetBtn = container.querySelector('[data-testid="run-memory-note"] button') as HTMLButtonElement | null;
    expect(forgetBtn?.textContent).toBe('忘掉');
    fireEvent.click(forgetBtn!);
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith('agent-7', 'mem-updated');
      expect(container.querySelector('[data-testid="run-memory-note"]')?.getAttribute('data-state')).toBe('forgotten');
    });
    const note = container.querySelector('[data-testid="run-memory-note"]');
    expect(note?.textContent).toContain('已忘掉：周报先放日期区间，再放结论');
    expect(note?.querySelector('button')).toBeNull();
  } finally {
    deleteSpy.mockRestore();
  }
});

it('keeps the forget button and shows an error when deleting a memory fails', async () => {
  const deleteSpy = vi.spyOn(memoryApi, 'deleteOwn').mockRejectedValue(new Error('network error'));
  try {
    const timeline = nativeTimeline(nativeToolPair({
      sequence: 1,
      callAt: '01:00:05',
      resultAt: '01:00:06',
      tool: 'update_memory',
      args: { memory_id: 'mem-old', content: '周报先放日期区间，再放结论' },
      resultPayload: {
        content: 'Updated memory [project]: 周报先放日期区间，再放结论',
        remembered: { memory_id: 'mem-updated', text: '周报先放日期区间，再放结论', agent_id: 'agent-7' },
      },
    }));
    // v3 w4: round 2 gates 忘掉 on viewerOwnsSession.
    const { container } = view({ ...timeline, status: 'done' }, { agentId: 'agent-7', viewerOwnsSession: true });
    const forgetBtn = container.querySelector('[data-testid="run-memory-note"] button') as HTMLButtonElement | null;
    expect(forgetBtn?.textContent).toBe('忘掉');
    fireEvent.click(forgetBtn!);
    await waitFor(() => {
      expect(container.querySelector('[data-testid="run-memory-note"] [role="alert"]')).not.toBeNull();
    });
    expect(container.querySelector('[data-testid="run-memory-note"]')?.getAttribute('data-state')).toBeNull();
    expect(container.querySelector('[data-testid="run-memory-note"] button')?.hasAttribute('disabled')).toBe(false);
  } finally {
    deleteSpy.mockRestore();
  }
});

it('renders 忘掉 only when viewerOwnsSession is true while keeping the remembered text and 改', () => {
  const timeline = nativeTimeline(nativeToolPair({
    sequence: 1,
    callAt: '01:00:05',
    resultAt: '01:00:06',
    tool: 'save_memory',
    args: { content: '周报先放日期区间，再放结论' },
    resultPayload: {
      content: 'Saved memory [user] (user): 周报先放日期区间，再放结论',
      remembered: { memory_id: 'mem-1', text: '周报先放日期区间，再放结论', agent_id: 'agent-7' },
    },
  }));
  const nonOwner = view({ ...timeline, status: 'done' }, { agentId: 'agent-7', viewerOwnsSession: false });
  const nonOwnerNote = nonOwner.container.querySelector('[data-testid="run-memory-note"]');
  expect(nonOwnerNote?.textContent).toContain('已记住：周报先放日期区间，再放结论');
  expect(nonOwnerNote?.querySelector('a')?.textContent).toBe('改');
  expect(nonOwnerNote?.querySelector('button')).toBeNull();
  nonOwner.unmount();

  const owner = view({ ...timeline, status: 'done' }, { agentId: 'agent-7', viewerOwnsSession: true });
  const ownerNote = owner.container.querySelector('[data-testid="run-memory-note"]');
  expect(ownerNote?.textContent).toContain('已记住：周报先放日期区间，再放结论');
  expect(ownerNote?.querySelector('a')?.textContent).toBe('改');
  expect(ownerNote?.querySelector('button')?.textContent).toBe('忘掉');
});

it('shows an already-changed-or-removed note without the button on 404, and keeps retry with the button on 500', async () => {
  const makeTimeline = () => nativeTimeline(nativeToolPair({
    sequence: 1,
    callAt: '01:00:05',
    resultAt: '01:00:06',
    tool: 'save_memory',
    args: { content: '旧版本周报顺序' },
    resultPayload: {
      content: 'Saved memory [user] (user): 旧版本周报顺序',
      remembered: { memory_id: 'mem-stale', text: '旧版本周报顺序', agent_id: 'agent-7' },
    },
  }));

  const deleteSpy = vi.spyOn(memoryApi, 'deleteOwn').mockRejectedValueOnce(new ApiError(404, 'Not found'));
  try {
    const goneView = view({ ...makeTimeline(), status: 'done' }, { agentId: 'agent-7', viewerOwnsSession: true });
    fireEvent.click(goneView.container.querySelector('[data-testid="run-memory-note"] button')!);
    await waitFor(() => {
      const note = goneView.container.querySelector('[data-testid="run-memory-note"]');
      expect(note?.querySelector('button')).toBeNull();
      expect(note?.textContent).toContain('这条已经改过或删掉了');
    });
    const goneNote = goneView.container.querySelector('[data-testid="run-memory-note"]');
    expect(goneNote?.textContent).not.toContain('已忘掉');
    expect(goneNote?.textContent).not.toContain('请重试');
    expect(goneNote?.getAttribute('data-state')).toBe('gone');
    goneView.unmount();

    deleteSpy.mockRejectedValueOnce(new ApiError(500, 'Internal Server Error'));
    const errorView = view({ ...makeTimeline(), status: 'done' }, { agentId: 'agent-7', viewerOwnsSession: true });
    fireEvent.click(errorView.container.querySelector('[data-testid="run-memory-note"] button')!);
    await waitFor(() => {
      const alert = errorView.container.querySelector('[data-testid="run-memory-note"] [role="alert"]');
      expect(alert?.textContent).toContain('暂时没能忘掉，请重试');
    });
    const errorNote = errorView.container.querySelector('[data-testid="run-memory-note"]');
    expect(errorNote?.querySelector('button')?.textContent).toBe('忘掉');
    expect(errorNote?.querySelector('button')?.hasAttribute('disabled')).toBe(false);
  } finally {
    deleteSpy.mockRestore();
  }
});

// ---- item 5 (1.2): the waiting line says so in words --------------------------------------------

/** The run blocks of a conversation, rendered the way the conversation draws them (native events, reload plane). */
function renderNativeRuns(
  events: Record<string, unknown>[],
  props: Partial<React.ComponentProps<typeof RunDisclosureBlock>> = {},
) {
  const messages = hydrateSessionTranscriptEvents(structuredClone(events) as unknown as ChatTranscriptEventPayload[], 0).messages;
  const model = buildThreadTimeline({ messages, activeSession: { id: 'session' } as never,
    isWaiting: false, isStreaming: false, activeRunStatus: null });
  return render(<MemoryRouter>{model.cells.map((cell) => cell.kind === 'active_run'
    ? <RunDisclosureBlock key={cell.id} timeline={cell.timeline} {...props} /> : null)}</MemoryRouter>);
}

it('says 等你决定 in visible words when a run stops at its first approval', () => {
  const waiting = rows.approval.find((event) => event.item_kind === 'run' && event.lifecycle === 'waiting')!;
  const { container } = renderNativeRuns(rows.approval.filter((event) => event.sequence <= waiting.sequence));
  const block = container.querySelector('[data-testid="run-disclosure-block"]');
  expect(block?.getAttribute('data-status')).toBe('blocked');
  const label = block?.querySelector('.v3-act-st .run-disclosure-title');
  expect(label?.textContent).toBe('等你决定');
  // Visible: not hidden from sighted readers behind a screen-reader-only class.
  expect(label?.classList.contains('sr-only')).toBe(false);
});

// ---- item 7 (1.5 parts 2-4): the stuck card ------------------------------------------------------

/** One finished read, then a call that was started at 01:00:00 and has not returned (native events, run still going). */
function stuckNativeRun(running: { tool: string; args: Record<string, unknown> }): RunTimelineSnapshot {
  return buildRunTimelineFromMessages(projectNative([
    ...nativeToolPair({ sequence: 1, callAt: '00:59:50', resultAt: '00:59:52', tool: 'read_file', args: { path: 'workspace/uploads/a.csv' } }),
    ...nativeToolPair({ sequence: 3, callAt: '01:00:00', ...running }),
  ]), { activeRun: true });
}
const at = (clock: string) => Date.parse(`2026-11-29T${clock}Z`);

it('a stuck native step names the wait once and still lets the member open the steps done so far', () => {
  vi.useFakeTimers();
  vi.setSystemTime(at('01:03:00'));
  const timeline = stuckNativeRun({ tool: 'read_file', args: { path: 'workspace/uploads/华东回款.xlsx' } });
  expect(timeline.status).toBe('running');
  const { container } = view(timeline);
  const card = container.querySelector('[data-testid="run-stuck"]');
  expect(card).not.toBeNull();
  // The elapsed time is in the title; it is not printed again beside it.
  expect(card?.querySelector('.v3-time')).toBeNull();
  expect(card?.textContent?.match(/3m/g)).toHaveLength(1);
  // The steps done so far are one click away, and the card stays.
  const toggle = Array.from(card!.querySelectorAll('button')).find((button) => button.textContent === '已经做了什么')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(stepRows(container)).toHaveLength(0);
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(stepRows(container).map((row) => row.textContent).join('|')).toContain('a.csv');
  expect(container.querySelector('[data-testid="run-stuck"]')).not.toBeNull();
});

it('a pasted credential never shows on the live line or on the stuck card', () => {
  vi.useFakeTimers();
  vi.setSystemTime(at('01:00:30'));
  const { container } = view(stuckNativeRun({ tool: 'web_search', args: { query: '用 [REDACTED_SECRET] 登录' } }));
  expect(container.querySelector('[data-testid="run-live-line"]')?.textContent).not.toContain('REDACTED_SECRET');
  act(() => { vi.advanceTimersByTime(150_000); });
  const card = container.querySelector('[data-testid="run-stuck"]');
  expect(card).not.toBeNull();
  expect(card?.textContent).not.toContain('REDACTED_SECRET');
});

// ---- item 10 (3.5, one part): message time is 24-hour ------------------------------------------

it('writes the message time in 24-hour form, never with AM or PM', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 29, 18, 0, 0));
  for (const stamp of [new Date(2026, 10, 29, 14, 30), new Date(2026, 10, 27, 14, 30), new Date(2026, 9, 3, 14, 30)]) {
    const text = formatMessageTime(stamp.toISOString());
    expect(text).toContain('14:30');
    expect(text).not.toMatch(/AM|PM|上午|下午/i);
  }
});

// ---- item 2 (3.1): the detailed record is reachable from a run that went well ------------------

it('puts a 详细记录 link at the bottom of the opened steps of a finished native run', () => {
  const timeline = nativeTimeline(nativeToolPair({
    sequence: 1, callAt: '01:00:05', resultAt: '01:00:07', tool: 'read_file', args: { path: 'workspace/uploads/sales.csv' },
  }));
  const { container } = view({ ...timeline, status: 'done' });
  // Closed: only the activity line shows, no link.
  expect(container.querySelector('[data-testid="run-open-record"]')).toBeNull();
  openRun(container);
  const link = container.querySelector<HTMLButtonElement>('[data-testid="run-open-record"]');
  expect(link?.textContent).toBe('详细记录');
  // It sits after the step list, not above it.
  expect(container.querySelector('.v3-steps')?.nextElementSibling).toBe(link);
  fireEvent.click(link!);
  expect(openDetailedRecord).toHaveBeenCalledTimes(1);
});

// v3 w2 (item 4): the link opens the record of this block's run, not of the whole conversation.
it('opens the detailed record of the run it belongs to', () => {
  vi.mocked(openDetailedRecord).mockClear();
  const timeline = nativeTimeline(nativeToolPair({
    sequence: 1, callAt: '01:00:05', resultAt: '01:00:07', tool: 'read_file', args: { path: 'workspace/uploads/sales.csv' },
  }));
  const { container } = view({ ...timeline, status: 'done' }, { runId: 'run-2' });
  openRun(container);
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-testid="run-open-record"]')!);
  expect(openDetailedRecord).toHaveBeenCalledWith('run-2');
});

// v3 w2 (round 3): a block that names no run opens its own steps, never another run's.
it('opens its own steps when it has no run id', () => {
  vi.mocked(openDetailedRecord).mockClear();
  const timeline = nativeTimeline(nativeToolPair({
    sequence: 1, callAt: '01:00:05', resultAt: '01:00:07', tool: 'read_file', args: { path: 'workspace/uploads/sales.csv' },
  }));
  const { container } = view({ ...timeline, status: 'done' });
  openRun(container);
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-testid="run-open-record"]')!);
  expect(openDetailedRecord).toHaveBeenCalledWith(null, expect.arrayContaining([expect.objectContaining({ id: expect.any(String) })]));
});
