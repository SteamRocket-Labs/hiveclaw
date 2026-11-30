/**
 * Shell slice visual pass: colleague list, conversation header, composer, in-flight bar, login.
 * Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/shell-fix/<state>-<desktop|mobile>.png (the first pass is in shell/) and are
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
import { COLLEAGUES, SESSION_ID, USER_ID, mockMemberApp } from './mockApi';
import { mockLibraryApi } from './library.mocks';
import { messageState, mockMessageState } from './messages.mocks';
import { emptyConversation, inflightWork, manyColleagues, soloColleague } from './shell.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/shell-fix';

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
    // Shell fix: this is now the real empty conversation (it used the default one, which has messages), and it checks
    // what the first pass missed: the greeting avatar and the chips are whole, the composer sits right under the
    // greeting, and the composer shows its resting ring (not the dark focus ring) while it is empty.
    test('hello-s1', async ({ page }) => {
      const mock = await mockMemberApp(page, { theme: 'light' });
      await soloColleague(page);
      await emptyConversation(page);
      await page.goto(mock.paths.conversation);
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
      await expect(page.locator('.v3-hello')).toBeVisible();
      await expect(page.getByTestId('hello-greeting')).toContainText('你好，我是你的助理');

      const box = async (selector: string) => {
        const b = await page.locator(selector).first().boundingBox();
        if (!b) throw new Error(`no box for ${selector}`);
        return b;
      };
      const column = await box('.session-tui-history-content');
      const avatar = await box('.v3-hello .ui-avatar');
      expect(avatar.x, 'the greeting avatar is not clipped on the left').toBeGreaterThanOrEqual(column.x - 0.5);
      expect(avatar.x).toBeGreaterThanOrEqual(0);
      const chips = page.locator('.v3-chip-btn');
      await expect(chips).toHaveCount(3);
      const lastChip = (await chips.last().boundingBox())!;
      expect(lastChip.y + lastChip.height + 1, 'the last chip is whole: its ring is not cut by the column').toBeLessThanOrEqual(column.y + column.height);
      const composer = await box('[data-testid="session-composer-shell"]');
      expect(composer.y - (lastChip.y + lastChip.height), 'the composer sits right under the greeting').toBeLessThanOrEqual(48);
      if (!phone) {
        expect(Math.abs((await box('.v3-hello')).x - composer.x), 'greeting and composer share the same column').toBeLessThanOrEqual(1);
      }
      const ring = await page.getByTestId('session-composer-shell').evaluate((el) => getComputedStyle(el).boxShadow);
      expect(ring, 'an empty composer shows the resting ring, not the dark focus ring').not.toContain('1.5px');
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
        // Shell fix: the list is a modal dialog; Escape closes it and focus goes back to the control that opened it.
        await expect(page.getByRole('dialog', { name: '同事' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('.v3-roster:visible')).toHaveCount(0);
        await expect(page.getByRole('button', { name: '返回同事列表' })).toBeFocused();
        // Choosing the colleague you are already on closes the list too (it used to close only when the page changed).
        await page.getByRole('button', { name: '返回同事列表' }).click();
        await page.locator('.v3-roster-row.on').click();
        await expect(page.locator('.v3-roster:visible')).toHaveCount(0);
        // Choosing another colleague goes to the conversation and the list closes.
        await page.getByRole('button', { name: '返回同事列表' }).click();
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

// Shell fix (B2): a page outside the conversation has its own opener for the list on phones, and with one colleague on a desktop.
test('opener on /settings: phone list and solo panel', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  const mock = await mockMemberApp(page, { theme: 'light' });
  await page.goto('/settings/display');
  await expect(page.getByRole('heading', { name: '显示' })).toBeVisible();
  const opener = page.getByRole('button', { name: '返回同事列表' });
  await expect(opener).toBeVisible();
  await shoot(page, 'opener-settings', 'mobile');
  await opener.click();
  await expect(page.getByRole('dialog', { name: '同事' })).toBeVisible();
  await expect(page.locator('.v3-roster-row')).toHaveCount(COLLEAGUES.length);
  await shoot(page, 'list-open-from-settings', 'mobile');
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  await noHorizontalScroll(page);
  expect(mock.unmocked).toEqual([]);

  // One colleague, desktop: the panel opens from the page and offers 资料, 新同事, 设置 and the account menu.
  await page.setViewportSize({ width: 1440, height: 900 });
  await soloColleague(page);
  await page.goto('/settings/display');
  await page.getByRole('button', { name: '打开侧栏' }).click();
  const dialog = page.getByRole('dialog', { name: '同事' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.v3-roster-foot-item')).toHaveText(['资料', '新同事', '设置']);
  await dialog.getByRole('button', { name: /HiveClaw/ }).click();
  await expect(page.locator('.v3-roster-menu').getByRole('button', { name: '退出登录' })).toBeVisible();
  await shoot(page, 'solo-panel-from-settings', 'desktop');
});

// Shell fix (S3): at 390px the composer controls stay inside the composer with the permission badge showing and with a
// file uploading (they used to run ~65px past the right edge). The upload never answers, so it stays in progress.
test('composer controls fit at 390px with the permission badge and an upload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  const mock = await mockMemberApp(page, { theme: 'light' });
  await page.route(/\/api\/chat\/upload/, () => { /* no answer */ });
  await page.goto(mock.paths.conversation);
  await expect(page.getByText('周报已经写好了').first()).toBeVisible();
  await page.getByRole('button', { name: '打开输入区操作' }).click();
  await page.getByRole('menuitem', { name: /先给我看计划/ }).click(); // plan mode on: the permission badge shows
  await expect(page.getByTestId('session-composer-permission-badge')).toBeVisible();
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'sales.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') });
  await expect(page.locator('.session-composer-upload')).toBeVisible();
  const overflow = await page.evaluate(() => {
    const shell = document.querySelector('[data-testid="session-composer-shell"]')!.getBoundingClientRect();
    const controls = document.querySelector('.session-composer-controls') as HTMLElement;
    const items = [...controls.children, document.querySelector('.session-composer-upload')!]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0);
    return {
      past: Math.max(...items.map((r) => Math.round(r.right - shell.right))),
      before: Math.min(...items.map((r) => Math.round(r.left - shell.left))),
      scroll: controls.scrollWidth - controls.clientWidth,
    };
  });
  expect(overflow.past, 'nothing runs past the right edge of the composer').toBeLessThanOrEqual(0);
  expect(overflow.before, 'nothing starts left of the composer').toBeGreaterThanOrEqual(0);
  expect(overflow.scroll, 'the control row does not scroll sideways').toBeLessThanOrEqual(0);
  // The hanging upload keeps the network busy, so no networkidle wait here.
  await page.screenshot({ path: `${OUT_DIR}/composer-controls-mobile.png` });
  await noHorizontalScroll(page);
  expect(mock.unmocked).toEqual([]);
});

