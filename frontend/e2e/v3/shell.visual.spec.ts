/**
 * Shell slice visual pass: colleague list, conversation header, composer, in-flight bar, login.
 * Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/shell/<state>-<desktop|mobile>.png and are
 * compared by eye with /Users/rocky243/hiveclaw-evidence/p1/ui-v3/proto/<state>-<desktop|mobile>.png.
 *
 *   V3_PORT=3102 npx playwright test -c playwright.v3.config.ts e2e/v3/shell.visual.spec.ts
 *
 * State ids follow the prototype where it has one (hello-s1, hello-s2, inflight-s1). The others are
 * frames of the conversation page: frame-conversation, frame-list (phones: the colleague list view),
 * frame-plus-menu, and login (no prototype state).
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp } from './mockApi';
import { emptyConversation, inflightWork, soloColleague } from './shell.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/shell';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

async function shoot(page: Page, state: string, viewport: string, suffix = '') {
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${OUT_DIR}/${state}-${viewport}${suffix}.png` });
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'page must not scroll sideways').toBeLessThanOrEqual(0);
}

for (const viewport of viewports) {
  const phone = viewport.name === 'mobile';

  test.describe(viewport.name, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    });

    // hello-s1: one colleague, an empty conversation. No sidebar; the colleague greets and offers examples.
    test('hello-s1', async ({ page }) => {
      const mock = await mockMemberApp(page, { theme: 'light' });
      await soloColleague(page);
      await emptyConversation(page);
      await page.goto(mock.paths.conversation);

      const hello = page.getByTestId('hello-greeting');
      await expect(hello).toBeVisible();
      await expect(hello).toContainText('你好，我是你的助理');
      await expect(hello.getByRole('button')).toHaveCount(3);
      // One colleague: the list is not on the page.
      await expect(page.locator('.v3-roster:visible')).toHaveCount(0);
      // Default conversation: the composer shows the input, attach, "+", the model label and a send button; no usage percentage.
      await expect(page.getByTestId('session-composer-input')).toBeVisible();
      await expect(page.getByTestId('session-composer-attach')).toBeVisible();
      await expect(page.getByTestId('session-composer-model-badge')).toContainText('Claude');
      await expect(page.getByTestId('session-composer-stop')).toHaveCount(0);
      await expect(page.getByTestId('session-composer-permission-badge')).toHaveCount(0);
      // Header: avatar, name, one line of duty, history, settings icon to /agents/:id/settings.
      const header = page.getByTestId('session-workbench-header');
      await expect(header).toContainText('我的助理');
      await expect(header).toContainText('你的总助理');
      await expect(header.locator('.ui-avatar')).toBeVisible();
      await expect(header.locator('a.swb-header-settings')).toHaveAttribute('href', `/agents/${COLLEAGUES[0].id}/settings`);
      await shoot(page, 'hello-s1', viewport.name);
      await noHorizontalScroll(page);
      expect(mock.unmocked, 'every /api request of this state should be mocked').toEqual([]);
    });

    // hello-s2: an example was clicked; it only filled the input box.
    test('hello-s2', async ({ page }) => {
      const mock = await mockMemberApp(page, { theme: 'light' });
      await soloColleague(page);
      await emptyConversation(page);
      await page.goto(mock.paths.conversation);

      const chip = page.getByRole('button', { name: '帮我写本周周报' });
      await chip.click();
      await expect(page.getByTestId('session-composer-input')).toHaveValue('帮我写本周周报');
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await shoot(page, 'hello-s2', viewport.name);
      await noHorizontalScroll(page);
      expect(mock.unmocked).toEqual([]);
    });

    // inflight-s1: "在办 2 · 等你 1" above the composer; clicking lists the work across colleagues, waiting first.
    test('inflight-s1', async ({ page }) => {
      const mock = await mockMemberApp(page, { theme: 'light' });
      await inflightWork(page);
      await page.goto(mock.paths.conversation);

      const bar = page.locator('.v3-inflight');
      await expect(bar).toBeVisible();
      await expect(bar).toContainText('在办 2');
      await expect(bar).toContainText('等你 1');
      if (!phone) {
        // The list: waiting colleague first; each row also shows its state in the sidebar.
        const rows = page.locator('.v3-roster-row');
        await expect(rows).toHaveCount(4);
        await expect(rows.first().locator('.v3-roster-sub')).toHaveText(/等你决定/);
        await expect(page.locator('.v3-roster-sub[data-state="running"]')).toHaveCount(2);
      }
      await bar.click();
      const pop = page.getByRole('dialog', { name: '在办清单' });
      await expect(pop).toBeVisible();
      const popRows = pop.locator('.v3-inflight-row');
      await expect(popRows).toHaveCount(3);
      await expect(popRows.first()).toContainText('等你决定');
      await shoot(page, 'inflight-s1', viewport.name);
      await noHorizontalScroll(page);
      expect(mock.unmocked).toEqual([]);
    });

    // The conversation frame: colleague list (desktop), header, composer.
    test('frame-conversation', async ({ page }) => {
      const mock = await mockMemberApp(page, { theme: 'light' });
      await page.goto(mock.paths.conversation);
      await expect(page.getByText('周报已经写好了').first()).toBeVisible();

      if (!phone) {
        const roster = page.locator('.v3-roster');
        await expect(roster).toBeVisible();
        expect((await roster.boundingBox())?.width).toBe(248);
        await expect(page.locator('.v3-roster-row')).toHaveCount(COLLEAGUES.length);
        // Footer: exactly 资料, 新同事, 设置; the company console is not here.
        const foot = page.locator('.v3-roster-foot-item');
        await expect(foot).toHaveText(['资料', '新同事', '设置']);
        await expect(page.locator('.v3-roster-foot a[href="/knowledge"]')).toHaveCount(1);
        await expect(page.locator('.v3-roster-foot a[href="/settings"]')).toHaveCount(1);
        await expect(page.locator('.v3-roster-foot a[href^="/enterprise"]')).toHaveCount(0);
      } else {
        // Phones: the conversation fills the screen and the header has a way back to the list.
        await expect(page.locator('.v3-roster:visible')).toHaveCount(0);
        await expect(page.getByRole('button', { name: '返回同事列表' })).toBeVisible();
      }
      await expect(page.getByTestId('session-workbench-header').locator('a.swb-header-settings')).toBeVisible();
      await shoot(page, 'frame-conversation', viewport.name);
      await noHorizontalScroll(page);
      expect(mock.unmocked).toEqual([]);
    });

    // Phones: the back control opens the colleague list as its own view.
    if (phone) {
      test('frame-list', async ({ page }) => {
        const mock = await mockMemberApp(page, { theme: 'light' });
        await inflightWork(page);
        await page.goto(mock.paths.conversation);
        await expect(page.getByText('周报已经写好了').first()).toBeVisible();
        await page.getByRole('button', { name: '返回同事列表' }).click();
        const roster = page.locator('.v3-roster');
        await expect(roster).toBeVisible();
        expect((await roster.boundingBox())?.width).toBe(viewport.width);
        await expect(page.locator('.v3-roster-row')).toHaveCount(COLLEAGUES.length);
        await shoot(page, 'frame-list', viewport.name);
        await noHorizontalScroll(page);
        // Choosing a colleague goes to the conversation and the list closes.
        await page.locator('.v3-roster-row').nth(1).click();
        await expect(page.locator('.v3-roster:visible')).toHaveCount(0);
        expect(mock.unmocked).toEqual([]);
      });
    }

    // The "+" menu: 上传, 从资料里选 (when projects exist), 先给我看计划, 一直做到完成, 这次怎么办事.
    test('frame-plus-menu', async ({ page }) => {
      const mock = await mockMemberApp(page, { theme: 'light' });
      await page.goto(mock.paths.conversation);
      await expect(page.getByText('周报已经写好了').first()).toBeVisible();
      await page.getByRole('button', { name: '打开输入区操作' }).click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: /上传/ })).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: /先给我看计划/ })).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: /这次怎么办事/ })).toBeVisible();
      await shoot(page, 'frame-plus-menu', viewport.name);
      await noHorizontalScroll(page);
      expect(mock.unmocked).toEqual([]);
    });
  });
}

// The HiveClaw brand row opens the account menu (account settings, notifications, logout; the company console for admins).
// v3 fix: theme and language left the menu; 设置 › 显示 offers them (f0.visual.spec.ts changes the theme there).
test('frame-account-menu desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  await page.goto(mock.paths.conversation);
  await expect(page.getByText('周报已经写好了').first()).toBeVisible();
  await page.getByRole('button', { name: /HiveClaw/ }).click();
  const menu = page.locator('.v3-roster-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('button', { name: '退出登录' })).toBeVisible();
  await shoot(page, 'frame-account-menu', 'desktop');
  // v3 fix: was a click on 主题 that switched to dark; the menu no longer repeats what 设置 hosts.
  await expect(menu.getByRole('button', { name: '主题' })).toHaveCount(0);
  await expect(menu.getByRole('link')).toHaveCount(0);
  expect(mock.unmocked).toEqual([]);
});

// First paint: while the colleague list is still loading the page already reserves the 248px column,
// so a member with several colleagues does not see the content jump. The checks read the page once,
// without retrying, while the colleague request is still held back.
test('roster keeps its column while the colleague list loads', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/api\/agents\/?(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await held;
    return route.fallback();
  });
  await page.goto(mock.paths.conversation, { waitUntil: 'commit' });
  const layout = page.locator('.app-layout.v3-shell');
  await layout.waitFor({ state: 'attached' });
  const loading = await page.evaluate(() => {
    const root = document.querySelector('.app-layout.v3-shell');
    const roster = document.querySelector('.v3-roster');
    return {
      className: root?.className ?? '',
      rosterWidth: roster ? Math.round(roster.getBoundingClientRect().width) : 0,
      emptyNote: Boolean(document.querySelector('.v3-roster-empty')),
      rows: document.querySelectorAll('.v3-roster-row').length,
    };
  });
  expect(loading.className).not.toContain('no-roster');
  expect(loading.rosterWidth).toBe(248);
  expect(loading.emptyNote).toBe(false);
  expect(loading.rows).toBe(0); // the list really was still loading
  release();
  await expect(page.locator('.v3-roster-row')).toHaveCount(COLLEAGUES.length);
  await expect(layout).not.toHaveClass(/no-roster/);
  expect(mock.unmocked).toEqual([]);
});

// One dark state: the in-flight list at desktop.
test('inflight-s1 dark', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'dark' });
  await inflightWork(page);
  await page.goto(mock.paths.conversation);
  await page.locator('.v3-inflight').click();
  await expect(page.getByRole('dialog', { name: '在办清单' })).toBeVisible();
  await shoot(page, 'inflight-s1', 'desktop', '-dark');
  expect(mock.unmocked).toEqual([]);
});

// Login: no prototype state; calm card on the page colour with the HiveClaw lockup.
for (const viewport of viewports) {
  test(`login ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('i18nextLng', 'zh'));
    const unmocked: string[] = [];
    await page.route('**/api/**', (route) => {
      const url = new URL(route.request().url());
      // `**/api/**` also matches Vite's /src/api/... modules; only real API paths are ours.
      if (!url.pathname.startsWith('/api/')) return route.fallback();
      if (url.pathname === '/api/auth/registration-config') return route.fulfill({ json: { allow_registration: false } });
      if (url.pathname === '/api/auth/oidc/config') return route.fulfill({ json: { enabled: false } });
      if (url.pathname === '/api/enterprise/system-settings/notification_bar/public') return route.fulfill({ json: { enabled: false, text: '' } });
      unmocked.push(`${route.request().method()} ${url.pathname}`);
      return route.fulfill({ status: 404, json: { detail: 'not mocked' } });
    });
    await page.goto('/login');
    await expect(page.locator('.login-page.v3-auth')).toBeVisible();
    await expect(page.getByText('HiveClaw').first()).toBeVisible();
    await shoot(page, 'login', viewport.name);
    await noHorizontalScroll(page);
    expect(unmocked, 'the login page should only need its config reads').toEqual([]);
  });
}
