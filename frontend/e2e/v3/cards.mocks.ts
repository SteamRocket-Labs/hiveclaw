/**
 * Extra /api mocks for the cards slice visual spec. Everything here sits on top of mockMemberApp()
 * (e2e/v3/mockApi.ts, shared, not edited): Playwright runs the most recently registered route first,
 * so the routes below take over the transcript, the websocket, the work ledger and the file endpoints,
 * and every other request still reaches mockMemberApp's handlers.
 *
 * Fixtures live only here. The app code never sees them outside the browser harness.
 */

import type { Page, Route } from '@playwright/test';
import { COLLEAGUES, SESSION_ID, USER_ID } from './mockApi';

export const ASSISTANT = COLLEAGUES[0];
export const REPORT_ID = 'artifact-report';
export const REPORT_PATH = 'workspace/sales-analysis.md';
export const WEEKLY_ID = 'artifact-weekly';
export const WEEKLY_PATH = 'workspace/reports/weekly-11-22.md';
// v3 w3 (ask, item 3): DRAFT_ID is a real UUID and NEW_AGENT_ID is uuid5(NAMESPACE_URL, `hive://hr-creation/${DRAFT_ID}`),
// matching backend/app/services/hr_provisioning_runner.py:468 so the waiting card, joined card, and roster share one avatar.
export const DRAFT_ID = '7e57d4a7-0000-4000-8000-000000000002';
export const NEW_AGENT_ID = '58980f3b-8f3b-561f-a1bf-158855a60116';

type Json = Record<string, unknown>;

const time = (sequence: number, minuteOffset = 0) => {
  const total = 18 * 60 + sequence + minuteOffset;
  return `2026-11-29T09:${String(Math.floor(total % 60)).padStart(2, '0')}:${String((sequence * 7) % 60).padStart(2, '0')}Z`;
};
const itemId = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;

/** A canonical thread item (the shape the app replays from the transcript endpoint). */
function canonical(sequence: number, over: Json): Json {
  return {
    schema: 'hive.thread_item.v1',
    schema_version: 1,
    id: itemId(sequence),
    sequence,
    thread_id: SESSION_ID,
    session_id: SESSION_ID,
    run_id: '9e57a9e7-0000-4000-8000-000000000030',
    turn_id: `turn-${Math.ceil(sequence / 2)}`,
    correlation_id: '9e57a9e7-0000-4000-8000-000000000030',
    item_status: 'succeeded',
    visibility_scope: 'direct_user',
    listed_surface: 'chat',
    content: '',
    parts: [],
    metadata: { status: 'succeeded' },
    evidence_refs: [],
    created_at: time(sequence),
    item_data: {},
    audience: 'user',
    user_summary: '',
    user_action: null,
    operator_details: null,
    ...over,
  };
}

export const user = (sequence: number, content: string): Json => canonical(sequence, {
  item_type: 'user_message', actor_type: 'user', event_type: 'user_message', type: 'user_message', role: 'user', content, user_summary: content,
});

export const assistant = (sequence: number, content: string, parts: unknown[] = []): Json => canonical(sequence, {
  item_type: 'agent_message', actor_type: 'agent', event_type: 'assistant_message', type: 'assistant_message', role: 'assistant',
  content, user_summary: content, parts,
});

export const artifactPart = (id: string, name: string, path: string, size: number, hash: string): Json => ({
  type: 'artifact', id, artifact_id: id, name, filename: name, path, mime_type: 'text/markdown', preview_kind: 'markdown',
  size, source: 'artifact_delivery', snapshot_hash: hash, content_hash: hash, source_agent_name: ASSISTANT.name,
});

/** A tool step as the transcript stores it: a raw event whose content is the tool envelope. */
export function toolStep(sequence: number, name: string, args: Json, opts: { durationMs: number; failed?: boolean; result?: string; memberSummary?: Json }): Json {
  const status = opts.failed ? 'failed' : 'done';
  return {
    id: itemId(sequence),
    sequence,
    type: 'tool_call',
    event_type: 'tool_call',
    role: 'tool_call',
    content: JSON.stringify({ name, args, status, result: opts.result ?? 'ok', tool_call_id: `call-${sequence}`, duration_ms: opts.durationMs }),
    metadata: {
      tool_name: name,
      tool_call_id: `call-${sequence}`,
      duration_ms: opts.durationMs,
      status,
      visibility: 'collapsed',
      ...(opts.memberSummary ? { member_summary: opts.memberSummary } : {}),
    },
    created_at: time(sequence),
  };
}

