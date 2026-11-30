// @vitest-environment jsdom
// v3 wave 4, round 2 (contract §4/§17): consecutive settled runs that answer one member message are one summary line:
// grouped counts across the runs, the sum of each run's own typed time, every step in order when it is opened. A member
// message or a reply between two runs keeps them apart; a live run keeps its live line; a stopped or failed run keeps
// its own line.
import { cleanup, render } from '@testing-library/react';
import i18n from 'i18next';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import rows from '../../test/fixtures/r26aRun21Rows.json';
import RunDisclosureBlock from '../agent-detail/RunDisclosureBlock';
import { agentChatMessageRunId, type AgentChatMessage, type ChatTranscriptEventPayload } from '../agent-detail/chatRuntime';
import { hydrateSessionTranscriptEvents } from '../agent-detail/sessionEventConsumer';
import { openRun, stepSentences } from '../agent-detail/runDisclosureTestHelpers';
import type { SessionEventV2 } from './sessionEventStore';
import { buildThreadTimeline, mergeSettledRunsOfOneTurn, type ThreadTimelineCell, type ThreadTimelineModel } from './timelineModel';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: i18n.t.bind(i18n), i18n: { language: 'zh' } }) }));
beforeAll(async () => { await i18n.init({ lng: 'zh', resources: { zh: { translation: zh } }, initImmediate: false }); });
beforeEach(() => { next = 0; });
afterEach(() => { cleanup(); window.sessionStorage.clear(); });

const at = (seconds: number) => new Date(Date.UTC(2026, 10, 30, 0, 0, seconds)).toISOString();
function event(sequence: number, kind: string, lifecycle: string, seconds: number, runId: string | null,
  payload: Record<string, unknown> = {}, itemId?: string, envelope: Record<string, unknown> = {}): SessionEventV2 {
  const round = ['assistant_text', 'assistant_final', 'tool_call', 'tool_result'].includes(kind);
  return { schema: 'hive.session_event', schema_version: 2, event_id: `event-${sequence}`, sequence,
    tenant_id: 'tenant', item_id: itemId || (kind === 'run' ? runId! : `item-${sequence}`), item_kind: kind,
    kind: `${kind}.${lifecycle}`, lifecycle, payload_schema: `hive.session.payload.${kind}.${lifecycle}.v2`,
    scope: runId ? { level: round ? 'round' : 'run', session_id: 'session', thread_id: 'session',
      turn_id: `turn-${runId}`, run_id: runId, ...(round ? { round_id: `round-${runId}` } : {}) }
      : { level: 'session', session_id: 'session', thread_id: 'session' },
    actor: { type: 'runtime' }, visibility: { audience: 'direct_user' }, payload,
    occurred_at: at(seconds), persisted_at: at(seconds), ...envelope } as SessionEventV2;
}
let next = 100;
const seq = () => (next += 1);
const member = (seconds: number, text = 'Write the report.') => event(seq(), 'human_input', 'accepted', seconds, null,
  { intent: 'start_turn', content_parts: [{ type: 'text', text }] });
/** One tool the run called and got an answer for: the call and its result share the envelope's invocation id, and a typed
 * member summary says what it did to which file. */
function tool(runId: string, seconds: number, name: string, kind: string, filename: string): SessionEventV2[] {
  const invocation = { invocation_id: `call-${next + 1}` };
  return [
    event(seq(), 'tool_call', 'completed', seconds, runId, { tool_name: name, args: { path: `workspace/${filename}` } }, undefined, invocation),
    event(seq(), 'tool_result', 'completed', seconds + 1, runId,
      { tool_name: name, outcome: 'success', content: '', parts: [], member_summary: { kind, state: 'done', filename } }, undefined, invocation),
  ];
}
const queued = (runId: string, seconds: number) => event(seq(), 'run', 'queued', seconds, runId);
const ended = (runId: string, startedAt: number, endedAt: number, lifecycle = 'completed') =>
  event(seq(), 'run', lifecycle, endedAt, runId, { started_at: at(startedAt) });
const reply = (runId: string, seconds: number, text = 'Done.') => event(seq(), 'assistant_final', 'completed', seconds, runId, { content: text });

/** Run A reads a.md for 30 s; run B (a different run) reads b.md and writes c.md for 45 s, 70 s after A ended. */
const runA = () => [queued('run-a', 0), ...tool('run-a', 2, 'read_file', 'file_read', 'a.md'), ended('run-a', 0, 30)];
const runB = (start = 100, lifecycle = 'completed') => [queued('run-b', start),
  ...tool('run-b', start + 2, 'read_file', 'file_read', 'b.md'), ...tool('run-b', start + 5, 'write_file', 'file_write', 'c.md'),
  ...(lifecycle ? [ended('run-b', start, start + 45, lifecycle)] : [])];

