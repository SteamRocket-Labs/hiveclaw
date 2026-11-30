/**
 * Slice ② (messages and process): one transcript per prototype state, served on top of
 * mockMemberApp. Only the transcript, the active-run read and the workbench read change;
 * everything else keeps answering from e2e/v3/mockApi.ts (routes registered later win,
 * `route.fallback()` hands the rest back).
 *
 * Fixtures live here and in the spec only; the app code reads the same canonical
 * thread items the backend sends.
 */

import type { Page } from '@playwright/test';
import { COLLEAGUES, SESSION_ID, USER_ID } from './mockApi';

export type MessageState =
  | 'report-s1'
  | 'report-s2'
  | 'report-s3'
  | 'report-s4'
  | 'stop-s1'
  | 'stop-s2'
  | 'fail-s1'
  | 'memory-s1'
  | 'memory-update';

const RUN_ID = '9e57a9e7-0000-4000-8000-000000000031';
const AGENT_ID = COLLEAGUES[0].id;

interface ItemOptions {
  sequence: number;
  /** Minutes and seconds after the state's start time. */
  at: string;
  type: 'user_message' | 'agent_message';
  content?: string;
  status?: 'running' | 'succeeded' | 'failed' | 'cancelled';
  data?: Record<string, unknown>;
  parts?: unknown[];
}

function item(day: string, o: ItemOptions) {
  const user = o.type === 'user_message';
  const eventType = user ? 'user_message' : o.type === 'agent_message' ? 'assistant_message' : o.type;
  const status = o.status ?? 'succeeded';
  return {
    schema: 'hive.thread_item.v1',
    schema_version: 1,
    id: `00000000-0000-4000-8000-${String(o.sequence).padStart(12, '0')}`,
    sequence: o.sequence,
    thread_id: SESSION_ID,
    session_id: SESSION_ID,
    run_id: RUN_ID,
    turn_id: user ? `turn-${o.sequence}` : 'turn-1',
    correlation_id: RUN_ID,
    item_type: o.type,
    item_status: status,
    actor_type: user ? 'user' : o.type === 'agent_message' ? 'agent' : 'tool',
    event_type: eventType,
    type: eventType,
    role: user ? 'user' : o.type === 'agent_message' ? 'assistant' : 'system',
    visibility_scope: 'direct_user',
    listed_surface: 'chat',
    content: o.content ?? '',
    parts: o.parts ?? [],
    metadata: { status },
    evidence_refs: [],
    created_at: `${day}T${o.at}Z`,
    item_data: o.data ?? {},
    audience: 'user',
    user_summary: o.content ?? '',
    user_action: null,
    operator_details: null,
  };
}

/**
 * The wire shape GET /transcript sends (backend/app/services/thread_items.py): a stored event wrapped as a
 * canonical thread item. A tool event's `content` is the persisted envelope JSON, and `metadata` carries the
 * tool name and call id that pair a call with its result.
 */
function wireItem(day: string, seq: number, at: string, itemType: string, eventType: string, o: {
  content: string;
  status?: 'running' | 'succeeded' | 'cancelled';
  metadata?: Record<string, unknown>;
  itemData?: Record<string, unknown>;
}) {
  return {
    schema: 'hive.thread_item.v1',
    schema_version: 1,
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    sequence: seq,
    thread_id: SESSION_ID,
    session_id: SESSION_ID,
    run_id: RUN_ID,
    turn_id: 'turn-1',
    correlation_id: RUN_ID,
    item_type: itemType,
    item_status: o.status ?? 'succeeded',
    actor_type: 'tool',
    event_type: eventType,
    type: eventType,
    role: 'system',
    visibility_scope: 'direct_user',
    listed_surface: 'chat',
    content: o.content,
    parts: [],
    metadata: o.metadata ?? {},
    evidence_refs: [],
    created_at: `${day}T${at}Z`,
    item_data: o.itemData ?? {},
    audience: 'user',
    user_summary: '',
    user_action: null,
    operator_details: null,
  };
}

function toolEvent(day: string, seq: number, at: string, eventType: 'tool_call' | 'tool_result', payload: { name: string; args: Record<string, unknown>; status: 'running' | 'done'; result?: string; duration_ms?: number }) {
  const callId = `call-${seq}`;
  return wireItem(day, seq, at, eventType, eventType, {
    content: JSON.stringify({ ...payload, tool_call_id: callId }),
    status: payload.status === 'running' ? 'running' : 'succeeded',
    metadata: { tool_name: payload.name, tool_call_id: callId },
    itemData: { tool_name: payload.name, tool_call_id: callId, arguments: payload.args, success: true },
  });
}

