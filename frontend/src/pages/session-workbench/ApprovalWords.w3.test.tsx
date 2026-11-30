// @vitest-environment jsdom
// v3 w3 (ask): the waiting card's three choices and the decided record say the action (发出 / 先别发), not a permission
// (本次允许 / 已允许 · 本次). Run 51, compare/run51/approve-s1.png and approve-s2.png.
// Copy is read from the shipped zh catalog, so a missing or changed key shows here. Requests and events carry the field
// names the backend writes: governance.py permission_request, session_tool_runtime.py tool_permission waiting/completed.
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import type { ThreadItem } from '../../api/domains/threadItems.generated';
import { useAuthStore } from '../../stores';
import { formatClock } from '../agent-detail/ReceiptFold';
import SessionPermissionActions from '../agent-detail/SessionPermissionActions';
import {
  replayTranscriptEvents,
  type AgentChatMessage,
  type ChatTranscriptEventPayload,
  type SessionPermissionRequest,
} from '../agent-detail/chatRuntime';
import { hydrateSessionTranscriptEvents } from '../agent-detail/sessionEventConsumer';
import type { SessionEventV2 } from './sessionEventStore';
import { ThreadItemRenderer } from './ThreadItemRenderer';
import { normalizeThreadItemPayload } from './threadItemReducer';

const catalog = (key: string): unknown => key.split('.').reduce<unknown>(
  (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), zh);
const tz = (key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  const found = catalog(key);
  const text = typeof found === 'string' ? found : typeof fallback === 'string' ? fallback : key;
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tz, i18n: { language: 'zh' } }) }));
afterEach(() => { cleanup(); useAuthStore.setState({ user: null }); });

const labels = () => screen.getAllByRole('button').map(button => button.textContent);
const renderCard = (request: Partial<SessionPermissionRequest>) => render(
  <SessionPermissionActions permissionRequest={{ permission_request_id: 'p1', allow_session_allowed: true, ...request }}
    onResolveSessionPermission={vi.fn()} showArgumentDetails={false} t={tz as never} />);

describe('the waiting card names the action', () => {
  it('a plaza post reads 发出 / 发出，这次对话里同样的帖子不再问我 / 先别发, and says the scope is this conversation', () => {
    renderCard({ tool_name: 'plaza_create_post', arguments: { content: 'Weekly numbers.' } });
    expect(labels()).toEqual(['发出', '发出，这次对话里同样的帖子不再问我', '先别发']);
    // The grant is this conversation only, and for this exact post (governance.py _has_exact_session_grant): never 以后.
    expect(labels().join('')).not.toContain('以后');
    expect(screen.getAllByRole('button')[0].className).toContain('btn-primary');
    expect(screen.getAllByRole('button')[1].className).toContain('btn-secondary');
    expect(screen.getAllByRole('button')[2].className).toContain('btn-secondary');
  });

  it.each([
    ['plaza_add_comment', ['发出评论', '发出，这次对话里同样的评论不再问我', '先别发']],
    ['send_email', ['发出邮件', '发出，这次对话里同样的邮件不再问我', '先别发']],
    ['reply_email', ['发出邮件', '发出，这次对话里同样的邮件不再问我', '先别发']],
    ['send_feishu_message', ['发出消息', '发出，这次对话里同样的消息不再问我', '先别发']],
    ['write_file', ['改动文件', '改动，这次对话里同样的改动不再问我', '先别改']],
    ['edit_file', ['改动文件', '改动，这次对话里同样的改动不再问我', '先别改']],
    ['run_command', ['运行', '运行，这次对话里同样的命令不再问我', '先别运行']],
  ])('%s names its own action', (tool_name, expected) => {
    renderCard({ tool_name });
    expect(labels()).toEqual(expected);
  });

  it('a tool the member rarely meets gets the neutral set', () => {
    renderCard({ tool_name: 'create_employee_from_request' });
    expect(labels()).toEqual(['同意这一步', '同意，这次对话里同样的这一步不再问我', '先别做']);
  });

  it('a request with no tool name gets the neutral set too', () => {
    renderCard({});
    expect(labels()).toEqual(['同意这一步', '同意，这次对话里同样的这一步不再问我', '先别做']);
  });

  it('a delete shows two buttons, no once-only widening, and keeps the once-only note', () => {
    const { container } = renderCard({ tool_name: 'delete_file', risk_class: 'destructive_delete', allow_session_allowed: false });
    expect(labels()).toEqual(['删除', '先别删']);
    expect(container.textContent).toContain('删除类操作只能本次允许');
  });

  it.each(['delete_file', 'feishu_doc_delete', 'feishu_base_record_delete', 'feishu_calendar_delete'])(
    '%s is once only even when the request does not say so, so no second button repeats the first', tool_name => {
      // The backend declares these destructive (handlers/filesystem.py, handlers/feishu.py) and sends allow_session_allowed false,
      // but a request without the field must not grow a second 删除 button the backend would refuse.
      const { container } = renderCard({ tool_name, allow_session_allowed: undefined });
      expect(labels()).toEqual(['删除', '先别删']);
      expect(container.textContent).toContain('此操作只能本次允许');
    });

  it('a command the backend flags as a delete reads as a delete, not as running a command', () => {
    renderCard({ tool_name: 'run_command', risk_class: 'destructive_delete', allow_session_allowed: false });
    expect(labels()).toEqual(['删除', '先别删']);
  });

  it('keeps the once-only note for a non-delete action that cannot be allowed for the conversation', () => {
    const { container } = renderCard({ tool_name: 'send_email', allow_session_allowed: false });
    expect(labels()).toEqual(['发出邮件', '先别发']);
    expect(container.textContent).toContain('此操作只能本次允许');
  });
});

