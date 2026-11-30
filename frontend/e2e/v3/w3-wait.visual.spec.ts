/**
 * v3 wave 3, slice wait: who is waiting for the member, said once and in honey everywhere.
 * Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-wait/<state>-<desktop|mobile>.png and are compared by eye
 * with the run-51 lab shot (compare/run51/inflight-s1.png) and the prototype (proto/inflight-s1-*.png).
 *
 *   V3_PORT=3142 npx playwright test -c playwright.v3.config.ts e2e/v3/w3-wait.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, SESSION_ID, mockMemberApp } from './mockApi';
import { SCENARIOS, mockCards } from './cards.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-wait';
const RUN_ID = '9e57a9e7-0000-4000-8000-000000000030'; // the run behind the card in SCENARIOS['approve-native-waiting']
const CHILD_SESSION = '8e57a9e7-0000-4000-8000-000000000041';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

test.beforeAll(async () => { await mkdir(OUT_DIR, { recursive: true }); });

// The run exactly as session_control_plane._runtime_task_payload sends it for a web-chat turn: the conversation is both
// its parent and its child session, and it says nothing about "enterable".
const ownTurn = {
  id: RUN_ID, runtime_task_id: RUN_ID, task_type: 'web_chat_turn', status: 'running',
  parent_session_id: SESSION_ID, child_session_id: SESSION_ID, metadata: {},
};
// A task handed to 周报助手, as _runtime_task_runtime_row sends it: labelled by its task type, the colleague's name in its own field
// (child_agent_name, from RuntimeTask.child_agent_name), and the metadata the orchestrator writes, which has no name for them.
// v3 w3: this used to put the name in metadata.target_agent_name, a shape the backend never sends.
const handedOver = {
  runtime_task_id: 'a1b2c3d4-0000-4000-8000-000000000051', task_type: 'delegation', runtime_kind: 'peer_a2a', label: 'delegation',
  child_agent_name: COLLEAGUES[1].name, status: 'awaiting_approval', parent_session_id: SESSION_ID, child_session_id: CHILD_SESSION,
  enterable: true, metadata: { message_count: 3, parent_agent_name: COLLEAGUES[0].name },
};

async function open(page: Page, viewport: (typeof viewports)[number], sections: Record<string, unknown[]>) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  await mockCards(page, SCENARIOS['approve-native-waiting']);
  await page.route(/\/api\/agents\/[^/]+\/sessions\/[^/]+\/workbench$/, (route) => route.fulfill({ json: {
    schema: 'hive.ccplus.session_workbench.v1', audience: 'user', operator_details_available: false, agent_id: COLLEAGUES[0].id,
    session: { id: SESSION_ID }, active_run: null, runtime_tasks: [], goals: [], teams: [], controls: {}, runtime_sections: sections,
    turn: { truth_source: 'chat_transcript_events', event_count: 0, checkpoint_count: 0 },
  } }));
  // The member opens the conversation while it waits for them, so the sidebar read already stores the wait. (The moment the card
  // arrives live, before the read can know, is covered by src/pages/Layout.sidebar-wait.test.tsx.)
  await page.route(/\/api\/agents\/sessions\/sidebar(\?.*)?$/, (route) => route.fulfill({ json: [{
    agent_id: COLLEAGUES[0].id, session_id: SESSION_ID, last_message_at: new Date().toISOString(),
    preview: '在公司广场发一条帖子：本周销售周报已经发到销售群', state: 'waiting',
  }] }));
  await page.goto(mock.paths.conversation);
  // v3 w3: the ask slice names the plaza-post approval buttons by the action (发出 / 先别发), so the card is ready when 发出 shows.
  await expect(page.getByRole('button', { name: '发出', exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
  return mock;
}

for (const viewport of viewports) {
  const phone = viewport.name === 'mobile';

  // The conversation's own approval wait: the card is in the conversation, so no honey line says "一位同事 在等你"; the sidebar
  // row, the bar and the list all say 等你决定 in honey. (This card is the Session V2 form only; the rows the line is built from
  // need the compatibility event too, so the red run for the line itself is MemberWaiterLines.test.tsx.)
  test(`wait-own-s1 ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport, { runs: [ownTurn] });
    await expect(page.getByTestId('member-waiter')).toHaveCount(0);
    await expect(page.getByText('一位同事')).toHaveCount(0);
    const bar = page.locator('.v3-inflight');
    await expect(bar).toHaveText('等你 1');
    await expect(bar.locator('span.is-honey')).toHaveCount(1);
    await expect(bar.locator('.v3-dot.is-honey')).toHaveCount(1);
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
    await page.screenshot({ path: `${OUT_DIR}/wait-own-s1-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });

  // The member's own wait and a task handed to another colleague that also waits: one line, for the colleague, by name.
  test(`wait-colleague-s1 ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport, { runs: [ownTurn], peer_a2a: [handedOver] });
    const lines = page.getByTestId('member-waiter');
    await expect(lines).toHaveCount(1);
    await expect(lines).toHaveText('周报助手 在等你');
    await expect(page.getByText('一位同事')).toHaveCount(0);
    const box = await lines.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= viewport.width, 'the line fits the screen').toBe(true);
    await page.screenshot({ path: `${OUT_DIR}/wait-colleague-s1-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });
}
