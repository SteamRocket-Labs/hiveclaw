/**
 * V3 wave 5, admin slice: visual & behavioural verification at 1440×900 and 390×844 for:
 *   1. admin-s3: paired computers read 已配对的电脑「<short name>」 with a Chinese owner line and keep 停用.
 *   2. admin-s9 (audit): __system_hr__ -> 人事助理, paired computers -> 已配对的电脑「<short name>」, default assistant -> 我的助理.
 *   3. admin-roster: admin's sidebar colleague list strips .local next to the 本地 badge.
 *   4. colleague-s3 (rules): loading placeholder before action-policy resolves (no wrong 每次问你), real levels after, error alert on failure.
 *   5. admin-s8: settled approval status chips (执行成功 / 已批准 / 已过期) never break mid-word at 390px.
 *
 * Run from frontend/:
 *   V3_PORT=3162 npx playwright test -c playwright.v3.config.ts e2e/v3/w5-admin.visual.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp, TENANT_ID, USER_ID } from './mockApi';
import { installAdminMocks } from './admin.mocks';
import { installSettingsMocks } from './settings.mocks';

const OUT_DIR = process.env.V3_SHOT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w5-admin';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const LOCAL_MAC_ID = '7e57a9e7-0000-4000-8000-0000000000a1';
const LOCAL_CODEX_ID = '7e57a9e7-0000-4000-8000-0000000000a2';
const HR_AGENT_ID = '7e57a9e7-0000-4000-8000-0000000000a3';

const ADMIN_AGENTS_WITH_COMPUTERS = [
  {
    tenant_id: TENANT_ID,
    id: COLLEAGUES[0].id,
    name: 'My Assistant',
    role_description: "The user's assistant",
    status: 'idle',
    creator_id: USER_ID,
    owner_user_id: USER_ID,
    deactivated_at: null,
    primary_model_id: 'model-minimax',
    tokens_used_today: 8400,
    tokens_used_month: 234000,
    agent_type: 'native',
    created_at: '2026-10-12T08:00:00Z',
  },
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
    tokens_used_today: 6100,
    tokens_used_month: 641000,
    agent_type: 'native',
    created_at: '2026-10-12T08:00:00Z',
  },
  {
    tenant_id: TENANT_ID,
    id: LOCAL_MAC_ID,
    name: 'rocky243deMacBook-Pro.local',
    role_description: 'Local runtime connected through Hive Connect.',
    status: 'running',
    creator_id: USER_ID,
    owner_user_id: USER_ID,
    deactivated_at: null,
    primary_model_id: null,
    tokens_used_today: 0,
    tokens_used_month: 0,
    agent_type: 'local_agent',
    created_at: '2026-11-01T08:00:00Z',
  },
  {
    tenant_id: TENANT_ID,
    id: LOCAL_CODEX_ID,
    name: 'Codex E2E Local Agent',
    role_description: 'Local runtime connected through Hive Connect.',
    status: 'running',
    creator_id: 'u-li',
    owner_user_id: 'u-li',
    deactivated_at: null,
    primary_model_id: null,
    tokens_used_today: 0,
    tokens_used_month: 0,
    agent_type: 'local_agent',
    created_at: '2026-11-02T08:00:00Z',
  },
];

async function sizePage(page: Page, viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

for (const viewport of viewports) {
  test(`w5-admin-s3-computer ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await installAdminMocks(page);
    await page.route(/^.*\/api\/agents\/?(\?.*)?$/, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({ json: ADMIN_AGENTS_WITH_COMPUTERS });
    });

    await page.goto('/enterprise/digital-employees');
    await expect(page.getByRole('heading', { name: /数字员工/ })).toBeVisible();
    const macRow = page.locator('tr', { hasText: '已配对的电脑「rocky243deMacBook-Pro」' });
    await expect(macRow).toBeVisible();
    await expect(macRow).toContainText('王敏配对的电脑');
    const codexRow = page.locator('tr', { hasText: '已配对的电脑「Codex E2E Local Agent」' });
    await expect(codexRow).toBeVisible();
    await expect(codexRow).toContainText('李想配对的电脑');
    await expect(page.getByText('.local', { exact: false })).toHaveCount(0);
    await expect(page.getByText('Local runtime connected through Hive Connect.', { exact: false })).toHaveCount(0);

    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/admin-s3-computer-${viewport.name}.png` });

    // Admin keeps the row menu including 停用 on paired computers.
    await macRow.getByRole('button', { name: '更多' }).click();
    await expect(macRow.getByRole('menuitem', { name: '停用' })).toBeVisible();
    await page.keyboard.press('Escape');
    expect(mock.unmocked, 'unmocked APIs on admin-s3').toEqual([]);
  });

  test(`w5-admin-s9-audit ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await installAdminMocks(page);
    await page.route(/^.*\/api\/agents\/?(\?.*)?$/, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({ json: ADMIN_AGENTS_WITH_COMPUTERS });
    });
    await page.route(/^.*\/api\/enterprise\/audit-logs(\?.*)?$/, (route) =>
      route.fulfill({
        json: [
          {
            id: 'log-codex',
            user_id: null,
            agent_id: LOCAL_CODEX_ID,
            agent_name: 'Codex E2E Local Agent',
            action: 'heartbeat_fire',
            created_at: '2026-11-30T08:17:57Z',
            details: {},
          },
          {
            id: 'log-mac',
            user_id: null,
            agent_id: LOCAL_MAC_ID,
            agent_name: 'rocky243deMacBook-Pro.local',
            action: 'heartbeat_fire',
            created_at: '2026-11-30T08:17:56Z',
            details: {},
          },
          {
            id: 'log-hr',
            user_id: null,
            agent_id: HR_AGENT_ID,
            agent_name: '__system_hr__',
            action: 'heartbeat_fire',
            created_at: '2026-11-30T08:17:55Z',
            details: {},
          },
          {
            id: 'log-own',
            user_id: null,
            agent_id: COLLEAGUES[0].id,
            agent_name: 'My Assistant',
            action: 'heartbeat_fire',
            created_at: '2026-11-30T08:17:54Z',
            details: {},
          },
        ],
      }),
    );
    await page.route(/^.*\/api\/enterprise\/audit(\?.*)?$/, (route) =>
      route.fulfill({ json: { items: [], total: 0, page: 1, page_size: 200 } }),
    );

    await page.goto('/enterprise/audit');
    await expect(page.getByRole('heading', { name: '审计日志' })).toBeVisible();
    await expect(page.getByText('已配对的电脑「Codex E2E Local Agent」')).toBeVisible();
    await expect(page.getByText('已配对的电脑「rocky243deMacBook-Pro」')).toBeVisible();
    await expect(page.getByText('人事助理')).toBeVisible();
    await expect(page.getByText('我的助理')).toBeVisible();
    await expect(page.getByText('__system_hr__', { exact: false })).toHaveCount(0);
    await expect(page.getByText('.local', { exact: false })).toHaveCount(0);
    await expect(page.getByText('My Assistant', { exact: false })).toHaveCount(0);

    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/admin-s9-audit-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on admin-s9').toEqual([]);
  });

  test(`w5-admin-roster ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await page.route(/^.*\/api\/agents\/?(\?.*)?$/, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({ json: ADMIN_AGENTS_WITH_COMPUTERS });
    });

    await page.goto(`/agents/${COLLEAGUES[0].id}#chat`);
    if (viewport.name === 'mobile') {
      await page.getByRole('button', { name: '返回同事列表' }).click();
    }
    const roster = page.locator('.v3-roster');
    await expect(roster).toBeVisible();
    const macRosterRow = roster.locator('.v3-roster-row', { hasText: 'rocky243deMacBook-Pro' });
    await expect(macRosterRow).toBeVisible();
    await expect(macRosterRow.locator('.v3-roster-source')).toHaveText('本地');
    await expect(roster.getByText('.local', { exact: false })).toHaveCount(0);

    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/admin-roster-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on admin-roster').toEqual([]);
  });

  test(`w5-rules-loading-and-loaded ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    await installSettingsMocks(page);

    let releasePolicy!: () => void;
    const policyGate = new Promise<void>((resolve) => {
      releasePolicy = resolve;
    });
    const colleagueId = COLLEAGUES[1].id;
    await page.route(new RegExp(`/api/agents/${colleagueId}/autonomy/action-policy(\\?.*)?$`), async (route) => {
      await policyGate;
      await route.fulfill({
        json: {
          schema: 'hive.owner_action_policy.v1',
          actions: {
            'tool.external_effect': 'confirm_first',
            'tool.local_write': 'full_authority',
            'tool.local_read': 'full_authority',
          },
          version: 1,
          revision_id: null,
          content_hash: 'h',
          source: 'default',
          valid: true,
          error_code: null,
          can_manage: true,
        },
      });
    });

    await page.goto(`/agents/${colleagueId}/settings/rules`);
    await expect(page.getByRole('heading', { name: '规则' })).toBeVisible();
    const askSection = page.locator('section.v3-sec', { has: page.getByRole('heading', { name: '什么时候问你' }) });
    await expect(askSection.getByRole('status')).toContainText('加载中');
    await expect(askSection.getByText('每次问你')).toHaveCount(0);
    await expect(askSection.getByText('直接做')).toHaveCount(0);
    await expect(askSection.getByText('从不执行')).toHaveCount(0);
    // Let other queries on the page settle while action-policy stays pending.
    await expect(page.getByText('对外发送的操作')).toBeVisible();
    await page.screenshot({ path: `${OUT_DIR}/rules-loading-${viewport.name}.png` });

    releasePolicy();
    await expect(askSection.getByText('每次问你')).toHaveCount(1);
    await expect(askSection.getByText('直接做')).toHaveCount(2);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/rules-loaded-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on rules').toEqual([]);
  });

  test(`w5-admin-s8-chips ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await installAdminMocks(page);
    await page.route(/^.*\/api\/enterprise\/approvals(\?.*)?$/, (route) =>
      route.fulfill({
        json: [
          {
            id: 'app-done',
            action_type: 'plan_mode.execute',
            agent_id: 'a-analyst',
            agent_name: 'WRC-FUNCTIONAL-B4-20260909-Analyst',
            created_at: '2026-09-08T15:18:05Z',
            status: 'approved',
            tool_name: 'plan_mode_execute',
            execution_status: 'succeeded',
            details: {},
          },
          {
            id: 'app-approved',
            action_type: 'local_agent.execute',
            agent_id: LOCAL_MAC_ID,
            agent_name: 'rocky243deMacBook-Pro.local',
            created_at: '2026-09-08T09:43:31Z',
            status: 'approved',
            tool_name: null,
            execution_status: null,
            details: {},
          },
          {
            id: 'app-expired',
            action_type: 'local_agent.execute',
            agent_id: LOCAL_MAC_ID,
            agent_name: 'rocky243deMacBook-Pro.local',
            created_at: '2026-09-07T19:57:37Z',
            status: 'pending',
            expired: true,
            tool_name: null,
            execution_status: null,
            details: {},
          },
        ],
      }),
    );

    await page.goto('/enterprise/approvals');
    await expect(page.getByRole('heading', { name: '规则' })).toBeVisible();
    const firstCard = page.locator('.ws-approval-card').first();
    await expect(firstCard).toBeVisible();
    await firstCard.scrollIntoViewIfNeeded();

    // Verify every status chip stays on a single line (never breaks mid-word like 执行成/功).
    const chips = page.locator('.ws-approval-status');
    await expect(chips).toHaveCount(3);
    for (const expectedText of ['执行成功', '已批准', '已过期']) {
      const chip = page.locator('.ws-approval-status', { hasText: expectedText });
      await expect(chip).toBeVisible();
      const lineCount = await chip.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      });
      expect(lineCount, `chip "${expectedText}" wrapped at ${viewport.width}px`).toBe(1);
    }
    // v3 w5 review: nothing scrolls sideways, neither the page nor the console's own scrolling area (.v3a-main).
    const sideways = await page.evaluate(() => [document.documentElement, document.querySelector('.v3a-main')]
      .map((el) => (el ? el.scrollWidth - el.clientWidth : Number.NaN)));
    expect(sideways, `something scrolls sideways at ${viewport.width}px`).toEqual([0, 0]);

    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/admin-s8-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on admin-s8').toEqual([]);
  });
}
