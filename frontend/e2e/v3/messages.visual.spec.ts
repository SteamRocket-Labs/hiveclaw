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
import { SCENARIOS, mockCards, assistant, user, toolStep, DRAFT_ID } from './cards.mocks';

const OUT_DIR = process.env.V3_OUT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/messages';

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
      // v3 w2: grouped past-tense steps; narration (English or Chinese) is not a step; the command names its script, not shell text.
      await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText([
        '看了 2 份文件：sales.csv、产品价目表.csv',
        '跑了 analyze.py',
        '写了 销售分析报告.md',
        '核对了 销售分析报告.md',
      ]);
      // v3 w2: the summary line counts what the list says (run 50 said 看了 3 份文件 above a list of 看了 2 份 + 核对了 1 份).
      // v3 w3: every row of the list has its count in the line, in the list's order: the command comes before the write,
      // and the read-back is 核对了 1 份文件 (the line used to leave it out).
      await expect(line.locator('.v3-act-parts')).toHaveText('看了 2 份文件 · 跑了 1 条命令 · 写了 1 份文件 · 核对了 1 份文件');
      const steps = block(page);
      await expect(steps).not.toContainText("I'll read the sales data");
      await expect(steps).not.toContainText('正在读取');
      await expect(steps).not.toContainText('成功');
      await expect(steps).not.toContainText('python3');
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
      // v3 w2: where it got to (folded behind the line) and what it kept (a real file it had written).
      await expect(page.locator('.v3-stop-note')).toHaveText('留下了 销售分析报告（草稿）.md');
      await expect(page.locator('[data-testid="run-disclosure-step"]')).toHaveCount(0);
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
      await expect(note.getByRole('button', { name: '忘掉' })).toBeVisible();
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

// v3 w2: under the hire card, runs that only talked (no file read, no command, nothing to report) draw no summary row.
// Run 50 showed three empty rows there: 完成 20 秒, 39 秒, 41 秒.
for (const viewport of viewports) {
  test(`hire-s2 加入后 no empty summary rows ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    page.on('pageerror', (error) => process.stderr.write(`[messages] page error: ${error.message}\n`));
    const mock = await mockMemberApp(page, { theme: 'light' });
    const said = (sequence: number, runId: string, text: string) => ({
      ...assistant(sequence, text), event_type: 'assistant_commentary', type: 'assistant_commentary',
      run_id: runId, correlation_id: runId, turn_id: `turn-${runId}`,
    });
    const runA = '9e57a9e7-0000-4000-8000-0000000000a1';
    const runB = '9e57a9e7-0000-4000-8000-0000000000b2';
    const runC = '9e57a9e7-0000-4000-8000-0000000000c3';
    await mockCards(page, { ...SCENARIOS['hire-done'], transcript: [
      user(1, '帮我建一个同事，以后每周一负责整理销售周报'),
      said(2, runA, '好，我先替它拟一张名片。'),
      assistant(3, '好。我替它拟了一张名片，你看看：'),
      toolStep(4, 'preview_agent_blueprint', {}, { durationMs: 800, result: JSON.stringify({
        status: 'preview', blueprint_id: DRAFT_ID, blueprint_version: 1, blueprint_hash: 'sha256:draft', draft_status: 'awaiting_confirmation',
        blueprint: { name: '周报助手', primary_users: ['你'], core_outputs: ['读销售台账'], boundaries: '对外发送、改动共享文件前先问你。', permission_scope: 'self', first_task_autostart: false },
        summary: { mission: '每周一整理销售数据，写好周报草稿给你看', first_mission: '下周一 9:00 发你第一份草稿' },
        risk_class: 'standard', missing_gates: [],
      }) }),
      said(5, runB, '我先读取创建流程的执行结果，确认员工已就绪。'),
      said(6, runC, '已委派给周报助手，后台执行中。'),
      assistant(7, '周报助手已经在左边了。下周一 9:00 它会把第一份草稿发给你。'),
    ] });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    await expect(page.locator('.hr-blueprint-card')).toBeVisible();
    // Nothing was done in those runs but talk: no "完成 N 秒" row, no block at all.
    await expect(page.locator('[data-testid="run-disclosure-block"]')).toHaveCount(0);
    await expect(page.locator('.v3-act-line')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(/完成\s*\d+\s*秒/);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/hire-s2-${viewport.name}.png` });
    expect(mock.unmocked, 'every /api request of this screen should be mocked').toEqual([]);
  });
}