// Shell fix (S5): a long 在办 · 等你 list scrolls inside its own popover and stays on screen.
// A short window stands in for a long list (the mock has only four colleagues).
test('inflight list scrolls inside the popover on a short window', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 380 });
  const mock = await mockMemberApp(page, { theme: 'light' });
  await inflightWork(page);
  await page.goto(mock.paths.conversation);
  await page.locator('.v3-inflight').click();
  const pop = page.getByRole('dialog', { name: '在办清单' });
  await expect(pop).toBeVisible();
  const m = await pop.evaluate((el) => ({
    overflowY: getComputedStyle(el).overflowY,
    scrollable: el.scrollHeight > el.clientHeight,
    top: el.getBoundingClientRect().top,
  }));
  expect(m.overflowY).toBe('auto');
  expect(m.scrollable, 'the list is taller than the popover and scrolls inside it').toBe(true);
  expect(m.top, 'the popover stays inside the window').toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await expect(page.locator('.v3-inflight')).toBeFocused();
});

// v3 w2 (item 1): with 22 colleagues the list scrolls inside itself. The brand row, the workspace line and the
// footer (资料, 新同事, 设置) stay where they are and each one is the element a click at its own centre would hit
// (the rows used to paint over the footer and take its clicks).
const W2_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w2-shell';
for (const viewport of viewports) {
  test(`roster list scrolls on its own with 22 colleagues ${viewport.name}`, async ({ page }) => {
    await mkdir(W2_DIR, { recursive: true });
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    await manyColleagues(page, 22);
    await page.goto(mock.paths.conversation);
    // Wait for the conversation first: until it mounts, the page-level "back to colleagues" button is the one on screen, and it
    // goes away when the conversation brings its own (a click on the first one waits for it for good).
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    if (viewport.name === 'mobile') await page.getByRole('button', { name: '返回同事列表' }).click();
    await expect(page.locator('.v3-roster-row')).toHaveCount(22);

    const fixedParts = () => page.evaluate(() => {
      const hitAtCentre = (el: Element) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return Boolean(hit && el.contains(hit));
      };
      const foot = [...document.querySelectorAll('.v3-roster-foot-item')];
      const brand = document.querySelector('.v3-roster-brand')!;
      const list = document.querySelector('.v3-roster-list')!.getBoundingClientRect();
      const footBox = document.querySelector('.v3-roster-foot')!.getBoundingClientRect();
      return {
        footText: foot.map((el) => el.textContent?.trim()),
        footHit: foot.map(hitAtCentre),
        brandHit: hitAtCentre(brand),
        workspaceHit: hitAtCentre(document.querySelector('.v3-roster-workspace-name, .v3-roster-workspace-select')!),
        listBottom: Math.round(list.bottom),
        footTop: Math.round(footBox.top),
        brandTop: Math.round(brand.getBoundingClientRect().top),
      };
    });

    const before = await fixedParts();
    expect(before.footText).toEqual(['资料', '新同事', '设置']);
    expect(before.footHit, 'each footer item is the element hit at its own centre').toEqual([true, true, true]);
    expect(before.brandHit, 'the brand row is hit at its own centre').toBe(true);
    expect(before.workspaceHit, 'the workspace line is hit at its own centre').toBe(true);
    expect(before.listBottom, 'the list ends where the footer begins').toBeLessThanOrEqual(before.footTop);

    const list = page.locator('.v3-roster-list');
    const own = await list.evaluate((el) => ({ scrolls: el.scrollHeight > el.clientHeight, overflowY: getComputedStyle(el).overflowY }));
    expect(own.scrolls, '22 rows are taller than the list: the list itself scrolls').toBe(true);
    expect(own.overflowY).toBe('auto');
    const last = page.locator('.v3-roster-row').last();
    await last.scrollIntoViewIfNeeded();
    const reach = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.v3-roster-row')].pop()!.getBoundingClientRect();
      const box = document.querySelector('.v3-roster-list')!.getBoundingClientRect();
      const roster = document.querySelector('.v3-roster') as HTMLElement;
      return { rowTop: row.top, rowBottom: row.bottom, boxTop: box.top, boxBottom: box.bottom, rosterScrolled: roster.scrollTop };
    });
    expect(reach.rowBottom, 'the last colleague is inside the list, above the footer').toBeLessThanOrEqual(reach.boxBottom + 0.5);
    expect(reach.rowTop).toBeGreaterThanOrEqual(reach.boxTop - 0.5);
    expect(reach.rosterScrolled, 'the panel as a whole did not scroll; only the list did').toBe(0);
    const after = await fixedParts();
    expect(after.footHit, 'after scrolling the list, the footer is still what a click hits').toEqual([true, true, true]);
    expect(after.brandTop, 'the brand row did not move').toBe(before.brandTop);
    await page.screenshot({ path: `${W2_DIR}/roster-22-${viewport.name}.png` });
    await noHorizontalScroll(page);
    expect(mock.unmocked).toEqual([]);
  });
}

