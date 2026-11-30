/**
 * Wave 4, steps: a finished run says what was done (记住了 / 用了 <app>), bookkeeping is not a step, and the live line
 * is plain words with no half-cut `**`. (The repaired-failure and identical-failure rows are covered by
 * RunDisclosureBlock.w4steps.test.tsx; the legacy transcript mock of this harness folds repeated tool rows before the
 * run block sees them, so they are not shot here.) Each state at 1440x900 and 390x844; screenshots go to
 * /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w4-steps/ for comparison with the prototype shots in .../proto/ and the
 * run-52 lab shots in .../e2e-run52/shots/.
 *
 *   V3_PORT=3152 npx playwright test -c playwright.v3.config.ts e2e/v3/w4-steps.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mockMemberApp } from './mockApi';
import { assistant, mockCards, nativeRunCompleted, nativeToolCall, nativeUser, toolStep, user } from './cards.mocks';
import { mockMessageState } from './messages.mocks';

const OUT_DIR = process.env.V3_OUT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w4-steps';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

async function open(page: Page, viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  page.on('pageerror', (error) => process.stderr.write(`[w4-steps] page error: ${error.message}\n`));
  return mockMemberApp(page, { theme: 'light' });
}

async function shoot(page: Page, name: string, viewport: (typeof viewports)[number]) {
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${OUT_DIR}/${name}-${viewport.name}.png` });
}

for (const viewport of viewports) {
  // Run 52 memory-s1 / deepwiki: the line said 做了 N 步. A kept memory and a connected app each say what they did.
  test(`memory-s1 a kept memory reads 记住了 1 条 ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { transcript: [
      nativeUser(1, '记住：我写周报喜欢先放日期区间，再放结论'),
      ...nativeToolCall(2, 'save_memory', 'success', undefined, { remembered: { memory_id: 'memory-1', text: '周报顺序：日期区间、结论、正文' } }),
      ...nativeToolCall(5, 'get_current_time', 'success'),
      nativeRunCompleted(8),
    ] });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line');
    await expect(line.locator('.v3-act-parts')).toHaveText('记住了 1 条');
    await line.click();
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText(['记住了 1 条']);
    await shoot(page, 'memory-s1', viewport);
  });

  test(`deepwiki a connected app reads 用了 DeepWiki ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { transcript: [
      user(1, '用 Deep Wiki 查一下 facebook/react 主要是做什么的'),
      toolStep(2, 'mcp_ask_wiki_question', { repoName: 'facebook/react', question: 'what is it for?' }, { durationMs: 13100, memberSummary: { kind: 'mcp_app', state: 'done', app_label: 'DeepWiki' } }),
      assistant(3, 'facebook/react 是 React 框架的官方源码仓库。'),
    ] });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line');
    await expect(line.locator('.v3-act-parts')).toHaveText('用了 DeepWiki');
    await line.click();
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText(['用了 DeepWiki']);
    await shoot(page, 'deepwiki', viewport);
  });

  // Run 52 report-s4: 查看时间。已返回结果 sat among the steps; the clock is bookkeeping, so it is no row and no count.
  test(`report-s4 reading the clock is not a step ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { transcript: [
      user(1, '读这个文件，写一份简短的销售分析报告给我'),
      toolStep(2, 'read_file', { path: 'workspace/sales-run52.csv' }, { durationMs: 1400, memberSummary: { kind: 'file_read', state: 'done', filename: 'sales-run52.csv' } }),
      toolStep(3, 'get_current_time', {}, { durationMs: 1500 }),
      toolStep(4, 'record_finding', { note: '口径已核对' }, { durationMs: 1700 }),
      assistant(5, '报告写好了。'),
    ] });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line');
    await expect(line.locator('.v3-act-parts')).toHaveText('看了 1 份文件');
    await line.click();
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText(['看了 sales-run52.csv']);
    await expect(page.locator('body')).not.toContainText('查看时间');
    await expect(page.locator('body')).not.toContainText('处理请求');
    await shoot(page, 'report-s4-bookkeeping', viewport);
  });

  // Live line, run 52: a stream cut in the middle of **bold** (weekly) and the model's English narration (report-s2).
  const liveRun = async (page: Page, texts: string[]) => {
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
    const transcript = [
      event(1, '01:18:00', { scope: { level: 'session', thread_id: sessionId, session_id: sessionId }, item_id: 'native-input-1', item_kind: 'human_input',
        kind: 'human_input.accepted', lifecycle: 'accepted', payload_schema: 'hive.session.payload.human_input.accepted.v2', actor: { type: 'user' },
        payload: { intent: 'start_turn', input_id: 'native-input-1', content_parts: [{ type: 'text', text: '读这个文件，写一份简短的销售分析报告', display_content: '读这个文件，写一份简短的销售分析报告' }] } }),
      event(2, '01:18:01', { scope: scope('run'), item_id: runId, run_id: runId, item_kind: 'run', kind: 'run.queued', lifecycle: 'queued',
        payload_schema: 'hive.session.payload.run.queued.v2' }),
      ...texts.map((content, index) => event(3 + index, `01:18:0${6 + index}`, { scope: scope('round'), item_id: `native-commentary-${3 + index}`,
        item_kind: 'assistant_commentary', kind: 'assistant_commentary.completed', lifecycle: 'completed',
        payload_schema: 'hive.session.payload.assistant_commentary.completed.v2', actor: { type: 'assistant' }, payload: { content } })),
    ];
    await page.route(/\/api\/agents\/[^/]+\/sessions\/[^/]+\/transcript(\?.*)?$/, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: transcript }) : route.fallback());
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    return page.locator('[data-testid="run-live-line"] .v3-live-text');
  };

  // Run 52 X5 / hire-parent: three finished runs under one member message were three stacked 做了 N 步 lines. They are one
  // line now: counts across the runs, the sum of each run's own typed time (19 s + 30 s + 12 s), every step when opened.
  test(`hire-parent three finished runs under one member message are one line ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    const first = nativeUser(1, '帮我建一个数字员工，负责把我给的要点整理成周报') as { scope: { session_id: string } };
    const sessionId = first.scope.session_id;
    const day = '2026-11-30';
    const at = (clock: string) => `${day}T${clock}Z`;
    const event = (seq: number, clock: string, runId: string, over: Record<string, unknown>) => ({
      schema: 'hive.session_event', schema_version: 2, event_id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
      sequence: seq, ordinal: seq - 1, tenant_id: 'tenant-1', actor: { type: 'runtime' }, visibility: { audience: 'direct_user' },
      payload: {}, occurred_at: at(clock), persisted_at: at(clock),
      scope: { level: 'run', run_id: runId, turn_id: `turn-${runId}`, thread_id: sessionId, session_id: sessionId }, ...over,
    });
    const round = (runId: string) => ({ level: 'round', run_id: runId, turn_id: `turn-${runId}`, thread_id: sessionId,
      session_id: sessionId, round_id: `${runId}:round:1` });
    let seq = 1;
    const run = (runId: string, from: string, to: string, tools: Array<{ name: string; kind: string; file: string }>) => {
      const out: unknown[] = [event(++seq, from, runId, { item_id: runId, item_kind: 'run', kind: 'run.queued', lifecycle: 'queued',
        payload_schema: 'hive.session.payload.run.queued.v2' })];
      for (const tool of tools) {
        const invocation_id = `00000000-0000-4000-b000-${String(seq + 1).padStart(12, '0')}`;
        out.push(
          event(++seq, from, runId, { scope: round(runId), invocation_id, item_id: `call-${seq}`, item_kind: 'tool_call', kind: 'tool_call.completed',
            lifecycle: 'completed', payload_schema: 'hive.session.payload.tool_call.completed.v2', actor: { type: 'assistant' },
            payload: { tool_name: tool.name, args: { path: `workspace/${tool.file}` } } }),
          event(++seq, from, runId, { scope: round(runId), invocation_id, item_id: `result-${seq}`, item_kind: 'tool_result', kind: 'tool_result.completed',
            lifecycle: 'completed', payload_schema: 'hive.session.payload.tool_result.completed.v2', actor: { type: 'tool' },
            payload: { tool_name: tool.name, outcome: 'success', content: '', parts: [],
              member_summary: { kind: tool.kind, state: 'done', filename: tool.file } } }),
        );
      }
      out.push(event(++seq, to, runId, { item_id: runId, item_kind: 'run', kind: 'run.completed', lifecycle: 'completed',
        payload_schema: 'hive.session.payload.run.completed.v2', payload: { started_at: at(from) } }));
      return out;
    };
    const transcript = [
      first,
      ...run('00000000-0000-4000-8000-0000000000a1', '02:10:00', '02:10:19', [{ name: 'read_file', kind: 'file_read', file: '销售要点.md' }]),
      ...run('00000000-0000-4000-8000-0000000000a2', '02:11:00', '02:11:30', [{ name: 'write_file', kind: 'file_write', file: '周报模板.md' }]),
      ...run('00000000-0000-4000-8000-0000000000a3', '02:12:00', '02:12:12', [{ name: 'read_file', kind: 'file_read', file: '上周周报.md' }]),
      event(++seq, '02:12:13', '00000000-0000-4000-8000-0000000000a3', { scope: round('00000000-0000-4000-8000-0000000000a3'),
        item_id: `final-${seq}`, item_kind: 'assistant_final', kind: 'assistant_final.completed', lifecycle: 'completed',
        payload_schema: 'hive.session.payload.assistant_final.completed.v2', actor: { type: 'assistant' },
        payload: { content: '白鹭助手建好了，可以直接和它说话。', parts: [] } }),
    ];
    await mockCards(page, { transcript: transcript as never });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    await expect(page.locator('[data-testid="run-disclosure-block"]')).toHaveCount(1);
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line');
    await expect(line.locator('.v3-act-parts')).toHaveText('看了 2 份文件 · 写了 1 份文件');
    await expect(page.locator('[data-testid="run-disclosure-block"] .run-disclosure-duration')).toHaveText('1 分 1 秒');
    await line.click();
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText(['看了 销售要点.md', '写了 周报模板.md', '看了 上周周报.md']);
    await shoot(page, 'hire-parent', viewport);
  });

  test(`weekly-live a stream cut in the middle of bold shows no star ${viewport.name}`, async ({ page }) => {
    const live = await liveRun(page, ['周报已按你的固定格式出稿：**本周销售周报（11/']);
    await expect(live).toHaveText('周报已按你的固定格式出稿：本周销售周报（11/');
    await expect(live).not.toContainText('*');
    await shoot(page, 'weekly-live', viewport);
  });
}