// ── the decided record ──
const REQUESTED_AT = '2026-11-30T15:19:10.000Z';
const DECIDED_AT = '2026-11-30T15:20:41.000Z';
const runId = '22222222-2222-4222-8222-222222222222';
const sessionId = 'session-w3';
const viewer = 'member-w3';

function event(sequence: number, lifecycle: string, at: string, payload: Record<string, unknown>,
  actor: SessionEventV2['actor'] = { type: 'runtime' }) {
  return {
    schema: 'hive.session_event', schema_version: 2, event_id: `event-${sequence}`, sequence, tenant_id: 'tenant-w3',
    item_id: 'permission-w3', item_kind: 'tool_permission', kind: `tool_permission.${lifecycle}`, lifecycle,
    payload_schema: `hive.session.payload.tool_permission.${lifecycle}.v2`,
    scope: { level: 'round', session_id: sessionId, thread_id: sessionId, turn_id: 'turn-w3', run_id: runId, round_id: 'round-w3' },
    actor, visibility: { audience: 'direct_user' }, payload, occurred_at: at, persisted_at: at,
  } as unknown as SessionEventV2;
}
// The waiting event carries the request; the decided event carries only the decision (session_tool_runtime.py), and the
// item keeps the request, so the record can read the tool from its own item.
function decided(toolName: string | null, decision: 'allow_once' | 'allow_session' | 'deny', riskClass?: string,
  actor: SessionEventV2['actor'] = { type: 'user', id: viewer }) {
  const request = { permission_request_id: 'permission-w3', session_id: sessionId, runtime_task_id: runId,
    requested_by_user_id: viewer, arguments: { content: 'Weekly numbers are in the sales channel.' },
    ...(toolName ? { tool_name: toolName } : {}), ...(riskClass ? { risk_class: riskClass } : {}) };
  return [
    event(1, 'waiting', REQUESTED_AT, { permission_request: request }),
    event(2, decision === 'deny' ? 'denied' : 'completed', DECIDED_AT, { decision }, actor),
  ] as unknown as ChatTranscriptEventPayload[];
}
const record = (events: ChatTranscriptEventPayload[]): AgentChatMessage => {
  const found = hydrateSessionTranscriptEvents(JSON.parse(JSON.stringify(events)), 0).messages
    .find(message => message.eventType === 'permission_resolved');
  expect(found).toBeTruthy();
  return found as AgentChatMessage;
};
// The item AgentChatSection renders for a message: the given thread item, else one built from the message fields.
const itemFor = (message: AgentChatMessage) => (message.threadItem || normalizeThreadItemPayload({
  id: message.transcriptEventId || message.id, eventType: message.eventType, content: message.content, status: message.eventStatus,
  action: message.eventAction, permission_request: message.sessionPermissionRequest, created_at: message.timestamp,
})) as ThreadItem;
const summary = () => document.querySelector('details.v3c-receipt-fold summary')?.textContent || '';
const clock = formatClock(DECIDED_AT, 'zh');

