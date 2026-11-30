// @vitest-environment jsdom
// v3 w4 fail slice: a file edit/write that was refused for its arguments reads as an argument error,
// a real permission refusal still reads as one. The member rows come from the backend member projection
// (member_summary.error_class = invalid_tool_arguments for a malformed call), live and after reload.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../i18n/en.json';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun } from './runDisclosureTestHelpers';
import type { AgentChatMessage, ChatTranscriptEventPayload } from './chatRuntime';
import { hydrateSessionTranscriptEvents } from './sessionEventConsumer';
import { applyTranscriptToSessionRuntime, type SessionTranscriptApplierDeps } from './sessionTranscriptApplier';
import { buildThreadTimeline } from '../session-workbench/timelineModel';
import type { SessionCompatibilityEvent, SessionEventV2 } from '../session-workbench/sessionEventStore';

const locale = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(locale.language === 'zh' ? zh : en, key, fallback, values),
  i18n: { language: locale.language },
}) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); locale.language = 'zh'; });

function event(sequence: number, kind: string, lifecycle: string, id: string, payload: Record<string, unknown>, seconds = 0): SessionEventV2 {
  const time = `2026-11-30T09:10:${String(5 + seconds).padStart(2, '0')}Z`;
  return { schema: 'hive.session_event', schema_version: 2, event_id: `event-${sequence}`, sequence,
    tenant_id: 'tenant', scope: kind === 'human_input' ? { level: 'session', session_id: 'session', thread_id: 'session' }
      : kind === 'run' ? { level: 'run', session_id: 'session', thread_id: 'session', turn_id: 'turn', run_id: 'run' }
        : { level: 'round', session_id: 'session', thread_id: 'session', turn_id: 'turn', run_id: 'run', round_id: 'round' },
    item_id: id, item_kind: kind, kind: `${kind}.${lifecycle}`, lifecycle,
    payload_schema: `hive.session.payload.${kind}.${lifecycle}.v2`, actor: { type: kind === 'human_input' ? 'user' : 'runtime' },
    visibility: { audience: 'direct_user' }, occurred_at: time, persisted_at: time, payload };
}

/** A denied tool row exactly as the member projection serializes it: no result bytes, a typed summary. */
function deniedFile(tool: string, filename: string, summaryExtra: Record<string, unknown>, resultExtra: Record<string, unknown> = {}): SessionEventV2[] {
  const invocation = { invocation_id: 'invocation', provider_tool_use_id: 'provider-call' };
  const kind = tool === 'edit_file' ? 'file_edit' : 'file_write';
  return [
    event(1, 'human_input', 'accepted', 'input', { content: '整理报告' }),
    event(2, 'run', 'queued', 'run', {}), event(3, 'run', 'running', 'run', {}),
    { ...event(4, 'tool_call', 'started', 'call', { tool_name: tool, args_hash: 'sanitized', effect_state: 'prepared_not_started' }), ...invocation },
    { ...event(5, 'tool_call', 'denied', 'call', { outcome: 'denied', retryable: false }), ...invocation },
    { ...event(6, 'tool_result', 'completed', 'result', { tool_name: tool, outcome: 'denied', retryable: false,
      content: '', result: '', parts: [], ...resultExtra, member_summary: { kind, state: 'not_done', filename, ...summaryExtra } }),
      ...invocation, parent_item_id: 'call' },
    event(7, 'run', 'completed', 'run', {}, 17)];
}

/** Exercise the incremental socket transcript applier and independent hydration. */
function both(events: Array<SessionEventV2 | SessionCompatibilityEvent>): AgentChatMessage[][] {
  let live: AgentChatMessage[] = [];
  const deps: SessionTranscriptApplierDeps = {
    refs: { transcriptEvents: {}, eventStores: {}, fullHydrationKeys: new Set(['agent:session']), replayStates: {},
      compatibilityTimelines: {}, visibilityBoundaries: {}, uiStates: {}, runtimeActivityAt: {}, pendingUserMessages: {} },
    getActiveRunId: () => null, markActiveRunTerminal: () => true, isTerminalTranscriptToolMessage: () => false,
    mergePendingMessages: (_key, messages) => messages, setChatMessagesSessionId: vi.fn(),
    enqueueChatMessagesUpdate: (_session, update) => { live = update(live); },
    setChatMessagesAfterQueued: (_session, update) => { live = update(live); },
    setActivePhase: vi.fn(), setIsWaiting: vi.fn(), setIsStreaming: vi.fn(), parseChatMsg: message => message,
  };
  for (const frame of events) applyTranscriptToSessionRuntime(deps, 'agent', 'session', frame as unknown as ChatTranscriptEventPayload, true);
  return [live, hydrateSessionTranscriptEvents(events as unknown as ChatTranscriptEventPayload[], 0).messages];
}

function mount(messages: AgentChatMessage[]) {
  const model = buildThreadTimeline({ messages, activeSession: { id: 'session' }, isWaiting: false, isStreaming: false, activeRunStatus: null });
  const runs = model.cells.filter(cell => cell.kind === 'active_run');
  expect(runs).toHaveLength(1);
  const view = render(<RunDisclosureBlock timeline={runs[0].timeline} />);
  const header = view.container.querySelector<HTMLButtonElement>('button.run-disclosure-header');
  if (header?.getAttribute('aria-expanded') === 'false') fireEvent.click(header);
  return view;
}

