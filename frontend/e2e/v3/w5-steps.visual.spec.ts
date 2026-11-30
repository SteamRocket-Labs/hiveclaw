/**
 * Wave 5, steps (run 53 weekly-steps): a command that failed and was then run again well is not a red row; a command
 * nothing fixed stays red, and identical red rows are one row with a count. The transcript is native Session V2, the shape
 * a real run stores: a settled command carries its typed `code_execution_result` (exit code) and no arguments. Each state
 * at 1440x900 and 390x844; screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w5-steps/ for comparison with the
 * run-53 lab shots (.../e2e-run53/shots/weekly-steps-*.png).
 *
 *   V3_PORT=3161 npx playwright test -c playwright.v3.config.ts e2e/v3/w5-steps.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mockMemberApp } from './mockApi';
import { mockCards, nativeRunCompleted, nativeToolCall, nativeUser } from './cards.mocks';

const OUT_DIR = process.env.V3_OUT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w5-steps';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

async function open(page: Page, viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  page.on('pageerror', (error) => process.stderr.write(`[w5-steps] page error: ${error.message}\n`));
  return mockMemberApp(page, { theme: 'light' });
}

async function shoot(page: Page, name: string, viewport: (typeof viewports)[number]) {
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${OUT_DIR}/${name}-${viewport.name}.png` });
}

/** A settled command as the backend writes it (session_tool_runtime.py): the typed exit code is on the settled call and on
 * its result, and the member view carries no arguments. */
function execute(sequence: number, exitCode: number) {
  const result = { code_execution_result: { exit_code: exitCode, timed_out: false } };
  const events = nativeToolCall(sequence, 'execute_code', exitCode === 0 ? 'success' : 'failed', undefined, result);
  Object.assign((events[1] as { payload: Record<string, unknown> }).payload, result);
  return events;
}
const read = (filename: string) => ({ kind: 'file_read', filename });

for (const viewport of viewports) {
  // Run 53: two commands failed (08:10:33, 08:12:31) and each was followed by a command that went well; both rows read
  // 运行命令。失败 in red with no count. The list now holds what was done, nothing red.
  test(`weekly-steps a command that failed and then worked is not red ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { transcript: [
      nativeUser(1, '帮我写一份本周销售周报，用我习惯的格式，标题里写上日期区间'),
      ...nativeToolCall(2, 'list_files', 'success', { kind: 'file_list' }),
      ...nativeToolCall(5, 'read_file', 'success', read('weekly-report-template.md')),
      ...execute(8, 0),
      ...nativeToolCall(11, 'read_file', 'success', read('weekly-report-2026-11-30_2026-12-06-v2.md')),
      ...execute(14, 1),
      ...execute(17, 0),
      ...nativeToolCall(20, 'read_file', 'success', read('sales-run53-analysis.md')),
      ...nativeToolCall(23, 'fs_write', 'success', { kind: 'file_write', filename: 'weekly-report-2026-11-30_2026-12-06-v3.md' }),
      ...execute(26, 1),
      ...execute(29, 0),
      nativeRunCompleted(32),
    ] });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line');
    await expect(line.locator('.v3-act-parts')).toHaveText('看了 3 份文件 · 跑了 3 条命令 · 写了 1 份文件');
    await line.click();
    // The failed command that sat between the two reads is gone, so the reads are neighbours and are one row.
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText([
      '列出了文件夹里的文件', '看了 weekly-report-template.md', '跑了 3 条命令',
      '看了 2 份文件：weekly-report-2026-11-30_2026-12-06-v2.md、sales-run53-analysis.md',
      '写了 weekly-report-2026-11-30_2026-12-06-v3.md',
    ]);
    await expect(page.locator('[data-testid="run-disclosure-step"].is-bad')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('运行命令');
    await shoot(page, 'weekly-steps', viewport);
  });

  // A command nothing fixed is still a real failure: red, and two identical ones are one row with a count.
  test(`weekly-steps-unfixed a command nothing fixed stays red, counted ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { transcript: [
      nativeUser(1, '帮我写一份本周销售周报，用我习惯的格式，标题里写上日期区间'),
      ...nativeToolCall(2, 'read_file', 'success', read('weekly-report-template.md')),
      ...execute(5, 0),
      ...execute(8, 1),
      ...execute(11, 1),
      nativeRunCompleted(14),
    ] });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line');
    await line.click();
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText([
      '看了 weekly-report-template.md', '跑了 1 条命令', '运行命令。失败（2 次）',
    ]);
    await expect(page.locator('[data-testid="run-disclosure-step"].is-bad')).toHaveCount(1);
    await shoot(page, 'weekly-steps-unfixed', viewport);
  });
}