describe('the decided record says what the member decided', () => {
  it('an approved plaza post reads 已同意发出 · <clock> with no tool result present, and opens to the scope line', () => {
    useAuthStore.setState({ user: { id: viewer } as never });
    render(<ThreadItemRenderer item={itemFor(record(decided('plaza_create_post', 'allow_once')))} />);
    // v3 w3: the label states the decision, so the time part is only the clock
    expect(summary()).toBe(`已同意发出· ${clock}`);
    expect(summary()).not.toContain('已发到公司广场');
    expect(summary()).not.toContain('批准于');
    expect(summary()).not.toContain('已允许');
    expect(document.querySelector('.v3c-receipt-body')?.textContent).toContain('只允许了这一次');
  });

  it('a refused plaza post reads 没有发 · 你选了先别发 · <clock>', () => {
    useAuthStore.setState({ user: { id: viewer } as never });
    render(<ThreadItemRenderer item={itemFor(record(decided('plaza_create_post', 'deny')))} />);
    // v3 w3: the label states the decision, so the time part is only the clock
    expect(summary()).toBe(`没有发 · 你选了先别发· ${clock}`);
    expect(summary()).not.toContain('拒绝于');
    expect(document.querySelector('details.v3c-receipt-fold')?.classList.contains('is-no')).toBe(true);
    expect(document.querySelector('.v3c-receipt-body')?.textContent).toContain('没有执行，也没有改动任何东西');
  });

  it('keeps 拒绝于 <clock> when the viewer is not known to be the one who chose (the label does not say who refused)', () => {
    render(<ThreadItemRenderer item={itemFor(record(decided('plaza_create_post', 'deny')))} />);
    expect(summary()).toBe(`没有发· 拒绝于 ${clock}`);
    expect(summary()).not.toContain('你选了');
  });

  it('an approved record for the whole conversation reads the same and its scope line says this conversation and the exact step', () => {
    useAuthStore.setState({ user: { id: viewer } as never });
    render(<ThreadItemRenderer item={itemFor(record(decided('plaza_create_post', 'allow_session')))} />);
    expect(summary()).toContain('已同意发出');
    const scope = document.querySelector('.v3c-receipt-body')?.textContent || '';
    expect(scope).toContain('本次对话里');
    expect(scope).toContain('同样的');
    expect(scope).not.toContain('同类');
  });

  it('a tool with no named action reads 已同意这一步 / 没有做 · 你选了先别做', () => {
    useAuthStore.setState({ user: { id: viewer } as never });
    const { unmount } = render(<ThreadItemRenderer item={itemFor(record(decided('create_employee_from_request', 'allow_once')))} />);
    expect(summary()).toContain('已同意这一步');
    unmount();
    render(<ThreadItemRenderer item={itemFor(record(decided('create_employee_from_request', 'deny')))} />);
    expect(summary()).toContain('没有做 · 你选了先别做');
  });

  it.each([
    ['plaza_add_comment', 'allow_once', '已同意发出'], ['plaza_add_comment', 'deny', '没有发 · 你选了先别发'],
    ['send_email', 'allow_once', '已同意发送'], ['send_email', 'deny', '没有发 · 你选了先别发'],
    ['send_feishu_message', 'allow_once', '已同意发送'], ['send_feishu_message', 'deny', '没有发 · 你选了先别发'],
    ['write_file', 'allow_once', '已同意改动'], ['write_file', 'deny', '没有改 · 你选了先别改'],
    ['run_command', 'allow_once', '已同意运行'], ['run_command', 'deny', '没有运行 · 你选了先别运行'],
    ['delete_file', 'allow_once', '已同意删除'], ['delete_file', 'deny', '没有删 · 你选了先别删'],
  ] as const)('%s %s reads %s', (tool, action, expected) => {
    useAuthStore.setState({ user: { id: viewer } as never });
    render(<ThreadItemRenderer item={itemFor(record(decided(tool, action, tool === 'delete_file' ? 'destructive_delete' : undefined)))} />);
    expect(summary()).toContain(expected);
  });

  it('names the action when no approver is on the event too (AgentChatSection builds the item from the message then)', () => {
    const message = record(decided('plaza_create_post', 'allow_once', undefined, { type: 'runtime' }));
    expect(message.threadItem).toBeUndefined();
    render(<ThreadItemRenderer item={itemFor(message)} />);
    expect(summary()).toContain('已同意发出');
    expect(summary()).not.toContain('你批准于');
  });

  it('an older item with no tool name falls back to the neutral wording', () => {
    useAuthStore.setState({ user: { id: viewer } as never });
    render(<ThreadItemRenderer item={itemFor(record(decided(null, 'allow_once')))} />);
    expect(summary()).toContain('已同意这一步');
    expect(summary()).not.toContain('已同意发出');
  });

  it('a canonical backend decision item (no tool name in item_data) also falls back to the neutral wording', () => {
    const item = { id: 'd1', sequence: 3, item_type: 'approval_decision', event_type: 'permission_resolved', item_status: 'succeeded',
      audience: 'user', content: '', user_summary: '', created_at: DECIDED_AT,
      item_data: { permission_request_id: 'permission-w3', action: 'allow_once' } } as unknown as ThreadItem;
    render(<ThreadItemRenderer item={item} />);
    expect(summary()).toContain('已同意这一步');
  });

  it('a legacy canonical decision paired with an earlier approval request carries the request tool name into the record', () => {
    useAuthStore.setState({ user: { id: viewer } as never });
    const reqEvent = {
      id: 'req-1', sequence: 1, type: 'permission', event_type: 'permission', role: 'system', content: 'permission',
      metadata: {
        status: 'session_permission_required', permission_request_id: 'perm-legacy-1',
        permission_request: {
          permission_request_id: 'perm-legacy-1', requested_by_user_id: viewer, session_id: sessionId,
          tool_name: 'plaza_create_post', arguments: { content: 'Weekly numbers.' },
        },
      },
      created_at: REQUESTED_AT,
    } as unknown as ChatTranscriptEventPayload;
    const decEvent = {
      schema: 'hive.thread_item.v1', schema_version: 1, id: 'dec-1', sequence: 2,
      item_type: 'approval_decision', item_status: 'succeeded', actor_type: 'user',
      event_type: 'permission_resolved', type: 'permission_resolved', role: 'system', audience: 'user',
      content: '', user_summary: '', parts: [], evidence_refs: [],
      // v3 w3 (r3): backend thread_items.py:865 clears approver_id in the member's view.
      item_data: { permission_request_id: 'perm-legacy-1', action: 'allow_once', approver_id: null },
      metadata: { status: 'succeeded', permission_request_id: 'perm-legacy-1' },
      created_at: DECIDED_AT,
    } as unknown as ChatTranscriptEventPayload;
    const afterDec = replayTranscriptEvents([reqEvent, decEvent]);
    const decisionMsg = afterDec.messages.find(m => m.eventType === 'permission_resolved');
    expect(decisionMsg?.threadItem).toBeTruthy();
    render(<ThreadItemRenderer item={decisionMsg!.threadItem!} />);
    // v3 w3: the label states the decision, so the time part is only the clock
    expect(summary()).toBe(`已同意发出· ${clock}`);
  });

  it('a request that expired with no decision (v2 cancelled) reads 没有处理 · 已过期 with its time and never says 批准于', () => {
    useAuthStore.setState({ user: { id: viewer } as never });
    const expiredEvents = [
      event(1, 'waiting', REQUESTED_AT, {
        permission_request: {
          permission_request_id: 'permission-w3', session_id: sessionId, runtime_task_id: runId,
          requested_by_user_id: viewer, tool_name: 'plaza_create_post', arguments: { content: 'Weekly numbers.' },
        },
      }),
      event(2, 'cancelled', DECIDED_AT, { reason_code: 'tool_permission_request_expired' }, { type: 'runtime' }),
    ] as unknown as ChatTranscriptEventPayload[];
    render(<ThreadItemRenderer item={itemFor(record(expiredEvents))} />);
    expect(summary()).toContain('没有处理 · 已过期');
    expect(summary()).toContain(clock);
    expect(summary()).not.toContain('批准于');
    expect(summary()).not.toContain('拒绝于');
    expect(document.querySelector('details.v3c-receipt-fold')?.classList.contains('is-no')).toBe(true);
    expect(document.querySelector('.v3c-receipt-body')?.textContent).toContain('超时未处理');
  });

  it('shows no 查看帖子: the post id is only in the model-facing receipt, not on the decision or its request', () => {
    render(<ThreadItemRenderer item={itemFor(record(decided('plaza_create_post', 'allow_once')))} />);
    expect(document.body.textContent).not.toContain('查看帖子');
    expect(document.querySelector('details.v3c-receipt-fold a')).toBeNull();
  });
});
