/**
 * V3W3-TIDY visual & functional verification screenshots at 1440×900 (desktop) and 390×844 (mobile),
 * saved into /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-tidy/.
 *
 * Run from frontend/:
 *   V3_PORT=3145 npx playwright test -c playwright.v3.config.ts e2e/v3/w3-tidy.visual.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp, TENANT_ID } from './mockApi';
import { installAdminMocks } from './admin.mocks';
import { installSettingsMocks } from './settings.mocks';

const OUT_DIR = process.env.V3_SHOT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-tidy';
const WEEKLY_ID = COLLEAGUES[1].id;

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

type StateSpec = {
  id: string;
  path: string;
  admin?: boolean;
  setupMocks: (page: Page) => Promise<void>;
  ready: (page: Page) => Promise<void>;
};

async function installConnectionsRun51Mocks(page: Page, opts: { emptyPending?: boolean } = {}) {
  await installAdminMocks(page);
  if (opts.emptyPending) {
    await page.route(/^.*\/api\/admin\/pending-counts(\?.*)?$/, (route) =>
      route.fulfill({
        json: { members: 1, digital_employees: 1, connections: 0, knowledge: 2, rules: 2 },
      }),
    );
  }
  await page.route(/^.*\/api\/enterprise\/external-capabilities\/reviews(\?.*)?$/, (route) =>
    route.fulfill({
      json: opts.emptyPending
        ? []
        : [
            {
              id: 'rev-1',
              source_format: 'mcp_server',
              source_uri: 'https://mcp.notion.so/sse',
              normalized_name: 'Notion（成员自己的账号）',
              status: 'review_required',
              normalized_manifest: {
                description: '读写成员自己的工作区页面与数据库',
                components: [{ component_type: 'mcp_server', local_name: 'notion' }],
              },
            },
            {
              id: 'rev-2',
              source_format: 'cc_plugin',
              source_uri: 'https://github.com/qinghe-finance-automation-team/enterprise-finance-pack/tree/main/plugins/monthly-report',
              normalized_name: '扩展包：财务报表',
              status: 'review_required',
              normalized_manifest: {
                description: '汇总月度财务报表并核对关键公式',
                components: [
                  { component_type: 'skill', local_name: 'monthly-summary' },
                  { component_type: 'skill', local_name: 'variance-check' },
                  { component_type: 'hook', local_name: 'formula-guard' },
                ],
              },
            },
          ],
    }),
  );
  await page.route(/^.*\/api\/enterprise\/external-capabilities\/marketplace-sources(\?.*)?$/, (route) =>
    route.fulfill({
      json: [
        {
          id: 'src-1',
          name: 'WRC-REMAINING-20260909-Context7',
          source_type: 'manual',
          source_uri: 'https://context7.com/docs/resources/all-clients',
          status: 'enabled',
          sync_status: 'synced',
        },
      ],
    }),
  );
  await page.route(/^.*\/api\/enterprise\/external-capabilities\/marketplace-entries(\?.*)?$/, (route) =>
    route.fulfill({
      json: [
        {
          id: 'ent-1',
          source_id: 'src-1',
          external_key: 'wrc-context7',
          display_name: 'WRC Context7',
          source_format: 'mcp_server',
          source_uri: 'https://mcp.context7.com/mcp',
          status: 'review_required',
          review_id: 'rev-1',
        },
      ],
    }),
  );
  await page.route(/^.*\/api\/enterprise\/external-capabilities\/catalog(\?.*)?$/, (route) =>
    route.fulfill({
      json: [
        {
          id: 'cat-1',
          snapshot_id: 'snap-1',
          component_name: 'wrc-context7',
          qualified_name: 'wrc-context7',
          component_type: 'mcp_server',
          policy: 'optional',
          status: 'available',
          source_format: 'cc_plugin',
          source_uri: 'https://mcp.context7.com/mcp',
        },
      ],
    }),
  );
  await page.route(/^.*\/api\/enterprise\/external-capabilities\/legacy-pack-migration\/dry-run(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        migration_only: true,
        blocks_new_entrypoint: true,
        runtime_writes: [],
        counts: { plugins: 0, assignments: 0, enabled_assignments: 0 },
      },
    }),
  );
}

const STATES: StateSpec[] = [
  {
    id: 'admin-connections-pending',
    path: '/enterprise/extensions?view=catalog',
    admin: true,
    setupMocks: (page) => installConnectionsRun51Mocks(page),
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司连接' })).toBeVisible();
      await expect(page.getByText('成员申请的连接、从外面导入的技能和扩展包，你批了才能用。')).toBeVisible();
      await expect(page.getByText('Notion（成员自己的账号）')).toBeVisible();
      await expect(page.getByText('扩展包：财务报表')).toBeVisible();
      const pendingTab = page.getByRole('tab', { name: /待审核/ });
      await expect(pendingTab.locator('.ui-count-badge')).toHaveText('2');
      await expect(page.locator('[data-testid="pending-review-row"]')).toHaveCount(2);
      await expect(page.getByText('来自 github.com/qinghe-finance-automation-team/enterprise-finance-pack/tree/main/plugins/monthly-report')).toBeVisible();
      await expect(page.getByText(/https:\/\//)).toHaveCount(0);
      await expect(page.getByText('WRC-REMAINING-20260909-Context7')).toHaveCount(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    },
  },
  {
    id: 'admin-connections-pending-empty',
    path: '/enterprise/extensions?view=catalog',
    admin: true,
    setupMocks: (page) => installConnectionsRun51Mocks(page, { emptyPending: true }),
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司连接' })).toBeVisible();
      await expect(page.getByText('目前没有等待你审核的申请。')).toBeVisible();
      const pendingTab = page.getByRole('tab', { name: /待审核/ });
      await expect(pendingTab.locator('.ui-count-badge')).toHaveCount(0);
      await expect(page.getByText(/https:\/\//)).toHaveCount(0);
    },
  },
  {
    id: 'admin-connections-more-sources',
    path: '/enterprise/extensions?view=sources',
    admin: true,
    setupMocks: (page) => installConnectionsRun51Mocks(page),
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司连接' })).toBeVisible();
      await expect(page.getByText('WRC-REMAINING-20260909-Context7')).toBeVisible();
      await expect(page.getByText('WRC Context7')).toBeVisible();
      await expect(page.getByText('wrc-context7')).toBeVisible();
      await expect(page.getByText('没有需要迁移的旧插件，已停止新增。')).toBeVisible();
      await expect(page.getByRole('button', { name: '重新检查' })).toHaveCount(0);
      await expect(page.getByText(/https:\/\//)).toHaveCount(0);
      await expect(page.getByText('context7.com/docs/resources/all-clients', { exact: true })).toBeVisible();
      await expect(page.getByText('mcp.context7.com/mcp', { exact: true })).toBeVisible();
    },
  },
  {
    id: 'admin-connections-more-factors',
    path: '/enterprise/extensions?view=factors',
    admin: true,
    setupMocks: async (page) => {
      await installConnectionsRun51Mocks(page);
      await page.route(/^.*\/api\/enterprise\/capability-factors(\?.*)?$/, (route) =>
        route.fulfill({
          json: [
            {
              id: 'fac-1',
              factor_kind: 'skill',
              display_name: '季度销售复盘汇总流程',
              summary:
                '这是一段刻意拉长的因子摘要说明，用于验证更多页签下的因子接入卡片依然保持单行省略显示而不会被新加的换行样式意外撑开成多行排布。',
              status: 'captured',
              suggested_scope: 'workspace',
            },
          ],
        }),
      );
      await page.route(/^.*\/api\/enterprise\/capability-promotion-proposals(\?.*)?$/, (route) =>
        route.fulfill({ json: [] }),
      );
    },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司连接' })).toBeVisible();
      await expect(page.getByText('季度销售复盘汇总流程')).toBeVisible();
      const sub = page.locator('[data-testid="workspace-capability-factors-section"] .workspace-extension-catalog-sub').first();
      await expect(sub).toBeVisible();
      const styles = await sub.evaluate((el) => {
        const s = getComputedStyle(el);
        return { whiteSpace: s.whiteSpace, textOverflow: s.textOverflow, overflow: s.overflow };
      });
      expect(styles).toEqual({ whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' });
    },
  },
  {
    id: 'colleague-handoff-owner',
    path: `/agents/${WEEKLY_ID}/settings/abilities`,
    setupMocks: async (page) => {
      await installSettingsMocks(page);
      await page.route(/^.*\/api\/agents\/[^/]+\/subagents(\?.*)?$/, (route) =>
        route.fulfill({
          json: {
            subagents: [
              { name: 'critic', scope: 'builtin', type: 'critic', description: 'Verify work', allowed_tools: [] },
              { name: 'explorer', scope: 'builtin', type: 'explorer', description: 'Explore workspace', allowed_tools: [] },
              { name: 'general-purpose', scope: 'builtin', type: 'general-purpose', description: 'General worker', allowed_tools: [] },
            ],
            evolution_auto_approve: false,
          },
        }),
      );
    },
    ready: async (page) => {
      const heading = page.getByRole('heading', { name: '能交给谁' });
      await expect(heading).toBeVisible();
      await heading.scrollIntoViewIfNeeded();
      await expect(page.getByText('核查助手')).toBeVisible();
      await expect(page.getByText(/子代理/)).toHaveCount(0);
      const handoffSection = heading.locator('xpath=ancestor::section[1]');
      await expect(handoffSection.getByRole('button', { name: '调整' })).toBeVisible();
    },
  },
  {
    id: 'colleague-handoff-member',
    path: `/agents/${WEEKLY_ID}/settings/abilities`,
    setupMocks: async (page) => {
      await installSettingsMocks(page);
      await page.route(new RegExp(`^.*/api/agents/${WEEKLY_ID}$`), (route) =>
        route.fulfill({
          json: {
            id: WEEKLY_ID,
            tenant_id: TENANT_ID,
            name: '周报助手',
            role_description: '每周一整理销售数据，写好周报草稿给你看',
            status: 'idle',
            creator_id: 'u-other',
            owner_user_id: 'u-other',
            owner_display_name: '王敏',
            is_owner: false,
            access_level: 'use',
            action_capabilities: {
              can_use: true,
              can_manage: false,
              can_manage_schedule: false,
              can_manage_channel: false,
              can_manage_permissions: false,
              can_transfer_ownership: false,
            },
            primary_model_id: 'm-1',
            tokens_used_today: 0,
            tokens_used_month: 0,
            heartbeat_enabled: false,
            heartbeat_interval_minutes: 240,
            heartbeat_active_hours: '09:00-18:00',
            created_at: '2026-11-01T00:00:00Z',
          },
        }),
      );
      await page.route(/^.*\/api\/agents\/[^/]+\/subagents(\?.*)?$/, (route) =>
        route.fulfill({
          json: {
            subagents: [
              { name: 'critic', scope: 'builtin', type: 'critic', description: 'Verify work', allowed_tools: [] },
              { name: 'explorer', scope: 'builtin', type: 'explorer', description: 'Explore workspace', allowed_tools: [] },
              { name: 'general-purpose', scope: 'builtin', type: 'general-purpose', description: 'General worker', allowed_tools: [] },
            ],
            evolution_auto_approve: false,
          },
        }),
      );
    },
    ready: async (page) => {
      const heading = page.getByRole('heading', { name: '能交给谁' });
      await expect(heading).toBeVisible();
      await heading.scrollIntoViewIfNeeded();
      await expect(page.getByText('核查助手')).toBeVisible();
      await expect(page.getByText(/子代理/)).toHaveCount(0);
      const handoffSection = heading.locator('xpath=ancestor::section[1]');
      await expect(handoffSection.getByRole('button')).toHaveCount(0);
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
      const mock = await mockMemberApp(page, { theme: 'light', admin: state.admin, lang: 'zh' });
      await state.setupMocks(page);
      await page.goto(state.path);
      await state.ready(page);
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT_DIR}/${state.id}-${viewport.name}.png` });
      expect(mock.unmocked, `unmocked APIs on ${state.id}`).toEqual([]);
    });
  }
}
