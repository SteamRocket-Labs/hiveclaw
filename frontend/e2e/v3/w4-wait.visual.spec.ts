/**
 * v3 wave 4, slice wait: the sidebar row and the bottom bar say what the conversation header says, at the same moment; the
 * colleague's settings count what the person can still decide and what the colleague handed to other colleagues.
 * Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w4-wait/<state>-<desktop|mobile>.png and are compared by eye with the
 * run-52 lab shots (compare/run52/inflight-s1.png, e2e-run52/shots/colleague-s3-me-desktop.png, e2e-run52/hidden/13-own.png) and the
 * prototype (proto/inflight-s1-*.png).
 *
 *   V3_PORT=3153 npx playwright test -c playwright.v3.config.ts e2e/v3/w4-wait.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, SESSION_ID, USER_ID, mockMemberApp } from './mockApi';
import { mockCards, nativeRunCompleted, nativeToolCall, nativeUser } from './cards.mocks';
import { installSettingsMocks } from './settings.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w4-wait';
const ME = COLLEAGUES[0];

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

test.beforeAll(async () => { await mkdir(OUT_DIR, { recursive: true }); });

// What the server returns for the member's own conversations: every session carries is_current_user_session
// (chat_sessions._session_view_flags), which the sidebar fact needs; the shared mock leaves it out.
function ownSession(id: string, title: string) {
  return {
    id, title, agent_id: ME.id, user_id: USER_ID, source_channel: 'web', audience_kind: 'direct', operator_view: false, is_current_user_session: true,
    created_at: '2026-11-29T08:00:00Z', updated_at: new Date().toISOString(), last_message_at: new Date().toISOString(), message_count: 3,
  };
}

async function openWaiting(page: Page, viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  // Run 52, step 5: the run ended asking a company approval for a plaza post (web_chat_runtime.py: run.completed with reason
  // company_approval_required). The transcript says the decision is pending, so the header says 等你决定 for as long as it is.
  const companyApproval = { ...nativeRunCompleted(5), payload: { reason_code: 'company_approval_required' } };
  await mockCards(page, { transcript: [nativeUser(1, '在公司广场发个帖子：本周销售周报已经发到销售群'), ...nativeToolCall(2, 'plaza_list_posts', 'success'), companyApproval] });
  await page.route((url) => /^\/api\/agents\/[^/]+\/sessions$/.test(url.pathname), (route) => route.fulfill({ json: [ownSession(SESSION_ID, '广场发帖')] }));
  // What the lab's server answered at that moment: "running" (the grey 在办).
  await page.route((url) => url.pathname === '/api/agents/sessions/sidebar', (route) => route.fulfill({ json: [{
    agent_id: ME.id, session_id: SESSION_ID, last_message_at: new Date().toISOString(), preview: '在公司广场发个帖子：本周销售周报已经发到销售群', state: 'running',
  }] }));
  await page.goto(mock.paths.conversation);
  await expect(page.getByTestId('session-workbench-header').locator('.swb-header-status')).toHaveText('等你决定');
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
  return mock;
}

for (const viewport of viewports) {
  const phone = viewport.name === 'mobile';

  test(`wait-own-s1 ${viewport.name}`, async ({ page }) => {
    const mock = await openWaiting(page, viewport);
    // The header, the sidebar row, the bar and the list all say 等你决定 in honey, though the sidebar read still says "running".
    await expect(page.locator('.swb-header-status')).toHaveClass(/is-wait/);
    const bar = page.locator('.v3-inflight');
    await expect(bar).toHaveText('等你 1');
    await expect(bar.locator('span.is-honey')).toHaveCount(1);
    await expect(bar.locator('.v3-dot.is-run')).toHaveCount(0);
    if (!phone) {
      const row = page.locator('.v3-roster-sub[data-state="waiting"]');
      await expect(row).toHaveCount(1);
      await expect(row).toContainText('等你决定');
      await expect(row.locator('.v3-dot.is-honey')).toHaveCount(1);
      await expect(page.locator('.v3-roster-sub[data-state="running"]')).toHaveCount(0);
    }
    await bar.click();
    const chip = page.locator('.v3-inflight-pop .v3-inflight-row .ui-chip');
    await expect(chip).toHaveText('等你决定');
    await expect(chip).toHaveClass(/ui-chip-warning/);
    // And it stays so: the sidebar read is asked again and still says "running".
    await page.waitForTimeout(600);
    await expect(chip).toHaveText('等你决定');
    await page.screenshot({ path: `${OUT_DIR}/wait-own-s1-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });

  // 它做过什么 of 我的助理 after it handed the intro task to a new colleague (run 52, hidden/13-own.png): no business task exists, one delegation does.
  test(`handoffs-s1 ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    await installSettingsMocks(page);
    await page.route((url) => /^\/api\/agents\/[^/]+\/tasks\/?$/.test(url.pathname), (route) => route.fulfill({ json: [] }));
    await page.goto(`/agents/${ME.id}/settings/history`);
    await expect(page.getByRole('heading', { name: '它做过什么' })).toBeVisible();
    const card = page.locator('.v3-stat', { hasText: '交给同事的事' });
    await expect(card).toContainText('1');
    await expect(card).toContainText('近 30 天，你发起的');
    await expect(page.getByText('交出去的事')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '分给它的任务' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/handoffs-s1-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });

  // 规则 of 我的助理 with only run 51's leftovers pending (past their deadline and the age cap): nothing to decide, no 待处理审批 (colleague-s3-me).
  // The same page with one row that still waits: 待处理审批 (1), and the list it opens offers 批准 / 拒绝 on that row only; a row only someone
  // else can decide (a delegated manager reads this list, resolve refuses them: can_decide false) is listed as waiting for them, without buttons.
  for (const waiting of [false, true]) {
    test(`pending-${waiting ? 'one' : 'none'}-s1 ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      const mock = await mockMemberApp(page, { theme: 'light' });
      await installSettingsMocks(page);
      const row = (id: string, over: Record<string, unknown>) => ({
        id, agent_id: ME.id, action_type: 'plaza_create_post', details: {}, status: 'pending', expired: false, can_decide: true, created_at: new Date().toISOString(), resolved_at: null,
        resolved_by: null, decision_id: `approval:${id}`, tool_name: null, normalized_arguments: null, input_hash: null, policy_snapshot_hash: null,
        expires_at: new Date(Date.now() + 25 * 60_000).toISOString(), consumed_at: null, execution_status: 'pending', execution_receipt: null, team_reviewers: [], ...over,
      });
      const stale = row('stale-1', { expired: true, can_decide: false, created_at: '2026-11-08T04:00:00+00:00', expires_at: '2026-11-08T04:30:00+00:00' });
      const someoneElses = row('others-1', { can_decide: false });
      await page.route((url) => /^\/api\/agents\/[^/]+\/approvals$/.test(url.pathname), (route) => route.fulfill({
        json: waiting ? [row('waiting-1', {}), someoneElses, stale] : [stale] }));
      await page.goto(`/agents/${ME.id}/settings/rules`);
      await expect(page.getByRole('heading', { name: '什么时候问你' })).toBeVisible();
      const entry = page.getByRole('button', { name: /待处理审批/ });
      if (waiting) {
        await expect(entry).toHaveText('待处理审批 (1)');
        await entry.click();
        await expect(page.getByText('1 项待审批')).toBeVisible();
        await expect(page.getByRole('button', { name: '批准' })).toHaveCount(1);
        await expect(page.getByText('已过期')).toHaveCount(1);
        await expect(page.getByText('等其他人决定')).toHaveCount(1);
      } else {
        await expect(entry).toHaveCount(0);
      }
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT_DIR}/pending-${waiting ? 'one' : 'none'}-s1-${viewport.name}.png` });
      expect(mock.unmocked).toEqual([]);
    });
  }
}
