/**
 * One /api mock for the logged-in member app, shared by every v3 visual spec.
 *
 *   const mock = await mockMemberApp(page, { theme: 'light' });
 *   await page.goto(mock.paths.conversation);
 *
 * Data: tenant "rocky的实验室", member test123, four colleagues (我的助理 first, the ink
 * avatar), a few sessions with messages. `admin: true` makes test123 a company
 * administrator (org_admin) so /enterprise/* renders; `platformAdmin: true` makes it a
 * platform administrator (/admin/*).
 *
 * Unmocked /api requests are NOT silently answered with []: they get HTTP 501, a loud
 * "[v3-mock] UNMOCKED" line on the test's stderr, and an entry in `mock.unmocked`.
 * Add the endpoint to `handlers` below (keep it generic: other slices share this file).
 */

import type { Page, Route } from '@playwright/test';

export const TENANT_ID = 't-lab-0000-0000-0000-000000000001';
export const TENANT_NAME = 'rocky的实验室';
export const USER_ID = 'u-test123-0000-0000-000000000001';
export const SESSION_ID = '8e57a9e7-0000-4000-8000-000000000020';

export interface MockColleague {
  id: string;
  name: string;
  role: string;
  /** Marks the colleague the sidebar treats as "我的助理". */
  assistant?: boolean;
}

export const COLLEAGUES: MockColleague[] = [
  { id: '7e57a9e7-0000-4000-8000-000000000010', name: '我的助理', role: '你的总助理，什么事都可以先交给我', assistant: true },
  { id: '7e57a9e7-0000-4000-8000-000000000011', name: '周报助手', role: '每周五把你这周做的事整理成一份周报' },
  { id: '7e57a9e7-0000-4000-8000-000000000012', name: '数据核对', role: '对账、查口径、核对报表里的数字' },
  { id: '7e57a9e7-0000-4000-8000-000000000013', name: '行业观察', role: '每天看一遍行业新闻，挑出和你有关的' },
];

export interface MockOptions {
  /** Seed an explicit theme choice. Omit it to start with nothing saved (the theme follows the system). */
  theme?: 'light' | 'dark';
  /** test123 is a company administrator. */
  admin?: boolean;
  /** test123 is a platform administrator (implies admin). */
  platformAdmin?: boolean;
  /** Interface language. Default 'zh'. */
  lang?: 'zh' | 'en';
}

export interface MockHandle {
  /** Requests nobody mocked, "METHOD /path". Assert it is empty to keep a spec honest. */
  unmocked: string[];
  paths: {
    conversation: string;
    assistantHome: string;
  };
}

const now = '2026-11-29T09:00:00Z';

export function agentRow(c: MockColleague, index: number, admin: boolean) {
  return {
    tenant_id: TENANT_ID,
    id: c.id,
    name: c.name,
    role_description: c.role,
    role_revision: 'a'.repeat(64),
    bio: '',
    status: index === 1 ? 'running' : 'idle',
    creator_id: USER_ID,
    owner_user_id: USER_ID,
    deactivated_at: null,
    is_expired: false,
    access_level: 'manage',
    is_owner: true,
    action_capabilities: {
      can_use: true,
      can_manage: true,
      can_manage_schedule: true,
      can_manage_channel: true,
      can_manage_permissions: admin,
      can_transfer_ownership: admin,
    },
    primary_model_id: 'model-claude',
    tokens_used_today: 1200 * (index + 1),
    tokens_used_month: 48000 * (index + 1),
    max_tokens_per_day: 500000,
    max_tokens_per_month: 10000000,
    heartbeat_enabled: false,
    heartbeat_interval_minutes: 240,
    heartbeat_active_hours: '09:00-18:00',
    timezone: 'Asia/Shanghai',
    execution_mode: 'standard',
    agent_type: 'native',
    created_at: '2026-11-01T08:00:00Z',
    last_active_at: now,
  };
}

