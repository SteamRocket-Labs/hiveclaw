// @vitest-environment jsdom
// v3 fix slice (messages): how a turn lays out in the mounted conversation. Messages are projected from native
// Session V2 events (the real path), so what is drawn is what a member of a real conversation gets.
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import rows from '../../test/fixtures/x3dRun19Rows.json';
import type { AgentChatMessage, ChatTranscriptEventPayload } from './chatRuntime';
import { hydrateSessionTranscriptEvents } from './sessionEventConsumer';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string | Record<string, unknown>, values?: Record<string, unknown>) => {
      const template = typeof fallback === 'string' ? fallback : (typeof fallback?.defaultValue === 'string' ? fallback.defaultValue : _key);
      const interpolation = typeof fallback === 'object' ? fallback : values;
      return Object.entries(interpolation || {}).reduce((text, [key, value]) => text.replace(`{{${key}}}`, String(value)), template);
    },
    i18n: { language: 'en' },
  }),
}));

// v3 w2: the header now reads the query client's context (to follow a hire card's draft), so the stub passes the
// real exports through and only replaces the hooks; no assertion in this file changed.
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: [], isLoading: false, refetch: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock('../../components/MarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => <div>{content}</div>,
}));

import AgentChatSection from './AgentChatSection';

afterEach(cleanup);

function props(sessionId: string) {
  return {
    agentId: 'agent-1',
    agent: { id: 'agent-1', name: 'Assistant', access_level: 'use' },
    currentUser: { id: 'member', tenant_id: 'company' },
    isAdmin: false,
    operatorReason: '',
    chatScope: 'all' as const,
    onSetChatScope: vi.fn(),
    onLoadAllSessions: vi.fn(),
    onCreateNewSession: vi.fn(),
    sessionsLoading: false,
    sessions: [],
    activeSession: { id: sessionId, agent_id: 'agent-1', user_id: 'member', title: 'Session', read_only: false,
      is_current_user_session: true, operator_view: false },
    branchLineage: [],
    branchLineageLoading: false,
    onSelectBranchSession: vi.fn(),
    wsConnected: false,
    allSessions: [],
    allSessionsLoading: false,
    allUserFilter: '',
    onSetAllUserFilter: vi.fn(),
    onSelectSession: vi.fn(),
    onDeleteSession: vi.fn(),
    historyContainerRef: React.createRef<HTMLDivElement>(),
    onHistoryScroll: vi.fn(),
    historyMsgs: [] as AgentChatMessage[],
    historyMessagesSessionId: sessionId,
    showHistoryScrollBtn: false,
    onScrollHistoryToBottom: vi.fn(),
    chatContainerRef: React.createRef<HTMLDivElement>(),
    onChatScroll: vi.fn(),
    chatMessages: [] as AgentChatMessage[],
    chatMessagesSessionId: sessionId,
    runtimeSummary: null,
    transportNotice: null,
    isWaiting: false,
    chatEndRef: React.createRef<HTMLDivElement>(),
    showScrollBtn: false,
    onScrollToBottom: vi.fn(),
    agentExpired: false,
    attachedFiles: [],
    onRemoveAttachedFile: vi.fn(),
    fileInputRef: React.createRef<HTMLInputElement>(),
    onHandleChatFile: vi.fn(),
    uploading: false,
    uploadProgress: -1,
    uploadAbortRef: { current: null },
    chatInputRef: React.createRef<HTMLTextAreaElement>(),
    chatInput: '',
    onSetChatInput: vi.fn(),
    onHandlePaste: vi.fn(),
    onSendChatMsg: vi.fn(),
    isStreaming: false,
    onAbortGeneration: vi.fn(),
  };
}

type Event = Record<string, any>;

/** The captured run-19 delegation (native events) plus the parent's own reply, which names its source text block. */
function answeredDelegation(): Event[] {
  const events = structuredClone(rows.delegation).filter((event: Event) => !event.legacy_event_type) as Event[];
  const terminal = events.at(-1)!;
  const text = { ...structuredClone(terminal), event_id: 'parent-text-event', item_id: 'parent-text',
    item_kind: 'assistant_text', kind: 'assistant_text.snapshot', lifecycle: 'snapshot',
    payload_schema: 'hive.session.payload.assistant_text.snapshot.v2', actor: { type: 'assistant' },
    scope: { ...terminal.scope, level: 'round', round_id: `${terminal.scope.run_id}:round:3` },
    payload: { phase: 'unknown', block_index: 0, content: '已交给同事处理。' } };
  const completed = { ...structuredClone(text), event_id: 'parent-text-completed',
    kind: 'assistant_text.completed', lifecycle: 'completed',
    payload_schema: 'hive.session.payload.assistant_text.completed.v2', payload: { ...text.payload, content: '' } };
  const final = { ...structuredClone(text), event_id: 'parent-final-event', item_id: 'parent-final',
    item_kind: 'assistant_final', kind: 'assistant_final.completed', lifecycle: 'completed',
    payload_schema: 'hive.session.payload.assistant_final.completed.v2',
    payload: { zero_copy: true, source_blocks: [{ item_id: text.item_id, block_index: 0 }], render_owner_id: 'parent-final' } };
  events.splice(events.length - 1, 0, text, completed, final);
  events.forEach((event, index) => { event.sequence = index + 1; });
  return events;
}