// ---- native Session V2 events (what the member's transcript endpoint returns for a real run) ----

const RUN_ID = '9e57a9e7-0000-4000-8000-000000000030';
const SESSION_SCOPE = { level: 'session', session_id: SESSION_ID, thread_id: SESSION_ID };
const RUN_SCOPE = { level: 'run', session_id: SESSION_ID, thread_id: SESSION_ID, turn_id: 'turn-1', run_id: RUN_ID };
const ROUND_SCOPE = { ...RUN_SCOPE, level: 'round', round_id: 'round-1' };

function nativeEvent(sequence: number, over: Json): Json {
  return {
    schema: 'hive.session_event', schema_version: 2, event_id: `00000000-0000-4000-9000-${String(sequence).padStart(12, '0')}`,
    sequence, tenant_id: '00000000-0000-4000-a000-000000000001', scope: ROUND_SCOPE,
    actor: { type: 'tool' }, visibility: { audience: 'direct_user' },
    occurred_at: time(sequence), persisted_at: time(sequence), ...over,
  };
}

/** The member's own message as a native event (backend human_input.accepted). */
export const nativeUser = (sequence: number, text: string): Json => nativeEvent(sequence, {
  item_id: `input-${sequence}`, item_kind: 'human_input', kind: 'human_input.accepted', lifecycle: 'accepted',
  payload_schema: 'hive.session.payload.human_input.accepted.v2', scope: SESSION_SCOPE, actor: { type: 'user', id: USER_ID },
  payload: { content_parts: [{ type: 'text', text }] },
});

/**
 * One tool call as the member view stores it (session_tool_runtime.py + session_event_contract.py): a started call that
 * names the tool, the settled call with its outcome, and the result whose typed member_summary replaces the raw
 * content. The member view never carries arguments. Returns three events starting at `sequence`.
 */
export function nativeToolCall(sequence: number, toolName: string, outcome: 'success' | 'failed' | 'denied',
  memberSummary?: Json, extra: Json = {}): Json[] {
  const invocation = `00000000-0000-4000-b000-${String(sequence).padStart(12, '0')}`;
  const callItem = `00000000-0000-4000-c000-${String(sequence).padStart(12, '0')}`;
  const state = outcome === 'success' ? 'done' : 'not_done';
  return [
    nativeEvent(sequence, {
      item_id: callItem, item_kind: 'tool_call', kind: 'tool_call.started', lifecycle: 'started', invocation_id: invocation,
      payload_schema: 'hive.session.payload.tool_call.started.v2',
      payload: { tool_name: toolName, invocation_id: invocation, args_hash: `sha256:${sequence}`, effect_state: 'prepared_not_started' },
    }),
    nativeEvent(sequence + 1, {
      item_id: callItem, item_kind: 'tool_call', kind: 'tool_call.completed', lifecycle: 'completed', invocation_id: invocation,
      payload_schema: 'hive.session.payload.tool_call.completed.v2',
      payload: { invocation_id: invocation, outcome, retryable: false },
    }),
    nativeEvent(sequence + 2, {
      item_id: `00000000-0000-4000-d000-${String(sequence).padStart(12, '0')}`, item_kind: 'tool_result', kind: 'tool_result.completed',
      lifecycle: 'completed', invocation_id: invocation, payload_schema: 'hive.session.payload.tool_result.completed.v2',
      payload: {
        invocation_id: invocation, tool_name: toolName, outcome, retryable: false, content: '', result: '',
        ...(memberSummary ? { member_summary: { state, ...memberSummary } } : {}),
        ...extra,
      },
    }),
  ];
}

/** The run's terminal failure (backend runtime_failure.recorded). */
export const nativeRuntimeFailure = (sequence: number): Json => nativeEvent(sequence, {
  item_id: `failure-${sequence}`, item_kind: 'runtime_failure', kind: 'runtime_failure.recorded', lifecycle: 'recorded', scope: RUN_SCOPE,
  actor: { type: 'runtime' }, payload_schema: 'hive.session.payload.runtime_failure.recorded.v2',
  // runtimeFailurePresentation maps a timeout to its own sentence only when the delivery state is unknown.
  payload: { status: 'failed', terminal_reason: 'timeout', failure_code: 'timeout', delivery_state: 'unknown', retryable: false,
    requires_user_decision: true },
  display: { title: 'Run failed' },
});