/** A tool call that has finished and returned a result; `durationMs` is the `duration_ms` the persisted envelope carries. */
function toolDone(day: string, seq: number, at: string, name: string, args: Record<string, unknown>, result: string, durationMs?: number) {
  return [toolEvent(day, seq, at, 'tool_result', { name, args, status: 'done', result, ...(durationMs != null ? { duration_ms: durationMs } : {}) })];
}

/**
 * Native Session V2 events (hive.session_event), the shape GET /transcript?schema_version=2 sends and the app
 * reads. A native transcript is drawn from these alone, with contiguous sequences from 1 (the store holds an
 * event back until the ones before it arrived). The typed `remembered` field of a successful save_memory
 * exists only here, and a step's duration comes from the call/result clock difference.
 */
function nativeEvent(day: string, seq: number, at: string, f: Record<string, unknown>) {
  const stamp = `${day}T${at}Z`;
  return {
    schema: 'hive.session_event', schema_version: 2, event_id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    sequence: seq, ordinal: seq - 1, tenant_id: 'tenant-1', actor: { type: 'runtime' }, visibility: { audience: 'direct_user' },
    payload: {}, occurred_at: stamp, persisted_at: stamp, ...f,
  };
}

const nativeSession = { level: 'session', thread_id: SESSION_ID, session_id: SESSION_ID };
const nativeRun = { level: 'run', run_id: RUN_ID, turn_id: 'turn-1', thread_id: SESSION_ID, session_id: SESSION_ID };
const nativeRound = { ...nativeRun, level: 'round', round_id: `${RUN_ID}:round:1` };

function nativeUser(day: string, seq: number, at: string, text: string) {
  return nativeEvent(day, seq, at, { scope: nativeSession, item_id: `native-input-${seq}`, item_kind: 'human_input',
    kind: 'human_input.accepted', lifecycle: 'accepted', payload_schema: 'hive.session.payload.human_input.accepted.v2',
    actor: { type: 'user' }, payload: { intent: 'start_turn', input_id: `native-input-${seq}`, content_parts: [{ type: 'text', text, display_content: text }] } });
}

function nativeRunEvent(day: string, seq: number, at: string, lifecycle: 'queued' | 'completed') {
  return nativeEvent(day, seq, at, { scope: nativeRun, item_id: RUN_ID, run_id: RUN_ID, item_kind: 'run', kind: `run.${lifecycle}`,
    lifecycle, payload_schema: `hive.session.payload.run.${lifecycle}.v2` });
}

/** One finished tool call: the call item at `at`, its result item one event later at `resultAt`. */
function nativeToolPair(day: string, seq: number, at: string, resultAt: string, name: string, args: Record<string, unknown>, resultPayload: Record<string, unknown>, callPayload: Record<string, unknown> = {}) {
  const invocation = `00000000-0000-4000-9000-${String(seq).padStart(12, '0')}`;
  const tool = { scope: nativeRound, actor: { type: 'tool' }, invocation_id: invocation };
  return [
    nativeEvent(day, seq, at, { ...tool, item_id: `native-call-${seq}`, item_kind: 'tool_call', kind: 'tool_call.completed',
      lifecycle: 'completed', payload_schema: 'hive.session.payload.tool_call.completed.v2',
      payload: { tool_name: name, args, invocation_id: invocation, outcome: 'success', ...callPayload } }),
    nativeEvent(day, seq + 1, resultAt, { ...tool, item_id: `native-result-${seq}`, item_kind: 'tool_result', kind: 'tool_result.completed',
      lifecycle: 'completed', payload_schema: 'hive.session.payload.tool_result.completed.v2',
      payload: { tool_name: name, invocation_id: invocation, outcome: 'success', content: '', ...resultPayload } }),
  ];
}

/** The colleague's words between calls: a native assistant_commentary item, which the run block keeps off the step list. */
function nativeCommentary(day: string, seq: number, at: string, content: string) {
  return nativeEvent(day, seq, at, { scope: nativeRound, item_id: `native-commentary-${seq}`, item_kind: 'assistant_commentary',
    kind: 'assistant_commentary.completed', lifecycle: 'completed', payload_schema: 'hive.session.payload.assistant_commentary.completed.v2',
    actor: { type: 'assistant' }, payload: { content } });
}

