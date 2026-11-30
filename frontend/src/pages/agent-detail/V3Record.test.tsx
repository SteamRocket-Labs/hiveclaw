// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ThreadItem } from '../../api/domains/threadItems.generated';
import DetailedRecordDrawer, { openDetailedRecord, recordRows } from './DetailedRecordDrawer';
import FailureFollowUp, { isFailureCard, stepsDoneBefore, turnSteps } from './FailureFollowUp';
import type { AgentChatMessage, ChatTranscriptEventPayload } from './chatRuntime';
import { buildRunTimelineFromMessages } from './chatDisclosureReducer';
import { hydrateSessionTranscriptEvents } from './sessionEventConsumer';
import type { SessionEventV2 } from '../session-workbench/sessionEventStore';

const translate = (_key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  return (typeof fallback === 'string' ? fallback : _key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'en' } }) }));

afterEach(cleanup);

const call = (id: string, toolName: string, toolArgs: Record<string, unknown>, extra: Partial<AgentChatMessage> = {}) =>
  ({ role: 'tool_call', id, content: '', toolName, toolArgs, toolStatus: 'done', timestamp: '2026-11-29T09:18:02', ...extra }) as AgentChatMessage;
const user = { role: 'user', id: 'u', content: 'go' } as AgentChatMessage;
const timeline = [
  user,
  call('c1', 'read_file', { path: 'uploads/sales.csv' }, { toolMeta: { kind: 'runtime_step', durationMs: 200, status: 'done' } as never }),
  call('c2', 'run_python', { code: 'print(1)', description: 'sum by region' }, { toolMeta: { kind: 'runtime_step', durationMs: 3100, status: 'failed' } as never }),
];

describe('v3 detailed record', () => {
  it('turns tool calls into rows with source, duration and result', () => {
    const rows = recordRows(timeline);
    // v3 fix: what a step touched is the run disclosure's member-safe summary (a file name, not the path; no code or
    // command text), so the file shows as sales.csv and the code step shows nothing.
    expect(rows.map((row) => [row.tool, row.source, row.durationMs, row.state])).toEqual([
      ['read_file', 'sales.csv', 200, 'ok'], ['run_python', '', 3100, 'bad']]);
  });

  it('shows a call left open as not finished once the run ended, and as running only while a run is live', () => {
    const open = [user, call('c3', 'read_file', { path: 'uploads/east.xlsx' }, { toolStatus: 'running' })];
    expect(recordRows(open).map((row) => row.state)).toEqual(['unfinished']);
    // v3 w2: running is decided by the page's live run, which the opener names, not by guessing from the calls.
    expect(recordRows(open, 'run-3', 'run-3').map((row) => row.state)).toEqual(['running']);
  });

  it('opens over the page on request, lists the steps, and closes with Escape', () => {
    render(<DetailedRecordDrawer messages={timeline} sessionId="s1" />);
    expect(screen.queryByTestId('detailed-record-drawer')).toBeNull();
    act(() => openDetailedRecord());
    const drawer = screen.getByRole('dialog', { name: 'Detailed record' });
    expect(drawer.querySelectorAll('.v3c-raw li')).toHaveLength(2);
    // v3 fix: the drawer shows the file name, not the path (same rule as the step rows).
    expect(drawer.textContent).toContain('sales.csv');
    expect(drawer.textContent).not.toContain('uploads/sales.csv');
    expect(drawer.textContent).toContain('0.2 s');
    expect(drawer.querySelector('[data-state="bad"] .s')?.textContent).toBe('✗');
    expect(drawer.textContent).toContain('2 steps');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('detailed-record-drawer')).toBeNull();
  });

  it('says so when there is nothing to list', () => {
    render(<DetailedRecordDrawer messages={[user]} />);
    act(() => openDetailedRecord());
    expect(screen.getByText('This conversation has no recorded steps yet.')).toBeTruthy();
  });
});