function rowSentence(messages: AgentChatMessage[]): string | null | undefined {
  const { container, unmount } = mount(messages);
  openRun(container);
  for (const button of container.querySelectorAll<HTMLButtonElement>('.v3-step-toggle')) {
    if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
  }
  expect(container.querySelectorAll('[data-testid="run-disclosure-step"]')).toHaveLength(1);
  const row = container.querySelector('[data-testid="run-disclosure-step"]');
  expect(row?.getAttribute('data-status')).toBe('failed');
  expect(container.textContent).not.toMatch(/workspace\/|invalid_tool_arguments|auth_or_permission|denied|edit_file|write_file/);
  const text = row?.querySelector('p')?.textContent;
  unmount();
  return text;
}

function summaryClass(messages: AgentChatMessage[]): string | undefined {
  const message = messages.find(candidate => candidate.toolName === 'edit_file' || candidate.toolName === 'write_file');
  return message?.toolMemberSummary?.errorClass;
}

const FILENAME = 'weekly-report.md';

it('v3w4-fail 1: an edit or write refused for its arguments reads as an argument error, live and after reload', () => {
  for (const language of ['zh', 'en'] as const) {
    locale.language = language;
    const copy = (language === 'zh' ? zh : en).agent.chat.disclosure.failure;
    for (const tool of ['edit_file', 'write_file']) {
      for (const messages of both(deniedFile(tool, FILENAME, { error_class: 'invalid_tool_arguments' }, { reason_codes: ['invalid_tool_arguments'] }))) {
        // The consumer keeps the backend's typed class instead of replacing it with a permission class.
        expect(summaryClass(messages)).toBe('invalid_tool_arguments');
        expect(rowSentence(messages)).toBe(`${copy.arguments} · ${FILENAME}`);
      }
    }
  }
  expect(zh.agent.chat.disclosure.failure.arguments).toBe('这次操作缺少必要信息，或提供的信息不正确。');
});

it('v3w4-fail 2: a real permission refusal still reads as a permission refusal, typed or not', () => {
  for (const language of ['zh', 'en'] as const) {
    locale.language = language;
    const copy = (language === 'zh' ? zh : en).agent.chat.disclosure.failure;
    for (const tool of ['edit_file', 'write_file']) {
      // A row whose payload names the permission class itself keeps it.
      for (const messages of both(deniedFile(tool, FILENAME, { error_class: 'auth_or_permission' }))) {
        expect(summaryClass(messages)).toBe('auth_or_permission');
        expect(rowSentence(messages)).toBe(`${copy.permission} · ${FILENAME}`);
      }
    }
  }
  expect(zh.agent.chat.disclosure.failure.permission).toBe('当前没有权限完成这次操作。');
});

it('v3w4-fail 3: an older denied row with no typed class keeps the permission sentence', () => {
  for (const language of ['zh', 'en'] as const) {
    locale.language = language;
    const copy = (language === 'zh' ? zh : en).agent.chat.disclosure.failure;
    for (const tool of ['edit_file', 'write_file']) {
      for (const messages of both(deniedFile(tool, FILENAME, {}))) {
        expect(summaryClass(messages)).toBe('auth_or_permission');
        expect(rowSentence(messages)).toBe(`${copy.permission} · ${FILENAME}`);
      }
    }
  }
});

// v3 w4 round 3: only the argument group keeps its own class on a denied file edit/write row; every other
// typed class keeps today's permission default (the consumer replaces it), so the permission sentence stays.
it('v3w4-fail 4: a denied row with a typed class outside the argument group still reads as a permission refusal', () => {
  for (const language of ['zh', 'en'] as const) {
    locale.language = language;
    const copy = (language === 'zh' ? zh : en).agent.chat.disclosure.failure;
    for (const tool of ['edit_file', 'write_file']) {
      for (const errorClass of ['timeout', 'not_found', 'some_future_error_class']) {
        for (const messages of both(deniedFile(tool, FILENAME, { error_class: errorClass }))) {
          expect(summaryClass(messages)).toBe('auth_or_permission');
          expect(rowSentence(messages)).toBe(`${copy.permission} · ${FILENAME}`);
        }
      }
    }
  }
});

it('v3w4-fail 5: every argument-group class on a denied row keeps its class and reads the argument sentence', () => {
  for (const language of ['zh', 'en'] as const) {
    locale.language = language;
    const copy = (language === 'zh' ? zh : en).agent.chat.disclosure.failure;
    for (const tool of ['edit_file', 'write_file']) {
      for (const errorClass of ['invalid_tool_arguments', 'bad_arguments']) {
        for (const messages of both(deniedFile(tool, FILENAME, { error_class: errorClass }))) {
          expect(summaryClass(messages)).toBe(errorClass);
          expect(rowSentence(messages)).toBe(`${copy.arguments} · ${FILENAME}`);
        }
      }
    }
  }
});