function nativeAnswer(day: string, seq: number, at: string, content: string, parts: unknown[]) {
  return nativeEvent(day, seq, at, { scope: nativeRound, item_id: `native-final-${seq}`, item_kind: 'assistant_final',
    kind: 'assistant_final.completed', lifecycle: 'completed', payload_schema: 'hive.session.payload.assistant_final.completed.v2',
    actor: { type: 'assistant' }, payload: { content, parts, render_owner_id: `native-final-${seq}` } });
}

/** A tool call that has started and not returned. */
function toolRunning(day: string, seq: number, at: string, name: string, args: Record<string, unknown>) {
  return [toolEvent(day, seq, at, 'tool_call', { name, args, status: 'running' })];
}

const DAY = '2026-11-29';
const REPORT_ARTIFACT = {
  type: 'artifact',
  id: 'artifact-sales',
  artifact_id: 'artifact-sales',
  name: '销售分析报告.md',
  filename: '销售分析报告.md',
  path: 'workspace/reports/销售分析报告.md',
  mime_type: 'text/markdown',
  preview_kind: 'markdown',
  size: 5120,
  source: 'artifact_delivery',
  snapshot_hash: 'sha256-sales',
  source_agent_name: '我的助理',
};

const ASK_SALES = '读这个文件，写一份简短的销售分析报告给我';

/**
 * The run-50 shape, as native Session V2 events: narration in two languages around two reads, a command that ran a
 * script, the write and a read-back of the written file. The opened list must show these as grouped past-tense
 * steps, never the narration.
 */
function reportRun50() {
  const answer = '报告写好了：20 单，总营收 261,290 元。\n\n最值得注意的一点：企业版只有 4 单，却贡献了 37.7% 的营收。';
  return [
    nativeUser(DAY, 1, '01:18:00', ASK_SALES),
    nativeRunEvent(DAY, 2, '01:18:01', 'queued'),
    nativeCommentary(DAY, 3, '01:18:02', "I'll read the sales data and build the analysis report."),
    // The call-to-result clock difference is the step's duration: 1.2 s for the first read.
    ...nativeToolPair(DAY, 4, '01:18:04', '01:18:05.200', 'read_file', { path: 'workspace/uploads/sales.csv' }, { content: '订单 20 行，7 天，4 个区域，3 条产品线' }),
    nativeCommentary(DAY, 6, '01:18:08', '正在读取 sales.csv 并汇总各地区、产品与订单结构。'),
    ...nativeToolPair(DAY, 7, '01:18:11', '01:18:12', 'read_file', { path: 'workspace/uploads/产品价目表.csv' }, { content: '3 条产品线的单价' }),
    ...nativeToolPair(DAY, 9, '01:18:18', '01:18:20', 'run_command', { command: 'python3 workspace/analyze.py --in sales.csv' },
      { content: '20 单，261,290 元', code_execution_result: { exit_code: 0, timed_out: false } }, { code_execution_result: { exit_code: 0, timed_out: false } }),
    nativeCommentary(DAY, 11, '01:18:30', '数据读取完成，共 20 条订单。正在生成报告。'),
    ...nativeToolPair(DAY, 12, '01:18:44', '01:18:45', 'write_file', { path: 'workspace/reports/销售分析报告.md' }, { content: 'ok' }),
    ...nativeToolPair(DAY, 14, '01:18:51', '01:18:52', 'read_file', { path: 'workspace/reports/销售分析报告.md' }, { content: '销售分析报告（5 段）' }),
    nativeAnswer(DAY, 16, '01:19:05', answer, [REPORT_ARTIFACT]),
    nativeRunEvent(DAY, 17, '01:19:06', 'completed'),
  ];
}

function reportDone() {
  return [
    item(DAY, { sequence: 1, at: '01:18:00', type: 'user_message', content: ASK_SALES }),
    ...toolDone(DAY, 2, '01:18:05', 'read_file', { path: 'workspace/uploads/sales.csv' }, '订单 20 行，7 天，4 个区域，3 条产品线', 1200),
    ...toolDone(DAY, 4, '01:18:20', 'read_file', { path: 'workspace/uploads/产品价目表.csv' }, '3 条产品线的单价', 800),
    ...toolDone(DAY, 6, '01:18:30', 'read_file', { path: 'workspace/uploads/区域对照.csv' }, '4 个区域', 900),
    ...toolDone(DAY, 8, '01:18:45', 'write_file', { path: 'workspace/reports/销售分析报告.md' }, 'ok', 1400),
    item(DAY, {
      sequence: 10, at: '01:19:05', type: 'agent_message',
      content: '报告写好了：20 单，总营收 261,290 元。\n\n最值得注意的一点：企业版只有 4 单，却贡献了 37.7% 的营收。',
      parts: [REPORT_ARTIFACT],
    }),
  ];
}