// v3 w2 (item 5): 资料 › 成果 with 22 colleagues. The colleague filter stays one compact control, so the first file
// is inside the first screen at both sizes, and choosing a colleague still narrows the list to that colleague's files.
for (const viewport of viewports) {
  test(`library results keep the files in the first screen with 22 colleagues ${viewport.name}`, async ({ page }) => {
    await mkdir(W2_DIR, { recursive: true });
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    await mockLibraryApi(page, 'default');
    await manyColleagues(page, 22);
    await page.goto('/knowledge?tab=results');
    await expect(page.getByRole('heading', { name: '成果' })).toBeVisible();
    await expect(page.getByText('销售分析报告.md')).toBeVisible();
    await page.waitForLoadState('networkidle');
    const filterBox = (await page.getByLabel('按同事筛选').boundingBox())!;
    expect(filterBox.height, 'the colleague filter stays one compact control, whatever the number of colleagues').toBeLessThanOrEqual(48);
    const firstRow = (await page.locator('.v3-lib-row').first().boundingBox())!;
    expect(firstRow.y + firstRow.height, 'the first file row is inside the first screen').toBeLessThanOrEqual(viewport.height);
    await page.screenshot({ path: `${W2_DIR}/library-22-${viewport.name}.png` });

    // Filtering by colleague is still possible, and 全部 brings every file back.
    const filter = page.getByRole('combobox', { name: '按同事筛选' });
    await filter.selectOption({ label: '数据核对' });
    await expect(page.locator('.v3-lib-row')).toHaveCount(1);
    await expect(page.getByText('合同付款条款汇总表')).toBeVisible();
    await filter.selectOption({ label: '全部' });
    await expect(page.locator('.v3-lib-row')).toHaveCount(5);
    await noHorizontalScroll(page);
    expect(mock.unmocked, 'every /api request of this screen should be mocked').toEqual([]);
  });
}