function build(events: SessionEventV2[], extra: Partial<Parameters<typeof buildThreadTimeline>[0]> = {}) {
  const messages = hydrateSessionTranscriptEvents(events as unknown as ChatTranscriptEventPayload[], 0).messages;
  return buildThreadTimeline({ messages, activeSession: { id: 'session' }, isWaiting: false, isStreaming: false,
    activeRunStatus: null, runtimePhase: 'idle', ...extra });
}
const runs = (model: ThreadTimelineModel) => model.cells.filter(cell => cell.kind === 'active_run');
const show = (model: ThreadTimelineModel) => render(<div>{model.cells.map(cell => cell.kind === 'active_run'
  ? <section key={cell.id} data-testid="line"><RunDisclosureBlock timeline={cell.timeline} /></section>
  : cell.kind === 'assistant_final' ? <p key={cell.id}>{cell.message.content}</p> : null)}</div>);
const lines = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-testid="line"]')];
const counts = (line: Element) => (line.querySelector('.v3-act-parts')?.textContent || '').trim();
const clock = (line: Element) => (line.querySelector('.run-disclosure-duration')?.textContent || '').trim();

it('an approval split (run A waits, run B continues) is one line with summed counts and the sum of the two typed times', () => {
  const model = build([member(0), ...runA(), ...runB()]);
  expect(runs(model)).toHaveLength(1);
  const cell = runs(model)[0];
  expect(cell.runId).toBeUndefined();
  // 30 s + 45 s of the runs' own typed times, not the 145 s of wall clock from the first start to the last end.
  expect(cell.timeline).toMatchObject({ status: 'done', durationMs: 75_000, durationIsFinal: true, startedAt: at(0) });
  const { container } = show(model);
  expect(lines(container)).toHaveLength(1);
  expect(counts(lines(container)[0])).toContain('看了 2 份文件');
  expect(counts(lines(container)[0])).toContain('写了 1 份文件');
  expect(clock(lines(container)[0])).toBe('1 分 15 秒');
  openRun(container);
  const order = stepSentences(container).join(' | ');
  expect(order.indexOf('a.md')).toBeGreaterThanOrEqual(0);
  expect(order.indexOf('a.md')).toBeLessThan(order.indexOf('b.md'));
  expect(order.indexOf('b.md')).toBeLessThan(order.indexOf('c.md'));
});

it('a parent run and the run that continues it after a delegation returns are one line (run 21)', () => {
  const events = rows.events as unknown as ChatTranscriptEventPayload[];
  const model = buildThreadTimeline({ messages: hydrateSessionTranscriptEvents(events, 0).messages,
    activeSession: { id: 'session' }, isWaiting: false, isStreaming: false, activeRunStatus: null, runtimePhase: 'idle',
    sessionWorkbench: { schema: 'hive.session_workbench.v1', agent_id: 'agent', session: { id: 'session' },
      turn: { truth_source: 'session_events', event_count: events.length }, controls: {},
      runtime_tasks: [rows.parentTask], goals: [], teams: [] } as never });
  const afterReply = model.cells.slice(model.cells.findIndex(cell => cell.kind === 'assistant_final') + 1);
  const lineCells = afterReply.filter(cell => cell.kind === 'active_run');
  // Four finished runs sat here as four stacked lines before the second reply; now there is one.
  expect(lineCells).toHaveLength(1);
  const held = new Set(lineCells[0].kind === 'active_run'
    ? lineCells[0].sourceMessages.map(({ message }) => agentChatMessageRunId(message)).filter(Boolean) : []);
  expect(held.size).toBeGreaterThanOrEqual(2);
  expect(lineCells[0].kind === 'active_run' && lineCells[0].timeline.durationMs).toBe(108805 + 40691);
});

it('a member message between two runs keeps them as two lines, each with its own time', () => {
  const model = build([member(0), ...runA(), member(60, 'And the second part.'), ...runB()]);
  expect(runs(model)).toHaveLength(2);
  expect(runs(model).map(cell => cell.timeline.durationMs)).toEqual([30_000, 45_000]);
  const { container } = show(model);
  expect(lines(container).map(clock)).toEqual(['30 秒', '45 秒']);
});

it('a reply between two runs keeps them as two lines', () => {
  const model = build([member(0), ...runA(), reply('run-a', 31, 'Half done.'), ...runB()]);
  expect(runs(model)).toHaveLength(2);
  expect(runs(model).map(cell => cell.timeline.durationMs)).toEqual([30_000, 45_000]);
});

it('a second run that is still live keeps its live line; the finished first run stays its own line', () => {
  const model = build([member(0), ...runA(), ...runB(100, '')],
    { activeRunId: 'run-b', activeRunStatus: 'running', isWaiting: true, runtimePhase: 'tool_running' });
  expect(runs(model)).toHaveLength(2);
  expect(runs(model).map(cell => cell.timeline.status)).toEqual(['done', 'running']);
  expect(runs(model)[0].runId).toBe('run-a');
  const { container } = show(model);
  expect(lines(container)).toHaveLength(2);
  expect(lines(container)[0].querySelector('[data-testid="run-live-line"]')).toBeNull();
  expect(lines(container)[1].querySelector('[data-testid="run-live-line"]')).not.toBeNull();
});