function nativeMessages(events: Event[]): AgentChatMessage[] {
  return hydrateSessionTranscriptEvents(structuredClone(events) as unknown as ChatTranscriptEventPayload[], 0).messages;
}

/** The captured input and queued run of run 19, then `rest` (renumbered); the shape every native conversation starts with. */
function conversation(rest: (queued: Event) => Event[]): Event[] {
  const [input, queued] = structuredClone(rows.delegation) as Event[];
  return [input, queued, ...rest(queued)].map((event, index) => ({ ...event, sequence: index + 1 }));
}

/** An event of the queued run: a round-level item (tool calls, results) unless the fields ask for the run level. */
function onRun(queued: Event, fields: Event): Event {
  const level = fields.scope?.level ?? 'round';
  return { ...structuredClone(queued), ...fields,
    scope: level === 'run' ? { ...queued.scope } : { ...queued.scope, level, round_id: `${queued.scope.run_id}:round:1` } };
}

/** A colleague's name card: a finished preview_agent_blueprint call whose result is the preview JSON. */
function nameCardConversation(): Event[] {
  return conversation((queued) => {
    const invocation = 'inv-name-card';
    const call = onRun(queued, { event_id: 'call', item_id: 'call-item', item_kind: 'tool_call', kind: 'tool_call.completed',
      lifecycle: 'completed', payload_schema: 'hive.session.payload.tool_call.completed.v2', invocation_id: invocation,
      actor: { type: 'tool' }, payload: { tool_name: 'preview_agent_blueprint', invocation_id: invocation, outcome: 'success',
        args: { name: 'Weekly Reporter' } } });
    const result = onRun(queued, { event_id: 'result', item_id: 'result-item', item_kind: 'tool_result', kind: 'tool_result.completed',
      lifecycle: 'completed', payload_schema: 'hive.session.payload.tool_result.completed.v2', invocation_id: invocation,
      actor: { type: 'tool' }, payload: { tool_name: 'preview_agent_blueprint', invocation_id: invocation, outcome: 'success',
        content: JSON.stringify({ status: 'preview', blueprint_id: 'bp-1', blueprint_version: 1, draft_status: 'awaiting_confirmation',
          blueprint: { name: 'Weekly Reporter' }, summary: { mission: 'Writes the weekly report.' } }) } });
    return [call, result];
  });
}

/** A run that stopped on a model timeout: the failure card is a boundary cell after the run's process line. */
function failedConversation(): Event[] {
  return conversation((queued) => {
    const read = onRun(queued, { event_id: 'read-call', item_id: 'read-call', item_kind: 'tool_call', kind: 'tool_call.completed',
      lifecycle: 'completed', payload_schema: 'hive.session.payload.tool_call.completed.v2', invocation_id: 'inv-read',
      actor: { type: 'tool' }, payload: { tool_name: 'read_file', invocation_id: 'inv-read', outcome: 'success', args: { path: 'a.csv' } } });
    const readResult = onRun(queued, { event_id: 'read-result', item_id: 'read-result', item_kind: 'tool_result', kind: 'tool_result.completed',
      lifecycle: 'completed', payload_schema: 'hive.session.payload.tool_result.completed.v2', invocation_id: 'inv-read',
      actor: { type: 'tool' }, payload: { tool_name: 'read_file', invocation_id: 'inv-read', outcome: 'success', content: '20 rows' } });
    const failure = onRun(queued, { event_id: 'failure', item_id: 'failure', item_kind: 'runtime_failure', kind: 'runtime_failure.recorded',
      lifecycle: 'recorded', payload_schema: 'hive.session.payload.runtime_failure.recorded.v2', actor: { type: 'runtime' },
      scope: { level: 'run' }, payload: { status: 'failed', failure_code: 'provider_timeout', terminal_reason: 'provider_timeout',
        retry_safe: true, retryable: true, content: '', message: '' } });
    const failed = onRun(queued, { event_id: 'run-failed', item_id: queued.item_id, kind: 'run.failed', lifecycle: 'failed',
      payload_schema: 'hive.session.payload.run.failed.v2', scope: { level: 'run' }, payload: {} });
    return [read, readResult, failure, failed];
  });
}

function mountNative(events: Event[]) {
  return render(<AgentChatSection {...props('session')} chatMessages={nativeMessages(events)} />);
}

it('draws one card for one delegation (native events, answered and not yet answered)', () => {
  // Characterization: this holds on d7b0e966 too. The review's second source, the reply's runSourceMessages,
  // can only hold assistant_text blocks (sessionEventConsumer filters them; the backend names no other kind).
  const answered = answeredDelegation();
  const unanswered = (structuredClone(rows.delegation) as Event[]).filter((event) => !event.legacy_event_type);
  for (const events of [answered, unanswered]) {
    const { container, unmount } = mountNative(events);
    expect(container.querySelectorAll('[data-testid="delegation-card"]')).toHaveLength(1);
    unmount();
  }
});