// v3 w2 (item 2): a member's conversation shows the conversation only. The collapsed 工作区 rail used to sit at the right
// edge of every conversation and, at 390, narrowed the composer until its placeholder wrapped. The rail comes back with
// 我的设置 › 显示 › 显示详细过程 (checked at desktop). hello-s1 and report-s3 are the two states run 50 shot with the rail.
for (const viewport of viewports) {
  for (const state of ['hello-s1', 'report-s3'] as const) {
    test(`${state} has no workspace rail and a one-line placeholder ${viewport.name}`, async ({ page }) => {
      await mkdir(W2_DIR, { recursive: true });
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      const mock = await mockMemberApp(page, { theme: 'light' });
      if (state === 'hello-s1') {
        await soloColleague(page);
        await emptyConversation(page);
      } else {
        await mockMessageState(page, 'report-s3');
      }
      await page.goto(mock.paths.conversation);
      const input = page.getByTestId('session-composer-input');
      await expect(input).toBeVisible({ timeout: 90_000 }); // a cold dev server compiles the app on first load
      if (state === 'report-s3') await expect(page.getByText('报告写好了：20 单')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page.getByTestId('session-runtime-panel'), 'no workspace rail in a member conversation').toHaveCount(0);
      await expect(page.locator('.session-runtime-collapsed-label'), 'nor its 工作区 label at the right edge').toHaveCount(0);
      const fit = await input.evaluate((el: HTMLTextAreaElement) => {
        const cs = getComputedStyle(el);
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        return {
          placeholder: el.placeholder,
          text: Math.ceil(ctx.measureText(el.placeholder).width),
          room: Math.floor(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)),
        };
      });
      expect(fit.text, `the placeholder "${fit.placeholder}" fits on one line`).toBeLessThanOrEqual(fit.room);
      await page.screenshot({ path: `${W2_DIR}/${state}-${viewport.name}.png` });
      await noHorizontalScroll(page);
      expect(mock.unmocked).toEqual([]);
    });
  }
}

test('report-s3 with 显示详细过程 on brings the workspace rail back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('hc.showProcessDetail', '1'));
  const mock = await mockMemberApp(page, { theme: 'light' });
  await mockMessageState(page, 'report-s3');
  await page.goto(mock.paths.conversation);
  await expect(page.getByText('报告写好了：20 单')).toBeVisible();
  await expect(page.getByTestId('session-runtime-panel')).toHaveCount(1);
  expect(mock.unmocked).toEqual([]);
});

