/**
 * Extra /api mock routes for the v3 Company Console (admin slice) visual spec.
 * Registered AFTER mockMemberApp so Playwright LIFO routing lets these handlers
 * fulfill admin console endpoints and route.fallback() everything else to mockApi.ts.
 */
import type { Page, Route } from '@playwright/test';
import { COLLEAGUES, TENANT_ID, USER_ID } from './mockApi';

const ADMIN_USERS = [
  {
    id: 'u-sun',
    username: 'sunyue',
    email: 'sunyue@qinghe.test',
    display_name: '孙悦',
    role: 'member',
    tenant_id: TENANT_ID,
    is_active: false,
    agents_count: 2,
    tokens_used_today: 0,
    tokens_used_month: 412500,
    tokens_used_total: 1200000,
    source: 'feishu',
    created_at: '2026-09-12T08:00:00Z',
  },
  {
    id: USER_ID,
    username: 'wangmin',
    email: 'wangmin@qinghe.test',
    display_name: '王敏',
    role: 'org_admin',
    tenant_id: TENANT_ID,
    is_active: true,
    agents_count: 2,
    tokens_used_today: 18000,
    tokens_used_month: 620000,
    tokens_used_total: 2400000,
    source: 'feishu',
    created_at: '2026-08-01T08:00:00Z',
  },
  {
    id: 'u-li',
    username: 'lixiang',
    email: 'lixiang@qinghe.test',
    display_name: '李想',
    role: 'member',
    tenant_id: TENANT_ID,
    is_active: true,
    agents_count: 1,
    tokens_used_today: 9400,
    tokens_used_month: 234000,
    tokens_used_total: 890000,
    source: 'feishu',
    created_at: '2026-10-03T08:00:00Z',
  },
  {
    id: 'u-chen',
    username: 'chenzhou',
    email: 'chenzhou@qinghe.test',
    display_name: '陈舟',
    role: 'member',
    tenant_id: TENANT_ID,
    is_active: true,
    agents_count: 1,
    tokens_used_today: 4200,
    tokens_used_month: 164100,
    tokens_used_total: 610000,
    source: 'feishu',
    created_at: '2026-10-10T08:00:00Z',
  },
  {
    id: 'u-zhao',
    username: 'zhaoyi',
    email: 'zhaoyi@qinghe.test',
    display_name: '赵一',
    role: 'member',
    tenant_id: TENANT_ID,
    is_active: true,
    agents_count: 0,
    tokens_used_today: 1200,
    tokens_used_month: 52000,
    tokens_used_total: 180000,
    source: 'registered',
    created_at: '2026-11-01T08:00:00Z',
  },
];

const LLM_MODELS = [
  {
    id: 'model-minimax',
    provider: 'minimax',
    model: 'MiniMax-M3',
    label: 'MiniMax M3',
    enabled: true,
    is_default: true,
    default_is_explicit: true,
    supports_vision: true,
    base_url: 'https://api.minimaxi.com/v1',
  },
  {
    id: 'model-kimi',
    provider: 'kimi',
    model: 'kimi-k2',
    label: 'Kimi K2',
    enabled: true,
    is_default: false,
    supports_vision: false,
    base_url: 'https://api.moonshot.cn/v1',
  },
  {
    id: 'model-deepseek',
    provider: 'deepseek',
    model: 'deepseek-v3',
    label: 'DeepSeek V3',
    enabled: false,
    is_default: false,
    supports_vision: false,
    base_url: 'https://api.deepseek.com',
  },
];

