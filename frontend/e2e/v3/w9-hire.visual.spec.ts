/**
 * Wave 9 (run 57, hire-s3): a colleague whose only conversation is the one 我的助理 started with it (a delegation, which
 * the member can read but not write in) opened on that transcript: the old 「🤖 委派对话」 banner, the assistant's
 * instruction as a right-hand bubble, and no composer. Opening a colleague now lands where the member can write: the
 * latest conversation they can write in, else a new conversation with the colleague's greeting. The delegation stays
 * in History. A colleague the member cannot use still opens on its latest conversation, never on a greeting it cannot
 * answer (agy review of 944ecba3d, finding 2).
 *
 * Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w9-hire/.
 *
 *   V3_PORT=3166 npx playwright test -c playwright.v3.config.ts e2e/v3/w9-hire.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, agentRow, mockMemberApp } from './mockApi';

const OUT_DIR = process.env.V3_OUT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w9-hire';
const NEW_COLLEAGUE = COLLEAGUES[1];
const DELEGATION_TITLE = '请用一句话介绍你能做什么';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

test.beforeAll(async () => { await mkdir(OUT_DIR, { recursive: true }); });

/** The new colleague's session list: only the conversation 我的助理 started with it right after it was created.
 * Shaped like backend/app/api/chat_sessions.py lists it for the member (read_only true). */
async function onlyTheDelegation(page: Page) {
  const delegation = {
    id: '8e57a9e7-0000-4000-8000-000000000090',
    title: DELEGATION_TITLE,
    agent_id: NEW_COLLEAGUE.id,
    source_channel: 'agent',
    participant_type: 'agent',
    session_kind: 'delegation_run',
    runtime_source: 'delegation',
    read_only: true,
    created_at: '2026-11-29T08:58:00Z',
    updated_at: '2026-11-29T08:59:00Z',
    last_message_at: '2026-11-29T08:59:00Z',
    message_count: 2,
  };
  await page.route(new RegExp(`/api/agents/${NEW_COLLEAGUE.id}/sessions(\\?.*)?$`), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([delegation]) });
  });
}

/** Messages, runs, or a server-side conversation created by merely opening the page. */
function watchWrites(page: Page) {
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/messages|\/chat\b|\/runs\b|\/sessions\/?$/.test(new URL(request.url()).pathname)) sent.push(request.url());
  });
  return sent;
}

for (const viewport of viewports) {
  test(`a new colleague opens where the member can write ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    await onlyTheDelegation(page);
    const sent = watchWrites(page);

    await page.goto(`/agents/${NEW_COLLEAGUE.id}#chat`);
    const header = page.getByTestId('session-workbench-header');
    await expect(header.getByText(NEW_COLLEAGUE.name).first()).toBeVisible();
    await expect(page.getByTestId('session-composer-input'), 'the default view has the composer').toBeVisible();
    await expect(page.getByTestId('hello-greeting')).toBeVisible();
    await expect(page.getByText('委派对话')).toHaveCount(0);
    await expect(page.getByText(DELEGATION_TITLE)).toHaveCount(0);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT_DIR}/hire-s3-${viewport.name}.png` });
    expect(sent, 'opening a colleague sends nothing').toEqual([]);
    expect(mock.unmocked).toEqual([]);
  });
}

test('a colleague the member cannot use opens on its latest conversation, not a greeting desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  await onlyTheDelegation(page);
  const readOnlyRow = {
    ...agentRow(NEW_COLLEAGUE, 1, false),
    access_level: 'read',
    is_owner: false,
    action_capabilities: {
      can_use: false, can_manage: false, can_manage_schedule: false, can_manage_channel: false,
      can_manage_permissions: false, can_transfer_ownership: false,
    },
  };
  await page.route(new RegExp(`/api/agents/${NEW_COLLEAGUE.id}$`), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(readOnlyRow) });
  });
  const sent = watchWrites(page);

  await page.goto(`/agents/${NEW_COLLEAGUE.id}#chat`);
  await expect(page.getByText(DELEGATION_TITLE).first(), 'the latest conversation opens').toBeVisible();
  await expect(page.getByTestId('hello-greeting')).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT_DIR}/cannot-use-desktop.png` });
  expect(sent, 'opening a colleague sends nothing').toEqual([]);
  expect(mock.unmocked).toEqual([]);
});