// v3 w2 (item 4): the record is one run's, not the conversation's. Run 50 showed an old call next to the new one.
describe('v3 detailed record is per run', () => {
  const inRun = (runId: string, over: Partial<AgentChatMessage> = {}) => ({ eventRuntimeTaskId: runId, ...over });
  const second = { role: 'user', id: 'u2', content: 'again' } as AgentChatMessage;
  const twoRuns = [
    user,
    // The first run's call never got a result: it is still open in the data.
    call('a1', 'read_file', { path: 'uploads/old.csv' }, inRun('run-1', { toolStatus: 'running' })),
    second,
    call('b1', 'read_file', { path: 'uploads/new.csv' }, inRun('run-2')),
    call('b2', 'run_python', { code: 'print(1)' }, inRun('run-2')),
  ];
  const rowsOf = (runId?: string | null, live = false) => {
    render(<DetailedRecordDrawer messages={twoRuns} sessionId="s1" live={live} activeRunId={live ? 'run-2' : null} />);
    act(() => openDetailedRecord(runId));
    return Array.from(screen.getByTestId('detailed-record-drawer').querySelectorAll('.v3c-raw li'));
  };

  it('opened from the second run shows only that run\'s steps', () => {
    const rows = rowsOf('run-2');
    expect(rows.map((row) => row.querySelector('.tool')?.textContent)).toEqual(['read_file', 'run_python']);
    expect(screen.getByTestId('detailed-record-drawer').textContent).toContain('new.csv');
    expect(screen.getByTestId('detailed-record-drawer').textContent).not.toContain('old.csv');
    expect(screen.getByTestId('detailed-record-drawer').textContent).toContain('2 steps');
  });

  it('opened from the first run shows only its step, and its open call is not running while a later run is live', () => {
    const rows = rowsOf('run-1', true);
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('old.csv');
    expect(rows[0].getAttribute('data-state')).toBe('unfinished');
  });

  it('opened without a run (the page header) shows the latest run', () => {
    expect(rowsOf().map((row) => row.querySelector('.tool')?.textContent)).toEqual(['read_file', 'run_python']);
  });

  it('opened by a click event, as a bare onClick handler would, still shows the latest run', () => {
    render(<DetailedRecordDrawer messages={twoRuns} sessionId="s1" />);
    act(() => openDetailedRecord(new MouseEvent('click') as unknown as string));
    expect(screen.getByTestId('detailed-record-drawer').querySelectorAll('.v3c-raw li')).toHaveLength(2);
  });

  it('keeps a call open in the latest run as running while that run is live', () => {
    const open = [second, call('c1', 'read_file', { path: 'uploads/east.xlsx' }, inRun('run-3', { toolStatus: 'running' }))];
    expect(recordRows(open, 'run-3', 'run-3').map((row) => row.state)).toEqual(['running']);
  });

  it('a conversation whose calls name no run is one run, whatever run is asked for', () => {
    expect(recordRows(timeline, 'run-9')).toHaveLength(2);
  });

  // v3 w2 (round 3): the live run is the page's active run, never one guessed from the calls. A run that is live but
  // has not made a call yet must not hand its predecessor's open call the "running" state.
  it('does not show an earlier run\'s open call as running while a newer run is live with no call yet', () => {
    const messages = [user, call('a1', 'read_file', { path: 'uploads/old.csv' }, inRun('run-1', { toolStatus: 'running' })), second];
    const view = render(<DetailedRecordDrawer messages={messages} sessionId="s1" live activeRunId="run-2" />);
    act(() => openDetailedRecord('run-1'));
    expect(screen.getByTestId('detailed-record-drawer').querySelector('.v3c-raw li')?.getAttribute('data-state')).toBe('unfinished');
    // Opened without a run, it is the live run's record: nothing yet, and it says so about the run.
    act(() => openDetailedRecord());
    expect(screen.getByTestId('detailed-record-drawer').querySelectorAll('.v3c-raw li')).toHaveLength(0);
    expect(screen.getByText('This run has no recorded steps.')).toBeTruthy();
    view.unmount();
  });

  it('marks a call running in the page\'s live run only', () => {
    const messages = [second, call('b1', 'read_file', { path: 'uploads/new.csv' }, inRun('run-2', { toolStatus: 'running' }))];
    render(<DetailedRecordDrawer messages={messages} sessionId="s1" live activeRunId="run-2" />);
    act(() => openDetailedRecord('run-2'));
    expect(screen.getByTestId('detailed-record-drawer').querySelector('.v3c-raw li')?.getAttribute('data-state')).toBe('running');
  });

  it('shows the block\'s own steps when it has no run id, next to a run that has one', () => {
    const untagged = [user, call('u1', 'read_file', { path: 'uploads/legacy.csv' })];
    const messages = [...untagged, second, call('b1', 'run_python', { code: 'print(1)' }, inRun('run-2'))];
    render(<DetailedRecordDrawer messages={messages} sessionId="s1" />);
    act(() => openDetailedRecord(null, buildRunTimelineFromMessages(untagged).steps));
    const drawer = screen.getByTestId('detailed-record-drawer');
    expect(Array.from(drawer.querySelectorAll('.v3c-raw li .tool')).map((tool) => tool.textContent)).toEqual(['read_file']);
    expect(drawer.textContent).toContain('legacy.csv');
  });

  it('says that the run, not the conversation, has no steps when an earlier run has some', () => {
    render(<DetailedRecordDrawer messages={twoRuns} sessionId="s1" />);
    act(() => openDetailedRecord('run-5'));
    expect(screen.getByText('This run has no recorded steps.')).toBeTruthy();
    expect(screen.queryByText('This conversation has no recorded steps yet.')).toBeNull();
  });

  it('closes when the conversation changes', () => {
    const view = render(<DetailedRecordDrawer messages={twoRuns} sessionId="s1" />);
    act(() => openDetailedRecord('run-2'));
    expect(screen.getByTestId('detailed-record-drawer')).toBeTruthy();
    view.rerender(<DetailedRecordDrawer messages={[]} sessionId="s2" />);
    expect(screen.queryByTestId('detailed-record-drawer')).toBeNull();
  });
});