const ADMIN_AGENTS = [
  {
    tenant_id: TENANT_ID,
    id: COLLEAGUES[1].id,
    name: '周报助手',
    role_description: '每周五整理团队销售周报',
    status: 'idle',
    creator_id: 'u-li',
    owner_user_id: 'u-li',
    deactivated_at: null,
    primary_model_id: null,
    tokens_used_today: 8400,
    tokens_used_month: 234000,
    agent_type: 'native',
    created_at: '2026-10-12T08:00:00Z',
  },
  {
    tenant_id: TENANT_ID,
    id: COLLEAGUES[2].id,
    name: '数据核对',
    role_description: '对账、查口径、核对报表里的数字',
    status: 'running',
    creator_id: USER_ID,
    owner_user_id: USER_ID,
    deactivated_at: null,
    primary_model_id: 'model-minimax',
    tokens_used_today: 31200,
    tokens_used_month: 1128000,
    agent_type: 'native',
    created_at: '2026-09-18T08:00:00Z',
  },
  {
    tenant_id: TENANT_ID,
    id: COLLEAGUES[3].id,
    name: '行业观察',
    role_description: '每天看一遍行业新闻，挑出和你有关的',
    status: 'idle',
    creator_id: 'u-chen',
    owner_user_id: 'u-chen',
    deactivated_at: null,
    primary_model_id: 'model-kimi',
    tokens_used_today: 6100,
    tokens_used_month: 641000,
    agent_type: 'native',
    created_at: '2026-10-20T08:00:00Z',
  },
  {
    tenant_id: TENANT_ID,
    id: '7e57a9e7-0000-4000-8000-000000000019',
    name: '旧版报价助手',
    role_description: '历史报价模板整理',
    status: 'stopped',
    creator_id: 'u-zhao',
    owner_user_id: 'u-zhao',
    deactivated_at: '2026-11-28T03:40:00Z',
    primary_model_id: 'model-minimax',
    tokens_used_today: 0,
    tokens_used_month: 0,
    agent_type: 'native',
    created_at: '2026-08-15T08:00:00Z',
  },
];

const KNOWLEDGE_PROPOSALS = [
  {
    proposal_id: 'prop-reimb',
    title: '报销流程（市场部）',
    status: 'submitted',
    kind: 'personal_promotion',
    namespace: 'company/operations',
    sensitivity: 'PL1_public',
    risk_level: 'normal',
    reason: '新人报销老出错，按这份做能少走弯路',
    created_by: 'company_member',
    state_version: 1,
    materialization_required: false,
    materialized: true,
    updated_at: '2026-11-29T10:06:00Z',
    proposed_content_hash: 'sha256-reimb',
    source_refs_json: ['personal://reimb-v1'],
    proposed_patch_json: {
      markdown: '1. 在飞书「报销」里提单，预算科目选「市场部 · 活动」。\n2. 发票抬头写公司全称，税号在《报销制度 2026》第 2 节。\n3. 附活动照片或合同，金额超过 5,000 元要部门负责人先批。\n4. 每月 25 日前提交，财务次月 5 日打款。',
    },
  },
  {
    proposal_id: 'prop-price',
    title: '2026Q4 价格表',
    status: 'submitted',
    kind: 'personal_promotion',
    namespace: 'company/policies',
    sensitivity: 'PL1_public',
    risk_level: 'normal',
    reason: '发布后旧的《2026Q3 价格表》自动下线',
    created_by: 'company_member',
    state_version: 1,
    materialization_required: false,
    materialized: true,
    updated_at: '2026-11-28T16:40:00Z',
    proposed_content_hash: 'sha256-price',
    source_refs_json: ['personal://price-q4'],
    proposed_patch_json: {
      markdown: '2026Q4 标准产品报价清单。',
    },
  },
];