interface StateData {
  transcript: unknown[];
  /** The run is still going (the active-run read answers). */
  active: boolean;
  /** The browser clock is fixed here, so times and "for 12 s" read the same on every run. */
  now: string;
}

export function messageState(state: MessageState): StateData {
  switch (state) {
    case 'report-s1':
      return {
        transcript: [item(DAY, { sequence: 1, at: '01:18:00', type: 'user_message', content: ASK_SALES })],
        active: true,
        now: `${DAY}T01:18:03Z`,
      };
    case 'report-s2':
    case 'stop-s1':
      return {
        transcript: [
          item(DAY, { sequence: 1, at: '01:18:00', type: 'user_message', content: ASK_SALES }),
          ...toolDone(DAY, 2, '01:18:03', 'read_file', { path: 'workspace/uploads/sales.csv' }, '订单 20 行，7 天，4 个区域，3 条产品线'),
          ...toolRunning(DAY, 4, '01:18:06', 'execute_code', { code: 'group revenue by product line' }),
        ],
        active: true,
        now: `${DAY}T01:18:12Z`,
      };
    case 'report-s3':
      return { transcript: reportDone(), active: false, now: `${DAY}T01:20:00Z` };
    case 'report-s4':
      return { transcript: reportRun50(), active: false, now: `${DAY}T01:20:00Z` };
    case 'stop-s2':
      // A stop that lands between two tools: nothing is running, so no step is marked stopped; the stored
      // run_cancelled boundary is what ends the run.
      return {
        transcript: [
          item(DAY, { sequence: 1, at: '01:18:00', type: 'user_message', content: ASK_SALES }),
          ...toolDone(DAY, 2, '01:18:03', 'read_file', { path: 'workspace/uploads/sales.csv' }, '订单 20 行，7 天，4 个区域，3 条产品线'),
          ...toolDone(DAY, 4, '01:18:08', 'read_file', { path: 'workspace/uploads/产品价目表.csv' }, '3 条产品线的单价'),
          // What it had already written stays: the stop line names it.
          ...toolDone(DAY, 6, '01:18:14', 'write_file', { path: 'workspace/reports/销售分析报告（草稿）.md' }, 'ok'),
          wireItem(DAY, 8, '01:18:20', 'boundary', 'run_cancelled', { content: '任务已取消。', status: 'cancelled' }),
        ],
        active: false,
        now: `${DAY}T01:18:30Z`,
      };
    case 'fail-s1':
      return {
        transcript: [
          item(DAY, { sequence: 1, at: '02:00:00', type: 'user_message', content: '把在线表格「华东回款」里本月的回款汇总一下' }),
          ...toolRunning(DAY, 2, '02:00:02', 'read_file', { path: 'workspace/uploads/华东回款.xlsx' }),
        ],
        active: true,
        now: `${DAY}T02:02:07Z`,
      };
    case 'memory-s1':
      return {
        transcript: [
          nativeUser(DAY, 1, '02:02:00', '我们部门报销老出错，你把报销流程整理一份，以后新人照着做'),
          nativeRunEvent(DAY, 2, '02:02:01', 'queued'),
          ...nativeToolPair(DAY, 3, '02:02:10', '02:02:12', 'read_file', { path: 'workspace/uploads/报销制度2026.pdf' }, { content: '报销制度共 12 页' }),
          // The memory line comes from the typed `remembered` field of the save_memory result.
          ...nativeToolPair(DAY, 5, '02:02:40', '02:02:41', 'save_memory', { content: '你在市场部，报销走部门预算' }, {
            content: 'Saved memory [user] (user): 你在市场部，报销走部门预算',
            remembered: { memory_id: 'memory-market', text: '你在市场部，报销走部门预算', agent_id: AGENT_ID },
          }),
          ...nativeToolPair(DAY, 7, '02:03:30', '02:03:31', 'write_file', { path: 'workspace/reports/报销流程（市场部）.md' }, { content: 'ok' }),
          nativeAnswer(DAY, 9, '02:04:05', '整理好了：市场部报销分 4 步，最常出错的是发票抬头和预算科目。',
            [{ ...REPORT_ARTIFACT, id: 'artifact-flow', artifact_id: 'artifact-flow', name: '报销流程（市场部）.md', filename: '报销流程（市场部）.md', path: 'workspace/reports/报销流程（市场部）.md', size: 3072 }]),
          nativeRunEvent(DAY, 10, '02:04:06', 'completed'),
        ],
        active: false,
        now: `${DAY}T02:05:00Z`,
      };
    case 'memory-update':
      return {
        transcript: [
          nativeUser(DAY, 1, '02:06:00', '记住：我写周报喜欢先放日期区间，再放结论'),
          nativeRunEvent(DAY, 2, '02:06:01', 'queued'),
          ...nativeToolPair(DAY, 3, '02:06:05', '02:06:06', 'search_memory', { query: '周报' }, { content: '## 你要求记住的内容\n- 周报先放结论再放正文' }),
          ...nativeToolPair(DAY, 5, '02:06:07', '02:06:08', 'load_memory', { ids: ['memory-weekly-old'] }, { content: '## 你要求记住的内容\n- 周报先放结论再放正文' }),
          ...nativeToolPair(DAY, 7, '02:06:10', '02:06:12', 'update_memory', {
            memory_id: 'memory-weekly-old',
            content: '原始参数文本',
          }, {
            content: 'Updated memory [feedback]: 写周报先放日期区间，再放结论',
            remembered: { memory_id: 'memory-weekly-updated', text: '写周报先放日期区间，再放结论', agent_id: AGENT_ID },
          }),
          nativeAnswer(DAY, 9, '02:06:15', '记下了：以后写周报先放日期区间，再放结论。'),
          nativeRunEvent(DAY, 10, '02:06:16', 'completed'),
        ],
        active: false,
        now: `${DAY}T02:07:00Z`,
      };
  }
}

