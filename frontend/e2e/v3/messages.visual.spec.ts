/**
 * Slice ② visual pass: messages and process. One test per prototype state, at 1440x900 and
 * 390x844 (light; report-s4 also dark). Screenshots go to
 * /Users/rocky243/hiveclaw-evidence/p1/ui-v3/messages/<state>-<desktop|mobile>.png for comparison
 * with /Users/rocky243/hiveclaw-evidence/p1/ui-v3/proto/.
 *
 *   V3_PORT=3103 npx playwright test -c playwright.v3.config.ts e2e/v3/messages.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockMemberApp } from './mockApi';
import { mockMessageState, type MessageState } from './messages.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/messages';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const block = (page: Page) => page.getByTestId('run-disclosure-block');

interface Scenario {
  state: MessageState;
  title: string;
  /** Wait for the state to show and check what the member should and should not read. */
  check: (page: Page) => Promise<void>;
}

/** What no state may ever show. */
async function noInternals(page: Page) {
  const body = page.locator('body');
  await expect(body).not.toContainText('已思考');
  await expect(body).not.toContainText('加载技能');
  await expect(body).not.toContainText('load_skill');
}

const scenarios: Scenario[] = [
  {
    state: 'report-s1',
    title: '刚发出',
    check: async (page) => {
      await expect(page.getByText('读这个文件，写一份简短的销售分析报告给我')).toBeVisible();
      await expect(page.locator('[data-testid="run-live-line"] .ui-shimmer')).toHaveText('思考中…');
    },
  },
  {
    state: 'report-s2',
    title: '在做',
    check: async (page) => {
      const line = page.locator('[data-testid="run-live-line"]');
      await expect(line).toHaveCount(1);
      await expect(line.locator('.ui-shimmer')).toContainText('正在');
      // One live line, no title, no step list, no tool names.
      await expect(page.locator('.run-disclosure-header')).toHaveCount(0);
      await expect(page.locator('[data-testid="run-disclosure-step"]')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText('execute_code');
    },
  },
  {
    state: 'report-s3',
    title: '完成',
    check: async (page) => {
      const line = block(page).locator('.v3-act-line');
      await expect(line).toHaveCount(1);
      await expect(line).toContainText('完成');
      await expect(line).toContainText('看了 3 份文件 · 写了 1 份文件');
      await expect(page.locator('[data-testid="run-disclosure-step"]')).toHaveCount(0);
      await expect(page.getByText('报告写好了：20 单')).toBeVisible();
    },
  },
  {
    state: 'report-s4',
    title: '看过程',
    check: async (page) => {
      const line = block(page).locator('.v3-act-line');
      await expect(line).toHaveAttribute('aria-expanded', 'false');
      await line.click();
      await expect(line).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('[data-testid="run-disclosure-step"]').first()).toBeVisible();
      // Plain words: no tool id, no arguments, no timing.
      await expect(page.locator('[data-testid="run-step-technical"]')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText('read_file');
    },
  },
  {
    state: 'stop-s1',
    title: '正在做',
    check: async (page) => {
      await expect(page.locator('[data-testid="run-live-line"] .ui-shimmer')).toContainText('正在');
    },
  },
  {
    state: 'stop-s2',
    title: '已停止',
    check: async (page) => {
      const line = block(page).locator('.v3-act-line');
      await expect(line).toHaveCount(1);
      await expect(line).toContainText('已停止');
      await expect(line).toContainText('看了 2 份文件');
      await expect(line.locator('.v3-act-st')).toHaveClass(/is-stop/);
      // One "已停止" line, and what was done stays visible behind it.
      await expect(page.locator('[data-testid="run-disclosure-block"]').getByText('已停止')).toHaveCount(1);
      await line.click();
      await expect(page.locator('[data-testid="run-disclosure-step"]').first()).toBeVisible();
    },
  },
  {
    state: 'fail-s1',
    title: '卡住了',
    check: async (page) => {
      const card = page.getByTestId('run-stuck');
      await expect(card).toBeVisible();
      await expect(card).toContainText('没有进展');
      await expect(card.getByRole('button', { name: '继续等' })).toBeVisible();
      await expect(card.getByRole('button', { name: '先停下' })).toBeVisible();
    },
  },
  {
    state: 'memory-s1',
    title: '对话里记住',
    check: async (page) => {
      const note = page.getByTestId('run-memory-note');
      await expect(note).toHaveCount(1);
      await expect(note).toContainText('已记住：你在市场部，报销走部门预算');
      await expect(note.getByRole('link', { name: '改' })).toHaveAttribute('href', /\/agents\/[^/]+\/settings\/rules$/);
    },
  },
];

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

async function openState(page: Page, state: MessageState, viewport: (typeof viewports)[number], theme: 'light' | 'dark') {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  // A render crash shows as a blank page; say why in the test output.
  page.on('pageerror', (error) => process.stderr.write(`[messages] page error: ${error.message}\n`));
  const mock = await mockMemberApp(page, { theme });
  await mockMessageState(page, state);
  await page.goto(mock.paths.conversation);
  // The first load of a cold dev server compiles the app on demand and can take longer than an
  // expectation's 10 s; the page is blank until then. Wait for the conversation once, generously.
  await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
  return mock;
}

for (const scenario of scenarios) {
  for (const viewport of viewports) {
    test(`${scenario.state} ${scenario.title} ${viewport.name}`, async ({ page }) => {
      const mock = await openState(page, scenario.state, viewport, 'light');
      await scenario.check(page);
      await noInternals(page);
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT_DIR}/${scenario.state}-${viewport.name}.png` });
      expect(mock.unmocked, 'every /api request of this screen should be mocked').toEqual([]);
    });
  }
}

for (const viewport of viewports) {
  test(`report-s4 看过程 ${viewport.name} dark`, async ({ page }) => {
    const mock = await openState(page, 'report-s4', viewport, 'dark');
    await block(page).locator('.v3-act-line').click();
    await expect(page.locator('[data-testid="run-disclosure-step"]').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/report-s4-${viewport.name}-dark.png` });
    expect(mock.unmocked).toEqual([]);
  });
}

// "显示详细过程" on: the opened steps also show tool, arguments and duration.
test('report-s4 with detailed process on shows tool, arguments and duration', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hc.showProcessDetail', '1'));
  const mock = await openState(page, 'report-s4', viewports[0], 'light');
  await block(page).locator('.v3-act-line').click();
  const technical = page.locator('[data-testid="run-step-technical"]');
  await expect(technical.first()).toBeVisible();
  await expect(technical.first()).toContainText('read_file');
  await expect(technical.first()).toContainText('sales.csv');
  // v3 fix: the fixture's tool results carry duration_ms, so each step shows how long it took (1.2 s for the first read).
  await expect(technical.first()).toContainText('1.2 秒');
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${OUT_DIR}/report-s4-detail-desktop.png` });
  expect(mock.unmocked).toEqual([]);
});

// The member can stop a stuck step, and "keep waiting" brings the live line back.
test('fail-s1 keep waiting returns to the live line', async ({ page }) => {
  await openState(page, 'fail-s1', viewports[0], 'light');
  const card = page.getByTestId('run-stuck');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: '继续等' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('run-live-line')).toBeVisible();
});