export async function installAdminMocks(page: Page): Promise<void> {
  type Handler = (ctx: { url: URL; method: string; match: RegExpMatchArray; body: unknown }) => unknown;

  let inviteCodeJoinEnabled = true;
  const automaticChecks = [
    {
      id: 'chk-1',
      name: '对外报价邮件提醒',
      event: 'PreToolUse',
      description: 'send_email 命中规则时请求确认。带报价附件外发前请确认收件人。',
      status: 'pending_approval',
      created_by: { id: 'u-li', name: '李想' },
      created_at: '2026-11-28T10:20:00Z',
    },
    {
      id: 'chk-2',
      name: '公开外链上传拦截',
      event: 'PreToolUse',
      description: 'public_upload 命中规则时拦下操作。内部文件禁止上传到公开链接。',
      status: 'approved',
      created_by: { id: USER_ID, name: '王敏' },
      created_at: '2026-11-25T09:00:00Z',
    },
    {
      id: 'chk-3',
      name: '批量改写客户表复核',
      event: 'PreToolUse',
      description: 'crm_bulk_update 命中规则时请求确认。',
      status: 'disabled',
      created_by: { id: 'u-chen', name: '陈舟' },
      created_at: '2026-11-20T14:10:00Z',
    },
  ];

  const handlers: Array<[string, RegExp, Handler]> = [
    ['GET', /^\/api\/admin\/pending-counts$/, () => ({
      members: 1,
      digital_employees: 1,
      connections: 2,
      knowledge: 2,
      rules: 1 + automaticChecks.filter((c) => c.status === 'pending_approval').length,
    })],
    ['GET', /^\/api\/enterprise\/stats$/, () => ({
      total_users: 86,
      total_agents: ADMIN_AGENTS.length,
      running_agents: 3,
      pending_approvals: 1,
    })],
    ['GET', /^\/api\/enterprise\/login-settings$/, () => ({
      invite_code_join_enabled: inviteCodeJoinEnabled,
    })],
    ['PUT', /^\/api\/enterprise\/login-settings$/, ({ body }) => {
      if (body && typeof body === 'object' && 'invite_code_join_enabled' in body) {
        inviteCodeJoinEnabled = Boolean((body as { invite_code_join_enabled: boolean }).invite_code_join_enabled);
      }
      return { invite_code_join_enabled: inviteCodeJoinEnabled };
    }],
    ['GET', /^\/api\/enterprise\/automatic-checks$/, () => automaticChecks],
    ['POST', /^\/api\/enterprise\/automatic-checks\/([^/]+)\/(approve|disable)$/, ({ match }) => {
      const target = automaticChecks.find((c) => c.id === match[1]);
      if (target) {
        target.status = match[2] === 'approve' ? 'approved' : 'disabled';
      }
      return target ?? { id: match[1], status: match[2] === 'approve' ? 'approved' : 'disabled' };
    }],
    ['GET', /^\/api\/users\/?$/, () => ADMIN_USERS],
    ['GET', /^\/api\/users\/[^/]+\/offboarding-preview$/, ({ match }) => {
      const uid = match[0].split('/')[3];
      return {
        user_id: uid,
        successor_user_id: 'u-chen',
        display_name: '孙悦',
        is_active: false,
        owned_agents: [
          { id: 'a-contract', name: '合同助手', status: 'idle', agent_class: 'native' },
          { id: 'a-crm', name: '客户跟进', status: 'idle', agent_class: 'native' },
        ],
        handover: {
          knowledge: [
            { id: 'k-1', title: '客户 A 报价单与合同模板' },
            { id: 'k-2', title: '2026Q4 华东客户跟进台账' },
          ],
          work: [
            { id: 'w-1', title: '给客户 B 发报价邮件（发没发出去不确定，交接后由陈舟确认）' },
          ],
          triggers: [
            { id: 't-1', name: '每周五汇总客户回款提醒' },
          ],
        },
        eligible_successors: [
          { id: 'u-chen', display_name: '陈舟', email: 'chenzhou@qinghe.test', role: 'member' },
          { id: USER_ID, display_name: '王敏', email: 'wangmin@qinghe.test', role: 'org_admin' },
        ],
        default_successor_id: 'u-chen',
        revocations: {
          agent_permissions: 3,
          resource_permissions: 2,
          knowledge_grants: 1,
          refresh_tokens: 2,
          external_principals: 1,
          local_bridge_connections: 1,
          runtime_tasks: 1,
          pending_approvals: 0,
        },
        blockers: [],
      };
    }],
    ['GET', /^\/api\/enterprise\/oidc-config$/, () => ({ configured: false })],
    ['GET', /^\/api\/enterprise\/invitation-codes$/, () => ({ items: [], total: 0, page: 1, page_size: 20 })],
    ['GET', /^\/api\/enterprise\/org\/departments$/, () => [
      { id: 'd-sales', name: '销售部', parent_id: null, member_count: 24 },
      { id: 'd-mkt', name: '市场部', parent_id: null, member_count: 12 },
      { id: 'd-eng', name: '研发部', parent_id: null, member_count: 31 },
    ]],
    ['GET', /^\/api\/enterprise\/org\/members$/, () => []],
    ['GET', /^\/api\/agents\/?$/, () => ADMIN_AGENTS],
    ['GET', /^\/api\/agents\/system\/hr$/, () => ({ id: 'hr-sys', name: '__system_hr__', status: 'running' })],
    ['GET', /^\/api\/agents\/retirement-pending$/, () => [
      {
        id: '7e57a9e7-0000-4000-8000-000000000019',
        name: '旧版报价助手',
        remote_work_count: 1,
        local_work_count: 0,
        external_execution: 'unknown',
      },
    ]],
    ['GET', /^\/api\/agents\/[^/]+\/permissions$/, ({ url }) => {
      if (url.pathname.includes(COLLEAGUES[1].id)) {
        return { scope_type: 'user', scope_names: [{ id: 'u-li', name: '李想' }], access_level: 'manage' };
      }
      if (url.pathname.includes(COLLEAGUES[3].id)) {
        return { scope_type: 'department', scope_names: [], access_level: 'use' };
      }
      return { scope_type: 'company', scope_names: [], access_level: 'use' };
    }],
    ['GET', /^\/api\/enterprise\/llm-models$/, () => LLM_MODELS],
    ['GET', /^\/api\/enterprise\/llm-providers$/, () => []],
    ['GET', /^\/api\/enterprise\/tenant-quotas$/, () => ({
      default_tokens_per_day: 500000,
      default_tokens_per_month: 10000000,
      default_max_triggers: 20,
      min_poll_interval_floor: 5,
      max_webhook_rate_ceiling: 5,
    })],
    ['GET', /^\/api\/enterprise\/mcp-servers$/, () => [
      { id: 'mcp-1', name: '飞书文档', server_key: 'feishu-docs', status: 'connected', auth_status: 'configured', transport: 'http', tool_count: 6, agent_count: 4, agents: [] },
      { id: 'mcp-2', name: '销售台账（在线表格）', server_key: 'sales-sheet', status: 'connected', auth_status: 'configured', transport: 'http', tool_count: 4, agent_count: 3, agents: [] },
      { id: 'mcp-3', name: '企业邮箱', server_key: 'corp-mail', status: 'needs_auth', auth_status: 'expired', transport: 'http', tool_count: 3, agent_count: 3, agents: [] },
      { id: 'mcp-4', name: 'GitHub', server_key: 'github', status: 'disabled', auth_status: 'none', transport: 'http', tool_count: 12, agent_count: 2, agents: [] },
      { id: 'mcp-5', name: 'Notion', server_key: 'notion', status: 'pending_review', auth_status: 'none', transport: 'http', tool_count: 5, agent_count: 0, agents: [] },
    ]],
    ['GET', /^\/api\/enterprise\/external-capabilities\/reviews$/, () => [
      { id: 'rev-1', source_format: 'mcp', source_uri: 'https://mcp.notion.so', normalized_name: 'Notion（成员自己的账号）', status: 'review_required' },
      { id: 'rev-2', source_format: 'plugin', source_uri: 'https://github.com/org/finance-pack', normalized_name: '扩展包：财务报表', status: 'review_required' },
    ]],
    ['GET', /^\/api\/enterprise\/external-capabilities\/catalog$/, () => []],
    ['GET', /^\/api\/enterprise\/external-capabilities\/marketplace-sources$/, () => []],
    ['GET', /^\/api\/enterprise\/external-capabilities\/marketplace-entries$/, () => []],
    ['GET', /^\/api\/enterprise\/tools$/, () => []],
    ['GET', /^\/api\/enterprise\/capabilities\/definitions$/, () => []],
    ['GET', /^\/api\/enterprise\/capabilities$/, () => []],
    ['GET', /^\/api\/tools\/global$/, () => []],
    ['GET', /^\/api\/tools\/catalog$/, () => []],
    ['GET', /^\/api\/tools\/?$/, () => []],
    ['GET', /^\/api\/custom-api-connectors\/?$/, () => []],
    ['GET', /^\/api\/knowledge\/company\/proposals$/, () => ({ proposals: KNOWLEDGE_PROPOSALS })],
    ['GET', /^\/api\/knowledge\/company\/proposals\/([^/]+)$/, ({ match }) =>
      KNOWLEDGE_PROPOSALS.find((p) => p.proposal_id === match[1]) ?? KNOWLEDGE_PROPOSALS[0],
    ],
    ['GET', /^\/api\/knowledge\/company\/proposals\/([^/]+)\/analysis$/, () => ({
      job: { id: 'ana-1', status: 'completed', error_code: null, can_retry: false, model_execution: 'succeeded' },
      override: null,
      can_override: false,
      candidate_hash: 'sha256-reimb',
      candidate: {
        entities: [],
        assertions: [],
        links: [],
        covered_source_refs: ['personal://reimb-v1'],
        unresolved_conflicts: [],
        resolved_conflicts: [],
        duplicate_candidates: [],
        unresolved_questions: [],
      },
    })],
    ['GET', /^\/api\/knowledge\/company\/promotion-intakes$/, () => ({ intakes: [] })],
    ['GET', /^\/api\/knowledge\/company\/publications$/, () => ({
      publications: [
        { publication_id: 'pub-1', document_id: 'doc-1', title: '报销制度 2026', status: 'active', version: 3, namespace: 'company/policies', sensitivity: 'PL1_public', valid_from: '2026-11-02T00:00:00Z', valid_until: null, available_action: 'retire' },
        { publication_id: 'pub-2', document_id: 'doc-2', title: '品牌规范', status: 'active', version: 3, namespace: 'company/general', sensitivity: 'PL1_public', valid_from: '2026-10-30T00:00:00Z', valid_until: null, available_action: 'retire' },
      ],
    })],
    ['GET', /^\/api\/knowledge\/company\/ontology\/status$/, () => null],
    ['GET', /^\/api\/enterprise\/approvals$/, () => [
      {
        id: 'app-1',
        action_type: 'workspace.command.escalation',
        agent_id: COLLEAGUES[1].id,
        agent_name: '周报助手',
        created_at: '2026-11-29T09:15:00Z',
        status: 'pending',
        details: { reason: '给客户发带附件的报价邮件需要部门负责人确认' },
      },
    ]],
    ['GET', /^\/api\/guard-policies$/, () => ({
      id: 'gp-1',
      tenant_id: TENANT_ID,
      version: 3,
      zone_guard: { tool_rules: [] },
      egress_guard: {
        tool_rules: [
          {
            rule_id: 'control_plane_default',
            tools: ['*'],
            decision: 'require_approval',
            reason: 'Company approval is required for outbound actions',
          },
        ],
      },
    })],
    ['GET', /^\/api\/enterprise\/memory\/config$/, () => ({
      summary_model_id: 'model-minimax',
      rerank_model_id: null,
      compress_threshold: 82,
      keep_recent: 10,
      extract_to_viking: false,
    })],
    ['GET', /^\/api\/enterprise\/audit-logs$/, () => [
      {
        id: 'log-1',
        user_id: USER_ID,
        action: 'user:offboarded',
        created_at: '2026-11-29T14:20:00Z',
        details: { target_user_id: 'u-sun', successor_user_id: 'u-chen', status: 'completed' },
      },
      {
        id: 'log-2',
        user_id: 'u-li',
        agent_id: COLLEAGUES[1].id,
        agent_name: '周报助手',
        action: 'agent:handover',
        created_at: '2026-11-29T10:31:00Z',
        details: { status: 'completed' },
      },
      {
        id: 'log-3',
        user_id: USER_ID,
        agent_id: '7e57a9e7-0000-4000-8000-000000000019',
        agent_name: '旧版报价助手',
        action: 'agent:retirement_requested',
        created_at: '2026-11-28T11:40:00Z',
        details: { status: 'completed' },
      },
    ]],
    ['GET', /^\/api\/enterprise\/audit$/, () => ({
      items: [
        {
          id: 'sec-1',
          event_type: 'llm_model.test_completed',
          severity: 'info',
          actor_type: 'user',
          actor_id: USER_ID,
          tenant_id: TENANT_ID,
          resource_type: 'llm_model',
          resource_id: 'model-minimax',
          action: 'test_llm_model_completed',
          details: { provider: 'minimax', model: 'MiniMax-M3', success: true },
          created_at: '2026-11-29T09:58:00Z',
        },
      ],
      total: 1,
      page: 1,
      page_size: 200,
    })],
    ['GET', /^\/api\/tenants\/[^/]+$/, () => ({
      id: TENANT_ID,
      name: 'rocky的实验室',
      slug: 'rocky-lab',
      timezone: 'Asia/Shanghai',
      is_active: true,
    })],
    ['GET', /^\/api\/enterprise\/storage-retention$/, () => ({
      policy: { enabled: true, retention_days: 90, version: 1, source: 'company_admin' },
      capacity: { status: 'available', scope: 'shared_agent_volume', total_bytes: 50 * 2 ** 30, used_bytes: 12 * 2 ** 30, free_bytes: 38 * 2 ** 30 },
      applies_to: 'unreferenced_chat_artifact_snapshots_and_orphan_office_previews',
      effective_on: 'next_maintenance_pass',
    })],
    ['GET', /^\/api\/enterprise\/legacy-company-files\/status$/, () => ({
      available: false,
      file_count: 0,
      total_bytes: 0,
      excluded_symlink_count: 0,
      read_only: true,
      retired: true,
      surface_kind: 'legacy_company_files_quarantine',
      company_kb_available: false,
      agent_consumable: false,
    })],
  ];

  await page.route('**/api/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/')) return route.fallback();
    const method = request.method();
    for (const [m, pattern, handler] of handlers) {
      const match = url.pathname.match(pattern);
      if (m === method && match) {
        let body: unknown = null;
        if (method !== 'GET' && method !== 'HEAD') {
          try {
            body = request.postDataJSON();
          } catch {
            body = null;
          }
        }
        return route.fulfill({ json: handler({ url, method, match, body }) });
      }
    }
    return route.fallback();
  });
}