/** Serves one state's conversation. Call it after mockMemberApp and before page.goto. */
export async function mockMessageState(page: Page, state: MessageState): Promise<StateData> {
  const data = messageState(state);
  await page.clock.setFixedTime(new Date(data.now));
  // The chat socket must agree with this transcript's last sequence (mockApi answers for its own four items).
  const lastSequence = data.transcript.length ? (data.transcript[data.transcript.length - 1] as { sequence: number }).sequence : 0;
  await page.routeWebSocket('**/ws/**', (socket) => {
    socket.onMessage((message) => {
      let payload: Record<string, unknown> | null = null;
      try {
        payload = JSON.parse(String(message)) as Record<string, unknown>;
      } catch {
        payload = null;
      }
      if (payload?.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
      if (payload?.type === 'session.subscribe') {
        socket.send(JSON.stringify({
          type: 'session.ready',
          schema_version: 2,
          session_id: SESSION_ID,
          subscription_id: 'v3-messages-subscription',
          accepted_after_sequence: payload.cursor_mode === 'live_tail' ? lastSequence : Number(payload.after_sequence || 0),
          last_committed_sequence: lastSequence,
          connection_attempt_id: payload.connection_attempt_id,
        }));
      }
    });
  });
  const mockedSession = {
    id: SESSION_ID,
    title: '销售周报',
    agent_id: AGENT_ID,
    user_id: USER_ID,
    source_channel: 'web',
    created_at: `${DAY}T01:00:00Z`,
    updated_at: data.now,
    last_message_at: data.now,
    message_count: data.transcript.length,
  };
  await page.route(/\/api\/agents\/[^/]+\/sessions(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const scope = new URL(route.request().url()).searchParams.get('scope');
    return route.fulfill({ json: scope === 'groups' ? [] : [mockedSession] });
  });
  await page.route(/\/api\/agents\/[^/]+\/sessions\/[^/]+\/(transcript|runs\/active|workbench)(\?.*)?$/, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') return route.fallback();
    if (path.endsWith('/transcript')) return route.fulfill({ json: data.transcript });
    if (path.endsWith('/runs/active')) {
      return route.fulfill({
        json: data.active ? { run_id: RUN_ID, status: 'running', created_at: `${DAY}T01:18:00Z`, started_at: `${DAY}T01:18:01Z` } : null,
      });
    }
    // workbench: the same shape mockApi answers, with a run going when the state has one.
    return route.fulfill({
      json: {
        schema: 'hive.ccplus.session_workbench.v1',
        audience: 'user',
        operator_details_available: false,
        agent_id: AGENT_ID,
        session: mockedSession,
        active_run: data.active ? { id: RUN_ID, task_type: 'web_chat_turn', status: 'running' } : null,
        runtime_tasks: data.active ? [{ id: RUN_ID, task_type: 'web_chat_turn', status: 'running', user_status: 'Working' }] : [],
        runtime_sections: {},
        goals: [],
        teams: [],
        controls: {},
        turn: { truth_source: 'chat_transcript_events', event_count: data.transcript.length, checkpoint_count: 0 },
      },
    });
  });
  return data;
}