it('a run that was stopped keeps its own line next to the finished run before it', () => {
  const model = build([member(0), ...runA(), ...runB(100, 'cancelled')]);
  expect(runs(model).map(cell => cell.timeline.status)).toEqual(['done', 'cancelled']);
  expect(show(model).container.textContent).toContain('已停止');
});

it('three finished runs under one member message are one line, and a later member message starts a new one', () => {
  const runC = () => [queued('run-c', 200), ...tool('run-c', 202, 'read_file', 'file_read', 'd.md'), ended('run-c', 200, 210)];
  const runD = () => [queued('run-d', 400), ...tool('run-d', 402, 'read_file', 'file_read', 'e.md'), ended('run-d', 400, 412)];
  const model = build([member(0), ...runA(), ...runB(), ...runC(), member(300, 'Next.'), ...runD()]);
  expect(runs(model).map(cell => cell.timeline.durationMs)).toEqual([30_000 + 45_000 + 10_000, 12_000]);
  expect(runs(model)[0].timeline.steps.length).toBeGreaterThanOrEqual(4);
});

// ---- round 3: a card drawn between two runs keeps its place; another cell of a run in the line adds no time ----

/** A card the conversation draws (a decided approval record as the card sees it) sitting between two runs. */
const drawnRecord = (seconds: number) => ({ id: 'decided', role: 'event', content: '已同意发出', eventType: 'approval_record',
  eventStatus: 'completed', timestamp: at(seconds), threadItem: { item_type: 'approval_decision', event_type: 'permission_resolved',
    audience: 'user', metadata: {}, item_data: {} } }) as unknown as AgentChatMessage;
function withCardBetween(events: SessionEventV2[], card: AgentChatMessage): AgentChatMessage[] {
  const messages = hydrateSessionTranscriptEvents(events as unknown as ChatTranscriptEventPayload[], 0).messages;
  const at_ = messages.findIndex(message => agentChatMessageRunId(message) === 'run-b');
  return [...messages.slice(0, at_), card, ...messages.slice(at_)];
}

it('a decided approval record between two runs keeps its place: line, record, line', () => {
  const model = buildThreadTimeline({ messages: withCardBetween([member(0), ...runA(), ...runB()], drawnRecord(60)),
    activeSession: { id: 'session' }, isWaiting: false, isStreaming: false, activeRunStatus: null, runtimePhase: 'idle' });
  const order = model.cells.flatMap<number | string | undefined>(cell => cell.kind === 'active_run' ? [cell.timeline.durationMs]
    : cell.kind === 'boundary' && cell.message.id === 'decided' ? ['record'] : []);
  expect(order).toEqual([30_000, 'record', 45_000]);
});

it('runs with only a run marker between them (nothing drawn) still merge', () => {
  const model = build([member(0), ...runA(), ...runB()]);
  expect(model.cells.some(cell => cell.kind === 'boundary')).toBe(true);
  expect(runs(model)).toHaveLength(1);
});

// Two cells of one run (an event without a sequence, a read-only delegation run's two blocks) next to another run: the run's
// time is added once, and the run after them still joins the line (review M1).
const settled = (id: string, runId: string, durationMs: number, step: string): ThreadTimelineCell => ({ kind: 'active_run', id, runId, sourceMessages: [],
  timeline: { id, status: 'done', startedAt: at(0), completedAt: at(durationMs / 1000), durationMs, durationIsFinal: true,
    steps: [{ id: step, kind: 'tool', title: step, status: 'done', visibility: 'visible' }] } });

it('another cell of a run already in the line joins it and adds no time again, so a run after it still merges', () => {
  const merged = mergeSettledRunsOfOneTurn([settled('a1', 'run-a', 30_000, 'a1'), settled('a2', 'run-a', 30_000, 'a2'),
    settled('b1', 'run-b', 45_000, 'b1')], false);
  expect(merged).toHaveLength(1);
  const line = merged[0];
  expect(line.kind === 'active_run' && line.timeline.durationMs).toBe(75_000);
  expect(line.kind === 'active_run' && line.timeline.steps.map(step => step.id)).toEqual(['a1', 'a2', 'b1']);
});

it('a run alone keeps its run id, and two cells of the same run alone stay one line with the run id and its time once', () => {
  const merged = mergeSettledRunsOfOneTurn([settled('a1', 'run-a', 30_000, 'a1'), settled('a2', 'run-a', 30_000, 'a2')], false);
  expect(merged).toHaveLength(1);
  expect(merged[0]).toMatchObject({ kind: 'active_run', runId: 'run-a', timeline: { durationMs: 30_000 } });
});