describe('v3 failure card follow-up', () => {
  const failure = (code: string, retryable = false) => ({
    id: 'f', sequence: 1, item_type: 'error', event_type: 'runtime_failure', item_status: 'failed', audience: 'user', content: '', user_summary: '',
    item_data: { code, retryable }, metadata: {},
  }) as unknown as ThreadItem;

  it('counts the steps finished since the member last wrote', () => {
    expect(stepsDoneBefore([...timeline, { role: 'event', content: '' } as AgentChatMessage], 3)).toBe(1);
    expect(stepsDoneBefore([user], 1)).toBe(0);
  });

  // v3 w2 (round 3): a turn that spanned runs still counts every finished step in it.
  it('counts the finished steps of every run in the turn', () => {
    const turn = [user,
      call('a1', 'read_file', { path: 'uploads/a.csv' }, { eventRuntimeTaskId: 'run-1' }),
      call('b1', 'read_file', { path: 'uploads/b.csv' }, { eventRuntimeTaskId: 'run-2' })];
    expect(stepsDoneBefore(turn, 3)).toBe(2);
  });

  it('opens the steps of its own turn when the failure names no run', () => {
    const failed = [user, call('x1', 'read_file', { path: 'uploads/legacy.csv' })];
    const messages = [...failed, { role: 'user', id: 'u2', content: 'again' } as AgentChatMessage,
      call('b1', 'run_python', { code: 'print(1)' }, { eventRuntimeTaskId: 'run-2' })];
    render(<>
      <DetailedRecordDrawer messages={messages} sessionId="s1" />
      <FailureFollowUp item={{ ...failure('model_missing'), run_id: '' } as unknown as ThreadItem} stepsDone={1} steps={turnSteps(messages, 2)} />
    </>);
    fireEvent.click(screen.getByTestId('failure-open-record'));
    const drawer = screen.getByTestId('detailed-record-drawer');
    expect(Array.from(drawer.querySelectorAll('.v3c-raw li .tool')).map((tool) => tool.textContent)).toEqual(['read_file']);
  });

  it('states what was done, whether the member must act, and opens the record', () => {
    const open = vi.fn();
    window.addEventListener('hc:detailed-record', open);
    render(<FailureFollowUp item={failure('model_missing')} stepsDone={2} />);
    expect(screen.getByTestId('failure-follow-up').textContent).toContain('2 steps were finished');
    expect(screen.getByTestId('failure-follow-up').textContent).toContain('Needs you');
    fireEvent.click(screen.getByTestId('failure-open-record'));
    expect(open).toHaveBeenCalledTimes(1);
    window.removeEventListener('hc:detailed-record', open);
  });

  // v3 w2 (item 4): the card opens the record of the run that failed.
  it('opens the record of its own run', () => {
    const open = vi.fn();
    window.addEventListener('hc:detailed-record', open);
    render(<FailureFollowUp item={{ ...failure('model_missing'), run_id: 'run-7' } as unknown as ThreadItem} stepsDone={2} />);
    fireEvent.click(screen.getByTestId('failure-open-record'));
    expect((open.mock.calls[0][0] as CustomEvent).detail).toEqual({ runId: 'run-7' });
    window.removeEventListener('hc:detailed-record', open);
  });

  // v3: the card no longer says "nothing changed" when no step finished: the step that failed may have had effects, and the card cannot know.
  it('tells a retryable stop that nothing is required and, with no finished step, says only that', () => {
    render(<FailureFollowUp item={failure('retryable', true)} stepsDone={0} />);
    expect(screen.getByTestId('failure-follow-up').textContent).toContain('No step was finished');
    expect(screen.getByTestId('failure-follow-up').textContent).not.toContain('changed');
    expect(screen.getByTestId('failure-follow-up').textContent).toContain('you can try again');
  });

  it('only decorates runtime failures', () => {
    expect(isFailureCard(failure('x'))).toBe(true);
    expect(isFailureCard({ ...failure('x'), event_type: 'something_else' } as unknown as ThreadItem)).toBe(false);
    const { container } = render(<FailureFollowUp item={{ ...failure('x'), item_type: 'warning' } as unknown as ThreadItem} stepsDone={1} />);
    expect(container.innerHTML).toBe('');
  });
});


