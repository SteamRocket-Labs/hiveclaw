/**
 * Wave 8 (run 56):
 * 1. 我的助理 wears the ink hexagon while its binding is still loading. In run 56 the phone showed another colleague's
 *    glyph (a teal book) next to 「我的助理」 for a few seconds after a fresh load (report-s1-mobile.png at 3 s).
 * 2. The footer's 新同事 opens a fresh conversation with 我的助理, its input already started with 「帮我建一位同事：」
 *    (design.html hire flow). It used to go to '/', which re-opened 我的助理's last conversation.
 *
 * Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w8-entry/.
 *
 *   V3_PORT=3166 npx playwright test -c playwright.v3.config.ts e2e/v3/w8-entry.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp } from './mockApi';

const OUT_DIR = process.env.V3_OUT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w8-entry';
const ASSISTANT_ID = COLLEAGUES[0].id;

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

test.beforeAll(async () => { await mkdir(OUT_DIR, { recursive: true }); });

async function open(page: Page, viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  page.on('pageerror', (error) => process.stderr.write(`[w8-entry] page error: ${error.message}\n`));
  return mockMemberApp(page, { theme: 'light' });
}

async function shoot(page: Page, name: string, viewport: (typeof viewports)[number]) {
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${OUT_DIR}/${name}-${viewport.name}.png` });
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'page must not scroll sideways').toBeLessThanOrEqual(0);
}

for (const viewport of viewports) {
  test.describe(viewport.name, () => {
    test('我的助理 wears the hexagon while its binding is still loading', async ({ page }) => {
      // Production stores the default assistant as "My Assistant"; the page shows it as 我的助理 before the binding arrives.
      const storedName = COLLEAGUES[0].name;
      COLLEAGUES[0].name = 'My Assistant';
      try {
        const mock = await open(page, viewport);
        let bindingAnswered = false;
        await page.route(/\/api\/assistant(\?.*)?$/, async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 15000));
          bindingAnswered = true;
          await route.fallback();
        });
        await page.goto(mock.paths.conversation);
        const header = page.getByTestId('session-workbench-header');
        await expect(header.getByText('我的助理').first()).toBeVisible({ timeout: 12000 });
        await expect(page.getByText('周报已经写好了').first()).toBeVisible({ timeout: 12000 });
        expect(bindingAnswered, 'the binding must still be loading for this check').toBe(false);
        await expect(header.locator('.ui-avatar')).toHaveAttribute('data-glyph', 'hex');
        const turnFaces = page.locator('.session-tui-history .ui-avatar, [data-testid="conversation-turn"] .ui-avatar');
        for (const face of await turnFaces.all()) {
          if (await face.evaluate((node) => node.classList.contains('ui-avatar-person'))) continue;
          await expect(face).toHaveAttribute('data-glyph', 'hex');
        }
        await shoot(page, 'face-before-binding', viewport);
        expect(bindingAnswered).toBe(false);
        expect(mock.unmocked).toEqual([]);
      } finally {
        COLLEAGUES[0].name = storedName;
      }
    });

    test('新同事 opens a fresh conversation with 我的助理, its input started', async ({ page }) => {
      const mock = await open(page, viewport);
      const sent: string[] = [];
      page.on('request', (request) => {
        if (request.method() === 'POST' && /\/messages|\/chat\b|\/runs\b/.test(new URL(request.url()).pathname)) sent.push(request.url());
      });
      await page.goto(mock.paths.conversation);
      await expect(page.getByText('周报已经写好了').first()).toBeVisible();
      if (viewport.name === 'mobile') await page.getByRole('button', { name: '返回同事列表' }).click();
      await page.locator('.v3-roster-foot-item', { hasText: '新同事' }).click();

      await expect(page.getByTestId('hello-greeting')).toBeVisible();
      await expect(page.getByTestId('session-composer-input')).toHaveValue('帮我建一位同事：');
      await expect(page.getByText('周报已经写好了')).toHaveCount(0);
      const url = new URL(page.url());
      expect(url.pathname).toBe(`/agents/${ASSISTANT_ID}`);
      expect(url.searchParams.get('session_id')).toBeNull();
      await expect(page.getByTestId('session-workbench-header').getByText('我的助理').first()).toBeVisible();
      await shoot(page, 'new-colleague', viewport);
      await noHorizontalScroll(page);
      expect(sent, 'nothing is sent until the member sends it').toEqual([]);
      expect(mock.unmocked).toEqual([]);
    });
  });
}

// v3 w8 review (agy, serious 2): the started words belong to the hire conversation. Left untouched, they used to follow the
// member into History › 新建对话 and into another colleague's input, since the input is kept across conversations.
test('the started words stay with the hire conversation', async ({ page }) => {
  const mock = await open(page, viewports[0]);
  const input = page.getByTestId('session-composer-input');
  await page.goto(mock.paths.conversation);
  await expect(page.getByText('周报已经写好了').first()).toBeVisible();

  await page.locator('.v3-roster-foot-item', { hasText: '新同事' }).click();
  await expect(input).toHaveValue('帮我建一位同事：');
  await page.getByRole('button', { name: '历史' }).click();
  await page.getByRole('button', { name: /新建对话/ }).click();
  await expect(page.getByTestId('hello-greeting')).toBeVisible();
  await expect(input, 'a plain 新建对话 starts empty').toHaveValue('');

  await page.locator('.v3-roster-foot-item', { hasText: '新同事' }).click();
  await expect(input).toHaveValue('帮我建一位同事：');
  await page.locator('.v3-roster-row', { hasText: '周报助手' }).click();
  await expect(page).toHaveURL(new RegExp(`/agents/${COLLEAGUES[1].id}`));
  await expect(input, 'another colleague does not get the hire words').toHaveValue('');
  expect(mock.unmocked).toEqual([]);
});

// v3 w8 recheck (agy, new 2): a member with no conversations yet clicks 新同事 while the conversation list is still
// loading. The empty list then arrives; it must not open a second new conversation over the hire one.
test('新同事 while an empty conversation list is loading keeps the started words', async ({ page }) => {
  const mock = await open(page, viewports[0]);
  let listsAnswered = 0;
  await page.route(new RegExp(`/api/agents/${ASSISTANT_ID}/sessions(\\?.*)?$`), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    listsAnswered += 1;
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }).catch(() => undefined);
  });
  await page.goto(`/agents/${ASSISTANT_ID}#chat`);
  const foot = page.locator('.v3-roster-foot-item', { hasText: '新同事' });
  await expect(foot).toBeVisible();
  // Wait for the binding so 新同事 opens the hire conversation (before it, 新同事 goes to '/', a recorded limit).
  await expect(page.locator('.v3-roster-row .ui-avatar-ink').first()).toBeVisible();
  expect(listsAnswered, 'the first list must still be loading').toBe(0);
  await foot.click();
  const input = page.getByTestId('session-composer-input');
  await expect(input).toHaveValue('帮我建一位同事：');
  await expect.poll(() => listsAnswered, { timeout: 10_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  await expect(input, 'the empty list did not replace the hire conversation').toHaveValue('帮我建一位同事：');
  expect(mock.unmocked).toEqual([]);
});
