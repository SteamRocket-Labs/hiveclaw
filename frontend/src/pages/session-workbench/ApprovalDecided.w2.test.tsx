// @vitest-environment jsdom
// v3 w2 (cards, item 3): a decided permission record shows when the member DECIDED (run 50 showed the minute
// the card appeared), says 你 when the viewer decided, and the waiting card quotes what will be sent.
import { readFileSync } from 'node:fs';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { ThreadItem } from '../../api/domains/threadItems.generated';
import { useAuthStore } from '../../stores';
import { formatClock } from '../agent-detail/ReceiptFold';
import { normalizeRuntimeEventMessage, uiForPhase, type AgentChatMessage, type ChatTranscriptEventPayload } from '../agent-detail/chatRuntime';
import { hydrateSessionTranscriptEvents } from '../agent-detail/sessionEventConsumer';
import { applyTranscriptToSessionRuntime, type SessionTranscriptApplierDeps } from '../agent-detail/sessionTranscriptApplier';
import type { SessionEventV2 } from './sessionEventStore';
import { ThreadItemRenderer } from './ThreadItemRenderer';
import { normalizeThreadItemPayload } from './threadItemReducer';

const translate = (_key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  return (typeof fallback === 'string' ? fallback : _key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'en' } }) }));
afterEach(() => { cleanup(); useAuthStore.setState({ user: null }); });

// Run 50 step 5: the card became actionable at 02:12:37Z; the member clicked 本次允许 at 02:14:07Z.
const REQUESTED_AT = '2026-11-30T02:12:37.724Z';
const DECIDED_AT = '2026-11-30T02:14:07.195Z';
const runId = '11111111-1111-4111-8111-111111111111';
const sessionId = 'session-w2';
const viewer = 'member-w2';
const request = { permission_request_id: 'permission-w2', tool_name: 'plaza_create_post',
  arguments: { content: 'Weekly numbers are in the sales channel.' }, session_id: sessionId, runtime_task_id: runId,
  requested_by_user_id: viewer };

function event(sequence: number, kind: string, lifecycle: string, at: string, payload: Record<string, unknown>,
  itemId: string, actor: SessionEventV2['actor'] = { type: 'runtime' }): SessionEventV2 {
  const level = kind === 'human_input' ? 'session' : 'round';
  return {
    schema: 'hive.session_event', schema_version: 2, event_id: `event-${sequence}`, sequence,
    tenant_id: 'tenant-w2', item_id: itemId, item_kind: kind, kind: `${kind}.${lifecycle}`, lifecycle,
    payload_schema: `hive.session.payload.${kind}.${lifecycle}.v2`,
    scope: { level, session_id: sessionId, thread_id: sessionId,
      ...(level !== 'session' ? { turn_id: 'turn-w2', run_id: runId, round_id: 'round-w2' } : {}) } as SessionEventV2['scope'],
    actor, visibility: { audience: 'direct_user' }, payload, occurred_at: at, persisted_at: at,
  };
}

const wire = (lifecycle: 'completed' | 'denied', actor: SessionEventV2['actor'], decision: string) => [
  event(1, 'human_input', 'accepted', '2026-11-30T02:10:00Z',
    { intent: 'start_turn', content_parts: [{ type: 'text', text: 'Post to the plaza.' }] }, 'input-w2'),
  event(2, 'tool_permission', 'waiting', REQUESTED_AT, { permission_request: request }, 'permission-w2'),
  event(3, 'tool_permission', lifecycle, DECIDED_AT, { decision }, 'permission-w2', actor),
] as unknown as ChatTranscriptEventPayload[];

type Mode = 'live' | 'reload';
function messages(events: ChatTranscriptEventPayload[], mode: Mode): AgentChatMessage[] {
  if (mode === 'reload') return hydrateSessionTranscriptEvents(JSON.parse(JSON.stringify(events)), 0).messages;
  let result: AgentChatMessage[] = [];
  const key = `agent-w2:${sessionId}`;
  const deps: SessionTranscriptApplierDeps = {
    refs: { transcriptEvents: {}, eventStores: {}, fullHydrationKeys: new Set([key]), replayStates: {},
      compatibilityTimelines: {}, visibilityBoundaries: {}, uiStates: { [key]: uiForPhase('idle') },
      runtimeActivityAt: {}, pendingUserMessages: {} },
    getActiveRunId: () => runId, markActiveRunTerminal: () => true, isTerminalTranscriptToolMessage: () => false,
    mergePendingMessages: (_key, current) => current, setChatMessagesSessionId: vi.fn(),
    enqueueChatMessagesUpdate: (_session, update) => { result = update(result); },
    setChatMessagesAfterQueued: (_session, update) => { result = update(result); },
    setActivePhase: vi.fn(), setIsWaiting: vi.fn(), setIsStreaming: vi.fn(),
    parseChatMsg: message => normalizeRuntimeEventMessage(message) || message,
  };
  for (const item of events) applyTranscriptToSessionRuntime(deps, 'agent-w2', sessionId, item, true);
  return result;
}
const resolved = (events: ChatTranscriptEventPayload[], mode: Mode) =>
  messages(events, mode).filter(message => message.eventType === 'permission_resolved');