// v3 w2 (item 3): History › 新建对话 then an immediate send (run 50: the first message of a new conversation landed in
// the previous one). The menu switches the page to the draft inside the click, so the first Enter creates the new
// conversation and the previous one is never written to. The flow runs a few times to catch a race.
test('the first message after 新建对话 creates the new conversation and not a post to the previous one', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  const posts: string[] = [];
  // Only where a post goes matters, so it is never answered.
  await page.route(/\/api\/agents\/[^/]+\/sessions(\/[^/]+)?\/runs$/, (route) => {
    posts.push(new URL(route.request().url()).pathname);
  });
  const input = page.getByTestId('session-composer-input');
  for (let attempt = 0; attempt < 4; attempt += 1) {
    posts.length = 0;
    await page.goto(`/agents/${COLLEAGUES[0].id}/sessions/${SESSION_ID}`);
    await expect(page.getByText('周报已经写好了').first()).toBeVisible({ timeout: 90_000 });
    await page.getByRole('button', { name: '历史' }).click();
    await page.getByRole('button', { name: /新建对话/ }).click();
    await input.fill('第一句话');
    await page.keyboard.press('Enter');
    await expect.poll(() => posts.length, { message: `attempt ${attempt}: one post on the first Enter` }).toBe(1);
    expect(posts[0], `attempt ${attempt}: the post creates a conversation`).toMatch(/\/sessions\/runs$/);
    expect(posts.some((path) => path.includes(SESSION_ID)), `attempt ${attempt}: the previous conversation got nothing`).toBe(false);
    // The new conversation is the one open: the previous one's messages are gone, and the address left /sessions/:sid.
    await expect(page.getByText('周报已经写好了')).toHaveCount(0);
    expect(new URL(page.url()).pathname).not.toContain(SESSION_ID);
  }
  expect(mock.unmocked).toEqual([]);
});

// v3 w2 (item 6): loading text left on screen (run 50). A conversation that is already running, opened by its address
// (the phone in run 50), showed the thread's own 「正在加载对话…」, a second one under it from the live connection, and a
// plan card reading 「待办 · 正在加载工作状态… · 要几分钟」, before there was any plan. The footer line stayed after the
// messages had loaded. There is one loading state now (the thread's) and it goes with the messages.
for (const viewport of viewports) {
  test(`a running conversation opened by address shows one loading state ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    await mockMessageState(page, 'report-s1');
    // The reads of a running conversation are still on the way; the live connection is not ready yet.
    await page.route(/\/sessions\/[^/]+\/transcript(\?.*)?$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      await route.fallback();
    });
    await page.route(/\/sessions\/[^/]+\/work-ledger(\?.*)?$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      await route.fallback();
    });
    await page.routeWebSocket('**/ws/**', () => undefined);
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });

    const loading = page.getByTestId('session-loading-state');
    await expect(loading).toHaveCount(1);
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.match(/正在加载/g)?.length, 'one loading line while the messages load').toBe(1);
    await expect(page.getByTestId('chat-work-ledger-dock'), 'no plan card until there is a plan').toHaveCount(0);
    await expect(page.getByTestId('session-transport-status')).toHaveCount(0);
    await page.screenshot({ path: `${W2_DIR}/loading-running-${viewport.name}.png` });

    // The messages have loaded: nothing says "loading" any more, although the live connection is still not ready.
    await expect(page.getByText('读这个文件，写一份简短的销售分析报告给我')).toBeVisible({ timeout: 10_000 });
    await expect(loading).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('正在加载');
    expect(mock.unmocked).toEqual([]);
  });
}

// v3 w2 (item 6): the sender's own screen. After the first send from a new conversation the message is there at once,
// and the first seconds of the new conversation show no loading text and no plan card.
test('the first send from a new conversation shows the message at once and no loading text', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  const newId = '8e57a9e7-0000-4000-8000-000000000099';
  const text = '帮我写一份周报';
  const newSession = {
    id: newId, agent_id: COLLEAGUES[0].id, user_id: USER_ID, title: '', source_channel: 'web', session_kind: 'human_chat',
    created_at: '2026-11-29T09:00:00Z', last_message_at: '2026-11-29T09:00:00Z', message_count: 1, permission_mode: 'default',
    is_current_user_session: true, read_only: false, operator_view: false,
  };
  let created = false;
  await page.route(/\/api\/agents\/[^/]+\/sessions(\?.*)?$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({ json: created ? [newSession] : [] });
  });
  await page.route(/\/api\/agents\/sessions\/sidebar(\?.*)?$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/agents\/[^/]+\/sessions\/runs$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    created = true;
    await route.fulfill({
      status: 201,
      json: { session: newSession, run: { run_id: 'run-new-1', status: 'running', can_cancel: true, created_at: '2026-11-29T09:00:01Z', started_at: '2026-11-29T09:00:01Z' } },
    });
  });
  const slow = (pattern: RegExp, body: unknown, ms: number) => page.route(pattern, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fulfill({ json: body as never });
  });
  await slow(new RegExp(`/sessions/${newId}/transcript`), [], 4_000);
  await slow(new RegExp(`/sessions/${newId}/work-ledger`), {
    schema: 'agent_work_ledger_view.v1', session_id: newId, status: 'in_progress', todo_items: [], verification: [], progress: [], failures: [],
    findings: [], evidence_refs: [], counts: { todos_total: 0, todos_complete: 0, todos_open: 0 },
  }, 4_000);
  await page.routeWebSocket('**/ws/**', () => undefined);
  await page.goto(`/agents/${COLLEAGUES[0].id}#chat`);
  const input = page.getByTestId('session-composer-input');
  await expect(input).toBeVisible({ timeout: 90_000 });
  await page.waitForTimeout(800);
  await input.fill(text);
  await page.keyboard.press('Enter');
  await expect(page.getByText(text), 'the message is there at once').toBeVisible({ timeout: 1_000 });
  await expect.poll(() => created, { message: 'the new conversation was created' }).toBe(true);
  await page.waitForTimeout(800);
  await expect(page.getByText(text)).toBeVisible();
  await expect(page.getByTestId('chat-work-ledger-dock'), 'no plan card until there is a plan').toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('正在加载');
  await page.screenshot({ path: `${W2_DIR}/first-send-mobile.png` });
  expect(mock.unmocked).toEqual([]);
});

