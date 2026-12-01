/**
 * V3W2-WORDS visual & copy verification screenshots at 1440x900 (desktop) and 390x844 (mobile),
 * saved into /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w2-words/.
 *
 * Covers every screen modified in slice v3w2-words with realistic run-50 data shapes:
 *   colleague-s1 (built-in skills & built-in helpers), colleague-s2 (usage unit & limit),
 *   colleague-s3-boundaries (expanded owner action boundaries), library-s2 (degraded doc),
 *   library-s4-empty (no-search empty state), admin-s1 (active vs total member counts),
 *   admin-s3 (1440 table fit & 1-line duty clamp), admin-s4 (My Assistant + model display),
 *   admin-s5 (connection tabs & card copy), admin-connection-queue (collapsed add form + localized enums),
 *   admin-s6-empty (review queue empty state), admin-s9 (system actor + localized audit codes),
 *   admin-company-info (Chinese placeholder).
 *
 * Run from frontend/:
 *   V3_PORT=3123 npx playwright test -c playwright.v3.config.ts e2e/v3/w2-words.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp, TENANT_ID, USER_ID } from './mockApi';
import { installAdminMocks } from './admin.mocks';
import { installSettingsMocks } from './settings.mocks';
import { mockLibraryApi } from './library.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w2-words';
const WEEKLY_ID = COLLEAGUES[1].id;

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

type StateSpec = {
  id: string;
  path: string;
  admin?: boolean;
  platformAdmin?: boolean;
  setupMocks: (page: Page) => Promise<void>;
  ready: (page: Page, viewportName: 'desktop' | 'mobile') => Promise<void>;
};

const STATES: StateSpec[] = [
  {
    id: 'colleague-s1',
    path: `/agents/${WEEKLY_ID}/settings/abilities`,
    setupMocks: async (page) => {
      await installSettingsMocks(page);
      // Shapes the backend sends (backend/app/services/mcp_server_service.py:228-275): workspace skills carry
      // id = name = the SKILL.md frontmatter name, source 'workspace', status 'available', folder_name and no description;
      // installed skills carry id = normalized key and source = install kind (clawhub_skill, external_skill_url, platform_skill).
      await page.route(/^.*\/api\/agents\/[^/]+\/extensions(\?.*)?$/, (route) =>
        route.fulfill({
          json: {
            skills: [
              { id: 'DingTalk Integration', name: 'DingTalk Integration', folder_name: 'dingtalk-integration', source: 'workspace', status: 'available' },
              { id: 'Email Guide', name: 'Email Guide', folder_name: 'email-guide', source: 'workspace', status: 'available' },
              { id: 'Feishu Integration', name: 'Feishu Integration', folder_name: 'feishu-integration', source: 'workspace', status: 'available' },
              { id: 'MCP Tool Installer', name: 'MCP Tool Installer', folder_name: 'mcp-installer', source: 'workspace', status: 'available' },
              { id: '按你的格式写周报', name: '按你的格式写周报', folder_name: 'weekly-format', source: 'workspace', status: 'available' },
              // A person renamed the shipped email skill in place: keeps the name they typed.
              { id: 'Quarterly Mail Playbook', name: 'Quarterly Mail Playbook', folder_name: 'email-guide', source: 'workspace', status: 'available' },
              // A ClawHub install whose key equals a shipped id: not the platform's skill.
              { id: 'skill-creator', name: 'skill-creator', source: 'clawhub_skill', status: 'installed' },
            ],
            mcp_servers: [
              { id: 'mcp-1', name: '飞书文档', status: 'connected', enabled: true, tool_count: 5, default_tool_mode: 'auto', always_load: false },
            ],
          },
        }),
      );
      await page.route(/^.*\/api\/agents\/[^/]+\/subagents(\?.*)?$/, (route) =>
        route.fulfill({
          json: {
            subagents: [
              { name: 'critic', scope: 'builtin', type: 'critic', description: 'Critique plans and verify evidence before responding.', allowed_tools: [] },
              { name: 'explorer', scope: 'builtin', type: 'explorer', description: 'Fast read-only agent specialized for exploring codebases.', allowed_tools: [] },
              { name: 'general-purpose', scope: 'builtin', type: 'general-purpose', description: 'General-purpose agent for researching complex questions.', allowed_tools: [] },
              { name: '数据核对', scope: 'agent', type: 'explorer', description: '复核报表数字', allowed_tools: [] },
            ],
            evolution_auto_approve: false,
          },
        }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '它能用什么' })).toBeVisible();
      await expect(page.getByText('钉钉协作').first()).toBeVisible();
      await expect(page.getByText('邮件收发').first()).toBeVisible();
      await expect(page.getByText('按你的格式写周报').first()).toBeVisible();
      await expect(page.getByText('Quarterly Mail Playbook').first()).toBeVisible();
      await expect(page.getByText('skill-creator').first()).toBeVisible();
      await expect(page.getByText('从 ClawHub 安装').first()).toBeVisible();
      await expect(page.getByText('clawhub_skill')).toHaveCount(0);
      await expect(page.getByText('核查助手').first()).toBeVisible();
      await expect(page.getByText('DingTalk Integration')).toHaveCount(0);
      await expect(page.getByText('Fast read-only agent')).toHaveCount(0);
    },
  },
  {
    id: 'colleague-s2',
    path: `/agents/${WEEKLY_ID}/settings/history`,
    setupMocks: async (page) => {
      await installSettingsMocks(page);
      // GET /auth/me returns UserOut, which carries the member's own monthly cap (schemas.py:57-58). The app boots from the
      // token alone and reads the user from this call, so the override is a route (mockApi.ts is controller-owned).
      await page.route(/^.*\/api\/auth\/me$/, (route) =>
        route.fulfill({
          json: {
            id: USER_ID,
            username: 'test123',
            email: 'test123@example.com',
            display_name: 'test123',
            role: 'member',
            tenant_id: TENANT_ID,
            is_active: true,
            quota_tokens_per_month: 20_000_000,
            created_at: '2026-11-01T08:00:00Z',
          },
        }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '它做过什么' })).toBeVisible();
      await expect(page.getByText(/文本单位/)).toHaveCount(0);
      await expect(page.getByText(/9\.6万/)).toBeVisible();
      await expect(page.getByText('按读写文本量计')).toBeVisible();
      await expect(page.getByText('你的本月额度上限 2000万（你发起的所有工作合计）')).toBeVisible();
      await expect(page.getByText(/没有设上限/)).toHaveCount(0);
      await expect(page.getByText(/\d[KM]\b/)).toHaveCount(0);
    },
  },
  {
    id: 'colleague-s3-boundaries',
    path: `/agents/${WEEKLY_ID}/settings/rules`,
    setupMocks: async (page) => {
      await installSettingsMocks(page);
      await page.route(/^.*\/api\/agents\/[^/]+\/autonomy\/action-policy\/history(\?.*)?$/, (route) =>
        route.fulfill({ json: { items: [] } }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '规则' })).toBeVisible();
      await page.getByRole('button', { name: '调整边界' }).click();
      await expect(page.getByText('动作边界')).toBeVisible();
      // v3 w2 repair (minor 8): the rules list and the boundary editor name the same action the same way, so it shows twice.
      await expect(page.getByText('查看内部资料')).toHaveCount(2);
      await expect(page.getByText('External actions')).toHaveCount(0);
      await expect(page.getByText('Ask first')).toHaveCount(0);
      await expect(page.getByText('Do directly')).toHaveCount(0);
    },
  },
  {
    id: 'library-s2',
    path: '/knowledge?tab=mine',
    setupMocks: async (page) => {
      await mockLibraryApi(page, 'default');
      await page.route(/^.*\/api\/knowledge\/personal\/documents(\?.*)?$/, (route) =>
        route.fulfill({
          json: {
            documents: [
              {
                document_id: 'doc-degraded',
                title: '市场部 Q4 客户资料.pdf',
                source_type: 'upload',
                status: 'degraded',
                sensitivity: 'PL2_pii',
                chunk_count: 1,
                created_at: '2026-11-29T08:00:00Z',
                updated_at: '2026-11-29T08:00:00Z',
              },
              {
                document_id: 'doc-ready',
                title: '报销流程（市场部）',
                source_type: 'note',
                status: 'ready',
                sensitivity: 'PL1_public',
                chunk_count: 4,
                created_at: '2026-11-28T08:00:00Z',
                updated_at: '2026-11-28T08:00:00Z',
              },
            ],
          },
        }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '我的资料' })).toBeVisible();
      await expect(page.getByText('市场部 Q4 客户资料.pdf')).toBeVisible();
      await expect(page.getByText(/可搜索，未整理关联/)).toBeVisible();
      await expect(page.getByText(/1 段落/)).toHaveCount(0);
      await expect(page.getByText(/部分索引/)).toHaveCount(0);
    },
  },
  {
    id: 'library-s4-empty',
    path: '/knowledge?tab=company',
    setupMocks: async (page) => {
      await mockLibraryApi(page, 'default');
      await page.route(/^.*\/api\/knowledge\/company\/documents(\?.*)?$/, (route) =>
        route.fulfill({ json: { documents: [] } }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司知识', exact: true })).toBeVisible();
      await expect(page.getByText(/还没有向你开放的公司知识/)).toBeVisible();
      await expect(page.getByText(/匹配此次搜索/)).toHaveCount(0);
    },
  },
  {
    id: 'admin-s1',
    path: '/enterprise/users',
    admin: true,
    setupMocks: async (page) => {
      await installAdminMocks(page);
      await page.route(/^.*\/api\/enterprise\/stats(\?.*)?$/, (route) =>
        route.fulfill({
          json: { total_users: 4, total_agents: 4, running_agents: 2, pending_approvals: 1 },
        }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '成员和登录' })).toBeVisible();
      await expect(page.getByText(/在用 4 人/)).toBeVisible();
      await expect(page.getByText('共 5 人（在用 4，已停用 1）')).toBeVisible();
    },
  },
  {
    id: 'admin-s3',
    path: '/enterprise/digital-employees',
    admin: true,
    setupMocks: async (page) => {
      await installAdminMocks(page);
      await page.route(/^.*\/api\/enterprise\/llm-models(\?.*)?$/, (route) =>
        route.fulfill({
          json: [
            {
              id: 'model-minimax',
              provider: 'minimax',
              model: 'MiniMax-M3.1-flash',
              label: 'MiniMax-M3.1-flash',
              enabled: true,
              is_default: true,
              supports_vision: true,
              base_url: 'https://api.minimaxi.com/v1',
            },
          ],
        }),
      );
      await page.route(/^.*\/api\/agents\/?(\?.*)?$/, (route) =>
        route.fulfill({
          json: [
            {
              tenant_id: TENANT_ID,
              id: COLLEAGUES[0].id,
              name: 'My Assistant',
              role_description: 'Your personal AI assistant. Helps with daily planning, drafting, research, and cross-team coordination across every department.',
              status: 'idle',
              creator_id: USER_ID,
              owner_user_id: USER_ID,
              deactivated_at: null,
              primary_model_id: 'model-minimax',
              tokens_used_today: 85100,
              tokens_used_month: 11600000,
              agent_type: 'native',
              created_at: '2026-08-01T08:00:00Z',
            },
            {
              tenant_id: TENANT_ID,
              id: COLLEAGUES[1].id,
              name: '合同与销售周报自动化整理专员',
              role_description: '每周五自动汇总华东、华南、华北三个大区的销售回款、合同台账与客户拜访记录，并输出一页摘要供管理层审阅。',
              status: 'running',
              creator_id: 'u-li',
              owner_user_id: 'u-li',
              deactivated_at: null,
              primary_model_id: 'model-minimax',
              tokens_used_today: 18200,
              tokens_used_month: 2340000,
              agent_type: 'native',
              created_at: '2026-10-12T08:00:00Z',
            },
          ],
        }),
      );
    },
    ready: async (page, viewportName) => {
      await expect(page.getByRole('heading', { name: /数字员工/ })).toBeVisible();
      await expect(page.getByText('查看公司里的全部数字员工，可更换负责人、调整模型或停用恢复。')).toBeVisible();
      await expect(page.getByText(/受治理后台/)).toHaveCount(0);
      if (viewportName === 'desktop') {
        const tableCard = page.locator('table.ws-employees-table');
        const tableBox = await tableCard.boundingBox();
        expect(tableBox).not.toBeNull();
        // v3 w3: row actions sit behind the per-row 更多 menu so every row fits inside the 1440 table
        const moreButtons = tableCard.getByRole('button', { name: '更多' });
        const moreCount = await moreButtons.count();
        expect(moreCount).toBeGreaterThanOrEqual(2);
        for (let i = 0; i < moreCount; i += 1) {
          const box = await moreButtons.nth(i).boundingBox();
          expect(box).not.toBeNull();
          expect(box!.x + box!.width).toBeLessThanOrEqual(Math.min(1440, tableBox!.x + tableBox!.width + 1));
        }
        await moreButtons.first().click();
        await expect(tableCard.getByRole('menuitem', { name: '更换负责人', exact: true })).toBeVisible();
        await expect(tableCard.getByRole('menuitem', { name: '停用', exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
      }
    },
  },
  {
    id: 'admin-s4',
    path: '/enterprise/llm',
    admin: true,
    setupMocks: async (page) => {
      await installAdminMocks(page);
      await page.route(/^.*\/api\/agents\/?(\?.*)?$/, (route) =>
        route.fulfill({
          json: [
            {
              tenant_id: TENANT_ID,
              id: COLLEAGUES[0].id,
              name: 'My Assistant',
              role_description: 'Personal assistant',
              status: 'idle',
              creator_id: USER_ID,
              owner_user_id: USER_ID,
              deactivated_at: null,
              primary_model_id: 'model-minimax',
              tokens_used_today: 85100,
              tokens_used_month: 11600000,
              agent_type: 'native',
              created_at: '2026-08-01T08:00:00Z',
            },
            {
              // Another member's platform default assistant; AgentOut.creator_username names the owner.
              tenant_id: TENANT_ID,
              id: COLLEAGUES[2].id,
              name: 'My Assistant',
              role_description: "The user's assistant",
              status: 'idle',
              creator_id: 'u-li',
              creator_username: 'li',
              owner_user_id: 'u-li',
              deactivated_at: null,
              primary_model_id: 'model-minimax',
              tokens_used_today: 120000,
              tokens_used_month: 90000000,
              agent_type: 'native',
              created_at: '2026-08-02T08:00:00Z',
            },
          ],
        }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '模型和预算' })).toBeVisible();
      await expect(page.getByText('li的助理')).toBeVisible();
      await expect(page.getByText('My Assistant')).toHaveCount(0);
      await expect(page.getByText(/api\.minimaxi\.com/)).toHaveCount(0);
      await expect(page.getByText('支持识图')).toBeVisible();
    },
  },
  {
    id: 'admin-s5',
    path: '/enterprise/extensions',
    admin: true,
    setupMocks: async (page) => {
      await installAdminMocks(page);
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司连接' })).toBeVisible();
      await expect(page.getByText('已接入服务')).toBeVisible();
      await expect(page.getByText('MCP 服务器')).toHaveCount(0);
      await expect(page.getByText(/无需单独登录/).first()).toBeVisible();
      await expect(page.getByRole('button', { name: '查看并审核能力' }).first()).toBeVisible();
      await expect(page.getByText(/HTTP 连接/)).toHaveCount(0);
      await expect(page.getByText(/授权：无/)).toHaveCount(0);
    },
  },
  {
    id: 'admin-connection-queue',
    path: '/enterprise/extensions',
    admin: true,
    setupMocks: async (page) => {
      await installAdminMocks(page);
      await page.route(/^.*\/api\/enterprise\/ai-assets(\?.*)?$/, (route) =>
        route.fulfill({ json: [] }),
      );
      await page.route(/^.*\/api\/enterprise\/external-capabilities\/legacy-pack-migration\/dry-run(\?.*)?$/, (route) =>
        route.fulfill({
          json: {
            mode: 'migration-only',
            blocks_new_entrypoint: true,
            counts: { plugins: 0, assignments: 0, enabled_assignments: 0 },
            runtime_writes: [],
          },
        }),
      );
      // The approved catalog only returns status 'available' rows with policy 'optional' (trust_gate.py:342-347, :448-449).
      await page.route(/^.*\/api\/enterprise\/external-capabilities\/catalog(\?.*)?$/, (route) =>
        route.fulfill({
          json: [
            {
              id: 'cat-1',
              snapshot_id: 'snap-1',
              component_name: 'Apify 抓取连接',
              qualified_name: 'apify:scraper',
              component_type: 'mcp_server',
              policy: 'optional',
              status: 'available',
              source_format: 'cc_plugin',
              source_uri: 'https://mcp.apify.com',
            },
          ],
        }),
      );
      await page.route(/^.*\/api\/enterprise\/external-capabilities\/marketplace-sources(\?.*)?$/, (route) =>
        route.fulfill({
          json: [
            {
              id: 'src-1',
              name: '公司内置目录',
              source_type: 'manual',
              source_uri: 'manual://workspace',
              status: 'enabled',
              sync_status: 'synced',
              entry_count: 2,
            },
          ],
        }),
      );
      await page.route(/^.*\/api\/enterprise\/external-capabilities\/marketplace-entries(\?.*)?$/, (route) =>
        route.fulfill({
          json: [
            {
              id: 'entry-1',
              source_id: 'src-1',
              entry_key: 'apify',
              display_name: 'Apify 网页抓取',
              description: '抓取公开网页与结构化数据',
              source_format: 'cc_plugin',
              source_uri: 'https://mcp.apify.com',
              status: 'review_required',
              review_id: 'rev-1',
            },
          ],
        }),
      );
      await page.route(/^.*\/api\/enterprise\/external-capabilities\/reviews(\?.*)?$/, (route) =>
        route.fulfill({
          json: [
            {
              id: 'rev-1',
              source_format: 'cc_plugin',
              source_uri: 'https://mcp.apify.com',
              normalized_name: 'Apify 网页抓取',
              status: 'review_required',
              requested_by_user_id: 'u-li',
              created_at: '2026-11-29T09:00:00Z',
            },
          ],
        }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司连接' })).toBeVisible();
      // v3 w3: sources and approved extensions moved under 更多 › 外部来源与目录; keep their assertions there.
      await page.getByRole('tab', { name: '更多' }).click();
      await page.getByRole('tab', { name: '外部来源与目录' }).click();
      await expect(page.getByText('公司内置目录')).toBeVisible();
      await expect(page.getByText('Apify 抓取连接')).toBeVisible();
      await expect(page.getByText('公司策略')).toHaveCount(0);
      await expect(page.getByText(/https:\/\//)).toHaveCount(0);
      await expect(page.getByText('{"entries": []}')).toHaveCount(0);

      // v3 w3: 待审核 now shows only waiting reviews with publisher address (no raw https://).
      await page.getByRole('tab', { name: /待审核/ }).click();
      await expect(page.getByText('Apify 网页抓取').first()).toBeVisible();
      await expect(page.getByText('来自 mcp.apify.com')).toBeVisible();
      await expect(page.getByText(/https:\/\//)).toHaveCount(0);
      await expect(page.getByText('公司内置目录')).toHaveCount(0);
      await expect(page.getByText('review_required')).toHaveCount(0);
      await expect(page.getByText('mcp_server')).toHaveCount(0);
      await expect(page.getByText('cc_plugin')).toHaveCount(0);
      await expect(page.getByText('{"entries": []}')).toHaveCount(0);
    },
  },
  {
    id: 'admin-s6-empty',
    path: '/enterprise/knowledge',
    admin: true,
    setupMocks: async (page) => {
      await installAdminMocks(page);
      await page.route(/^.*\/api\/knowledge\/company\/proposals(\?.*)?$/, (route) =>
        route.fulfill({ json: { proposals: [] } }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司知识' })).toBeVisible();
      await expect(page.getByText('目前没有待审核的公司知识。')).toBeVisible();
      await expect(page.getByText(/已授权审核条目/)).toHaveCount(0);
    },
  },
  {
    id: 'admin-s9',
    path: '/enterprise/audit',
    admin: true,
    setupMocks: async (page) => {
      await installAdminMocks(page);
      await page.route(/^.*\/api\/enterprise\/audit-logs(\?.*)?$/, (route) =>
        route.fulfill({
          json: [
            {
              id: 'log-hb',
              user_id: null,
              agent_id: COLLEAGUES[1].id,
              agent_name: '周报助手',
              action: 'heartbeat_fire',
              created_at: '2026-11-29T14:30:00Z',
              details: { status: 'completed' },
            },
            {
              id: 'log-create',
              user_id: USER_ID,
              agent_id: COLLEAGUES[1].id,
              agent_name: '周报助手',
              action: 'create_agent',
              created_at: '2026-11-29T11:20:00Z',
              details: { status: 'completed' },
            },
            {
              id: 'log-unknown',
              user_id: 'u-deleted-legacy',
              agent_id: COLLEAGUES[2].id,
              agent_name: '数据核对',
              action: 'update_llm_model',
              created_at: '2026-11-29T09:10:00Z',
              details: { status: 'completed' },
            },
          ],
        }),
      );
      await page.route(/^.*\/api\/enterprise\/audit(\?.*)?$/, (route) =>
        route.fulfill({
          json: {
            items: [
              {
                id: 'sec-read',
                event_type: 'session.scoped_business_admin_access',
                severity: 'info',
                actor_type: 'user',
                actor_id: USER_ID,
                tenant_id: TENANT_ID,
                resource_type: 'chat_session',
                resource_id: 'sess-1',
                action: 'chat_session_collection:read',
                details: {},
                created_at: '2026-11-29T14:25:00Z',
              },
              {
                // dream_runtime.py:179-186: written by the employee's own runtime, actor_id = the employee id.
                id: 'sec-dream',
                event_type: 'memory.dream_queued',
                severity: 'info',
                actor_type: 'agent',
                actor_id: COLLEAGUES[1].id,
                tenant_id: TENANT_ID,
                resource_type: 'runtime_task',
                resource_id: 'task-1',
                action: 'enqueue_dream_runtime_task',
                details: { dream_mode: 'light' },
                created_at: '2026-11-29T14:20:00Z',
              },
            ],
            total: 2,
            page: 1,
            page_size: 200,
          },
        }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '审计日志' })).toBeVisible();
      await expect(page.getByText('定期工作')).toBeVisible();
      await expect(page.getByText('查看对话记录')).toBeVisible();
      await expect(page.getByText('新建数字员工')).toBeVisible();
      await expect(page.getByText('修改模型配置')).toBeVisible();
      await expect(page.locator('td', { hasText: /^系统/ }).first()).toBeVisible();
      await expect(page.getByText('操作人：未知成员')).toHaveCount(1);
      await expect(page.getByText('操作人：周报助手')).toBeVisible();
    },
  },
  {
    id: 'admin-company-info',
    path: '/enterprise/info',
    admin: true,
    setupMocks: async (page) => {
      await installAdminMocks(page);
      await page.route(/^.*\/api\/enterprise\/system-settings\/company_intro_[^/]+(\?.*)?$/, (route) =>
        route.fulfill({ json: { value: { content: '' } } }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司信息' })).toBeVisible();
      const textarea = page.locator('textarea.ws-info-textarea');
      await expect(textarea).toBeVisible();
      await expect(textarea).toHaveValue('');
      const placeholder = await textarea.getAttribute('placeholder');
      expect(placeholder ?? '').not.toContain('# Company Name');
      expect(placeholder ?? '').toContain('公司');
    },
  },
];

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

for (const state of STATES) {
  for (const viewport of viewports) {
    test(`${state.id} ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      const mock = await mockMemberApp(page, {
        theme: 'light',
        admin: state.admin,
        platformAdmin: state.platformAdmin,
        lang: 'zh',
      });
      await state.setupMocks(page);
      await page.goto(state.path);
      await state.ready(page, viewport.name);
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT_DIR}/${state.id}-${viewport.name}.png` });
      expect(mock.unmocked, `unmocked APIs on ${state.id}`).toEqual([]);
    });
  }
}
