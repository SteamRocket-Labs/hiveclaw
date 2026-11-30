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

    // Every action stays reachable on an active non-own row (either inline or via its 更多 menu).
    const activeRow = page.locator('table.ws-employees-table tbody tr', { hasText: '[E2E] 第五十一轮助手' });
    const moreBtn = activeRow.getByRole('button', { name: '更多' });
    if ((await moreBtn.count()) > 0) {
      await moreBtn.click();
    }
    await expect(activeRow.getByRole('link', { name: '详情' })).toBeVisible();
    await expect(activeRow.getByRole('link', { name: '查看对话' })).toHaveAttribute('href', /\/agents\/[^/]+\?manage=true#chat$/);
    await expect(activeRow.getByRole('button', { name: '换模型' })).toBeVisible();
    await expect(activeRow.getByRole('button', { name: '更换负责人' })).toBeVisible();
    await expect(activeRow.getByRole('button', { name: '停用' })).toBeVisible();
    if ((await moreBtn.count()) > 0) {
      await page.keyboard.press('Escape');
    }

    // Deactivated row keeps Restore directly visible and secondary actions reachable.
    const inactiveRow = page.locator('table.ws-employees-table tbody tr', { hasText: '旧版报价助手' });
    await expect(inactiveRow.getByRole('button', { name: '恢复' })).toBeVisible();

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

function run51InitialTranscript() {
  const now = new Date(Date.now() - 22_000).toISOString();
  return [
    {
      ...nativeUser(1, '[E2E] 帮我建一个数字员工，叫「[E2E] 第五十一轮助手」，负责整理每周销售数据；建好后让它先用一句话介绍自己能做什么'),
      occurred_at: now,
      persisted_at: now,
    },
    {
      schema: 'hive.session_event',
      schema_version: 2,
      event_id: '00000000-0000-4000-9000-000000000002',
      sequence: 2,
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
      event_id: '00000000-0000-4000-9000-000000000003',
      sequence: 3,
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

function run51LiveBlueprintEvents() {
  const now = new Date().toISOString();
  return [
    {
      schema: 'hive.session_event',
      schema_version: 2,
      event_id: '00000000-0000-4000-9000-000000000004',
      sequence: 4,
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
      event_id: '00000000-0000-4000-9000-000000000005',
      sequence: 5,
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