// v3 w2 (item 7): the 详细记录 drawer is opaque in every frame. It used to fade in from opacity 0 together with its slide, so
// for 220 ms the conversation showed through its header and rows (run 50, report-s5-desktop). Motion is on here: the other
// specs ask for reduced motion, which hides the fade.
for (const viewport of viewports) {
  test(`the detailed record drawer is opaque in every frame ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    await mockMessageState(page, 'report-s3');
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    await expect(page.getByText('报告写好了：20 单')).toBeVisible();
    // Open it the way the message list does and read the drawer's own and its ancestors' opacity on every frame.
    const frames = await page.evaluate(() => new Promise<Array<{ opacity: number; background: string }>>((resolve) => {
      const seen: Array<{ opacity: number; background: string }> = [];
      window.dispatchEvent(new CustomEvent('hc:detailed-record', { detail: { runId: null } }));
      const start = performance.now();
      const tick = () => {
        const drawer = document.querySelector<HTMLElement>('[data-testid="detailed-record-drawer"]');
        if (drawer) {
          let opacity = 1;
          for (let node: HTMLElement | null = drawer; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
          seen.push({ opacity, background: getComputedStyle(drawer).backgroundColor });
        }
        if (performance.now() - start < 500) requestAnimationFrame(tick);
        else resolve(seen);
      };
      requestAnimationFrame(tick);
    }));
    expect(frames.length, 'the drawer was on screen for several frames').toBeGreaterThan(3);
    expect(Math.min(...frames.map((frame) => frame.opacity)), 'no frame of the drawer is see-through').toBe(1);
    expect(new Set(frames.map((frame) => frame.background)).size, 'one solid background').toBe(1);
    expect(frames[0].background).not.toMatch(/rgba\(.*,\s*0(\.\d+)?\)$/);
    await page.screenshot({ path: `${W2_DIR}/record-drawer-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });
}

// v3 w2 (round 3): the drawer's slide must give way to reduced motion. The rule that says so sat above the drawer's own
// animation with the same specificity, so the drawer still moved for people who asked for no motion.
test('the detailed record drawer does not move when reduced motion is asked for', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  await mockMessageState(page, 'report-s3');
  await page.goto(mock.paths.conversation);
  await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
  await expect(page.getByText('报告写好了：20 单')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('hc:detailed-record', { detail: { runId: null } })));
  const drawer = page.getByTestId('detailed-record-drawer');
  await expect(drawer).toBeVisible();
  expect(await drawer.evaluate((node) => getComputedStyle(node).animationName)).toBe('none');
  expect(mock.unmocked).toEqual([]);
});

