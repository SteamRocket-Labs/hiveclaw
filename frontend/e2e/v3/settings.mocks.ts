/**
 * Extra /api mock routes for the v3 settings slice visual specs.
 * Registered AFTER mockMemberApp so matching routes are answered here and
 * everything else falls back to mockMemberApp (keeping mock.unmocked honest).
 */

import type { Page, Route } from '@playwright/test';
import { COLLEAGUES, TENANT_ID, USER_ID } from './mockApi';

export interface SettingsMockOptions {
  /** Whether /api/local-bridge/connections returns connected computers (local-s3) or empty (local-s1/s2). */
  localConnected?: boolean;
  /** Whether test123 is bound to Feishu in /api/auth/me. */
  feishuBound?: boolean;
  /** Override admin permission on /api/agents/:id/permissions. */
  canManagePermissions?: boolean;
  /** GET /api/agents/:id/company-rules returns no rules (colleague-s3-empty). */
  noCompanyRules?: boolean;
}

export async function installSettingsMocks(page: Page, options: SettingsMockOptions = {}) {
  const {
    localConnected = true,
    feishuBound = true,
    canManagePermissions = false,
    noCompanyRules = false,
  } = options;

  const meId = COLLEAGUES[0].id;
  const weeklyId = COLLEAGUES[1].id;
  const researchId = COLLEAGUES[3].id;

  const vaultRows = [
    {
      kind: 'mcp',
      id: 'vault-github',
      name: 'GitHub',
      scope: 'personal',
      configured: true,
      read_only: false,
      fields: [{ key: 'access_token', label: '' }],
      field: null,
      version: 1,
      bots: [
        { id: weeklyId, name: '周报助手' },
        { id: meId, name: '我的助理' },
      ],
      removal: { fallback: 'configuration' },
    },
    {
      kind: 'api',
      id: 'vault-feishu-cal',
      name: '飞书日历',
      scope: 'personal',
      configured: true,
      read_only: false,
      fields: [{ key: 'api_key', label: '' }],
      field: null,
      version: 1,
      bots: [{ id: meId, name: '我的助理' }],
      removal: { fallback: 'configuration' },
    },
    {
      kind: 'company_mcp',
      id: 'vault-feishu-doc',
      name: '飞书文档',
      scope: 'company',
      configured: true,
      read_only: true,
      fields: [{ key: 'access_token', label: '' }],
      field: null,
      version: null,
      bots: [],
      removal: { fallback: 'company' },
    },
    {
      kind: 'company',
      id: 'vault-sales-sheet',
      name: '销售台账（在线表格）',
      scope: 'company',
      configured: true,
      read_only: true,
      fields: [{ key: 'api_key', label: '' }],
      field: null,
      version: null,
      bots: [],
      removal: { fallback: 'company' },
    },
    {
      kind: 'bot',
      id: 'vault-industry-db',
      name: '行业数据库登录密码',
      scope: 'bot',
      configured: true,
      read_only: false,
      fields: [{ key: 'basic_password', label: '' }],
      field: 'basic_password',
      version: 1,
      bots: [{ id: researchId, name: '行业观察' }],
      removal: { fallback: 'configuration' },
    },
  ];

  const localConnections = localConnected
    ? [
        {
          id: 'conn-macbook',
          tenant_id: TENANT_ID,
          user_id: USER_ID,
          device_name: '李想的 MacBook Pro',
          client_kind: 'hive-connect',
          runtime_kind: 'claude_code',
          status: 'active',
          presence_status: 'online',
          scopes: [],
          expires_at: '2026-12-29T00:00:00Z',
        },
        {
          id: 'conn-desktop',
          tenant_id: TENANT_ID,
          user_id: USER_ID,
          device_name: '公司台式机',
          client_kind: 'hive-connect',
          // v3 fix: backend falls back to client_kind when no runtime is reported; UI must omit runtime label
          runtime_kind: 'hive-connect',
          status: 'active',
          presence_status: 'offline',
          scopes: [],
          expires_at: '2026-12-10T00:00:00Z',
        },
      ]
    : [];

  const installGuide = {
    product_name: 'Hive Connect',
    skill_repo_url: 'https://github.com/hiveclaw/hive-connect',
    skill_name: 'hive-connect',
    npm_package: '@hiveclaw/hive-connect',
    binary_name: 'hive-connect',
    install_skill_command: 'npx skills add hive-connect',
    install_cli_command: 'npm i -g @hiveclaw/hive-connect',
    login_command: 'hive-connect login',
    status_command: 'hive-connect status',
    run_command: 'hive-connect daemon install',
    user_prompt: '帮我安装 Hive Connect skill，并连接到 Hive。',
    instructions: ['1. 运行 hive-connect login', '2. 在浏览器核对配对码并确认'],
  };

  const personalGrants = [
    {
      grant_id: 'grant-1',
      resource_type: 'scope',
      resource_id: 'all',
      document_id: null,
      grantee_type: 'agent',
      grantee_id: meId,
      permission: 'read',
      requester_user_id: USER_ID,
      session_id: null,
      purpose: 'autonomous_agent',
      delegation_id: null,
      sensitivity_ceiling: 'PL2_pii',
      binding_key: 'bk-1',
      expires_at: null,
      revoked_at: null,
      revoked_by_user_id: null,
      active: true,
      metadata: {},
      created_at: '2026-11-29T00:00:00Z',
    },
    {
      grant_id: 'grant-2',
      resource_type: 'scope',
      resource_id: 'weekly-drafts',
      document_id: null,
      grantee_type: 'agent',
      grantee_id: weeklyId,
      permission: 'search',
      requester_user_id: USER_ID,
      session_id: null,
      purpose: 'autonomous_agent',
      delegation_id: null,
      sensitivity_ceiling: 'PL2_pii',
      binding_key: 'bk-2',
      expires_at: null,
      revoked_at: null,
      revoked_by_user_id: null,
      active: true,
      metadata: {},
      created_at: '2026-11-17T00:00:00Z',
    },
  ];

  const triggersByAgent: Record<string, unknown[]> = {
    [weeklyId]: [
      {
        id: 'trig-weekly-1',
        name: '每周一 9:00 写销售周报',
        display_title: '每周一 9:00 写销售周报',
        type: 'cron',
        is_enabled: true,
        config: { created_by: USER_ID, expr: '0 9 * * 1' },
      },
    ],
    [researchId]: [
      {
        id: 'trig-research-1',
        name: '每天 18:00 汇总竞品动态',
        display_title: '每天 18:00 汇总竞品动态',
        type: 'cron',
        is_enabled: true,
        config: { created_by: USER_ID, expr: '0 18 * * *' },
      },
    ],
    [meId]: [
      {
        id: 'trig-me-1',
        name: '每月 1 号提醒交报销',
        display_title: '每月 1 号提醒交报销',
        type: 'cron',
        is_enabled: false,
        config: { created_by: USER_ID, expr: '0 9 1 * *' },
      },
    ],
  };

  type Handler = (ctx: { url: URL; method: string; match: RegExpMatchArray }) => unknown;
  const handlers: Array<[string, RegExp, Handler]> = [
    ['GET', /^\/api\/vault$/, () => vaultRows],
    ['GET', /^\/api\/local-bridge\/connections$/, () => ({ connections: localConnections })],
    ['GET', /^\/api\/local-bridge\/install-guide$/, () => installGuide],
    ['POST', /^\/api\/local-bridge\/pairings\/[^/]+\/approve$/, () => ({ status: 'approved' })],
    ['POST', /^\/api\/local-bridge\/pairings\/[^/]+\/reject$/, () => ({ status: 'rejected' })],
    ['GET', /^\/api\/knowledge\/personal\/grants$/, () => ({ grants: personalGrants })],
    ['GET', /^\/api\/org\/users$/, () => [
      { id: USER_ID, username: 'test123', display_name: 'test123' },
      { id: 'u-lin', username: 'lin', display_name: '林小满' },
    ]],
    ['GET', /^\/api\/agents\/([^/]+)\/triggers$/, ({ match }) => triggersByAgent[match[1]] ?? []],
    ['GET', /^\/api\/agents\/([^/]+)\/extensions$/, () => ({
      skills: [
        { id: 'sk-1', name: '读销售台账', source: 'internal', status: 'active' },
        { id: 'sk-2', name: '按你的格式写周报', source: 'workspace', status: 'active', folder_name: 'weekly-format' },
        { id: 'sk-3', name: '做图表', source: 'internal', status: 'active' },
      ],
      mcp_servers: [
        { id: 'mcp-1', name: '飞书文档', status: 'connected', enabled: true, tool_count: 5, default_tool_mode: 'auto', always_load: false },
        { id: 'mcp-2', name: '销售台账（在线表格）', status: 'connected', enabled: true, tool_count: 3, default_tool_mode: 'auto', always_load: false },
        { id: 'mcp-3', name: 'GitHub', status: 'connected', enabled: true, tool_count: 8, default_tool_mode: 'auto', always_load: false },
      ],
    })],
    ['GET', /^\/api\/agents\/([^/]+)\/subagents$/, () => ({
      subagents: [
        { name: '数据核对', scope: 'agent', type: 'explorer', description: '复核数字', allowed_tools: [] },
        { name: '行业观察', scope: 'tenant', type: 'explorer', description: '查竞品动态', allowed_tools: [] },
      ],
      evolution_auto_approve: false,
    })],
    ['GET', /^\/api\/agents\/([^/]+)\/files\/?$/, () => [
      { name: '销售台账', path: 'workspace/销售台账', is_dir: true, size: 0 },
      { name: '周报草稿', path: 'workspace/周报草稿', is_dir: true, size: 0 },
      { name: '本周销售周报.md', path: 'workspace/本周销售周报.md', is_dir: false, size: 9200 },
    ]],
    ['GET', /^\/api\/agents\/([^/]+)\/tasks\/?$/, ({ match }) => [
      {
        id: 'task-1',
        agent_id: match[1],
        title: '写本周销售周报',
        status: 'done',
        runtime_summary: '已完成并交付周报文档',
        created_at: '2026-11-29T09:25:00Z',
        completed_at: '2026-11-29T09:33:00Z',
      },
      {
        id: 'task-2',
        agent_id: match[1],
        title: '复核环比数字',
        status: 'done',
        runtime_summary: '8 项关键指标核对通过',
        created_at: '2026-11-29T09:31:00Z',
        completed_at: '2026-11-29T09:32:40Z',
      },
      {
        id: 'task-3',
        agent_id: match[1],
        title: '读 11 月回款表',
        status: 'failed',
        last_error: '在线表格一直没有回应 · 没有改动数据',
        created_at: '2026-11-24T14:00:00Z',
      },
      {
        id: 'task-4',
        agent_id: match[1],
        title: '写上周销售周报',
        status: 'done',
        runtime_summary: '定时任务执行完成',
        created_at: '2026-11-24T09:00:00Z',
        completed_at: '2026-11-24T09:06:02Z',
      },
    ]],
    ['GET', /^\/api\/enterprise\/memory\/agents\/([^/]+)\/my-entries$/, ({ match }) =>
      match[1] === meId
        ? [
            { id: 'mem-me-1', content: '你在市场部，报销走部门预算' },
            { id: 'mem-me-2', content: '发邮件前先给我看一眼草稿' },
          ]
        : [
            { id: 'mem-1', content: '周报用表格，一页以内' },
            { id: 'mem-2', content: '标题写日期区间，比如 11/16–11/22' },
            { id: 'mem-3', content: '环比和去年同期都要算' },
          ],
    ],
    ['GET', /^\/api\/agents\/([^/]+)\/autonomy\/action-policy$/, () => ({
      schema: 'hive.owner_action_policy.v1',
      actions: {
        'tool.external_effect': 'confirm_first',
        'tool.local_read': 'full_authority',
        'tool.local_write': 'confirm_first',
      },
      version: 1,
      revision_id: null,
      content_hash: 'h',
      source: 'default',
      valid: true,
      error_code: null,
      can_manage: true,
    })],
    // v3 w4: the work this colleague handed to other colleagues (GET /agents/{id}/runtime-tasks?task_type=delegation, the rows
    // autonomy_overview.build_runtime_task_view sends), which 它做过什么 counts.
    ['GET', /^\/api\/agents\/([^/]+)\/runtime-tasks$/, () => [
      {
        task_id: 'a1b2c3d4000040008000000000000061', task_type: 'delegation', status: 'completed',
        display_summary: '8 项关键指标核对通过', attention_reason: null, created_at: '2026-11-29T09:31:00+00:00',
        started_at: '2026-11-29T09:31:02+00:00', completed_at: '2026-11-29T09:32:40+00:00', artifact: null,
      },
    ]],
    ['GET', /^\/api\/agents\/([^/]+)\/approvals$/, () => []],
    // Same shape GET /agents/{id}/company-rules returns: name + one line, read only.
    ['GET', /^\/api\/agents\/([^/]+)\/company-rules$/, () => (noCompanyRules ? [] : [
      { name: '对外发送的操作', description: '发到公司以外的消息、文件和命令要先经过批准。' },
      { name: '外发内容不能有身份证号、银行卡号', description: '命中时会拦下操作。' },
      { name: '写报告前先核对口径', description: '命中时要先经过确认。只有审阅过的报告才能保存。' },
    ])],
    ['PUT', /^\/api\/agents\/([^/]+)\/permissions$/, () => ({ ok: true })],
  ];

  await page.route('**/api/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/')) return route.fallback();
    const method = request.method();

    if (method === 'GET' && url.pathname === '/api/auth/me' && feishuBound) {
      return route.fallback();
    }

    if (method === 'GET' && /^\/api\/agents\/[^/]+\/permissions$/.test(url.pathname) && canManagePermissions) {
      return route.fulfill({
        json: {
          scope_type: 'user',
          access_level: 'manage',
          is_owner: true,
          can_manage_permissions: true,
        },
      });
    }

    for (const [m, pattern, handler] of handlers) {
      const match = url.pathname.match(pattern);
      if (m === method && match) {
        return route.fulfill({ json: handler({ url, method, match }) });
      }
    }
    return route.fallback();
  });
}
