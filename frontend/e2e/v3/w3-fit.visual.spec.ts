/**
 * V3 wave 3 (fit slice): geometry & visibility checks for:
 * 1. Admin 数字员工 table at 1440x900 and 390x844 — every row's visible actions sit inside the
 *    table with no horizontal overflow, and every action (including hidden item 15 查看对话) stays reachable.
 * 2. Name card (HrBlueprintPreviewCard) on arrival at 390x844 and 1440x900 — both buttons
 *    (就这样，建吧 / 拒绝) are fully inside the conversation scroll area above the composer without manual scrolling.
 *
 * Run from frontend/:
 *   V3_PORT=3143 npx playwright test -c playwright.v3.config.ts e2e/v3/w3-fit.visual.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp, SESSION_ID, TENANT_ID, USER_ID } from './mockApi';
import { installAdminMocks } from './admin.mocks';
import { DRAFT_ID, mockCards, nativeUser, SCENARIOS } from './cards.mocks';

const OUT_DIR = process.env.V3_SHOT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-fit';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

async function setupRun51AdminEmployees(page: Page) {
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
  await page.route(/^.*\/api\/users\/?(\?.*)?$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({
      json: [
        {
          id: USER_ID,
          username: 'test123admin',
          email: 'test123admin@example.com',
          display_name: 'test123admin',
          role: 'org_admin',
          tenant_id: TENANT_ID,
          is_active: true,
        },
        {
          id: 'u-li',
          username: 'test123',
          email: 'test123@example.com',
          display_name: 'test123',
          role: 'member',
          tenant_id: TENANT_ID,
          is_active: true,
        },
      ],
    });
  });
  await page.route(/^.*\/api\/agents\/[^/]+\/permissions(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        scope_type: 'user',
        scope_names: [{ id: 'u-li', name: 'test123' }],
      },
    }),
  );
  await page.route(/^.*\/api\/agents\/[^/]+\/handover-candidates(\?.*)?$/, (route) =>
    route.fulfill({
      json: [
        { id: USER_ID, display_name: 'test123admin', email: 'test123admin@example.com' },
      ],
    }),
  );
  await page.route(/^.*\/api\/agents\/?(\?.*)?$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({
      json: [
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
          tokens_used_month: 49200,
          agent_type: 'native',
          created_at: '2026-10-12T08:00:00Z',
        },
        {
          tenant_id: TENANT_ID,
          id: COLLEAGUES[1].id,
          name: '[E2E] 第五十一轮助手',
          role_description: '面向销售团队的周度销售数据整理数字员工',
          status: 'idle',
          creator_id: 'u-li',
          owner_user_id: 'u-li',
          deactivated_at: null,
          primary_model_id: 'model-minimax',
          tokens_used_today: 8400,
          tokens_used_month: 49200,
          agent_type: 'native',
          created_at: '2026-10-12T08:00:00Z',
        },
        {
          tenant_id: TENANT_ID,
          id: COLLEAGUES[2].id,
          name: '[E2E] 第五十轮助手',
          role_description: '面向销售团队的每周销售数据整理数字员工',
          status: 'idle',
          creator_id: 'u-li',
          owner_user_id: 'u-li',
          deactivated_at: null,
          primary_model_id: 'model-minimax',
          tokens_used_today: 8400,
          tokens_used_month: 50100,
          agent_type: 'native',
          created_at: '2026-10-12T08:00:00Z',
        },
        {
          tenant_id: TENANT_ID,
          id: '7e57a9e7-0000-4000-8000-000000000019',
          name: '旧版报价助手',
          role_description: '历史报价模板整理',
          status: 'stopped',
          creator_id: 'u-li',
          owner_user_id: 'u-li',
          deactivated_at: '2026-11-28T03:40:00Z',
          primary_model_id: 'model-minimax',
          tokens_used_today: 0,
          tokens_used_month: 0,
          agent_type: 'native',
          created_at: '2026-08-15T08:00:00Z',
        },
      ],
    });
  });
}

for (const viewport of viewports) {
  test(`item 1: admin-s3 table actions fit without horizontal overflow (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await setupRun51AdminEmployees(page);

    await page.goto('/enterprise/digital-employees');
    await expect(page.getByRole('heading', { name: /数字员工/ })).toBeVisible();
    await expect(page.getByText('[E2E] 第五十一轮助手')).toBeVisible();
    await page.waitForLoadState('networkidle');

    // No horizontal page or table-container overflow at 1440 or 390.
    const overflow = await page.evaluate(() => {
      const wrap = document.querySelector<HTMLElement>('.v3a-table-wrap');
      const table = document.querySelector<HTMLElement>('table.ws-employees-table');
      return {
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        wrapOverflow: wrap ? wrap.scrollWidth - wrap.clientWidth : -1,
        tableOverflow: table && wrap ? table.getBoundingClientRect().right - wrap.getBoundingClientRect().right : -1,
      };
    });
    expect(overflow.docOverflow, `document horizontal overflow at ${viewport.name}`).toBeLessThanOrEqual(0);
    expect(overflow.wrapOverflow, `table wrap horizontal overflow at ${viewport.name}`).toBeLessThanOrEqual(1);
    expect(overflow.tableOverflow, `table exceeds wrap at ${viewport.name}`).toBeLessThanOrEqual(1);

    // Every row's last visible action must end inside the table and inside the viewport.
    const rows = page.locator('table.ws-employees-table tbody tr');
    const rowCount = await rows.count();
    expect(rowCount).toBe(4);
    const wrapBox = (await page.locator('.v3a-table-wrap').boundingBox())!;
    const tableBox = (await page.locator('table.ws-employees-table').boundingBox())!;
    const rightBound = Math.min(viewport.width, wrapBox.x + wrapBox.width + 1, tableBox.x + tableBox.width + 1);

    for (let i = 0; i < rowCount; i += 1) {
      const row = rows.nth(i);
      const visibleActions = await row.locator('.ws-employees-actions a, .ws-employees-actions button').evaluateAll((els) =>
        els
          .filter((el) => {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          })
          .map((el) => {
            const rect = el.getBoundingClientRect();
            return { text: el.textContent?.trim() || el.getAttribute('aria-label') || '', right: rect.right, left: rect.left };
          }),
      );
      expect(visibleActions.length, `row ${i} has at least one visible action`).toBeGreaterThan(0);
      const last = visibleActions[visibleActions.length - 1];
      expect(last.right, `row ${i} last action (${last.text}) right ${last.right} exceeds ${rightBound}`).toBeLessThanOrEqual(rightBound);
    }

    await page.screenshot({ path: `${OUT_DIR}/admin-s3-${viewport.name}.png` });

    // Every action stays reachable on an active non-own row via its 更多 role="menu" popover.
    const activeRow = page.locator('table.ws-employees-table tbody tr', { hasText: '[E2E] 第五十一轮助手' });
    const moreBtn = activeRow.getByRole('button', { name: '更多' });
    await moreBtn.click();
    const menu = activeRow.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: '详情' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: '查看对话' })).toHaveAttribute('href', /\/agents\/[^/]+\?manage=true#chat$/);
    await expect(menu.getByRole('menuitem', { name: '换模型' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: '更换负责人' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: '停用' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(moreBtn).toBeFocused();

    // Deactivated row keeps Restore directly visible and secondary actions reachable.
    const inactiveRow = page.locator('table.ws-employees-table tbody tr', { hasText: '旧版报价助手' });
    await expect(inactiveRow.getByRole('button', { name: '恢复' })).toBeVisible();

    expect(mock.unmocked).toEqual([]);
  });
}

for (const height of [900, 640] as const) {
  test(`item B: last row 更多 menu opens inside viewport, last item is clickable, and Tab closes it (1440x${height})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await setupRun51AdminEmployees(page);

    await page.goto('/enterprise/digital-employees');
    await expect(page.locator('table.ws-employees-table').getByText('旧版报价助手')).toBeVisible();
    await page.waitForLoadState('networkidle');

    // Scroll to the bottom so the last row sits near the bottom edge of the viewport (especially at 640px height).
    const lastRow = page.locator('table.ws-employees-table tbody tr').last();
    await lastRow.scrollIntoViewIfNeeded();
    const lastMore = lastRow.getByRole('button', { name: '更多' });
    await lastMore.click();

    const menu = lastRow.getByRole('menu');
    await expect(menu).toBeVisible();
    const menuBox = (await menu.boundingBox())!;
    expect(menuBox.y, `menu top inside viewport (1440x${height})`).toBeGreaterThanOrEqual(0);
    expect(menuBox.y + menuBox.height, `menu bottom inside viewport (1440x${height})`).toBeLessThanOrEqual(height + 1);
    expect(menuBox.x + menuBox.width, `menu right inside viewport (1440x${height})`).toBeLessThanOrEqual(1440 + 1);

    // Tabbing past the last menuitem closes the menu.
    const items = menu.getByRole('menuitem');
    const itemCount = await items.count();
    expect(itemCount).toBeGreaterThanOrEqual(2);
    const lastItem = items.last();
    await lastItem.focus();
    await page.keyboard.press('Tab');
    await expect(menu).toBeHidden();

    // Reopen and click the last item (更换负责人), then close the modal and verify focus returns to 更多.
    await lastMore.click();
    await expect(menu).toBeVisible();
    const lastItemBox = (await lastItem.boundingBox())!;
    expect(lastItemBox.y + lastItemBox.height).toBeLessThanOrEqual(height + 1);
    await lastItem.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(lastMore).toBeFocused();

    expect(mock.unmocked).toEqual([]);
  });
}

// Run 51 hire-s1 reproduction: conversation is open with the user's request and assistant's
// narration, then the preview_agent_blueprint card arrives live over the session WebSocket
// (just as in run 51 when the assistant finishes drafting the name card).
const RUN_ID = '9e57a9e7-0000-4000-8000-000000000051';
const RUN_SCOPE = { level: 'run', session_id: SESSION_ID, thread_id: SESSION_ID, turn_id: 'turn-1', run_id: RUN_ID };
const ROUND_SCOPE = { ...RUN_SCOPE, level: 'round', round_id: `${RUN_ID}:round:1` };
const RUN51_PREVIEW_PAYLOAD = JSON.stringify({
  status: 'preview',
  blueprint_id: DRAFT_ID,
  blueprint_version: 1,
  blueprint_hash: 'sha256:run51',
  draft_status: 'awaiting_confirmation',
  creation_authorization: {
    mode: 'policy_direct',
    first_task: '先用一句话介绍自己能做什么。用中文回答，一句话，说明你负责的周度销售数据整理工作范围与交付物，不超过五十个字。',
  },
  blueprint: {
    name: '[E2E] 第五十一轮助手',
    primary_users: ['test123'],
    core_outputs: ['周度销售数据汇总表', '周报草稿'],
    boundaries: '仅在授权数据源内工作，不对外发送。',
    permission_scope: 'self',
    first_task_autostart: true,
  },
  summary: {
    mission: '面向销售团队的周度销售数据整理数字员工',
  },
  risk_class: 'standard',
  missing_gates: [],
});

function run51InitialTranscript(earlier: string[] = []) {
  const now = new Date(Date.now() - 22_000).toISOString();
  const offset = earlier.length;
  return [
    ...earlier.map((text, idx) => ({
      ...nativeUser(idx + 1, text),
      occurred_at: now,
      persisted_at: now,
    })),
    {
      ...nativeUser(offset + 1, '[E2E] 帮我建一个数字员工，叫「[E2E] 第五十一轮助手」，负责整理每周销售数据；建好后让它先用一句话介绍自己能做什么'),
      occurred_at: now,
      persisted_at: now,
    },
    {
      schema: 'hive.session_event',
      schema_version: 2,
      event_id: `00000000-0000-4000-9000-${String(offset + 2).padStart(12, '0')}`,
      sequence: offset + 2,
      tenant_id: TENANT_ID,
      scope: RUN_SCOPE,
      item_id: 'run-51',
      item_kind: 'run',
      kind: 'run.queued',
      lifecycle: 'queued',
      actor: { type: 'runtime' },
      visibility: { audience: 'direct_user' },
      payload_schema: 'hive.session.payload.run.queued.v2',
      payload: { status: 'queued' },
      occurred_at: now,
      persisted_at: now,
    },
    {
      schema: 'hive.session_event',
      schema_version: 2,
      event_id: `00000000-0000-4000-9000-${String(offset + 3).padStart(12, '0')}`,
      sequence: offset + 3,
      tenant_id: TENANT_ID,
      scope: ROUND_SCOPE,
      item_id: 'narration-51',
      item_kind: 'assistant_commentary',
      kind: 'assistant_commentary.completed',
      lifecycle: 'completed',
      actor: { type: 'assistant' },
      visibility: { audience: 'direct_user' },
      payload_schema: 'hive.session.payload.assistant_commentary.completed.v2',
      payload: {
        content: '我来创建这个数字员工，并在建成后让它做自我介绍。',
      },
      occurred_at: now,
      persisted_at: now,
    },
  ];
}

function run51LiveBlueprintEvents(offset = 0) {
  const now = new Date().toISOString();
  return [
    {
      schema: 'hive.session_event',
      schema_version: 2,
      event_id: `00000000-0000-4000-9000-${String(offset + 4).padStart(12, '0')}`,
      sequence: offset + 4,
      tenant_id: TENANT_ID,
      scope: ROUND_SCOPE,
      item_id: 'call-bp-51',
      item_kind: 'tool_call',
      kind: 'tool_call.completed',
      lifecycle: 'completed',
      invocation_id: 'inv-bp-51',
      actor: { type: 'tool' },
      visibility: { audience: 'direct_user' },
      payload_schema: 'hive.session.payload.tool_call.completed.v2',
      payload: {
        tool_name: 'preview_agent_blueprint',
        invocation_id: 'inv-bp-51',
        outcome: 'success',
        args: { name: '[E2E] 第五十一轮助手' },
      },
      occurred_at: now,
      persisted_at: now,
    },
    {
      schema: 'hive.session_event',
      schema_version: 2,
      event_id: `00000000-0000-4000-9000-${String(offset + 5).padStart(12, '0')}`,
      sequence: offset + 5,
      tenant_id: TENANT_ID,
      scope: ROUND_SCOPE,
      item_id: 'result-bp-51',
      item_kind: 'tool_result',
      kind: 'tool_result.completed',
      lifecycle: 'completed',
      invocation_id: 'inv-bp-51',
      actor: { type: 'tool' },
      visibility: { audience: 'direct_user' },
      payload_schema: 'hive.session.payload.tool_result.completed.v2',
      payload: {
        tool_name: 'preview_agent_blueprint',
        invocation_id: 'inv-bp-51',
        outcome: 'success',
        content: RUN51_PREVIEW_PAYLOAD,
      },
      occurred_at: now,
      persisted_at: now,
    },
  ];
}

for (const viewport of viewports) {
  test(`item 2: hire-s1 name card buttons are fully visible on arrival without manual scrolling (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    const initialTranscript = run51InitialTranscript();
    await mockCards(page, {
      ...SCENARIOS['hire-long'],
      transcript: initialTranscript,
      draft: 'awaiting_confirmation',
    });

    // Show "在办 1" above the composer just as in run 51 when the assistant run is active.
    await page.route(/^.*\/api\/agents\/sessions\/sidebar(\?.*)?$/, (route) =>
      route.fulfill({
        json: [
          {
            agent_id: COLLEAGUES[0].id,
            session_id: SESSION_ID,
            last_message_at: new Date().toISOString(),
            preview: '我来创建这个数字员工，并在建成后让它做自我介绍。',
            state: 'running',
          },
        ],
      }),
    );

    // Override WebSocket so we can push the name card live right after the conversation settles.
    let pushLiveCard: (() => void) | null = null;
    await page.routeWebSocket('**/ws/**', (socket) => {
      socket.onMessage((message) => {
        let payload: Record<string, unknown> | null = null;
        try { payload = JSON.parse(String(message)) as Record<string, unknown>; } catch { payload = null; }
        if (payload?.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
        if (payload?.type === 'session.subscribe') {
          socket.send(JSON.stringify({
            type: 'session.ready',
            schema_version: 2,
            session_id: SESSION_ID,
            subscription_id: 'v3-fit-subscription',
            accepted_after_sequence: payload.cursor_mode === 'live_tail' ? initialTranscript.length : Number(payload.after_sequence || 0),
            last_committed_sequence: initialTranscript.length,
            connection_attempt_id: payload.connection_attempt_id,
          }));
          pushLiveCard = () => {
            for (const event of run51LiveBlueprintEvents()) {
              socket.send(JSON.stringify(event));
            }
          };
        }
      });
    });

    // Hold hr-creation-drafts briefly so the card mounts before its footer arrives (real API round-trip).
    await page.route('**/hr-creation-drafts/**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return route.fulfill({
        json: {
          blueprint_id: DRAFT_ID,
          blueprint_version: 1,
          draft_status: 'awaiting_confirmation',
          created_agent_id: null,
          blueprint: {},
          provisioning_steps: [],
        },
      });
    });

    await page.goto(mock.paths.conversation);
    await expect(page.getByText('我来创建这个数字员工，并在建成后让它做自我介绍。')).toBeVisible();
    await expect.poll(() => Boolean(pushLiveCard)).toBe(true);
    await page.waitForTimeout(200);

    // Push the live name card arrival over the socket without any manual scroll.
    pushLiveCard!();

    const confirmBtn = page.locator('.hr-blueprint-card.v3c-idc footer .btn-primary');
    const rejectBtn = page.locator('.hr-blueprint-card.v3c-idc footer .btn-ghost');
    await expect(confirmBtn).toHaveText('就这样，建吧');
    await expect(rejectBtn).toHaveText('拒绝');
    await page.waitForTimeout(250);

    await page.screenshot({ path: `${OUT_DIR}/hire-s1-${viewport.name}.png` });

    const geometry = await page.evaluate(() => {
      const history = document.querySelector<HTMLElement>('.session-tui-history');
      const composer = document.querySelector<HTMLElement>('.session-tui-composer');
      const confirm = document.querySelector<HTMLElement>('.hr-blueprint-card.v3c-idc footer .btn-primary');
      const reject = document.querySelector<HTMLElement>('.hr-blueprint-card.v3c-idc footer .btn-ghost');
      if (!history || !composer || !confirm || !reject) return null;
      const hRect = history.getBoundingClientRect();
      const cRect = composer.getBoundingClientRect();
      const inspect = (el: HTMLElement) => {
        const rect = el.getBoundingClientRect();
        const centerHit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const bottomHit = document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 2);
        return {
          top: rect.top,
          bottom: rect.bottom,
          centerVisible: Boolean(centerHit && (centerHit === el || el.contains(centerHit))),
          bottomVisible: Boolean(bottomHit && (bottomHit === el || el.contains(bottomHit))),
        };
      };
      return {
        historyTop: hRect.top,
        historyBottom: hRect.bottom,
        composerTop: cRect.top,
        confirm: inspect(confirm),
        reject: inspect(reject),
      };
    });

    expect(geometry).not.toBeNull();
    for (const [label, btn] of [['confirm', geometry!.confirm], ['reject', geometry!.reject]] as const) {
      expect(btn.top, `${label} top inside history (${viewport.name})`).toBeGreaterThanOrEqual(geometry!.historyTop);
      expect(btn.bottom, `${label} bottom ${btn.bottom} <= historyBottom ${geometry!.historyBottom} (${viewport.name})`).toBeLessThanOrEqual(geometry!.historyBottom + 1);
      expect(btn.bottom, `${label} bottom ${btn.bottom} <= composerTop ${geometry!.composerTop} (${viewport.name})`).toBeLessThanOrEqual(geometry!.composerTop + 1);
      expect(btn.centerVisible, `${label} center clickable (${viewport.name})`).toBe(true);
      expect(btn.bottomVisible, `${label} bottom clickable (${viewport.name})`).toBe(true);
    }

    expect(mock.unmocked).toEqual([]);
  });
}

const EARLIER_MESSAGES = [
  '第一条更早的消息：' + '上周的销售周报我已经看过了，有几个地方想再对一下数字。'.repeat(4),
  '第二条更早的消息：' + '华东区的回款数字和财务那边的对不上，麻烦再核一遍。'.repeat(4),
  '第三条更早的消息：' + '另外下周一的例会材料也要提前准备好。'.repeat(4),
];

for (const viewport of viewports) {
  test(`item A: completed name card buttons (和它说话 / 撤销) are fully visible on arrival at bottom (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    const initialTranscript = run51InitialTranscript(EARLIER_MESSAGES);
    await mockCards(page, {
      ...SCENARIOS['hire-long'],
      transcript: initialTranscript,
      draft: 'completed',
    });

    await page.route(/^.*\/api\/agents\/sessions\/sidebar(\?.*)?$/, (route) => route.fulfill({ json: [] }));

    let pushLiveCard: (() => void) | null = null;
    await page.routeWebSocket('**/ws/**', (socket) => {
      socket.onMessage((message) => {
        let payload: Record<string, unknown> | null = null;
        try { payload = JSON.parse(String(message)) as Record<string, unknown>; } catch { payload = null; }
        if (payload?.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
        if (payload?.type === 'session.subscribe') {
          socket.send(JSON.stringify({
            type: 'session.ready',
            schema_version: 2,
            session_id: SESSION_ID,
            subscription_id: 'v3-fit-completed',
            accepted_after_sequence: payload.cursor_mode === 'live_tail' ? initialTranscript.length : Number(payload.after_sequence || 0),
            last_committed_sequence: initialTranscript.length,
            connection_attempt_id: payload.connection_attempt_id,
          }));
          pushLiveCard = () => {
            for (const event of run51LiveBlueprintEvents(EARLIER_MESSAGES.length)) {
              socket.send(JSON.stringify(event));
            }
          };
        }
      });
    });

    await page.route('**/hr-creation-drafts/**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return route.fulfill({
        json: {
          blueprint_id: DRAFT_ID,
          blueprint_version: 1,
          draft_status: 'completed',
          creation_state: 'created',
          created_agent_id: '7e57a9e7-0000-4000-8000-0000000000aa',
          blueprint: {},
          provisioning_steps: [],
        },
      });
    });

    await page.goto(mock.paths.conversation);
    await expect(page.getByText('我来创建这个数字员工，并在建成后让它做自我介绍。')).toBeVisible();
    await expect.poll(() => Boolean(pushLiveCard)).toBe(true);
    await page.waitForTimeout(250);

    pushLiveCard!();

    const talkBtn = page.locator('.hr-blueprint-card.v3c-idc footer a', { hasText: '和它说话' });
    const undoBtn = page.locator('.hr-blueprint-card.v3c-idc footer button', { hasText: '撤销' });
    await expect(talkBtn).toBeVisible();
    await expect(undoBtn).toBeVisible();
    await page.waitForTimeout(250);

    const geometry = await page.evaluate(() => {
      const history = document.querySelector<HTMLElement>('.session-tui-history');
      const composer = document.querySelector<HTMLElement>('.session-tui-composer');
      const talk = document.querySelector<HTMLElement>('.hr-blueprint-card.v3c-idc footer a');
      const undo = document.querySelector<HTMLElement>('.hr-blueprint-card.v3c-idc footer button');
      if (!history || !composer || !talk || !undo) return null;
      const hRect = history.getBoundingClientRect();
      const cRect = composer.getBoundingClientRect();
      return {
        historyTop: hRect.top,
        historyBottom: hRect.bottom,
        composerTop: cRect.top,
        talkTop: talk.getBoundingClientRect().top,
        talkBottom: talk.getBoundingClientRect().bottom,
        undoTop: undo.getBoundingClientRect().top,
        undoBottom: undo.getBoundingClientRect().bottom,
      };
    });

    expect(geometry).not.toBeNull();
    expect(geometry!.talkTop).toBeGreaterThanOrEqual(geometry!.historyTop);
    expect(geometry!.talkBottom).toBeLessThanOrEqual(geometry!.historyBottom + 1);
    expect(geometry!.talkBottom).toBeLessThanOrEqual(geometry!.composerTop + 1);
    expect(geometry!.undoTop).toBeGreaterThanOrEqual(geometry!.historyTop);
    expect(geometry!.undoBottom).toBeLessThanOrEqual(geometry!.historyBottom + 1);
    expect(geometry!.undoBottom).toBeLessThanOrEqual(geometry!.composerTop + 1);

    expect(mock.unmocked).toEqual([]);
  });
}

for (const scrollUpPx of [60, 100] as const) {
  for (const viewport of viewports) {
    test(`item A: scrolled up ${scrollUpPx}px before card arrives does not move the view (${viewport.name})`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
      // Enough earlier messages so the conversation overflows both 390x844 and 1440x900 viewports.
      const earlier = [...EARLIER_MESSAGES, ...EARLIER_MESSAGES];
      const initialTranscript = run51InitialTranscript(earlier);
      await mockCards(page, {
        ...SCENARIOS['hire-long'],
        transcript: initialTranscript,
        draft: 'awaiting_confirmation',
      });

      let pushLiveCard: (() => void) | null = null;
      await page.routeWebSocket('**/ws/**', (socket) => {
        socket.onMessage((message) => {
          let payload: Record<string, unknown> | null = null;
          try { payload = JSON.parse(String(message)) as Record<string, unknown>; } catch { payload = null; }
          if (payload?.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
          if (payload?.type === 'session.subscribe') {
            socket.send(JSON.stringify({
              type: 'session.ready',
              schema_version: 2,
              session_id: SESSION_ID,
              subscription_id: `v3-fit-up-${scrollUpPx}`,
              accepted_after_sequence: payload.cursor_mode === 'live_tail' ? initialTranscript.length : Number(payload.after_sequence || 0),
              last_committed_sequence: initialTranscript.length,
              connection_attempt_id: payload.connection_attempt_id,
            }));
            pushLiveCard = () => {
              for (const event of run51LiveBlueprintEvents(earlier.length)) {
                socket.send(JSON.stringify(event));
              }
            };
          }
        });
      });

      await page.route('**/hr-creation-drafts/**', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return route.fulfill({
          json: {
            blueprint_id: DRAFT_ID,
            blueprint_version: 1,
            draft_status: 'awaiting_confirmation',
            created_agent_id: null,
            blueprint: {},
            provisioning_steps: [],
          },
        });
      });

      await page.goto(mock.paths.conversation);
      await expect(page.getByText('我来创建这个数字员工，并在建成后让它做自我介绍。')).toBeVisible();
      await expect.poll(() => Boolean(pushLiveCard)).toBe(true);
      await page.waitForTimeout(300);

      // Member scrolls up before the card arrives.
      const historyBox = (await page.locator('.session-tui-history').boundingBox())!;
      await page.mouse.move(historyBox.x + historyBox.width / 2, historyBox.y + historyBox.height / 2);
      await page.mouse.wheel(0, -scrollUpPx);
      await page.waitForTimeout(300);

      const beforeTop = await page.evaluate(() => document.querySelector<HTMLElement>('.session-tui-history')!.scrollTop);
      const beforeDist = await page.evaluate(() => {
        const h = document.querySelector<HTMLElement>('.session-tui-history')!;
        return h.scrollHeight - h.scrollTop - h.clientHeight;
      });
      expect(beforeDist, `pre-arrival scroll-up actually left the bottom (${viewport.name})`).toBeGreaterThanOrEqual(scrollUpPx - 10);

      pushLiveCard!();
      await expect(page.locator('.hr-blueprint-card.v3c-idc footer .btn-primary')).toHaveText('就这样，建吧');
      await page.waitForTimeout(400);

      const afterTop = await page.evaluate(() => document.querySelector<HTMLElement>('.session-tui-history')!.scrollTop);
      expect(Math.abs(afterTop - beforeTop), `scrollTop jumped from ${beforeTop} to ${afterTop} after scrolling up ${scrollUpPx}px (${viewport.name})`).toBeLessThanOrEqual(1);

      expect(mock.unmocked).toEqual([]);
    });
  }
}

for (const viewport of viewports) {
  test(`item A (r3): tapping inside at the bottom suppresses following 600px growth; growth with no tap follows (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    const earlier = [...EARLIER_MESSAGES, ...EARLIER_MESSAGES];
    const initialTranscript = run51InitialTranscript(earlier);
    await mockCards(page, {
      ...SCENARIOS['hire-long'],
      transcript: initialTranscript,
      draft: 'awaiting_confirmation',
    });

    let pushLiveCard: (() => void) | null = null;
    await page.routeWebSocket('**/ws/**', (socket) => {
      socket.onMessage((message) => {
        let payload: Record<string, unknown> | null = null;
        try { payload = JSON.parse(String(message)) as Record<string, unknown>; } catch { payload = null; }
        if (payload?.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
        if (payload?.type === 'session.subscribe') {
          socket.send(JSON.stringify({
            type: 'session.ready',
            schema_version: 2,
            session_id: SESSION_ID,
            subscription_id: 'v3-fit-r3-tap',
            accepted_after_sequence: payload.cursor_mode === 'live_tail' ? initialTranscript.length : Number(payload.after_sequence || 0),
            last_committed_sequence: initialTranscript.length,
            connection_attempt_id: payload.connection_attempt_id,
          }));
          pushLiveCard = () => {
            for (const event of run51LiveBlueprintEvents(earlier.length)) {
              socket.send(JSON.stringify(event));
            }
          };
        }
      });
    });

    await page.route('**/hr-creation-drafts/**', (route) =>
      route.fulfill({
        json: {
          blueprint_id: DRAFT_ID,
          blueprint_version: 1,
          draft_status: 'awaiting_confirmation',
          created_agent_id: null,
          blueprint: {},
          provisioning_steps: [],
        },
      }),
    );

    await page.goto(mock.paths.conversation);
    await expect(page.getByText('我来创建这个数字员工，并在建成后让它做自我介绍。')).toBeVisible();
    await expect.poll(() => Boolean(pushLiveCard)).toBe(true);
    pushLiveCard!();
    await expect(page.locator('.hr-blueprint-card.v3c-idc footer .btn-primary')).toHaveText('就这样，建吧');
    await page.waitForTimeout(300);

    // Ensure we start pinned at the bottom.
    await page.evaluate(() => {
      const h = document.querySelector<HTMLElement>('.session-tui-history')!;
      h.scrollTop = h.scrollHeight;
    });
    await page.waitForTimeout(200);

    // Tap 完整设定 inside the card and also expand by 600px -> scrollTop must not jump.
    const summary = page.locator('.hr-blueprint-card details.hr-blueprint-more > summary');
    const beforeTapTop = await page.evaluate(() => document.querySelector<HTMLElement>('.session-tui-history')!.scrollTop);
    await summary.click();
    await page.evaluate(() => {
      const content = document.querySelector<HTMLElement>('.session-tui-history-content')!;
      const block = document.createElement('div');
      block.dataset.testid = 'r3-tap-growth';
      block.style.height = '600px';
      content.appendChild(block);
    });
    await page.waitForTimeout(350);
    const afterTapTop = await page.evaluate(() => document.querySelector<HTMLElement>('.session-tui-history')!.scrollTop);
    expect(Math.abs(afterTapTop - beforeTapTop), `tap + 600px growth moved scrollTop from ${beforeTapTop} to ${afterTapTop} (${viewport.name})`).toBeLessThanOrEqual(1);

    // Return to bottom, wait past the 800ms tap window, then add 600px with no tap -> must follow.
    await page.evaluate(() => {
      document.querySelector('[data-testid="r3-tap-growth"]')?.remove();
      const h = document.querySelector<HTMLElement>('.session-tui-history')!;
      h.scrollTop = h.scrollHeight;
    });
    await page.waitForTimeout(950);
    const beforeAutoTop = await page.evaluate(() => document.querySelector<HTMLElement>('.session-tui-history')!.scrollTop);
    await page.evaluate(() => {
      const content = document.querySelector<HTMLElement>('.session-tui-history-content')!;
      const block = document.createElement('div');
      block.dataset.testid = 'r3-auto-growth';
      block.style.height = '600px';
      content.appendChild(block);
    });
    await page.waitForTimeout(250);
    const afterAuto = await page.evaluate(() => {
      const h = document.querySelector<HTMLElement>('.session-tui-history')!;
      return { scrollTop: h.scrollTop, dist: h.scrollHeight - h.scrollTop - h.clientHeight };
    });
    expect(afterAuto.scrollTop, `unrequested 600px growth should follow from ${beforeAutoTop} (${viewport.name})`).toBeGreaterThan(beforeAutoTop + 500);
    expect(afterAuto.dist, `unrequested 600px growth should stay pinned to bottom (${viewport.name})`).toBeLessThanOrEqual(2);

    expect(mock.unmocked).toEqual([]);
  });
}

test('item B (r3): no MutationObserver on document.body on a non-chat tab', async ({ page }) => {
  await page.addInitScript(() => {
    const Orig = window.MutationObserver;
    const w = window as unknown as { __bodyObservers: number };
    w.__bodyObservers = 0;
    class Tracked extends Orig {
      observe(target: Node, options?: MutationObserverInit) {
        if (target === document.body) w.__bodyObservers += 1;
        return super.observe(target, options);
      }
    }
    window.MutationObserver = Tracked as unknown as typeof MutationObserver;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
  await mockCards(page, { ...SCENARIOS['hire-long'], transcript: run51InitialTranscript(), draft: 'awaiting_confirmation' });
  const agentPath = mock.paths.conversation.split('?')[0];
  await page.goto(`${agentPath}#settings`);
  await page.waitForTimeout(1000);
  const bodyObservers = await page.evaluate(() => (window as unknown as { __bodyObservers: number }).__bodyObservers);
  expect(bodyObservers, 'non-chat tab must not attach a MutationObserver to document.body').toBe(0);
});

test('item C (r3): protected row menu uses disabled menuitem role for 系统保护', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
  await setupRun51AdminEmployees(page);
  await page.route(/^.*\/api\/agents\/hr(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        id: '7e57a9e7-0000-4000-8000-000000000099',
        name: '__system_hr__',
        status: 'running',
      },
    }),
  );
  await page.route(/^.*\/api\/agents\/?(\?.*)?$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({
      json: [
        {
          tenant_id: TENANT_ID,
          id: '7e57a9e7-0000-4000-8000-000000000099',
          name: '__system_hr__',
          role_description: 'System HR',
          status: 'running',
          creator_id: USER_ID,
          owner_user_id: USER_ID,
          deactivated_at: null,
          primary_model_id: 'model-minimax',
          tokens_used_today: 0,
          tokens_used_month: 0,
          agent_type: 'native',
          created_at: '2026-08-01T08:00:00Z',
        },
      ],
    });
  });

  await page.goto('/enterprise/digital-employees');
  const hrRow = page.locator('table.ws-employees-table tbody tr', { hasText: '__system_hr__' });
  await expect(hrRow).toBeVisible();
  await hrRow.getByRole('button', { name: '更多' }).click();

  const menu = hrRow.getByRole('menu');
  await expect(menu).toBeVisible();
  const childRoles = await menu.evaluate((el) => Array.from(el.children).map((child) => child.getAttribute('role')));
  expect(childRoles.length).toBeGreaterThan(0);
  for (const role of childRoles) {
    expect(role).toBe('menuitem');
  }
  const protectedItem = menu.getByRole('menuitem', { name: '系统保护' });
  await expect(protectedItem).toBeVisible();
  await expect(protectedItem).toBeDisabled();
  await expect(menu.getByRole('menuitem', { name: '停用' })).toHaveCount(0);

  expect(mock.unmocked).toEqual([]);
});