// The item AgentChatSection renders for a message: the given thread item, else one built from the message fields.
const itemFor = (message: AgentChatMessage) => (message.threadItem || normalizeThreadItemPayload({
  id: message.transcriptEventId || message.id, eventType: message.eventType, content: message.content, status: message.eventStatus,
  action: message.eventAction, permission_request: message.sessionPermissionRequest, created_at: message.timestamp,
})) as ThreadItem;
const summary = () => document.querySelector('details.v3c-receipt-fold summary')?.textContent || '';

it.each(['live', 'reload'] as const)('%s: a decided record carries the decision time, not the time the card appeared', mode => {
  const [record, ...rest] = resolved(wire('completed', { type: 'user', id: viewer }, 'allow_once'), mode);
  expect(rest).toHaveLength(0);
  expect(record.timestamp).toBe(DECIDED_AT);
  render(<ThreadItemRenderer item={itemFor(record)} />);
  // v3 w3: the label states the decision, so the time part is only the clock
  expect(summary()).toBe(`Approved to post· ${formatClock(DECIDED_AT, 'en')}`);
  expect(formatClock(DECIDED_AT, 'en')).not.toBe(formatClock(REQUESTED_AT, 'en'));
  expect(summary()).not.toContain(formatClock(REQUESTED_AT, 'en'));
});

it.each(['live', 'reload'] as const)('%s: the record says 你 when the viewer decided', mode => {
  useAuthStore.setState({ user: { id: viewer } as never });
  const [record] = resolved(wire('completed', { type: 'user', id: viewer }, 'allow_once'), mode);
  render(<ThreadItemRenderer item={itemFor(record)} />);
  // v3 w3: the label states the decision, so the time part is only the clock
  expect(summary()).toBe(`Approved to post· ${formatClock(DECIDED_AT, 'en')}`);
});

it('keeps the time and the chevron in one group so a phone never leaves the chevron alone on a line', () => {
  useAuthStore.setState({ user: { id: viewer } as never });
  const [record] = resolved(wire('completed', { type: 'user', id: viewer }, 'allow_once'), 'reload');
  render(<ThreadItemRenderer item={itemFor(record)} />);
  const tail = document.querySelector('details.v3c-receipt-fold summary .v3c-receipt-tail');
  // v3 w3: the label states the decision, so the time part is only the clock
  expect(tail?.textContent).toContain(formatClock(DECIDED_AT, 'en'));
  expect(tail?.querySelector('svg.v3c-receipt-chev')).toBeTruthy();
});

it('a declined record says you declined, at the decision time', () => {
  useAuthStore.setState({ user: { id: viewer } as never });
  const [record] = resolved(wire('denied', { type: 'user', id: viewer }, 'deny'), 'reload');
  render(<ThreadItemRenderer item={itemFor(record)} />);
  // v3 w3: the label states the decision, so the time part is only the clock
  expect(summary()).toBe(`Not posted · you chose Hold off· ${formatClock(DECIDED_AT, 'en')}`);
});

it('names nobody when someone else decided or the decider is not on the event', () => {
  useAuthStore.setState({ user: { id: viewer } as never });
  const [other] = resolved(wire('completed', { type: 'user', id: 'someone-else' }, 'allow_once'), 'reload');
  const { unmount } = render(<ThreadItemRenderer item={itemFor(other)} />);
  // v3 w3: the label states the decision, so the time part is only the clock
  expect(summary()).toBe(`Approved to post· ${formatClock(DECIDED_AT, 'en')}`);
  expect(summary()).not.toContain('You approved');
  unmount();
  const [unknown] = resolved(wire('completed', { type: 'runtime' }, 'allow_once'), 'reload');
  render(<ThreadItemRenderer item={itemFor(unknown)} />);
  // v3 w3: the label states the decision, so the time part is only the clock
  expect(summary()).toBe(`Approved to post· ${formatClock(DECIDED_AT, 'en')}`);
  expect(summary()).not.toContain('You approved');
});