// ---- the native Session V2 shape (what sessionEventConsumer projects), not only the legacy runtime_step envelope ----

function nativeEvent(sequence: number, over: Record<string, unknown>): ChatTranscriptEventPayload {
  return {
    schema: 'hive.session_event', schema_version: 2, event_id: `event-${sequence}`, sequence, ordinal: sequence - 1,
    tenant_id: 'tenant-1',
    scope: { level: 'round', session_id: 'session-1', thread_id: 'session-1', turn_id: 'turn-1', run_id: 'run-1', round_id: 'round-1' },
    item_id: `item-${sequence}`, item_kind: 'tool_call', kind: 'tool_call.completed', lifecycle: 'completed',
    payload_schema: 'hive.session.payload.tool_call.completed.v2', actor: { type: 'assistant' }, visibility: { audience: 'direct_user' },
    payload: {}, occurred_at: `2026-11-29T09:18:${String(sequence).padStart(2, '0')}Z`, persisted_at: '2026-11-29T09:19:00Z',
    ...over,
  } as unknown as SessionEventV2 as unknown as ChatTranscriptEventPayload;
}

/** One native tool call and its result, as the member backend serializes them. */
function nativeCall(index: number, toolName: string, args: Record<string, unknown>, outcome: string, callPayload: Record<string, unknown> = {}, resultPayload: Record<string, unknown> = {}): ChatTranscriptEventPayload[] {
  const invocation = `inv-${index}`;
  return [
    nativeEvent(index * 2 - 1, { item_id: `call-${index}`, invocation_id: invocation, payload: { tool_name: toolName, args, ...callPayload } }),
    nativeEvent(index * 2, {
      item_id: `result-${index}`, item_kind: 'tool_result', kind: 'tool_result.completed', invocation_id: invocation,
      payload_schema: 'hive.session.payload.tool_result.completed.v2',
      payload: { tool_name: toolName, outcome, result: outcome === 'success' ? 'ok' : '', content: '', ...resultPayload },
    }),
  ];
}

