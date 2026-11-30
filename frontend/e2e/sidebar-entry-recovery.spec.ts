import { expect, test, type Page } from '@playwright/test';
import type { StorageRetention } from '../src/api/domains/enterprise';

/**
 * Entry-recovery acceptance: the collapsed sidebar Settings menu and the
 * company-backend Back to App link are real navigation entry points, verified
 * with pointer, keyboard, and live geometry — not aria flags alone.
 *
 * v3 fix: the member shell is now the colleague list (`.v3-roster`). Its account menu opens from the HiveClaw
 * row at the top (it was the Settings row at the bottom of the old sidebar), a list with no colleagues or one
 * colleague is a closed panel that every page opens with its own "Open sidebar" control (it was the 68px
 * collapsed rail), and two or more colleagues dock the list at 248px (it was the expanded sidebar). The company
 * console has its own header (`.v3a-head`) whose "Back to chat" link replaced the sidebar's "Back to App"; platform
 * settings keep `nav.sidebar`.
 */

type Role = 'member' | 'org_admin' | 'platform_admin';

const storageRetention: StorageRetention = {
  policy: { enabled: true, retention_days: 30, version: 0, source: 'installation_default' },
  capacity: { status: 'operator_only', scope: 'shared_agent_volume' },
  applies_to: 'unreferenced_chat_artifact_snapshots_and_orphan_office_previews',
  effective_on: 'next_maintenance_pass',
};

async function bootstrapApp(page: Page, options: {
  role: Role;
  collapsed?: boolean;
  lang?: string;
  theme?: string;
  path?: string;
}) {
  const { role, collapsed = false, lang = 'en', theme = 'light', path = '/home' } = options;
  // v3 fix: "expanded" is a docked list, which needs two colleagues; "collapsed" is a closed panel (no colleagues).
  const colleagues = collapsed ? [] : ['Alpha', 'Beta'].map((name) => ({
    id: `agent-${name.toLowerCase()}`, name, role_description: '', status: 'idle', created_at: '2026-11-01T00:00:00Z',
  }));
  await page.addInitScript(({ role: initialRole, collapsed: initialCollapsed, lang: initialLang, theme: initialTheme }) => {
    localStorage.setItem('token', 'e2e-token');
    localStorage.setItem('i18nextLng', initialLang);
    localStorage.setItem('theme', initialTheme);
    localStorage.setItem('sidebar_collapsed', String(initialCollapsed));
    localStorage.setItem('current_tenant_id', 't-1');
    localStorage.setItem(
      'auth-storage',
      JSON.stringify({
        state: {
          token: 'e2e-token',
          user: { id: 'u-1', username: 'e2e', display_name: 'E2E Admin', role: initialRole, tenant_id: 't-1' },
        },
        version: 0,
      }),
    );
  }, { role, collapsed, lang, theme });
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (!path.startsWith('/api/')) return route.fallback();
    if (path.endsWith('/auth/me')) {
      return route.fulfill({ json: { id: 'u-1', username: 'e2e', display_name: 'E2E Admin', role, tenant_id: 't-1' } });
    }
    if (path === '/api/enterprise/storage-retention' && route.request().method() === 'GET') {
      return route.fulfill({ json: storageRetention });
    }
    // v3 fix: the colleague list reads `/api/agents/` (trailing slash), the member shell's only source for the list.
    if (/^\/api\/agents\/?$/.test(path) && route.request().method() === 'GET') return route.fulfill({ json: colleagues });
    // v3 fix: with colleagues the /home page reads the dashboard overview, an object (backend/app/api/dashboard.py
    // `_empty_overview`); the blanket `[]` below crashed it. Only the docked-list tests have colleagues.
    if (path === '/api/dashboard/overview' && route.request().method() === 'GET') {
      return route.fulfill({
        json: {
          recent_sessions: [],
          session_count: 0,
          recent_activities: [],
          tool_failures: {},
          query_evidence: {
            agent_count: colleagues.length, session_limit: 4, activity_limit: 8, failure_hours: 24,
            failure_limit: 500, failure_rows_scanned: 0, failure_rows_truncated: false,
          },
        },
      });
    }
    if (route.request().method() === 'GET') return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  await page.goto(path);
  // v3 fix: member pages have the v3 shell, the company console has `.v3a-shell`; platform settings keep `nav.sidebar`.
  await expect(page.locator('nav.sidebar, .app-layout.v3-shell, .v3a-shell').first()).toBeVisible();
}

// v3 fix: a closed panel (no colleagues) opens from the page's own control; a docked list is already showing.
// The opener is found by its class, not its name, so the zh test does not depend on the English label.
async function openSidebar(page: Page) {
  const roster = page.locator(SIDEBAR);
  if (await roster.isVisible()) return;
  await page.locator('.v3-shell-opener').click();
  await expect(roster).toBeVisible();
}

