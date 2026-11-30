// @vitest-environment jsdom
// v3 slice ②: a member stop between two tools. No step is running when the stop lands, so no
// step is marked stopped; the run's own terminal fact must still make the line read 已停止.
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import rows from '../../test/fixtures/x3dRun19Rows.json';
import { translateFromCatalog } from '../../test/i18nMock';
import RunDisclosureBlock from '../agent-detail/RunDisclosureBlock';
import { openRun, stepRows } from '../agent-detail/runDisclosureTestHelpers';
import { hydrateSessionTranscriptEvents } from '../agent-detail/sessionEventConsumer';
import { buildThreadTimeline } from './timelineModel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(zh, key, fallback, values) }),
}));

afterEach(cleanup);

function native(sequence: number, kind: string, payload: Record<string, unknown>) {
  return { schema: 'hive.session_event', schema_version: 2, event_id: `event-${sequence}`, sequence, ordinal: sequence - 1,
    tenant_id: 'tenant', scope: { level: 'round', session_id: 'session', thread_id: 'session', turn_id: 'turn', run_id: 'run', round_id: 'round' },
    item_id: `${kind}-${sequence}`, item_kind: kind, kind: `${kind}.completed`, lifecycle: 'completed',
    payload_schema: `hive.session.payload.${kind}.completed.v2`, actor: { type: kind === 'tool_call' ? 'assistant' : 'tool' },
    visibility: { audience: 'direct_user' }, invocation_id: 'invocation', payload,
    occurred_at: '2026-11-29T09:51:21Z', persisted_at: '2026-11-29T09:51:21Z' };
}

function runLine(events: unknown[]) {
  const messages = hydrateSessionTranscriptEvents(events as never, 0).messages;
  const model = buildThreadTimeline({ messages, activeSession: { id: 'session', title: 'Stopped run' },
    isWaiting: false, isStreaming: false, activeRunStatus: null });
  const run = model.cells.find(cell => cell.kind === 'active_run');
  if (run?.kind !== 'active_run') throw new Error('Expected a run cell');
  return { status: run.timeline.status, ...render(<RunDisclosureBlock timeline={run.timeline} />) };
}

it('native: a stop after finished tools reads 已停止, not 完成', () => {
  const view = runLine([
    native(1, 'tool_call', { tool_name: 'read_file', args: { path: 'workspace/uploads/a.csv' } }),
    native(2, 'tool_result', { tool_name: 'read_file', outcome: 'success', content: '订单 20 行' }),
    { ...native(3, 'run', { status: 'cancelled' }), item_id: 'run', kind: 'run.cancelled', lifecycle: 'cancelled',
      payload_schema: 'hive.session.payload.run.cancelled.v2',
      scope: { level: 'run', session_id: 'session', thread_id: 'session', turn_id: 'turn', run_id: 'run' } },
  ]);
  expect(view.status).toBe('cancelled');
  expect(view.container.querySelector('.v3-act-st')?.textContent).toBe('已停止');
  expect(view.container.textContent).not.toContain('完成');
});