const nativeMessages = () => hydrateSessionTranscriptEvents([
  ...nativeCall(1, 'read_file', { path: 'uploads/sales.csv' }, 'success'),
  ...nativeCall(2, 'feishu_sheet_read', { url: 'https://example.com/sheets/abc?token=SECRET123' }, 'failed'),
  ...nativeCall(3, 'write_file', { path: 'workspace/out.md' }, 'denied'),
  ...nativeCall(4, 'load_skill', { name: 'report' }, 'success'),
  ...nativeCall(5, 'execute_code', { code: 'print(1)' }, 'success', { code_execution_result: { exit_code: 1 } }),
  ...nativeCall(6, 'web_fetch', { url: 'https://example.com/a?token=SECRET123' }, 'failed'),
  ...nativeCall(7, 'web_fetch', { url: 'https://example.com/a?token=SECRET123' }, 'success'),
], 0).messages;

describe('v3 detailed record on the native Session V2 shape', () => {
  it('marks a failed, refused or non-zero step as not done, never a green tick', () => {
    const rows = recordRows(nativeMessages());
    const states = Object.fromEntries(rows.filter((row) => row.tool !== 'web_fetch').map((row) => [row.tool, row.state]));
    expect(states).toMatchObject({ read_file: 'ok', feishu_sheet_read: 'bad', write_file: 'bad', execute_code: 'bad' });
    // The retried call keeps both attempts in the record, each with its own outcome.
    expect(rows.filter((row) => row.tool === 'web_fetch').map((row) => row.state)).toEqual(['bad', 'ok']);
  });

  it('shows the same marks in the opened drawer', () => {
    render(<DetailedRecordDrawer messages={nativeMessages()} sessionId="s1" />);
    act(() => openDetailedRecord());
    const marks = Array.from(document.querySelectorAll('[data-testid="detailed-record-drawer"] [data-state]'))
      .map((row) => [row.querySelector('.tool')?.textContent, row.querySelector('.s')?.textContent]);
    expect(marks).toContainEqual(['feishu_sheet_read', '✗']);
    expect(marks).toContainEqual(['write_file', '✗']);
    expect(marks).toContainEqual(['read_file', '✓']);
  });

  it('shows the duration the run disclosure holds for a native step, and adds no duration rule of its own', () => {
    const messages = hydrateSessionTranscriptEvents(nativeCall(1, 'read_file', { path: 'uploads/sales.csv' }, 'success', {}, { duration_ms: 1500 }), 0).messages;
    const held = buildRunTimelineFromMessages(messages.filter((message) => message.role === 'tool_call'), { activeRun: true }).steps[0].durationMs;
    // The messages slice puts the native duration on the reducer step; until it lands this is null on both sides, and
    // afterwards the drawer must show that same number (1500 ms) without deriving it again.
    expect(recordRows(messages)[0].durationMs).toBe(typeof held === 'number' ? held : null);
  });

  it('counts only the steps that really finished and that the member would see', () => {
    const messages = [user, ...nativeMessages()];
    // read_file and the retried web_fetch (once). Not the failed sheet read, the refused write, the failed command,
    // and not the platform's own load_skill.
    expect(stepsDoneBefore(messages, messages.length)).toBe(2);
  });

  it('does not print an address, a query string or code text as what a step touched', () => {
    const sources = Object.fromEntries(recordRows(nativeMessages()).map((row) => [row.tool, row.source]));
    expect(sources.read_file).toBe('sales.csv');
    expect(sources.execute_code).toBe('');
    expect(sources.feishu_sheet_read).toBe('');
    expect(sources.web_fetch).toBe('example.com');
    expect(JSON.stringify(sources)).not.toContain('SECRET123');
  });
});