// v3 fix: the account menu hangs from the HiveClaw row at the top of the colleague list (was .sidebar-settings-row at the bottom).
const SIDEBAR = '.v3-roster';
const SETTINGS_DROPDOWN = '.account-dropdown.v3-roster-menu';
const SETTINGS_TRIGGER = '.v3-roster-brand';

async function dropdownGeometry(page: Page) {
  return page.evaluate((selector) => {
    const dropdown = document.querySelector(selector);
    const sidebar = document.querySelector('.v3-roster');
    if (!dropdown || !sidebar) return null;
    const dropdownRect = dropdown.getBoundingClientRect();
    const sidebarRect = sidebar.getBoundingClientRect();
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      dropdown: { left: dropdownRect.left, right: dropdownRect.right, top: dropdownRect.top, bottom: dropdownRect.bottom },
      sidebar: { left: sidebarRect.left, right: sidebarRect.right, top: sidebarRect.top, bottom: sidebarRect.bottom },
      display: getComputedStyle(dropdown).display,
    };
  }, SETTINGS_DROPDOWN);
}

test('collapsed sidebar Settings opens a visible actionable menu with the pointer', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await bootstrapApp(page, { role: 'org_admin', collapsed: true });
  await openSidebar(page);
  const trigger = page.locator(SETTINGS_TRIGGER);
  await expect(trigger).toBeVisible();

  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const dropdown = page.locator(SETTINGS_DROPDOWN);
  await expect(dropdown).toBeVisible();

  // The menu must paint fully inside the viewport: the sidebar's overflow clip must not hide it.
  const geometry = await dropdownGeometry(page);
  expect(geometry).toBeTruthy();
  expect(geometry!.display).not.toBe('none');
  // v3 fix: the menu hangs below the HiveClaw row inside the panel (it used to paint beside the 68px rail,
  // `left >= sidebar.right`), so it must sit inside the panel.
  expect(geometry!.dropdown.left).toBeGreaterThanOrEqual(geometry!.sidebar.left);
  expect(geometry!.dropdown.right).toBeLessThanOrEqual(geometry!.sidebar.right);
  expect(geometry!.dropdown.right).toBeLessThanOrEqual(geometry!.viewport.width);
  expect(geometry!.dropdown.top).toBeGreaterThanOrEqual(0);
  expect(geometry!.dropdown.bottom).toBeLessThanOrEqual(geometry!.viewport.height);

  // Every row is actionable, with role boundaries intact: a company
  // administrator reaches the company backend and never sees platform settings.
  await expect(dropdown.getByRole('button', { name: 'Account Settings' })).toBeVisible();
  await expect(dropdown.getByRole('link', { name: 'Company Admin' })).toBeVisible();
  await expect(dropdown.getByRole('link', { name: 'Platform Settings' })).toHaveCount(0);
  // v3 fix: Theme moved to Settings > Display (e2e/v3/f0.visual.spec.ts changes it there), so the menu no longer offers it.
  await expect(dropdown.getByRole('button', { name: 'Theme' })).toHaveCount(0);
  await expect(dropdown.getByRole('button', { name: 'Sign Out' })).toBeVisible();
});

