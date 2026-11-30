/**
 * V3W4-SESSION: an interrupted identity check does not log the member out.
 * Real browser, real App.tsx; only the network is faked (page.route aborts /api/auth/me).
 * Screenshots at 1440×900 and 390×844 go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w4-session/.
 *
 *   V3_PORT=3155 npx playwright test -c playwright.v3.config.ts e2e/v3/w4-session.visual.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockMemberApp } from './mockApi';

const OUT_DIR = process.env.V3_SHOT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w4-session';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

/** Answers every /api/auth/me with a dropped connection until `up()` is called, then defers to the member mock. */
async function meBehindDroppedConnection(page: Page) {
  let down = true;
  let calls = 0;
  await page.route(/\/api\/auth\/me(\?.*)?$/, (route) => {
    calls += 1;
    if (down) return route.abort('connectionrefused');
    return route.fallback();
  });
  return { up: () => { down = false; }, calls: () => calls };
}

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

for (const viewport of viewports) {
  test(`cannot-reach page keeps the login, 重试 opens the app ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    const me = await meBehindDroppedConnection(page);

    await page.goto('/');
    await expect(page.getByText('连不上服务器')).toBeVisible();
    // v3 w4 round 2: the hint says the service is not answering (it also fits a 5xx); the page now has a way out.
    await expect(page.getByText('服务暂时没有响应，请稍后再试。')).toBeVisible();
    await expect(page.getByRole('button', { name: '重试' })).toBeVisible();
    await expect(page.getByRole('button', { name: '退出登录' })).toBeVisible();
    // The login form must not appear and the stored login must survive.
    await expect(page).not.toHaveURL(/\/login/);
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('v3-mock-token');
    expect(me.calls()).toBe(3);
    await page.screenshot({ path: `${OUT_DIR}/unreachable-${viewport.name}.png` });

    me.up();
    await page.getByRole('button', { name: '重试' }).click();
    await expect(page.getByText('连不上服务器')).toHaveCount(0);
    await expect(page.getByRole('link', { name: '我的助理' }).first()).toBeVisible();
    await expect(page).not.toHaveURL(/\/login/);
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('v3-mock-token');
    expect(me.calls()).toBe(4);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/after-retry-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });
}

for (const viewport of viewports) {
  // Reference for after-retry-*.png: the same page when nothing went wrong.
  test(`normal load for comparison ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    await page.goto('/');
    await expect(page.getByRole('link', { name: '我的助理' }).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/normal-load-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });
}

test('one dropped connection while the page loads does not log the member out', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
  let calls = 0;
  await page.route(/\/api\/auth\/me(\?.*)?$/, (route) => {
    calls += 1;
    if (calls === 1) return route.abort('connectionreset');
    return route.fallback();
  });

  await page.goto('/');
  await expect(page.getByRole('link', { name: '我的助理' }).first()).toBeVisible();
  await expect(page).not.toHaveURL(/\/login/);
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('v3-mock-token');
  expect(calls).toBe(2);
  expect(mock.unmocked).toEqual([]);
});

test('a 401 from /auth/me still ends the login and shows the login page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockMemberApp(page, { theme: 'light', lang: 'zh' });
  await page.route(/\/api\/auth\/me(\?.*)?$/, (route) =>
    route.fulfill({ status: 401, json: { detail: 'User not found or inactive' } }),
  );

  await page.goto('/');
  // mockMemberApp re-seeds the token on every page load, so only the page is asserted here;
  // App.coldStart.test.tsx asserts that the stored token is removed.
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText('连不上服务器')).toHaveCount(0);
});

test('a server that keeps answering 503 does not trap the member: 退出登录 clears the login and opens the login form', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockMemberApp(page, { theme: 'light', lang: 'zh' });
  let calls = 0;
  await page.route(/\/api\/auth\/me(\?.*)?$/, (route) => {
    calls += 1;
    return route.fulfill({ status: 503, json: { detail: 'Security audit unavailable' } });
  });

  await page.goto('/');
  await expect(page.getByText('连不上服务器')).toBeVisible();
  expect(calls).toBe(3);
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('v3-mock-token');
  await page.screenshot({ path: `${OUT_DIR}/unreachable-503-desktop.png` });

  // Same page, no reload: the mock's init script does not run again, so the token is really gone.
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText('连不上服务器')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('current_tenant_id'))).toBeNull();
  expect(calls).toBe(3);
});