/**
 * The production member view (session_tool_runtime.py + session_event_contract.py): a started call that names the tool,
 * the settled call with its outcome, and a result whose typed member_summary replaces the raw content. The member view
 * never carries arguments, so what a step touched is the summary's file name or host.
 */
function memberViewCall(index: number, toolName: string, outcome: string, summary?: Record<string, unknown>): ChatTranscriptEventPayload[] {
  const invocation = `inv-${index}`;
  const sequence = index * 3 - 2;
  return [
    nativeEvent(sequence, { item_id: `call-${index}`, invocation_id: invocation, kind: 'tool_call.started', lifecycle: 'started',
      payload_schema: 'hive.session.payload.tool_call.started.v2',
      payload: { tool_name: toolName, invocation_id: invocation, args_hash: `sha256:${index}` } }),
    nativeEvent(sequence + 1, { item_id: `call-${index}`, invocation_id: invocation, kind: 'tool_call.completed', lifecycle: 'completed',
      payload_schema: 'hive.session.payload.tool_call.completed.v2', payload: { invocation_id: invocation, outcome } }),
    nativeEvent(sequence + 2, { item_id: `result-${index}`, item_kind: 'tool_result', kind: 'tool_result.completed', invocation_id: invocation,
      payload_schema: 'hive.session.payload.tool_result.completed.v2',
      payload: { invocation_id: invocation, tool_name: toolName, outcome, content: '', result: '',
        ...(summary ? { member_summary: { state: outcome === 'success' ? 'done' : 'not_done', ...summary } } : {}) } }),
  ];
}

describe('v3 detailed record on the production member view (no arguments, typed member_summary)', () => {
  const memberMessages = () => hydrateSessionTranscriptEvents([
    ...memberViewCall(1, 'load_skill', 'success'),
    ...memberViewCall(2, 'read_file', 'success', { kind: 'file_read', filename: 'sales.csv' }),
    ...memberViewCall(3, 'read_file', 'failed', { kind: 'file_read', filename: 'east.xlsx' }),
    ...memberViewCall(4, 'web_fetch', 'denied', { kind: 'web_fetch', host: 'example.com' }),
  ], 0).messages;

  it('marks the failed and the refused step, names what each touched, and counts one finished step', () => {
    const messages = memberMessages();
    expect(recordRows(messages).map((row) => [row.tool, row.source, row.state])).toEqual([
      ['load_skill', '', 'ok'], ['read_file', 'sales.csv', 'ok'], ['read_file', 'east.xlsx', 'bad'], ['web_fetch', 'example.com', 'bad']]);
    expect(stepsDoneBefore([user, ...messages], messages.length + 1)).toBe(1);
  });
});

describe('v3 detailed record keeps what a step touched safe on the legacy shape too', () => {
  it('shows the host of a fetched address, never its query string, and never a command or body text', () => {
    const rows = recordRows([
      user,
      call('a', 'web_fetch', { url: 'https://example.com/a/b?token=SECRET123' }),
      call('b', 'run_command', { command: 'curl -H "Authorization: Bearer abc" https://x' }),
      call('c', 'send_message', { content: 'the quarterly numbers are private' }),
      call('d', 'web_search', { query: 'password is [REDACTED_SECRET]' }),
    ]);
    expect(rows.map((row) => row.source)).toEqual(['example.com', '', '', 'password is [REDACTED_SECRET]']);
  });
});