test('collapsed sidebar Settings works with keyboard only and returns focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await bootstrapApp(page, { role: 'org_admin', collapsed: true });
  await openSidebar(page);
  const trigger = page.locator(SETTINGS_TRIGGER);

  await trigger.focus();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const dropdown = page.locator(SETTINGS_DROPDOWN);
  await expect(dropdown).toBeVisible();
  // Focus moves into the menu so Tab walks the actions.
  await expect(dropdown.getByRole('button', { name: 'Account Settings' })).toBeFocused();

  // Escape closes the menu and returns focus to the trigger.
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(dropdown).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // Re-open and dismiss with an outside pointer press.
  await page.keyboard.press('Enter');
  await expect(dropdown).toBeVisible();
  await page.locator('.main-content').click({ position: { x: 400, y: 300 }, force: true });
  await expect(page.locator(SETTINGS_DROPDOWN)).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

test('collapsed sidebar Settings closes on in-app route change', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await bootstrapApp(page, { role: 'org_admin', collapsed: true });
  await openSidebar(page);
  const trigger = page.locator(SETTINGS_TRIGGER);

  await trigger.click();
  await expect(page.locator(SETTINGS_DROPDOWN)).toBeVisible();

  // Browser history navigation carries no outside mousedown; the menu must
  // still close rather than linger over a different page.
  // v3 fix: the footer link is named Library (was Knowledge) and lives in the colleague list.
  await page.locator(SIDEBAR).getByRole('link', { name: 'Library' }).click();
  await expect(page).toHaveURL(/\/knowledge/);
  await expect(page.locator(SETTINGS_DROPDOWN)).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

test('collapsed sidebar Settings keeps translated labels and theme tokens', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await bootstrapApp(page, { role: 'org_admin', collapsed: true, lang: 'zh', theme: 'dark' });
  await openSidebar(page);
  await page.locator(SETTINGS_TRIGGER).click();
  const dropdown = page.locator(SETTINGS_DROPDOWN);
  await expect(dropdown).toBeVisible();
  await expect(dropdown.getByRole('button', { name: '账户设置' })).toBeVisible();
  const background = await dropdown.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(background).not.toBe('rgba(0, 0, 0, 0)');
  expect(background).not.toBe('transparent');
});

test('expanded sidebar Settings menu keeps its in-sidebar flyout', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await bootstrapApp(page, { role: 'org_admin', collapsed: false });
  const trigger = page.locator(SETTINGS_TRIGGER);
  await trigger.click();
  const dropdown = page.locator(SETTINGS_DROPDOWN);
  await expect(dropdown).toBeVisible();

  // The menu opens inside the sidebar.
  const geometry = await dropdownGeometry(page);
  expect(geometry).toBeTruthy();
  expect(geometry!.dropdown.left).toBeGreaterThanOrEqual(geometry!.sidebar.left);
  expect(geometry!.dropdown.right).toBeLessThanOrEqual(geometry!.sidebar.right);
  // v3 fix: the trigger is the HiveClaw row at the top, so the menu opens downward from it (it used to open upward
  // from the Settings row at the bottom, `dropdown.bottom <= trigger.top`).
  const triggerRect = await page.locator(SETTINGS_TRIGGER).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { bottom: rect.bottom };
  });
  expect(geometry!.dropdown.top).toBeGreaterThanOrEqual(triggerRect.bottom - 1);
});

test('narrow compact sidebar Settings opens a visible actionable menu', async ({ page }) => {
  // v3 fix: the compact breakpoint is now 760px (it was 900px, so 800px was compact), so the viewport is 700px wide. The two colleagues
  // from bootstrapApp make the list a phone list that starts closed (`.v3-roster.collapsed`, the old compact rail).
  await page.setViewportSize({ width: 700, height: 720 });
  await bootstrapApp(page, { role: 'org_admin' });
  await expect(page.locator(SIDEBAR)).toHaveClass(/collapsed/);
  await openSidebar(page);
  await page.locator(SETTINGS_TRIGGER).click();
  const dropdown = page.locator(SETTINGS_DROPDOWN);
  await expect(dropdown).toBeVisible();
  const geometry = await dropdownGeometry(page);
  expect(geometry).toBeTruthy();
  // v3 fix: inside the panel (was beside the rail, `left >= sidebar.right`).
  expect(geometry!.dropdown.left).toBeGreaterThanOrEqual(geometry!.sidebar.left);
  expect(geometry!.dropdown.bottom).toBeLessThanOrEqual(geometry!.viewport.height);
  await expect(dropdown.getByRole('button', { name: 'Account Settings' })).toBeVisible();
});

for (const role of ['platform_admin', 'org_admin'] as const) {
  for (const path of ['/enterprise/dashboard', '/enterprise/info']) {
    test(`Back to App returns ${role} from ${path} with context intact`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await bootstrapApp(page, { role, path });
      // v3 fix: the company console is `.v3a-shell` with its own header (was `nav.sidebar`).
      await expect(page.locator('.v3a-shell')).toBeVisible();

      // v3 fix: the return link in the console header is named "Back to chat" and goes to `/` (was "Back to App" in
      // `nav.sidebar`, going to /home).
      const backToApp = page.locator('.v3a-head').getByRole('link', { name: 'Back to chat' });
      await expect(backToApp).toBeVisible();
      await backToApp.click();

      await expect(page).toHaveURL(/\/$/);
      // The app surface chrome is back and the authenticated session plus the
      // selected company survive the return.
      // v3 fix: the member shell has no Home link; the colleague-list shell showing is the app surface chrome.
      await expect(page.locator('.app-layout.v3-shell')).toBeVisible();
      await expect(page.locator('.v3a-shell')).toHaveCount(0);
      const storage = await page.evaluate(() => ({
        token: localStorage.getItem('token'),
        tenant: localStorage.getItem('current_tenant_id'),
      }));
      expect(storage.token).toBe('e2e-token');
      expect(storage.tenant).toBe('t-1');
    });
  }
}

test('shipped platform-settings Back to App keeps working', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await bootstrapApp(page, { role: 'platform_admin', path: '/admin/platform-settings' });
  const backToApp = page.locator('nav.sidebar').getByRole('link', { name: 'Back to App' });
  await expect(backToApp).toBeVisible();
  await backToApp.click();
  await expect(page).toHaveURL(/\/home$/);
});