it.each([
  ['a delegation card', answeredDelegation, 'delegation-card'],
  ['a colleague name card', nameCardConversation, 'chat-inline-plan-tool-call'],
  ['the failure card', failedConversation, 'failure-follow-up'],
] as const)('%s has no leftover 36px indent or width cap inside the v3 turn', (_name, build, testId) => {
  const { container } = mountNative(build());
  expect(container.querySelector(`[data-testid="${testId}"]`), `${testId} is drawn`).not.toBeNull();
  expect(container.querySelectorAll('[style*="36px"], [style*="75%"]')).toHaveLength(0);
});

it('puts the failure card in the colleague turn, in the same column as the process line above it', () => {
  const { container } = mountNative(failedConversation());
  const card = container.querySelector('[data-testid="failure-follow-up"]');
  expect(card).not.toBeNull();
  const turn = card!.closest('[data-testid="conversation-turn"]');
  expect(turn).not.toBeNull();
  // One turn holds the process line and the card; the card is not a stray top-level row.
  expect(turn!.querySelector('[data-testid="run-disclosure-block"]')).not.toBeNull();
  expect(container.querySelectorAll('[data-testid="conversation-turn"]')).toHaveLength(1);
});

// v3 w2 (controller wiring): a stopped run offers 接着做 (RunDisclosureBlock's onContinue), sent into this conversation
// through the page's own send; only the latest run offers it, and only where the viewer may write.
function readThenStop(queued: Event): Event[] {
  const read = onRun(queued, { event_id: `${queued.item_id}-read`, item_id: `${queued.item_id}-read`, item_kind: 'tool_call',
    kind: 'tool_call.completed', lifecycle: 'completed', payload_schema: 'hive.session.payload.tool_call.completed.v2',
    invocation_id: `${queued.item_id}-inv`, actor: { type: 'tool' },
    payload: { tool_name: 'read_file', invocation_id: `${queued.item_id}-inv`, outcome: 'success', args: { path: 'a.csv' } } });
  const cancelled = onRun(queued, { event_id: `${queued.item_id}-cancelled`, item_id: queued.item_id, kind: 'run.cancelled',
    lifecycle: 'cancelled', payload_schema: 'hive.session.payload.run.cancelled.v2', scope: { level: 'run' }, payload: { status: 'cancelled' } });
  return [read, cancelled];
}

/** A second turn of the same conversation: a new input and a new run that has read one file and is still going. */
function secondTurn(input: Event, queued: Event): Event[] {
  const nextInput = { ...structuredClone(input), event_id: 'input-2-event', item_id: 'input-2',
    payload: { ...input.payload, input_id: 'input-2', content_parts: [{ type: 'text', text: '再看一份。', display_content: '再看一份。' }] } };
  const nextRun = { ...structuredClone(queued), event_id: 'run-2-queued', item_id: 'run-2',
    scope: { ...queued.scope, run_id: 'run-2', turn_id: 'turn-2' } };
  const [read] = readThenStop(nextRun);
  return [nextInput, nextRun, read];
}

it('v3 w2: the stopped run offers 接着做 and it sends the continue message into this conversation', () => {
  const onSendMessage = vi.fn();
  const { container } = render(<AgentChatSection {...props('session')}
    chatMessages={nativeMessages(conversation(readThenStop))} onSendMessage={onSendMessage} />);
  const button = container.querySelector('[data-testid="run-stop-continue"]');
  expect(button, 'the stopped run offers 接着做').not.toBeNull();
  fireEvent.click(button!);
  expect(onSendMessage).toHaveBeenCalledTimes(1);
  expect(onSendMessage).toHaveBeenCalledWith('Please carry on from where you stopped.');
});

it('v3 w2: a conversation the viewer cannot write to offers no 接着做', () => {
  const base = props('session');
  const messages = nativeMessages(conversation(readThenStop));
  // A read-only conversation is drawn from its history messages.
  const { container } = render(<AgentChatSection {...base} activeSession={{ ...base.activeSession, read_only: true }}
    historyMsgs={messages} chatMessages={messages} onSendMessage={vi.fn()} />);
  expect(container.querySelector('[data-testid="run-disclosure-block"]'), 'the stopped run is drawn').not.toBeNull();
  expect(container.querySelector('[data-testid="run-stop-continue"]')).toBeNull();
});

it('v3 w2: once a newer run started, the earlier stopped run no longer offers 接着做', () => {
  const [input] = structuredClone(rows.delegation) as Event[];
  const events = conversation((queued) => [...readThenStop(queued), ...secondTurn(input, queued)]);
  const { container } = render(<AgentChatSection {...props('session')} chatMessages={nativeMessages(events)} onSendMessage={vi.fn()} />);
  expect(container.querySelectorAll('[data-testid="active-run-cell"]').length, 'both runs are drawn').toBeGreaterThanOrEqual(2);
  expect(container.querySelector('[data-testid="run-stop-continue"]')).toBeNull();
});
