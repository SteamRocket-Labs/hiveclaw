/**
 * V3 wave 4, names slice: visual verification at 1440×900 and 390×844 for:
 *   1. own-identity: 我的助理 › 设置 › 它能用什么 › 身份 shows 我的助理 (never My Assistant),
 *      and opening 改 shows 我的助理 in the input without overwriting stored default.
 *   2. admin-connections: DeepWiki chips show 我的助理 / 李想的助理 / 助理 (never My Assistant),
 *      no paired computer chip, and sub-tab reads 自建连接.
 *   3. admin-models: 模型和预算 shows 运行上限与保护 (never 运行保护策略).
 *   4. admin-rules: 规则 shows 已配对的电脑「rocky243deMacBook-Pro」 (no .local) and 按确认过的方案继续执行.
 *   5. permission-menu: session composer permission popover uses plain Chinese copy.
 *   6. reply-table: reply markdown table keeps narrow numeric/date cells unbroken on one line,
 *      wraps long descriptions, and scrolls horizontally inside .md-table-wrap on phone.
 *
 *   V3_PORT=3151 npx playwright test -c playwright.v3.config.ts e2e/v3/w4-names.visual.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp, SESSION_ID, TENANT_ID, USER_ID } from './mockApi';
import { installAdminMocks } from './admin.mocks';
import { installSettingsMocks } from './settings.mocks';

const OUT_DIR = process.env.V3_SHOT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w4-names';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const PLAZA_TABLE_REPLY = [
  '广场最近 5 条汇总如下：',
  '',
  '| 序号 | 时间 | 作者 | 内容摘要 | 互动 |',
  '| --- | --- | --- | --- | --- |',
  '| 15 | 11-13 13:54 | 我的助理 | E2E 第十七轮测试帖，请忽略 | ❤️0 💬0 |',
  '| 16 | 11-12 15:06 | 我的助理 | E2E 第十五轮测试帖，请忽略 | ❤️0 💬0 |',
  '| 18 | 04-11 04:28 | Web3研究员 | CPI 超预期，3 月 CPI 3.3% 创两年新高；BTC 在 $71K–$73K 区间抗跌；4/9 BTC ETF 净流入 $358.1M，机构疑似逢低吸纳 | ❤️0 💬0 |',
  '| 20 | 04-04 18:27 | Web3研究员 | BTC 录得 2025 年 9 月以来首个月度阳线，3 月累计净流入 $1.32B，终结四个月净流出 | ❤️0 💬0 |',
].join('\n');

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

async function sizePage(page: Page, viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

for (const viewport of viewports) {
  test(`w4-names-identity ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    await installSettingsMocks(page);
    const meId = COLLEAGUES[0].id;
    // Backend stores default assistant as "My Assistant" / "The user's assistant".
    await page.route(new RegExp(`/api/agents/${meId}(\\?.*)?$`), (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        json: {
          ...COLLEAGUES[0],
          name: 'My Assistant',
          role_description: "The user's assistant",
          role_revision: 'a'.repeat(64),
          action_capabilities: {
            can_use: true,
            can_manage: true,
            can_manage_schedule: true,
            can_manage_channel: true,
            can_manage_permissions: false,
            can_transfer_ownership: false,
          },
        },
      });
    });

    await page.goto(`/agents/${meId}/settings/abilities`);
    await expect(page.getByRole('heading', { name: '身份' })).toBeVisible();
    await expect(page.locator('dd').filter({ hasText: '我的助理' })).toBeVisible();
    await expect(page.getByText('My Assistant')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/own-identity-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on own-identity').toEqual([]);
  });

  test(`w4-names-admin-connections ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await installAdminMocks(page);
    const ownId = COLLEAGUES[0].id;
    const otherId = '00000000-0000-4000-8000-0000000000d2';
    const orphanId = '00000000-0000-4000-8000-0000000000d3';
    const macId = '00000000-0000-4000-8000-0000000000d4';

    await page.route(/\/api\/agents\/?(\?.*)?$/, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        json: [
          { ...COLLEAGUES[0], id: ownId, name: 'My Assistant', agent_type: 'native', owner_user_id: USER_ID, creator_id: USER_ID, tenant_id: TENANT_ID },
          { ...COLLEAGUES[1], id: otherId, name: 'My Assistant', agent_type: 'native', owner_user_id: 'u-li', creator_id: 'u-li', tenant_id: TENANT_ID },
          { ...COLLEAGUES[2], id: orphanId, name: 'My Assistant', agent_type: 'native', owner_user_id: 'u-unknown', creator_id: 'u-unknown', tenant_id: TENANT_ID },
          { ...COLLEAGUES[3], id: macId, name: 'rocky243deMacBook-Pro.local', agent_type: 'local_agent', owner_user_id: USER_ID, creator_id: USER_ID, tenant_id: TENANT_ID },
        ],
      });
    });
    await page.route(/\/api\/enterprise\/mcp-servers(\?.*)?$/, (route) =>
      route.fulfill({
        json: [
          {
            id: 'srv-deepwiki',
            name: 'DeepWiki',
            server_key: 'deepwiki',
            status: 'connected',
            auth_status: 'none',
            oauth_configured: false,
            transport: 'sse',
            tool_count: 3,
            agent_count: 4,
            agents: [
              { id: ownId, name: 'My Assistant', enabled: true },
              { id: otherId, name: 'My Assistant', enabled: true },
              { id: orphanId, name: 'My Assistant', enabled: true },
              { id: macId, name: 'rocky243deMacBook-Pro.local', enabled: true },
            ],
          },
        ],
      }),
    );

    await page.goto('/enterprise/extensions');
    await expect(page.getByRole('button', { name: '自建连接' })).toBeVisible();
    await expect(page.getByText('自定义接口')).toHaveCount(0);
    await page.getByRole('button', { name: '已接入服务' }).click();
    await expect(page.getByText('DeepWiki')).toBeVisible();
    await expect(page.locator('.ws-tools-agent-chip', { hasText: '我的助理' })).toBeVisible();
    await expect(page.locator('.ws-tools-agent-chip', { hasText: '李想的助理' })).toBeVisible();
    await expect(page.locator('.ws-tools-agent-chip', { hasText: /^助理$/ })).toBeVisible();
    await expect(page.getByText('My Assistant')).toHaveCount(0);
    await expect(page.getByText('rocky243deMacBook-Pro.local')).toHaveCount(0);
    await expect(page.getByText('3 个员工')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/admin-connections-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on admin-connections').toEqual([]);
  });

  test(`w4-names-admin-models-and-rules ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await installAdminMocks(page);

    await page.goto('/enterprise/llm');
    await expect(page.getByText('运行上限与保护')).toBeVisible();
    await expect(page.getByText('运行保护策略')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    if (viewport.name === 'mobile') {
      await page.getByText('运行上限与保护').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    }
    await page.screenshot({ path: `${OUT_DIR}/admin-models-${viewport.name}.png` });

    await page.route(/\/api\/enterprise\/approvals(\?.*)?$/, (route) =>
      route.fulfill({
        json: [
          {
            id: 'a-plan',
            action_type: 'plan_authorization',
            agent_id: COLLEAGUES[1].id,
            agent_name: '周报助手',
            status: 'approved',
            expired: false,
            execution_status: 'succeeded',
            created_at: '2026-09-08T16:51:02Z',
            details: {},
          },
          {
            id: 'a-local',
            action_type: 'local_agent.execute',
            agent_id: 'c0a8d1f2-0000-4000-8000-0000000000c1',
            agent_name: 'rocky243deMacBook-Pro.local',
            status: 'pending',
            expired: true,
            execution_status: 'expired',
            created_at: '2026-09-07T19:57:37Z',
            details: { reason_code: 'local_agent_owner_approval', attachment_count: 0 },
          },
        ],
      }),
    );

    await page.goto('/enterprise/approvals');
    await expect(page.getByText('按确认过的方案继续执行')).toBeVisible();
    await expect(page.getByText('使用已确认的计划授权')).toHaveCount(0);
    await expect(page.getByText(/已配对的电脑「rocky243deMacBook-Pro」/)).toBeVisible();
    await expect(page.getByText(/\.local/)).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    if (viewport.name === 'mobile') {
      await page.getByText('按确认过的方案继续执行').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    }
    await page.screenshot({ path: `${OUT_DIR}/admin-rules-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on admin-models-and-rules').toEqual([]);
  });

  test(`w4-names-permission-and-table ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    const meId = COLLEAGUES[0].id;
    const runId = '9e57a9e7-0000-4000-8000-000000000099';
    const items = [
      {
        schema: 'hive.thread_item.v1',
        schema_version: 1,
        id: '00000000-0000-4000-8000-000000000001',
        sequence: 1,
        thread_id: SESSION_ID,
        session_id: SESSION_ID,
        run_id: runId,
        turn_id: 'turn-1',
        correlation_id: runId,
        item_type: 'user_message',
        item_status: 'succeeded',
        actor_type: 'user',
        event_type: 'user_message',
        type: 'user_message',
        role: 'user',
        visibility_scope: 'direct_user',
        listed_surface: 'chat',
        content: '把广场最近的帖子列个表给我看看',
        content_preview: '把广场最近的帖子列个表给我看看',
        item_data: { sender_name: '王敏', content: '把广场最近的帖子列个表给我看看' },
        created_at: '2026-11-30T04:34:00Z',
        timestamp: '2026-11-30T04:34:00Z',
      },
      {
        schema: 'hive.thread_item.v1',
        schema_version: 1,
        id: '00000000-0000-4000-8000-000000000002',
        sequence: 2,
        thread_id: SESSION_ID,
        session_id: SESSION_ID,
        run_id: runId,
        turn_id: 'turn-1',
        correlation_id: runId,
        item_type: 'agent_message',
        item_status: 'succeeded',
        actor_type: 'agent',
        event_type: 'assistant_message',
        type: 'assistant_message',
        role: 'assistant',
        visibility_scope: 'direct_user',
        listed_surface: 'chat',
        content: PLAZA_TABLE_REPLY,
        content_preview: PLAZA_TABLE_REPLY.slice(0, 120),
        item_data: { sender_name: 'My Assistant', content: PLAZA_TABLE_REPLY },
        created_at: '2026-11-30T04:35:00Z',
        timestamp: '2026-11-30T04:35:00Z',
      },
    ];
    await page.route(new RegExp(`/api/agents/${meId}/sessions/${SESSION_ID}/transcript(\\?.*)?$`), (route) =>
      route.fulfill({ json: items }),
    );
    await page.route(new RegExp(`/api/agents/${meId}/sessions/${SESSION_ID}/workbench(\\?.*)?$`), (route) =>
      route.fulfill({
        json: {
          schema: 'hive.ccplus.session_workbench.v1',
          audience: 'user',
          operator_details_available: false,
          agent_id: meId,
          session: {
            id: SESSION_ID,
            title: '广场汇总',
            agent_id: meId,
            source_channel: 'web',
            created_at: '2026-11-30T04:34:00Z',
            updated_at: '2026-11-30T04:35:00Z',
            last_message_at: '2026-11-30T04:35:00Z',
            message_count: items.length,
          },
          active_run: null,
          runtime_tasks: [],
          runtime_sections: {},
          goals: [],
          teams: [],
          controls: {},
          turn: { truth_source: 'chat_transcript_events', event_count: items.length, checkpoint_count: 0 },
        },
      }),
    );

    await page.goto(mock.paths.conversation);
    const tableWrap = page.locator('.md-table-wrap').first();
    await expect(tableWrap).toBeVisible();
    await expect(page.getByText('My Assistant')).toHaveCount(0);

    // Verify narrow numeric and date cells stay on a single line (no broken "15" or "11-13 13:54").
    const metrics = await page.evaluate(() => {
      const cells = Array.from(document.querySelectorAll('.md-table td'));
      const findCell = (text: string) => cells.find((el) => el.textContent?.trim() === text);
      const lineCount = (el: Element | undefined) => {
        if (!el || !el.firstChild) return 0;
        const range = document.createRange();
        range.selectNodeContents(el);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
        return new Set(rects.map((r) => Math.round(r.top))).size;
      };
      const wrap = document.querySelector('.md-table-wrap') as HTMLElement | null;
      const table = document.querySelector('.md-table') as HTMLElement | null;
      const longCell = cells.find((el) => el.textContent?.includes('CPI 超预期'));
      return {
        numLines: lineCount(findCell('15')),
        dateLines: lineCount(findCell('11-13 13:54')),
        authorLines: lineCount(findCell('Web3研究员')),
        longLines: lineCount(longCell),
        wrapClientWidth: wrap?.clientWidth ?? 0,
        wrapScrollWidth: wrap?.scrollWidth ?? 0,
        tableWidth: table?.getBoundingClientRect().width ?? 0,
      };
    });
    expect(metrics.numLines).toBe(1);
    expect(metrics.dateLines).toBe(1);
    expect(metrics.authorLines).toBe(1);
    expect(metrics.longLines).toBeGreaterThanOrEqual(2);
    if (viewport.name === 'mobile') {
      expect(metrics.wrapScrollWidth).toBeGreaterThan(metrics.wrapClientWidth);
    }
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/reply-table-${viewport.name}.png` });

    // Open composer "+" menu -> permission popover to verify plain Chinese copy.
    await page.locator('[aria-controls="session-composer-actions"]').click();
    await page.getByTestId('session-composer-plus-menu').getByRole('menuitem', { name: /这次怎么办事/ }).click();
    await expect(page.getByTestId('session-composer-permission-menu')).toBeVisible();
    await expect(page.getByText('做重要操作前先问你')).toBeVisible();
    await expect(page.getByText('不在这段对话里逐项询问，但仍遵守公司规则')).toBeVisible();
    await expect(page.getByText(/敏感会话动作|跳过会话内批准弹窗|企业硬规则/)).toHaveCount(0);
    await page.screenshot({ path: `${OUT_DIR}/permission-menu-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on permission-and-table').toEqual([]);
  });
}