// v3 w2 (round 3): with 显示详细过程 off the runtime rail is not mounted, and a delegated colleague's conversation that waits for
// the member lost its only entry. It has its own honey line above the composer now, and the rail stays off.
for (const viewport of viewports) {
  test(`a colleague waiting for the member has its own line while the rail is off ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    await mockMessageState(page, 'report-s3');
    await page.route(/\/api\/agents\/[^/]+\/sessions\/[^/]+\/workbench$/, (route) => route.fulfill({ json: {
      schema: 'hive.ccplus.session_workbench.v1', audience: 'user', operator_details_available: false, agent_id: COLLEAGUES[0].id,
      session: { id: SESSION_ID }, active_run: null, runtime_tasks: [], goals: [], teams: [], controls: {},
      // v3 w3: a task handed to a colleague is a peer_a2a row labelled by its task type, with the colleague's name in child_agent_name
      // (session_control_plane._runtime_task_runtime_row). It used to sit in `runs`, labelled with the name.
      runtime_sections: { peer_a2a: [{ id: 'child-run', task_type: 'delegation', runtime_kind: 'peer_a2a', label: 'delegation',
        child_agent_name: '周报助手', status: 'waiting', child_session_id: 'child-session-1', enterable: true,
        user_blocker: { status: 'waiting', title: '等你决定', reason: '确认发送。' } }] },
      turn: { truth_source: 'chat_transcript_events', event_count: 0, checkpoint_count: 0 },
    } }));
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.getByTestId('member-waiter');
    await expect(line).toHaveText('周报助手 在等你');
    await expect(page.getByTestId('session-runtime-panel')).toHaveCount(0);
    const box = await line.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= viewport.width, 'the line fits the screen').toBe(true);
    await page.screenshot({ path: `${W2_DIR}/member-waiter-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });
}

// v3 w2 (item 8): weekly-s1 on a phone. A long live status shared its row with the timer and the chevron, which left it a
// column of about six characters, eight lines deep (run 50). The status takes the row and the timer sits at its end. The
// status text is put into the real live line, so the markup and the CSS are the app's own.
test('a long live status takes the row and the timer sits at its end on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  await mockMessageState(page, 'report-s2');
  // The run started 21 minutes 49 seconds before the page's clock, and its running step began 9 seconds before it (a step
  // quiet for minutes is the stuck card, not the live line).
  const transcript = messageState('report-s2').transcript as Array<Record<string, unknown>>;
  const running = { ...transcript[transcript.length - 1], created_at: '2026-11-29T01:39:40Z' };
  await page.route(/\/sessions\/[^/]+\/transcript(\?.*)?$/, (route) => route.fulfill({ json: [...transcript.slice(0, -1), running] }));
  await page.clock.setFixedTime(new Date('2026-11-29T01:39:49Z'));
  await page.goto(mock.paths.conversation);
  await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
  const line = page.getByTestId('run-live-line');
  await expect(line).toBeVisible();
  const geometry = () => page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('[data-testid="run-live-line"]')!.getBoundingClientRect();
    const text = document.querySelector<HTMLElement>('[data-testid="run-live-line"] .v3-live-text')!.getBoundingClientRect();
    const time = document.querySelector<HTMLElement>('[data-testid="run-live-line"] .v3-time')!.getBoundingClientRect();
    const chevron = document.querySelector<HTMLElement>('[data-testid="run-live-line"] .v3-act-chev')!.getBoundingClientRect();
    return { row: { left: row.left, right: row.right, height: row.height }, text: { width: text.width, height: text.height, bottom: text.bottom }, time: { top: time.top }, end: chevron.right };
  });
  // A short status keeps one row, the timer at its end.
  const short = await geometry();
  expect(short.row.height, 'a short status is one row').toBeLessThanOrEqual(26);
  expect(Math.abs(short.end - short.row.right), 'the timer and chevron end the row').toBeLessThanOrEqual(4);
  await page.evaluate(() => {
    document.querySelector('[data-testid="run-live-line"] .v3-live-text')!.textContent = '核对清单那 21 条是我的检查逻辑写错了（拿标签整体去正文里找，而非逐个数字）。修正后做终检。';
  });
  const long = await geometry();
  expect(long.text.width, 'the status has the width of the row').toBeGreaterThanOrEqual(long.row.right - long.row.left - 30);
  expect(long.text.height, 'three lines at most (it was eight at six characters a line)').toBeLessThanOrEqual(3 * 23);
  expect(Math.abs(long.end - long.row.right), 'the timer and chevron sit at the end of the row').toBeLessThanOrEqual(4);
  expect(long.time.top, 'the timer is under the status, not squeezed beside it').toBeGreaterThanOrEqual(long.text.bottom - 2);
  await page.screenshot({ path: `${W2_DIR}/weekly-s1-live-mobile.png` });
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