// The post the member is asked to approve (run 50, step 5: it appeared at 18:12 and was approved at 18:14).
// v3 w2 (round 3): long enough that the four-line quote is clamped at 1440 and at 390 (it was two short paragraphs).
export const POST_TEXT = '本周销售周报已经发到销售群，大家有问题直接找我。\n\n数字口径和上周一致，有出入的地方我都标在文件里了。\n\n下周一上午十点我会在群里再提醒一次，补充遗漏的订单和退款，请各位提前核对自己负责的区域和客户，有任何数字对不上的地方，直接在群里回复这条帖子，我会逐条核实并更新文件，改完以后再在群里通知大家，确认每个人都看到了最新的版本。';
export const APPROVAL_ASKED_AT = '2026-11-29T10:12:37Z';
export const APPROVAL_DECIDED_AT = '2026-11-29T10:14:07Z';

/**
 * The permission card as a real run stores it (Session V2): the card waits at one time and the member decides at
 * another, both on one item. Returns the waiting event, plus the decision when `decision` is given.
 */
export function nativePermission(sequence: number, decision?: 'allow_once' | 'deny'): Json[] {
  const item = 'permission-native-1';
  const waiting = nativeEvent(sequence, {
    item_id: item, item_kind: 'tool_permission', kind: 'tool_permission.waiting', lifecycle: 'waiting',
    payload_schema: 'hive.session.payload.tool_permission.waiting.v2', actor: { type: 'runtime' },
    occurred_at: APPROVAL_ASKED_AT, persisted_at: APPROVAL_ASKED_AT,
    payload: { permission_request: {
      permission_request_id: 'perm-plaza-1', requested_by_user_id: USER_ID, session_id: SESSION_ID, tool_name: 'plaza_create_post',
      tool_display_name: 'plaza_create_post', arguments: { content: POST_TEXT }, allow_session_allowed: true, destructive: false,
      expires_at: '2026-12-30T10:23:00Z',
    } },
  });
  if (!decision) return [waiting];
  const lifecycle = decision === 'deny' ? 'denied' : 'completed';
  return [waiting, nativeEvent(sequence + 1, {
    item_id: item, item_kind: 'tool_permission', kind: `tool_permission.${lifecycle}`, lifecycle,
    payload_schema: `hive.session.payload.tool_permission.${lifecycle}.v2`, actor: { type: 'user', id: USER_ID },
    occurred_at: APPROVAL_DECIDED_AT, persisted_at: APPROVAL_DECIDED_AT, payload: { decision },
  })];
}

/** The run ends (backend run.completed). */
export const nativeRunCompleted = (sequence: number): Json => nativeEvent(sequence, {
  item_id: `run-${sequence}`, item_kind: 'run', kind: 'run.completed', lifecycle: 'completed', scope: RUN_SCOPE,
  actor: { type: 'runtime' }, payload_schema: 'hive.session.payload.run.completed.v2', payload: { status: 'completed' },
});

export const permissionRequest = (sequence: number): Json => ({
  id: itemId(sequence),
  sequence,
  type: 'permission',
  event_type: 'permission',
  role: 'system',
  content: 'permission',
  metadata: {
    status: 'session_permission_required',
    permission_request_id: 'perm-plaza-1',
    permission_request: {
      permission_request_id: 'perm-plaza-1',
      requested_by_user_id: USER_ID,
      session_id: SESSION_ID,
      tool_name: 'plaza_create_post',
      tool_display_name: 'plaza_create_post',
      arguments: { content: '本周销售周报已经发到销售群，大家有问题直接找我。' },
      allow_session_allowed: true,
      destructive: false,
      expires_at: '2026-11-30T09:23:00Z',
    },
  },
  created_at: time(sequence),
});

