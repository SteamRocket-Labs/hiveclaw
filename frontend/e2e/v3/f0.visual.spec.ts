/**
 * F0 visual pass: the conversation page, a settings page and an admin page, at
 * 1440x900 and 390x844, light and dark. Screenshots go to
 * /Users/rocky243/hiveclaw-evidence/p1/ui-v3/f0/ for comparison with the prototype
 * references in /Users/rocky243/hiveclaw-evidence/p1/ui-v3/proto/.
 *
 *   V3_PORT=3101 npx playwright test -c playwright.v3.config.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockMemberApp } from './mockApi';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/f0';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;
const themes = ['light', 'dark'] as const;

type Screen = {
  name: string;
  mock: { admin?: boolean; platformAdmin?: boolean };
  path: (conversation: string) => string;
  ready: (page: Page) => Promise<void>;
};

const screens: Screen[] = [
  {
    name: 'conversation',
    mock: {},
    path: (conversation) => conversation,
    ready: async (page) => {
      await expect(page.getByText('周报已经写好了').first()).toBeVisible();
    },
  },
  {
    name: 'settings',
    mock: { admin: true },
    path: () => '/enterprise/users',
    ready: async (page) => {
      await expect(page.locator('.main-content, main').first()).toBeVisible();
    },
  },
  {
    name: 'admin',
    mock: { platformAdmin: true },
    path: () => '/admin/platform-settings',
    ready: async (page) => {
      await expect(page.locator('.main-content, main').first()).toBeVisible();
    },
  },
];

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

for (const viewport of viewports) {
  for (const theme of themes) {
    for (const screen of screens) {
      test(`${screen.name} ${viewport.name} ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        const mock = await mockMemberApp(page, { theme, ...screen.mock });
        await page.goto(screen.path(mock.paths.conversation));
        await screen.ready(page);
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: `${OUT_DIR}/${screen.name}-${viewport.name}-${theme}.png` });
        expect(mock.unmocked, 'every /api request of this screen should be mocked').toEqual([]);
      });
    }
  }
}

// With no saved choice the theme follows the operating system and <html> carries no data-theme.
for (const scheme of themes) {
  test(`theme follows the system by default (${scheme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: scheme });
    const mock = await mockMemberApp(page);
    await page.goto(mock.paths.conversation);
    await expect(page.getByText('周报已经写好了').first()).toBeVisible();
    const state = await page.evaluate(() => ({
      attribute: document.documentElement.getAttribute('data-theme'),
      stored: localStorage.getItem('theme'),
      page: getComputedStyle(document.documentElement).getPropertyValue('--page').trim(),
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
    }));
    expect(state.attribute).toBeNull();
    expect(state.stored).toBeNull();
    expect(state.page.toLowerCase()).toBe(scheme === 'dark' ? '#0c0c0d' : '#f3f3f1');
    expect(state.colorScheme).toBe(scheme);
  });
}

// Choosing a theme stores that explicit choice; the choice then survives a reload even if the system
// disagrees. (v3: the shell slice moved the account entries into the brand menu; the shell fix moved Theme on to 设置 › 显示.)
test('Theme button stores an explicit choice that beats the system on reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const mock = await mockMemberApp(page, { lang: 'en' });
  await page.goto(mock.paths.conversation);
  await expect(page.getByText('周报已经写好了').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBeNull();

  // v3 fix: the brand menu no longer carries Theme (设置 › 显示 does), so the choice is made on /settings/display.
  // The system is dark, so choosing Light is the same flip the Theme button made; the stored choice is checked as before.
  await page.goto('/settings/display');
  await page.getByLabel('Appearance').selectOption('light');
  await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('light');
  expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('light');

  // mockMemberApp seeds `theme` only when asked, so a reload keeps what the app stored.
  await page.goto(mock.paths.conversation);
  await page.reload();
  await expect(page.getByText('周报已经写好了').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('light');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--page').trim().toLowerCase())).toBe('#f3f3f1');
});