function threadItem(sequence: number, kind: 'user' | 'assistant', content: string, parts: unknown[] = []) {
  const id = `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
  const itemType = kind === 'user' ? 'user_message' : 'agent_message';
  const eventType = kind === 'user' ? 'user_message' : 'assistant_message';
  return {
    schema: 'hive.thread_item.v1',
    schema_version: 1,
    id,
    sequence,
    thread_id: SESSION_ID,
    session_id: SESSION_ID,
    run_id: '9e57a9e7-0000-4000-8000-000000000030',
    turn_id: `turn-${Math.ceil(sequence / 2)}`,
    correlation_id: '9e57a9e7-0000-4000-8000-000000000030',
    item_type: itemType,
    item_status: 'succeeded',
    actor_type: kind === 'user' ? 'user' : 'agent',
    event_type: eventType,
    type: eventType,
    role: kind === 'user' ? 'user' : 'assistant',
    visibility_scope: 'direct_user',
    listed_surface: 'chat',
    content,
    parts,
    metadata: { status: 'succeeded' },
    evidence_refs: [],
    created_at: `2026-11-29T09:${String(sequence).padStart(2, '0')}:00Z`,
    item_data: {},
    audience: 'user',
    user_summary: content,
    user_action: null,
    operator_details: null,
  };
}

const TRANSCRIPT = [
  threadItem(1, 'user', '帮我把上周的销售数据整理成一份周报，重点写和上上周比有什么变化。'),
  threadItem(
    2,
    'assistant',
    '周报已经写好了。上周销售额 128.4 万，比上上周增长 6.2%，增长主要来自华东。\n\n**需要你看一眼的两处：**\n\n1. 华南的退货率从 2.1% 升到 3.4%，我没有找到原因。\n2. 有一单 18 万的订单日期晚于周末，我按下周计入。\n\n报告在下面，你可以直接打开。',
    [{
      type: 'artifact',
      id: 'artifact-weekly',
      artifact_id: 'artifact-weekly',
      name: '销售周报-11月第4周.md',
      filename: '销售周报-11月第4周.md',
      path: 'workspace/reports/销售周报-11月第4周.md',
      mime_type: 'text/markdown',
      preview_kind: 'markdown',
      size: 3120,
      source: 'artifact_delivery',
      snapshot_hash: 'sha256-weekly',
      source_agent_name: '我的助理',
    }],
  ),
  threadItem(3, 'user', '华南退货率的事你去查一下，查到了告诉我。'),
  threadItem(4, 'assistant', '好的，我会先对一遍退货单的原因字段，再和上个月比。查到后在这里告诉你。'),
];

function sessionRow(id: string, title: string, minutesAgo: number) {
  return {
    id,
    title,
    agent_id: COLLEAGUES[0].id,
    source_channel: 'web',
    created_at: '2026-11-29T08:00:00Z',
    updated_at: new Date(Date.parse(now) - minutesAgo * 60_000).toISOString(),
    last_message_at: new Date(Date.parse(now) - minutesAgo * 60_000).toISOString(),
    message_count: 4,
  };
}

function userRow(admin: boolean, platformAdmin: boolean) {
  return {
    id: USER_ID,
    username: 'test123',
    email: 'test123@example.com',
    display_name: 'test123',
    role: platformAdmin ? 'platform_admin' : admin ? 'org_admin' : 'member',
    tenant_id: TENANT_ID,
    tenant_name: TENANT_NAME,
    is_active: true,
    created_at: '2026-11-01T08:00:00Z',
  };
}

export async function mockMemberApp(page: Page, options: MockOptions = {}): Promise<MockHandle> {
  const { theme, platformAdmin = false, lang = 'zh' } = options;
  const admin = options.admin ?? platformAdmin;
  const user = userRow(admin, platformAdmin);
  const agents = COLLEAGUES.map((c, i) => agentRow(c, i, admin));
  const assistant = COLLEAGUES[0];
  const sessions = [
    sessionRow(SESSION_ID, '销售周报', 3),
    sessionRow('8e57a9e7-0000-4000-8000-000000000021', '华南退货率', 95),
    sessionRow('8e57a9e7-0000-4000-8000-000000000022', '下周会议材料', 60 * 26),
  ];
  const unmocked: string[] = [];

  await page.addInitScript(
    ({ initialTheme, initialLang, tenantId, authUser }) => {
      localStorage.setItem('token', 'v3-mock-token');
      localStorage.setItem('i18nextLng', initialLang);
      // Seed the theme only when a spec asks for one. Never clear it: this script runs on every
      // load, and a reload must see what the app stored. A fresh browser context starts empty,
      // which is exactly "nothing saved, follow the system".
      if (initialTheme) localStorage.setItem('theme', initialTheme);
      localStorage.setItem('current_tenant_id', tenantId);
      localStorage.setItem('auth-storage', JSON.stringify({ state: { token: 'v3-mock-token', user: authUser }, version: 0 }));
    },
    { initialTheme: theme ?? null, initialLang: lang, tenantId: TENANT_ID, authUser: user },
  );

  // Chat socket: answer ping and session.subscribe, nothing else.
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
          subscription_id: 'v3-mock-subscription',
          accepted_after_sequence: payload.cursor_mode === 'live_tail' ? TRANSCRIPT.length : Number(payload.after_sequence || 0),
          last_committed_sequence: TRANSCRIPT.length,
          connection_attempt_id: payload.connection_attempt_id,
        }));
      }
    });
  });

  type Handler = (ctx: { url: URL; method: string; match: RegExpMatchArray }) => unknown;
  const handlers: Array<[string, RegExp, Handler]> = [
    ['GET', /^\/api\/auth\/me$/, () => user],
    ['GET', /^\/api\/health$/, () => ({ status: 'ok', version: '3.0.0-mock' })],
    ['GET', /^\/api\/notifications\/unread-count$/, () => ({ unread_count: 0 })],
    ['GET', /^\/api\/notifications\/?$/, () => []],
    ['GET', /^\/api\/agents\/?$/, () => agents],
    ['GET', /^\/api\/assistant$/, () => ({
      schema: 'hive.assistant_binding.v1',
      state: 'ready',
      scope: { user_id: USER_ID, tenant_id: TENANT_ID },
      agent: {
        id: assistant.id,
        name: assistant.name,
        role_description: assistant.role,
        status: 'idle',
        primary_model_id: 'model-claude',
        model_label: 'Claude',
      },
      readiness: { ready: true, worker: 'ready', model: 'ready', model_label: 'Claude', workspace: 'ready', blockers: [] },
      next_actions: [],
      entry: { kind: 'session', path: `/agents/${assistant.id}?session_id=${SESSION_ID}#chat`, agent_id: assistant.id, session_id: SESSION_ID },
      candidates: [],
      binding_grants_access: false,
      applied: false,
      created: false,
      legacy_provenance: 'none',
      history_retained: true,
      prior_agent_id: null,
      message: '',
    })],
    ['GET', /^\/api\/agents\/([^/]+)$/, ({ match }) => agents.find((a) => a.id === match[1]) ?? agents[0]],
    ['GET', /^\/api\/agents\/([^/]+)\/sessions$/, () => sessions],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/transcript$/, () => TRANSCRIPT],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/messages$/, () => []],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/lineage$/, () => []],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/branches$/, () => []],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/runs\/active$/, () => null],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/decisions$/, () => []],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/index$/, () => ({
      schema: 'hive.session_index.v1',
      thread_id: SESSION_ID,
      session_id: SESSION_ID,
      agent_id: assistant.id,
      dynamic_tools: [],
      checkpoints: [],
      event_count: TRANSCRIPT.length,
      t0_segments: [],
      active_projection: null,
      resume_health: { status: 'healthy' },
    })],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/workbench$/, () => ({
      schema: 'hive.ccplus.session_workbench.v1',
      audience: 'user',
      operator_details_available: false,
      agent_id: assistant.id,
      session: sessions[0],
      active_run: null,
      runtime_tasks: [],
      runtime_sections: {},
      goals: [],
      teams: [],
      controls: {},
      turn: { truth_source: 'chat_transcript_events', event_count: TRANSCRIPT.length, checkpoint_count: 0 },
    })],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/work-ledger$/, () => ({
      schema: 'agent_work_ledger_view.v1',
      session_id: SESSION_ID,
      status: 'completed',
      todo_items: [],
      verification: [],
      progress: [],
      failures: [],
      findings: [],
      evidence_refs: [],
      counts: { todos_total: 0, todos_complete: 0, todos_open: 0 },
    })],
    ['GET', /^\/api\/agents\/[^/]+\/sessions\/[^/]+\/context-usage$/, () => ({
      schema: 'hive.session_context_usage.v1',
      session_id: SESSION_ID,
      agent_id: assistant.id,
      model_window_tokens: 200000,
      used_tokens: 18400,
      free_space_tokens: 181600,
      categories: [],
    })],
    ['GET', /^\/api\/chat\/sessions\/[^/]+\/runtime-summary$/, () => ({
      model: { label: 'Claude', provider: 'anthropic', context_window_tokens: 200000 },
      runtime: { connected: true, estimated_input_tokens: 18400, remaining_tokens_estimate: 181600 },
      activated_tool_groups: [],
      used_tools: [],
      blocked_capabilities: [],
      compaction_count: 0,
    })],
    ['GET', /^\/api\/agents\/sessions\/sidebar$/, () => sessions.map((row, i) => ({
      agent_id: assistant.id,
      session_id: row.id,
      last_message_at: row.last_message_at,
      preview: ['周报已经写好了，需要你看一眼两处', '好的，我会先对一遍退货单的原因字段', '会议材料的初稿放在文件里了'][i] ?? null,
      state: null,
    }))],
    ['GET', /^\/api\/agents\/[^/]+\/permissions$/, () => ({
      scope_type: 'company',
      access_level: 'manage',
      is_owner: true,
      can_manage_permissions: admin,
    })],
    ['GET', /^\/api\/enterprise\/llm-models$/, () => [{
      id: 'model-claude',
      provider: 'anthropic',
      model: 'claude',
      label: 'Claude',
      enabled: true,
      supports_vision: true,
    }]],
    ['GET', /^\/api\/enterprise\/system-settings\/notification_bar\/public$/, () => ({ enabled: false, text: '' })],
    ['GET', /^\/api\/enterprise\/system-settings\/company_intro_[^/]+$/, () => ({ value: { content: '实验室用于验证新版界面和数字同事。' } })],
    ['GET', /^\/api\/enterprise\/external-principals$/, () => []],
    // Same four fields as backend/app/api/enterprise.py get_stats.
    ['GET', /^\/api\/enterprise\/stats$/, () => ({
      total_users: 3,
      total_agents: COLLEAGUES.length,
      running_agents: 1,
      pending_approvals: 0,
    })],
    // backend/app/api/admin.py pending-counts; every member below is active, so nothing waits.
    ['GET', /^\/api\/admin\/pending-counts$/, () => ({
      members: 0,
      digital_employees: 0,
      connections: 0,
      knowledge: 0,
      rules: 0,
    })],
    ['GET', /^\/api\/users\/?$/, () => [
      { ...user, quota_message_limit: 50, quota_messages_used: 4, quota_max_agents: 6, agents_count: COLLEAGUES.length, tokens_used_today: 12000, tokens_used_month: 480000 },
      { id: 'u-lin', username: 'lin', email: 'lin@example.com', display_name: '林小满', role: 'member', tenant_id: TENANT_ID, is_active: true, created_at: '2026-11-05T08:00:00Z', agents_count: 1, tokens_used_today: 0, tokens_used_month: 20000 },
      { id: 'u-zhou', username: 'zhou', email: 'zhou@example.com', display_name: '周远', role: 'member', tenant_id: TENANT_ID, is_active: true, created_at: '2026-11-09T08:00:00Z', agents_count: 0, tokens_used_today: 0, tokens_used_month: 0 },
    ]],
    ['GET', /^\/api\/admin\/companies$/, () => [{
      id: TENANT_ID, name: TENANT_NAME, slug: 'rocky-lab', is_active: true, user_count: 3, agent_count: COLLEAGUES.length,
      created_at: '2026-11-01T08:00:00Z',
    }]],
    ['GET', /^\/api\/admin\/metrics\/timeseries$/, () => Array.from({ length: 14 }, (_, i) => ({
      date: `2026-11-${String(16 + i).padStart(2, '0')}`,
      total_companies: 1, new_companies: 0,
      total_users: 3, new_users: i === 6 ? 1 : 0,
      total_tokens: 40000 * (i + 1), new_tokens: 40000 + (i % 4) * 9000,
    }))],
    ['GET', /^\/api\/admin\/metrics\/leaderboards$/, () => ({ top_companies: [], top_agents: [] })],
    ['GET', /^\/api\/admin\/runtime-reconciliation$/, () => []],
    ['GET', /^\/api\/runtime-terminal-boundaries$/, () => []],
  ];

  async function fulfill(route: Route) {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/')) return route.fallback();
    const method = request.method();
    for (const [m, pattern, handler] of handlers) {
      const match = url.pathname.match(pattern);
      if (m === method && match) return route.fulfill({ json: handler({ url, method, match }) });
    }
    const label = `${method} ${url.pathname}${url.search}`;
    unmocked.push(label);
    process.stderr.write(`[v3-mock] UNMOCKED ${label}  (add it to e2e/v3/mockApi.ts)\n`);
    return route.fulfill({ status: 501, json: { detail: `unmocked in e2e/v3/mockApi.ts: ${label}` } });
  }
  await page.route('**/api/**', fulfill);

  return {
    unmocked,
    paths: {
      conversation: `/agents/${assistant.id}?session_id=${SESSION_ID}#chat`,
      assistantHome: '/',
    },
  };
}