export const permissionDecision = (sequence: number, action: 'allow_once' | 'allow_session' | 'deny'): Json => canonical(sequence, {
  item_type: 'approval_decision', actor_type: 'user', event_type: 'permission_resolved', type: 'permission_resolved', role: 'system',
  // v3 w3 (ask, r2 M4): backend thread_items.py:865 clears approver_id in the member's view.
  content: '', item_data: { permission_request_id: 'perm-plaza-1', action, approver_id: null },
  // The replay finds the request to retire through the event's own id (as the backend sends it).
  metadata: { status: 'succeeded', permission_request_id: 'perm-plaza-1' },
  created_at: '2026-11-29T14:02:00',
});

// ---------------------------------------------------------------- scenarios

const REPORT_BODY = `# 销售分析报告（11/16–11/22）

## 结论

企业版只有 4 单，却贡献了 37.7% 的营收；基础版单量占 43.6%，营收只占 19.5%。

## 概览

| 项目 | 数值 |
| --- | ---: |
| 订单 | 20 单 |
| 总营收 | 261,290 元 |
| 总销量 | 676 件 |
| 单均营收 | 13,064.5 元 |

## 按产品线

| 产品线 | 营收 | 占比 |
| --- | ---: | ---: |
| 专业版 | 111,832 | 42.8% |
| 企业版 | 98,506 | 37.7% |
| 基础版 | 50,952 | 19.5% |
`;

const WEEKLY_V5 = `# 本周销售周报（11/16–11/22）

## 三条要点

1. 5 天营收 8,750 元，比上周同期多 45.8%。
2. 35 件，均价 250 元。
3. 11-21、11-22 没有成交记录，要你定是真没卖还是漏录。

## 本周明细

| 日期 | 营收 | 件数 |
| --- | ---: | ---: |
| 11-16 | 1,500 | 6 |
| 11-17 | 2,000 | 8 |
| 11-18 | 1,750 | 7 |
| 11-19 | 2,250 | 9 |
| 11-20 | 1,250 | 5 |
`;
const WEEKLY_V4 = WEEKLY_V5.replace('8,750', '7,500').replace('45.8%', '36.4%');

export type ScenarioName =
  | 'report' | 'weekly' | 'weekly-delegating' | 'approve-waiting' | 'approve-done' | 'approve-denied'
  | 'fail' | 'hire-draft' | 'hire-done' | 'hire-first' | 'long-task'
  | 'hire-long' | 'hire-long-done' | 'approve-native-waiting' | 'approve-native-done' | 'approve-native-denied';

export interface Scenario {
  transcript: Json[];
  /** Seed the "member closed the canvas" memory so the result card shows without the canvas. */
  canvasClosed?: boolean;
  /** Work-ledger todo items; makes the run look active. */
  ledger?: Array<{ id: string; title: string; status: string }>;
  /** The draft the name card reads. */
  draft?: 'awaiting_confirmation' | 'completed';
}

const reportSteps = [
  toolStep(2, 'read_file', { path: 'uploads/sales.csv' }, { durationMs: 200 }),
  toolStep(3, 'run_python', { description: '按产品线、区域、日期汇总' }, { durationMs: 3100 }),
  toolStep(4, 'run_python', { description: '校验 revenue = quantity × unit_price' }, { durationMs: 1400, result: 'verified' }),
  toolStep(5, 'write_file', { path: REPORT_PATH }, { durationMs: 100 }),
];

const POST_ASK = '在公司广场发个帖子：本周销售周报已经发到销售群，大家有问题直接找我';
// A request belongs to a run that did something first; the timeline only keeps a run cell that has a step.
const plazaLook = (sequence: number) => toolStep(sequence, 'plaza_list_posts', { query: '最近的帖子' }, { durationMs: 8000 });

// Run 50, hire-s1: a name that starts with a [E2E] tag and a blueprint with long sections. The duty is one line, the
// way the identity slice presents it (utils/agentDuty.ts); the duty text and the avatar are that slice's, so this
// slice's states only check where things sit and what colour they are.
export const LONG_NAME = '[E2E] 第五十轮助手';
const ONE_LINE_DUTY = '面向销售团队的每周销售数据整理数字员工';
const longPreview = () => toolStep(3, 'preview_agent_blueprint', {}, { durationMs: 800, result: JSON.stringify({
  status: 'preview', blueprint_id: DRAFT_ID, planned_agent_id: NEW_AGENT_ID, blueprint_version: 1, blueprint_hash: 'sha256:draft', draft_status: 'awaiting_confirmation',
  blueprint: {
    name: LONG_NAME, primary_users: ['test123'],
    core_outputs: ['可逐项回溯到原始记录的结构化汇总表', '逻辑连贯、可直接提交的中文周报草稿', '口径不一致与缺数据的清单'],
    boundaries: '仅在用户已授权的数据源与数据范围内工作，不自行扩大采集范围，不对外发送内容。', permission_scope: 'self', first_task_autostart: false,
  },
  summary: { mission: ONE_LINE_DUTY, first_mission: '请用一句话介绍你能做什么。' },
  risk_class: 'standard', missing_gates: [],
}) });
const longHireTranscript = () => [
  user(1, '帮我建一个同事，名字叫「[E2E] 第五十轮助手」，每周一整理销售数据'),
  assistant(2, '好。我替它拟了一张名片，你看看：'),
  longPreview(),
];