// v3 w2: while the hire card still asks the member to confirm, the header says it is waiting for them (honey),
// not 完成; run 50 showed 完成 there. hire-s2 above is the joined card, where 完成 is right.
for (const viewport of viewports) {
  test(`hire-s1 名片等你确认 header says waiting ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    page.on('pageerror', (error) => process.stderr.write(`[messages] page error: ${error.message}\n`));
    const mock = await mockMemberApp(page, { theme: 'light' });
    await mockCards(page, SCENARIOS['hire-draft']);
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    await expect(page.locator('.hr-blueprint-card')).toBeVisible();
    const chip = page.locator('.swb-header-status');
    await expect(chip).toHaveText('等你决定');
    await expect(chip).toHaveClass(/is-wait/);
    await expect(chip).toHaveClass(/ui-chip-warning/);
    // No networkidle wait here: a draft that is still waiting keeps being polled, so the network never idles.
    await page.screenshot({ path: `${OUT_DIR}/hire-s1-${viewport.name}.png` });
    expect(mock.unmocked, 'every /api request of this screen should be mocked').toEqual([]);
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

// v3 w4: an updated/merged memory shows the remembered line with 改 and 忘掉, survives reload,
// and clicking 忘掉 deletes that updated memory through the member endpoint.
for (const viewport of viewports) {
  test(`memory-update 更新后记住并可忘掉 ${viewport.name}`, async ({ page }) => {
    const deletedUrls: string[] = [];
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    page.on('pageerror', (error) => process.stderr.write(`[messages] page error: ${error.message}\n`));
    const mock = await mockMemberApp(page, { theme: 'light' });
    await mockMessageState(page, 'memory-update');
    await page.route(/\/api\/enterprise\/memory\/agents\/[^/]+\/my-entries\/[^/]+$/, async (route) => {
      if (route.request().method() === 'DELETE') {
        deletedUrls.push(route.request().url());
        if (deletedUrls.length === 1) {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ deleted: true }) });
        } else {
          await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'Memory entry not found' }) });
        }
        return;
      }
      await route.fallback();
    });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const note = page.getByTestId('run-memory-note');
    await expect(note).toHaveCount(1);
    await expect(note).toContainText('已记住：写周报先放日期区间，再放结论');
    await expect(note).not.toContainText('原始参数文本');
    await expect(note.getByRole('link', { name: '改' })).toHaveAttribute('href', /\/agents\/[^/]+\/settings\/rules$/);
    await expect(note.getByRole('button', { name: '忘掉' })).toBeVisible();
    await noInternals(page);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/memory-update-${viewport.name}.png` });

    // Reopen the conversation from stored transcript events: the line stays.
    await page.reload();
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const reloadedNote = page.getByTestId('run-memory-note');
    await expect(reloadedNote).toContainText('已记住：写周报先放日期区间，再放结论');
    await reloadedNote.getByRole('button', { name: '忘掉' }).click();
    await expect(reloadedNote).toHaveAttribute('data-state', 'forgotten');
    await expect(reloadedNote).toContainText('已忘掉：写周报先放日期区间，再放结论');
    expect(deletedUrls).toHaveLength(1);
    expect(deletedUrls[0]).toMatch(/\/api\/enterprise\/memory\/agents\/[^/]+\/my-entries\/memory-weekly-updated$/);

    // After another reload, clicking 忘掉 on the already-removed entry gets 404 and states so honestly.
    await page.reload();
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const staleNote = page.getByTestId('run-memory-note');
    await staleNote.getByRole('button', { name: '忘掉' }).click();
    await expect(staleNote).toHaveAttribute('data-state', 'gone');
    await expect(staleNote).toContainText('这条已经改过或删掉了');
    await expect(staleNote).not.toContainText('已忘掉');
    await expect(staleNote.getByRole('button', { name: '忘掉' })).toHaveCount(0);
    expect(mock.unmocked, 'every /api request of this screen should be mocked').toEqual([]);
  });
}