/** The wire shape /transcript sends: a stored event wrapped as a canonical thread item (backend/app/services/thread_items.py). */
function wire(sequence: number, itemType: string, eventType: string, content: unknown, metadata: Record<string, unknown> = {}, status = 'succeeded') {
  const toolName = typeof metadata.tool_name === 'string' ? metadata.tool_name : null;
  return { schema: 'hive.thread_item.v1', schema_version: 1,
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`, sequence, thread_id: 'session', session_id: 'session',
    run_id: 'run', turn_id: 'turn', correlation_id: 'run', item_type: itemType, item_status: status, actor_type: 'tool',
    event_type: eventType, type: eventType, role: 'system', visibility_scope: 'direct_user', listed_surface: 'chat',
    content: typeof content === 'string' ? content : JSON.stringify(content), parts: [], metadata, evidence_refs: [],
    created_at: `2026-11-29T09:51:${String(sequence).padStart(2, '0')}Z`,
    item_data: toolName ? { tool_name: toolName, tool_call_id: metadata.tool_call_id ?? null, arguments: {}, success: true, event_type: eventType } : {},
    audience: 'user', user_summary: '', user_action: null, operator_details: null };
}

/** The turn's own user message: without it the loaded page starts mid-turn and the block draws nothing. */
const ask = () => ({ ...wire(1, 'user_message', 'user_message', '读这个文件', {}), actor_type: 'user', role: 'user', turn_id: 'turn-1' });

const call = { name: 'read_file', args: { path: 'workspace/uploads/a.csv' }, tool_call_id: 'call-1' };

it('wire shape: a tool call and its result pair into one plain row, not two generic ones', () => {
  const view = runLine([
    ask(),
    wire(2, 'tool_call', 'tool_call', { ...call, status: 'running' }, { tool_name: 'read_file', tool_call_id: 'call-1' }, 'running'),
    wire(3, 'tool_result', 'tool_result', { ...call, status: 'done', result: '订单 20 行' }, { tool_name: 'read_file', tool_call_id: 'call-1' }),
  ]);
  expect(view.status).toBe('done');
  expect(view.container.querySelector('.v3-act-parts')?.textContent).toBe('看了 1 份文件');
  openRun(view.container);
  // One call, one result: one row, in plain words, not two generic ones.
  expect(stepRows(view.container)).toHaveLength(1);
  expect(stepRows(view.container)[0].textContent).toContain('a.csv');
  expect(view.container.textContent).not.toContain('处理请求');
});

it('wire shape: a stop after finished tools reads 已停止, not 完成', () => {
  const view = runLine([
    ask(),
    wire(2, 'tool_result', 'tool_result', { ...call, status: 'done', result: '订单 20 行' }, { tool_name: 'read_file', tool_call_id: 'call-1' }),
    wire(3, 'boundary', 'run_cancelled', '任务已取消。', {}, 'cancelled'),
  ]);
  expect(view.status).toBe('cancelled');
  expect(view.container.querySelector('.v3-act-st')?.textContent).toBe('已停止');
});

it('wire shape: a run that already answered stays done when a stop frame follows it', () => {
  const view = runLine([
    ask(),
    wire(2, 'tool_result', 'tool_result', { ...call, status: 'done', result: '订单 20 行' }, { tool_name: 'read_file', tool_call_id: 'call-1' }),
    { ...wire(3, 'agent_message', 'assistant_message', '读完了：20 行。', {}), actor_type: 'agent', role: 'assistant' },
    wire(4, 'boundary', 'run_cancelled', '任务已取消。', {}, 'cancelled'),
  ]);
  expect(view.status).toBe('done');
  expect(view.container.querySelector('.v3-act-st')?.textContent).toBe('完成');
});

// ---- v3 fix (messages, item 6): the stop frame behind other boundaries, and a run that was waiting ----

const read = { ...call, status: 'done', result: '订单 20 行' };
const readResult = () => wire(2, 'tool_result', 'tool_result', read, { tool_name: 'read_file', tool_call_id: 'call-1' });
const stopFrame = (sequence: number) => wire(sequence, 'boundary', 'run_cancelled', '任务已取消。', {}, 'cancelled');

it('wire shape: a stop frame behind another boundary still reads 已停止', () => {
  const view = runLine([ask(), readResult(), wire(3, 'boundary', 'warning', '这一步有提醒。'), stopFrame(4)]);
  expect(view.status).toBe('cancelled');
  expect(view.container.querySelector('.v3-act-st')?.textContent).toBe('已停止');
  view.unmount();
  // The search ends at the next cell that is not a boundary: a stop frame after the next turn began
  // belongs to that turn, and the earlier run stays done.
  const messages = hydrateSessionTranscriptEvents([
    ask(), readResult(),
    { ...ask(), sequence: 3, id: '00000000-0000-4000-8000-000000000003', run_id: 'run-2', turn_id: 'turn-2', content: '再读一次' },
    stopFrame(4),
  ] as never, 0).messages;
  const model = buildThreadTimeline({ messages, activeSession: { id: 'session', title: 'Stopped run' },
    isWaiting: false, isStreaming: false, activeRunStatus: null });
  const firstRun = model.cells.find(cell => cell.kind === 'active_run');
  if (firstRun?.kind !== 'active_run') throw new Error('Expected a run cell');
  expect(firstRun.timeline.status).toBe('done');
});

it('wire shape: a run that was waiting for the member and then stopped reads 已停止, not 等你决定', () => {
  const view = runLine([
    ask(),
    wire(2, 'tool_result', 'tool_result', { ...call, status: 'approval_required', result: '' }, { tool_name: 'read_file', tool_call_id: 'call-1' }),
    stopFrame(3),
  ]);
  expect(view.status).toBe('cancelled');
  expect(view.container.querySelector('.v3-act-st')?.textContent).toBe('已停止');
});

it('native: a run that waited for the member and was then stopped reads 已停止, not 等你决定', () => {
  const waiting = rows.approval.find((event) => event.item_kind === 'run' && event.lifecycle === 'waiting')!;
  const cancelled = { ...waiting, sequence: waiting.sequence + 1, ordinal: waiting.sequence, event_id: 'event-cancelled',
    kind: 'run.cancelled', lifecycle: 'cancelled', payload_schema: 'hive.session.payload.run.cancelled.v2', payload: {} };
  const view = runLine([...rows.approval.filter((event) => event.sequence <= waiting.sequence), cancelled]);
  expect(view.status).toBe('cancelled');
  expect(view.container.querySelector('.v3-act-st')?.textContent).toBe('已停止');
});