export const SCENARIOS: Record<ScenarioName, Scenario> = {
  report: {
    transcript: [
      user(1, '读这个文件，写一份简短的销售分析报告给我'),
      ...reportSteps,
      assistant(6, '报告写好了：20 单，总营收 261,290 元。\n\n最值得注意的一点：企业版只有 4 单，却贡献了 37.7% 的营收。',
        [artifactPart(REPORT_ID, '销售分析报告.md', REPORT_PATH, 5120, 'sha-report-1')]),
    ],
  },
  weekly: {
    transcript: [
      user(1, '帮我写本周销售周报，用我习惯的格式，标题写上日期区间'),
      toolStep(2, 'read_file', { path: 'uploads/sales.csv' }, { durationMs: 300 }),
      toolStep(3, 'delegate_to_agent', { agent_name: '数据核对', agent_id: COLLEAGUES[2].id, message: '请复核数字' },
        { durationMs: 900, memberSummary: { kind: 'delegation', state: 'not_done', task_id: 'task-check-1' } }),
      assistant(4, '本周周报写好了：5 天营收 8,750 元，比上周同期多 45.8%。\n\n有一处要你定：11-21、11-22 两天没有成交记录，是真没卖，还是漏录了？',
        [artifactPart(WEEKLY_ID, '本周销售周报（11/16–11/22）.md', WEEKLY_PATH, 9216, 'sha-weekly-5')]),
    ],
  },
  'weekly-delegating': {
    transcript: [
      user(1, '帮我写本周销售周报，用我习惯的格式，标题写上日期区间'),
      toolStep(2, 'read_file', { path: 'uploads/sales.csv' }, { durationMs: 300 }),
      toolStep(3, 'delegate_to_agent', { agent_name: '数据核对', agent_id: COLLEAGUES[2].id, message: '请复核数字' },
        { durationMs: 900, memberSummary: { kind: 'delegation', state: 'in_progress', task_id: 'task-check-1' } }),
    ],
    ledger: [
      { id: '1', title: '找到本周数据（20 份文件）', status: 'completed' },
      { id: '2', title: '算环比和同比', status: 'completed' },
      { id: '3', title: '按你的格式写周报', status: 'completed' },
      { id: '4', title: '请数据核对复核数字', status: 'in_progress' },
    ],
  },
  'approve-waiting': {
    transcript: [user(1, POST_ASK), plazaLook(2), permissionRequest(3)],
  },
  'approve-done': {
    transcript: [
      user(1, POST_ASK),
      plazaLook(2),
      permissionRequest(3),
      permissionDecision(4, 'allow_once'),
      assistant(5, '发好了。'),
    ],
  },
  'approve-denied': {
    transcript: [
      user(1, POST_ASK),
      plazaLook(2),
      permissionRequest(3),
      permissionDecision(4, 'deny'),
      assistant(5, '好，先不发。要改哪里直接告诉我。'),
    ],
  },
  // The failure scenario is native Session V2 end to end (the real path): a bookkeeping step, one read that worked, one
  // that did not, then the run's failure. The failure card must count one finished step, not three.
  fail: {
    transcript: [
      nativeUser(1, '把在线表格「华东回款」里本月的回款汇总一下'),
      ...nativeToolCall(2, 'load_skill', 'success'),
      ...nativeToolCall(5, 'read_file', 'success', { kind: 'file_read', filename: '本月回款.xlsx' }),
      ...nativeToolCall(8, 'read_file', 'failed', { kind: 'file_read', filename: '华东回款.xlsx' }),
      nativeRuntimeFailure(11),
    ],
  },
  'hire-draft': {
    transcript: [
      user(1, '帮我建一个同事，以后每周一负责整理销售周报'),
      assistant(2, '好。我替它拟了一张名片，你看看：'),
      toolStep(3, 'preview_agent_blueprint', {}, { durationMs: 800, result: JSON.stringify({
        status: 'preview', blueprint_id: DRAFT_ID, planned_agent_id: NEW_AGENT_ID, blueprint_version: 1, blueprint_hash: 'sha256:draft', draft_status: 'awaiting_confirmation',
        blueprint: {
          name: '周报助手', primary_users: ['你'], core_outputs: ['读销售台账', '按你的格式写周报', '对比上周和去年同期'],
          boundaries: '对外发送、改动共享文件前先问你。', permission_scope: 'self', first_task_autostart: false,
        },
        summary: { mission: '每周一整理销售数据，写好周报草稿给你看', first_mission: '下周一 9:00 发你第一份草稿' },
        risk_class: 'standard', missing_gates: [],
      }) }),
    ],
    draft: 'awaiting_confirmation',
  },
  'hire-done': {
    transcript: [
      user(1, '帮我建一个同事，以后每周一负责整理销售周报'),
      assistant(2, '好。我替它拟了一张名片，你看看：'),
      toolStep(3, 'preview_agent_blueprint', {}, { durationMs: 800, result: JSON.stringify({
        status: 'preview', blueprint_id: DRAFT_ID, planned_agent_id: NEW_AGENT_ID, blueprint_version: 1, blueprint_hash: 'sha256:draft', draft_status: 'awaiting_confirmation',
        blueprint: {
          name: '周报助手', primary_users: ['你'], core_outputs: ['读销售台账', '按你的格式写周报', '对比上周和去年同期'],
          boundaries: '对外发送、改动共享文件前先问你。', permission_scope: 'self', first_task_autostart: false,
        },
        summary: { mission: '每周一整理销售数据，写好周报草稿给你看', first_mission: '下周一 9:00 发你第一份草稿' },
        risk_class: 'standard', missing_gates: [],
      }) }),
    ],
    draft: 'completed',
  },
  'hire-long': { transcript: longHireTranscript(), draft: 'awaiting_confirmation' },
  'hire-long-done': { transcript: longHireTranscript(), draft: 'completed' },
  // Native Session V2, as run 50 stored it: the card waited at 18:12 and the member decided at 18:14.
  'approve-native-waiting': {
    transcript: [nativeUser(1, '在公司广场发个帖子：本周销售周报已经发到销售群'), ...nativeToolCall(2, 'plaza_list_posts', 'success'),
      ...nativePermission(5)],
  },
  // v3 w3 (ask, r2): no plaza_create_post tool result is present here; the approved record states the decision (已同意发出), not an unverified post outcome.
  'approve-native-done': {
    transcript: [nativeUser(1, '在公司广场发个帖子：本周销售周报已经发到销售群'), ...nativeToolCall(2, 'plaza_list_posts', 'success'),
      ...nativePermission(5, 'allow_once'), nativeRunCompleted(7)],
  },
  // v3 w3 (ask): the same run when the member chose 先别发: the decision event carries only the decision (session_tool_runtime.py).
  'approve-native-denied': {
    transcript: [nativeUser(1, '在公司广场发个帖子：本周销售周报已经发到销售群'), ...nativeToolCall(2, 'plaza_list_posts', 'success'),
      ...nativePermission(5, 'deny'), nativeRunCompleted(7)],
  },
  'hire-first': {
    transcript: [
      assistant(1, '你好，我是周报助手。每周一我会整理上周的销售数据，按你习惯的格式写好周报草稿给你看。\n\n要不要现在先拿上周的数据试一份？'),
    ],
  },
  'long-task': {
    transcript: [user(1, '帮我写本周销售周报，用我习惯的格式，标题写上日期区间')],
    ledger: [
      { id: '1', title: '找到本周数据（20 份文件）', status: 'completed' },
      { id: '2', title: '算环比和同比', status: 'in_progress' },
      { id: '3', title: '按你的格式写周报', status: 'pending' },
      { id: '4', title: '请数据核对复核数字', status: 'pending' },
    ],
  },
};

