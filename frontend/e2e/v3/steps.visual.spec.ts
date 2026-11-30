/**
 * Wave 3, steps: a finished run's one line counts what the opened list shows (run 51 report-s4), the plaza reads
 * as the plaza (approve-s2), a block with rows but no group words says how many steps were done (memory-s1), and the
 * live status line is plain words (continue-long-status). Each state at
 * 1440x900 and 390x844; screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-steps/ for comparison with
 * the prototype shots in .../proto/ and the run-51 lab shots in .../e2e-run51/shots/.
 *
 *   V3_PORT=3144 npx playwright test -c playwright.v3.config.ts e2e/v3/steps.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mockMemberApp } from './mockApi';
import { SCENARIOS, assistant, mockCards, toolStep, user } from './cards.mocks';
import { mockMessageState } from './messages.mocks';

const OUT_DIR = process.env.V3_OUT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-steps';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const REPORT = 'workspace/sales-analysis-run51.md';
const ok = (extra: Record<string, unknown> = {}) => JSON.stringify({ exit_code: 0, ...extra });

async function open(page: Page, viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  page.on('pageerror', (error) => process.stderr.write(`[steps] page error: ${error.message}\n`));
  return mockMemberApp(page, { theme: 'light' });
}

for (const viewport of viewports) {
  // Run 51 report-s4: a command, a write, a command, the same write again, a read-back. The lab said
  // 写了 2 份文件 · 跑了 2 条命令 above five rows, with the same command and the same file twice.
  test(`report-s4 the line counts the list and nothing is listed twice ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { transcript: [
      user(1, '读这个文件，写一份简短的销售分析报告给我'),
      toolStep(2, 'run_command', { command: 'python3 -c "import csv"' }, { durationMs: 3100, result: ok() }),
      toolStep(3, 'write_file', { path: REPORT, content: 'v1' }, { durationMs: 100 }),
      toolStep(4, 'run_command', { command: 'python3 -c "print(1)"' }, { durationMs: 1400, result: ok() }),
      toolStep(5, 'write_file', { path: REPORT, content: 'v2' }, { durationMs: 100 }),
      toolStep(6, 'read_file', { path: REPORT }, { durationMs: 80 }),
      assistant(7, '报告写好了：20 单，总营收 54,235 元。'),
    ] });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line');
    await expect(line.locator('.v3-act-parts')).toHaveText('跑了 2 条命令 · 写了 1 份文件 · 核对了 1 份文件');
    await line.click();
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText([
      '跑了 2 条命令',
      '写了 sales-analysis-run51.md（2 次）',
      '核对了 sales-analysis-run51.md',
    ]);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/report-s4-${viewport.name}.png` });
    expect(mock.unmocked, 'every /api request of this screen should be mocked').toEqual([]);
  });

  // approve-s2: the colleague looked at the plaza's recent posts, then posted one. The lab said 看了 1 份文件.
  test(`approve-s2 the plaza reads as the plaza ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { ...SCENARIOS['approve-done'], transcript: [
      user(1, '在公司广场发个帖子：本周销售周报已经发到销售群，大家有问题直接找我'),
      toolStep(2, 'plaza_get_new_posts', { limit: 20 }, { durationMs: 8000 }),
      toolStep(3, 'plaza_create_post', { content: '本周销售周报已经发到销售群，大家有问题直接找我' }, { durationMs: 900 }),
      assistant(4, '发好了。'),
    ] });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line').first();
    await expect(line.locator('.v3-act-parts')).toHaveText('看了广场的帖子 · 发了 1 条帖子');
    await expect(page.locator('body')).not.toContainText('看了 1 份文件');
    await line.click();
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText(['看了广场的帖子', '发了 1 条帖子']);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/approve-s2-${viewport.name}.png` });
  });

  // Run 51 hire-s2 / memory-s1 / deepwiki: a finished block whose successful calls fall in no group read only
  // 完成 16 秒. The line now says how many steps were done; the opened rows are the same as before.
  test(`memory-s1 a block with rows but no words says how many steps were done ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { transcript: [
      user(1, '记住：每周一先看日报。现在几点了？'),
      toolStep(2, 'save_memory', { content: '每周一先看日报' }, { durationMs: 400 }),
      toolStep(3, 'get_current_time', {}, { durationMs: 20 }),
      assistant(4, '记住了。现在是上午 9 点。'),
    ] });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line');
    // v3 w4: reading the clock is bookkeeping (no row, no count), and a save with no typed proof is only a step done.
    await expect(line.locator('.v3-act-parts')).toHaveText('做了 1 步');
    await line.click();
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText(['保存记忆。已返回结果']);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/memory-s1-steps-done-${viewport.name}.png` });
  });

  // continue-long-status: while a long table was being built the live line showed ** as text. The run is live (the
  // active-run read answers) and its newest words are a native assistant_commentary item, as the backend stores them.
  test(`continue-long-status the live line is plain words ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    const state = await mockMessageState(page, 'report-s1');
    const day = '2026-11-29';
    const sessionId = (state.transcript[0] as { session_id: string }).session_id;
    const runId = (state.transcript[0] as { run_id: string }).run_id;
    const scope = (level: string) => ({ level, run_id: runId, turn_id: 'turn-1', thread_id: sessionId, session_id: sessionId,
      ...(level === 'round' ? { round_id: `${runId}:round:1` } : {}) });
    const event = (seq: number, at: string, over: Record<string, unknown>) => ({
      schema: 'hive.session_event', schema_version: 2, event_id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
      sequence: seq, ordinal: seq - 1, tenant_id: 'tenant-1', actor: { type: 'runtime' }, visibility: { audience: 'direct_user' },
      payload: {}, occurred_at: `${day}T${at}Z`, persisted_at: `${day}T${at}Z`, ...over,
    });
    const words = '已拉取广场最新 20 条：**16 条是 E2E 测试占位帖（无实质内容），4 条为 Web3研究员的市场解读**，全部0 赞 0 评论。';
    const transcript = [
      event(1, '01:18:00', { scope: { level: 'session', thread_id: sessionId, session_id: sessionId }, item_id: 'native-input-1', item_kind: 'human_input',
        kind: 'human_input.accepted', lifecycle: 'accepted', payload_schema: 'hive.session.payload.human_input.accepted.v2', actor: { type: 'user' },
        payload: { intent: 'start_turn', input_id: 'native-input-1', content_parts: [{ type: 'text', text: '帮我把公司广场最近二十条帖子逐条总结成表格', display_content: '帮我把公司广场最近二十条帖子逐条总结成表格' }] } }),
      event(2, '01:18:01', { scope: scope('run'), item_id: runId, run_id: runId, item_kind: 'run', kind: 'run.queued', lifecycle: 'queued',
        payload_schema: 'hive.session.payload.run.queued.v2' }),
      event(3, '01:18:06', { scope: scope('round'), item_id: 'native-commentary-3', item_kind: 'assistant_commentary', kind: 'assistant_commentary.completed',
        lifecycle: 'completed', payload_schema: 'hive.session.payload.assistant_commentary.completed.v2', actor: { type: 'assistant' }, payload: { content: words } }),
    ];
    await page.route(/\/api\/agents\/[^/]+\/sessions\/[^/]+\/transcript(\?.*)?$/, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: transcript }) : route.fallback());
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const live = page.locator('[data-testid="run-live-line"] .v3-live-text');
    await expect(live).toContainText('16 条是 E2E 测试占位帖');
    await expect(live).not.toContainText('**');
    await page.screenshot({ path: `${OUT_DIR}/continue-long-status-${viewport.name}.png` });
  });
}
