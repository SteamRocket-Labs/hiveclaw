/**
 * v3 wave 3 (version): the canvas when an older version of a file cannot be opened.
 * Run 51 (golden task 2b) showed a bare 「这一版打不开。」 for 第 2 版; now the canvas says why when the response does
 * and offers the next step. Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-version/<state>-<desktop|mobile>.png
 * for a side-by-side with the run-51 lab shot (.../e2e-run51/shots/edit-old-version-selector-desktop.png).
 * Round 2: the file-gone family, one 打开当前文件 at a time, no download on a version that cannot open, and 返回交付的版本
 * reaching the delivered version after 打开当前文件.
 * Round 3: a gone file and a refusal about access offer neither 打开当前文件 nor the continuation (继续改 on a phone,
 * 围绕此文件继续 on a desktop); both come back with the delivered version.
 * The /api answers are the ones the backend really sends (files.py _content_receipt_http_error, content_input_receipts.py).
 *
 *   V3_PORT=3151 npx playwright test -c playwright.v3.config.ts e2e/v3/w3-version.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockMemberApp } from './mockApi';
import { mockCards, SCENARIOS } from './cards.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-version';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const failures = [
  {
    name: 'version-source-gone', status: 403,
    detail: { code: 'original_source_access_denied', message: 'The original source is no longer accessible.', retryable: false },
    shown: '这一版用到的资料已被移除、撤回或改动过，或你已没有权限再看，所以打不开。', next: '打开当前文件', continues: true,
  },
  {
    name: 'version-missing', status: 503,
    detail: { code: 'workspace_version_unavailable', message: 'The saved version is unavailable.', retryable: false },
    shown: '这一版的存档找不到了，或已不完整，所以打不开。', next: '打开当前文件', continues: true,
  },
  {
    // The file itself is gone: opening the current file would fail the same way, so only the way back is offered.
    name: 'version-file-gone', status: 404,
    detail: { code: 'workspace_resource_not_found', message: 'The workspace resource was deleted.', retryable: false },
    shown: '这个文件已经不在了，所以这一版打不开。', next: '返回交付的版本', continues: false,
  },
  {
    // A refusal about access itself: the current file is refused the same way, so only the way back is offered.
    name: 'version-no-access', status: 403,
    detail: { code: 'workspace_resource_forbidden', message: 'The workspace resource is not available to this reader.', retryable: false },
    shown: '你已没有权限再看这个文件，所以这一版打不开。', next: '返回交付的版本', continues: false,
  },
] as const;

test.beforeAll(async () => { await mkdir(OUT_DIR, { recursive: true }); });

async function openFailedVersion(page: Page, failure: (typeof failures)[number], viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light' });
  await mockCards(page, SCENARIOS.weekly);
  // Registered last, so it answers first: the third stored version stays shut with the backend's own error body.
  await page.route(/\/api\/agents\/[^/]+\/files\/versions\/v3\/(content|download)/, (route) => route.fulfill({
    status: failure.status, contentType: 'application/json', body: JSON.stringify({ detail: failure.detail }),
  }));
  await page.goto(mock.paths.conversation);
  await page.getByTestId('chat-artifact-row-open').first().waitFor();
  await page.getByTestId('chat-artifact-row-open').first().click();
  await expect(page.getByTestId('session-artifact-preview-inspector')).toBeVisible();
  // The canvas offers the download while the delivered version shows, so its absence below is not a missing fixture.
  await expect(page.getByTestId('session-artifact-preview-inspector').getByRole('button', { name: /^下载/ })).toHaveCount(1);
  await page.getByRole('combobox', { name: '版本' }).selectOption('v3');
  const failed = page.getByTestId('canvas-preview-failed');
  await expect(failed).toBeVisible();
  await page.waitForTimeout(300);
  return { mock, failed };
}

for (const viewport of viewports) {
  for (const failure of failures) {
    test(`${failure.name} ${viewport.name}`, async ({ page }) => {
      const { mock, failed } = await openFailedVersion(page, failure, viewport);
      await page.screenshot({ path: `${OUT_DIR}/${failure.name}-${viewport.name}.png` });
      // What the member can read: the reason in plain words, never the server's English, and the next step beside it.
      await expect(failed).toContainText(failure.shown);
      await expect(failed).not.toContainText(/^这一版打不开。/);
      await expect(failed).not.toContainText(/no longer|unavailable|deleted|original_source|workspace_/i);
      const canvas = page.getByTestId('session-artifact-preview-inspector');
      await expect(canvas).not.toContainText(/no longer|unavailable|deleted|original_source|workspace_/i);
      // A version that cannot open has nothing to download, and 打开当前文件 is on the page once (not in the panel and the footer).
      await expect(canvas.getByRole('button', { name: /^下载/ })).toHaveCount(0);
      await expect(canvas.getByRole('button', { name: '打开当前文件' })).toHaveCount(failure.next === '打开当前文件' ? 1 : 0);
      // The continuation sends the file, so it is offered only where the file can be reached.
      const continuation = canvas.getByText(viewport.name === 'desktop' ? '围绕此文件继续' : '继续改', { exact: true });
      await expect(continuation).toHaveCount(failure.continues ? 1 : 0);
      const next = failed.getByRole('button', { name: failure.next });
      await expect(next).toBeVisible();
      // Reachable: inside the window, and nothing sits over it.
      const box = await next.boundingBox();
      expect(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height).toBe(true);
      const top = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent, {
        x: box!.x + box!.width / 2, y: box!.y + box!.height / 2,
      });
      expect(top).toBe(failure.next);
      // No horizontal scroll on the phone, and the line wraps inside the canvas.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const line = await failed.locator('span').first().boundingBox();
      const frame = await canvas.boundingBox();
      expect(line && frame && line.x >= frame.x && line.x + line.width <= frame.x + frame.width + 1).toBe(true);
      // The next step works: the failure steps aside.
      await next.click();
      await expect(failed).toBeHidden();
      if (failure.next === '打开当前文件') {
        // The failed version was left behind, so 返回交付的版本 reaches the delivered version and not the failed one.
        await page.getByRole('button', { name: '返回交付的版本' }).click();
        await expect(failed).toBeHidden();
      }
      await expect(page.getByRole('combobox', { name: '版本' })).toHaveValue('');
      await expect(canvas.getByRole('button', { name: /^下载/ })).toHaveCount(1);
      await expect(continuation).toHaveCount(1);
      expect(mock.unmocked, 'every /api request of this state should be mocked').toEqual([]);
    });
  }
}