// ---------------------------------------------------------------- wiring

function fulfillJson(route: Route, json: unknown, status = 200) {
  return route.fulfill({ status, json });
}

export interface CardsHandle {
  /** Documents the member's personal materials list answers with (the save note reads it). */
  personalDocuments: Json[];
  /** Every request to the archive call, "PATCH /path body". */
  archived: string[];
}

export async function mockCards(page: Page, scenario: Scenario): Promise<CardsHandle> {
  const handle: CardsHandle = { personalDocuments: [], archived: [] };
  const lastSequence = scenario.transcript.reduce((max, item) => Math.max(max, Number(item.sequence) || 0), 0);
  // The fixtures carry fixed UTC times; move them so the run started seven minutes before the page opens.
  // Otherwise a "running" state would show how long ago the fixture was written. Decision times (local, no Z) stay as written.
  const shift = Date.now() - 7 * 60_000 - Date.parse(time(0));
  const transcript = scenario.transcript.map((item) => typeof item.created_at === 'string' && item.created_at.endsWith('Z')
    ? { ...item, created_at: new Date(Date.parse(item.created_at) + shift).toISOString() } : item);

  if (scenario.canvasClosed) {
    // The same memory the app writes when the member closes the canvas (useAutoOpenResult.rememberCanvasClosed).
    await page.addInitScript(({ sessionId, keys }) => {
      sessionStorage.setItem(`hc-v3-canvas-closed:${sessionId}`, JSON.stringify(keys));
    }, { sessionId: SESSION_ID, keys: [`${REPORT_ID}:sha-report-1`, `${WEEKLY_ID}:sha-weekly-5`] });
  }

  await page.routeWebSocket('**/ws/**', (socket) => {
    socket.onMessage((message) => {
      let payload: Json | null = null;
      try { payload = JSON.parse(String(message)) as Json; } catch { payload = null; }
      if (payload?.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
      if (payload?.type === 'session.subscribe') {
        socket.send(JSON.stringify({
          type: 'session.ready',
          schema_version: 2,
          session_id: SESSION_ID,
          subscription_id: 'v3-cards-subscription',
          accepted_after_sequence: payload.cursor_mode === 'live_tail' ? lastSequence : Number(payload.after_sequence || 0),
          last_committed_sequence: lastSequence,
          connection_attempt_id: payload.connection_attempt_id,
        }));
      }
    });
  });

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const path = url.pathname;

    if (method === 'GET' && /\/sessions\/[^/]+\/transcript$/.test(path)) return fulfillJson(route, transcript);

    if (method === 'GET' && /\/sessions\/[^/]+\/work-ledger$/.test(path) && scenario.ledger) {
      return fulfillJson(route, {
        schema: 'agent_work_ledger_view.v1', session_id: SESSION_ID, status: 'running',
        todo_items: scenario.ledger.map((item) => ({ ...item, required: false })),
        verification: [], progress: [], failures: [], findings: [], evidence_refs: [],
        counts: { todos_total: scenario.ledger.length, todos_complete: 1, todos_open: scenario.ledger.length - 1 },
      });
    }
    if (method === 'GET' && /\/sessions\/[^/]+\/runs\/active$/.test(path) && scenario.ledger) {
      return fulfillJson(route, {
        run_id: '9e57a9e7-0000-4000-8000-000000000030', status: 'running', can_cancel: true,
        created_at: new Date(Date.now() - 6 * 60_000).toISOString(), started_at: new Date(Date.now() - 6 * 60_000 + 1000).toISOString(),
      });
    }

    if (method === 'GET' && /\/hr-creation-drafts\//.test(path) && scenario.draft) {
      const done = scenario.draft === 'completed';
      return fulfillJson(route, {
        blueprint_id: DRAFT_ID, planned_agent_id: NEW_AGENT_ID, blueprint_version: 1, draft_status: scenario.draft, creation_state: done ? 'created' : undefined,
        created_agent_id: done ? NEW_AGENT_ID : null, blueprint: {}, provisioning_steps: [],
      });
    }

    // v3 w3 (ask, item 3): after creation, the roster row for 周报助手 carries the created colleague's real id (NEW_AGENT_ID).
    if (method === 'GET' && /^\/api\/agents\/?$/.test(path) && scenario.draft === 'completed') {
      return fulfillJson(route, COLLEAGUES.map((colleague, index) => ({
        tenant_id: 't-lab-0000-0000-0000-000000000001',
        id: index === 1 ? NEW_AGENT_ID : colleague.id,
        name: colleague.name,
        role_description: colleague.role,
        role_revision: 'a'.repeat(64),
        bio: '',
        status: index === 1 ? 'running' : 'idle',
        creator_id: USER_ID,
        owner_user_id: USER_ID,
        deactivated_at: null,
        is_expired: false,
        access_level: 'manage',
        is_owner: true,
        primary_model_id: 'model-claude',
        model_label: 'Claude',
        created_at: '2026-11-29T09:00:00Z',
        updated_at: '2026-11-29T09:00:00Z',
      })));
    }

    // Files: the canvas, its versions and the original.
    if (method === 'GET' && /\/files\/artifacts\/[^/]+\/content$/.test(path)) {
      const weekly = path.includes(WEEKLY_ID);
      return fulfillJson(route, { path: weekly ? WEEKLY_PATH : REPORT_PATH, content: weekly ? WEEKLY_V5 : REPORT_BODY, uses_snapshot: true });
    }
    if (method === 'GET' && /\/files\/content$/.test(path)) {
      const weekly = (url.searchParams.get('path') || '').includes('weekly');
      return fulfillJson(route, { path: url.searchParams.get('path'), content: weekly ? WEEKLY_V5 : REPORT_BODY });
    }
    if (method === 'GET' && /\/files\/versions$/.test(path)) {
      const weekly = (url.searchParams.get('path') || '').includes('weekly');
      const versions = weekly
        ? [
          { version_id: 'v5', created_at: '2026-11-29T09:33:00Z', state: 'available', size: 9216, content_hash: 'sha-weekly-5', restorable: true },
          { version_id: 'v4', created_at: '2026-11-17T10:00:00Z', state: 'available', size: 8800, content_hash: 'sha-weekly-4', restorable: true },
          { version_id: 'v3', created_at: '2026-11-10T10:00:00Z', state: 'available', size: 8400, content_hash: 'sha-weekly-3', restorable: true },
        ]
        : [{ version_id: 'v1', created_at: '2026-11-29T09:19:00Z', state: 'available', size: 5120, content_hash: 'sha-report-1', restorable: true }];
      return fulfillJson(route, {
        path: url.searchParams.get('path'), total: versions.length, offset: 0, limit: 20, has_more: false, coverage_complete: true,
        current: { exists: true, content_hash: versions[0].content_hash, size: versions[0].size }, versions,
      });
    }
    if (method === 'GET' && /\/files\/versions\/[^/]+\/content$/.test(path)) {
      const id = decodeURIComponent(path.split('/').slice(-2)[0]);
      return fulfillJson(route, {
        path: url.searchParams.get('path'), version_id: id, state: 'available', content: id === 'v5' ? WEEKLY_V5 : WEEKLY_V4,
        content_hash: `sha-weekly-${id.slice(1)}`, size: 8000, is_binary: false,
      });
    }

    // Sending a message from the composer (the memory-s2 flow): the run is accepted, the upload has an original.
    if (method === 'POST' && /\/sessions\/[^/]+\/runs$/.test(path)) {
      return fulfillJson(route, {
        run_id: '9e57a9e7-0000-4000-8000-000000000031', status: 'queued', accepted: true, replayed: false,
        session_id: SESSION_ID, created_at: '2026-11-29T09:21:00Z',
      }, 202);
    }
    if (method === 'GET' && path === '/api/chat/attachments/workspace-original') {
      return fulfillJson(route, { id: 'orig-sales-1', content_sha256: 'sha-sales-original', size_bytes: 1024 });
    }

    // Personal materials (the "saved in your materials" note).
    if (method === 'GET' && path === '/api/knowledge/personal/documents') return fulfillJson(route, { documents: handle.personalDocuments });
    if (method === 'PATCH' && /^\/api\/knowledge\/personal\/documents\/[^/]+$/.test(path)) {
      handle.archived.push(`PATCH ${path} ${route.request().postData() || ''}`);
      return fulfillJson(route, {});
    }

    return route.fallback();
  });

  return handle;
}

export { REPORT_BODY, WEEKLY_V5, WEEKLY_V4 };