it('a card still waiting keeps the time it appeared', () => {
  const waiting = messages(wire('completed', { type: 'user', id: viewer }, 'allow_once').slice(0, 2), 'reload')
    .find(message => message.eventType === 'permission');
  expect(waiting?.timestamp).toBe(REQUESTED_AT);
});

// ── the waiting card previews what will be sent ──
const requestItem = (toolName: string) => ({
  id: 'r1', sequence: 2, item_type: 'approval_request', event_type: 'permission_request', item_status: 'waiting_user',
  audience: 'user', content: '', user_summary: 'This needs your approval.', created_at: REQUESTED_AT,
  item_data: { permission_request_id: 'p1', tool_name: toolName },
}) as unknown as ThreadItem;
const actions = <button type="button">Allow once</button>;

it('quotes the post text on the waiting card itself, outside the fold', () => {
  const content = 'Weekly numbers are in the sales channel.\nQuestions go to me directly.';
  render(<ThreadItemRenderer item={requestItem('plaza_create_post')} approvalActions={actions}
    approvalArguments={{ content }} />);
  const preview = screen.getByTestId('approval-preview');
  expect(preview.textContent).toBe(content);
  expect(preview.closest('details')).toBeNull();
});

it('drops blank lines in the quote so the four-line clamp never ends on an empty line', () => {
  render(<ThreadItemRenderer item={requestItem('plaza_create_post')} approvalActions={actions}
    approvalArguments={{ content: 'First paragraph.\n\n\nSecond paragraph.' }} />);
  expect(screen.getByTestId('approval-preview').textContent).toBe('First paragraph.\nSecond paragraph.');
});

it('quotes a comment too, but never a command, and leaves an email behind the fold (B2 r3)', () => {
  const { unmount } = render(<ThreadItemRenderer item={requestItem('plaza_add_comment')} approvalActions={actions}
    approvalArguments={{ content: 'Thanks, will do.' }} />);
  expect(screen.getByTestId('approval-preview').textContent).toBe('Thanks, will do.');
  unmount();
  const none = [['run_command', { command: 'rm -rf build' }],
    ['send_email', { to: 'a@b.example', subject: 'Hi', body: 'Numbers attached.' }]] as const;
  for (const [toolName, args] of none) {
    const view = render(<ThreadItemRenderer item={requestItem(toolName)} approvalActions={actions} approvalArguments={args} />);
    expect(screen.queryByTestId('approval-preview')).toBeNull();
    view.unmount();
  }
});

it('shows no preview where the viewer cannot act or no arguments came', () => {
  const { unmount } = render(<ThreadItemRenderer item={requestItem('plaza_create_post')} approvalArguments={{ content: 'x' }} />);
  expect(screen.queryByTestId('approval-preview')).toBeNull();
  unmount();
  render(<ThreadItemRenderer item={requestItem('plaza_create_post')} approvalActions={actions} />);
  expect(screen.queryByTestId('approval-preview')).toBeNull();
});

// v3 w2 (round 3): the clamp used to sit on the padded blockquote itself. In Chromium the clamped box is four lines of
// content plus its padding, so the top of a fifth line showed inside the bottom padding. The padding stays on the
// blockquote and the clamp moves to the text inside it.
const previewCss = () => readFileSync('src/pages/agent-detail/v3Cards.css', 'utf8');
const ruleBody = (selector: string) => {
  const css = previewCss();
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} rule exists`).toBeGreaterThan(-1);
  return css.slice(css.indexOf('{', start), css.indexOf('}', start));
};

it('clamps a long post to four lines on the text inside the quote, not on the padded box', () => {
  expect(ruleBody('.thread-item-preview-text')).toMatch(/-webkit-line-clamp:\s*4/);
  expect(ruleBody('.thread-item-preview-text')).not.toMatch(/padding/);
  expect(ruleBody('.thread-item-preview')).toMatch(/padding:\s*12px 14px/);
  expect(ruleBody('.thread-item-preview')).not.toMatch(/line-clamp/);
});

it('puts the quoted text in the inner element the clamp is on', () => {
  render(<ThreadItemRenderer item={requestItem('plaza_create_post')} approvalActions={actions}
    approvalArguments={{ content: 'Weekly numbers are in the sales channel.' }} />);
  const quote = screen.getByTestId('approval-preview');
  expect(quote.querySelector('.thread-item-preview-text')?.textContent).toBe('Weekly numbers are in the sales channel.');
  expect(quote.textContent).toBe('Weekly numbers are in the sales channel.');
});
