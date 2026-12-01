/**
 * Wave 6, steps (run 54 weekly-s3 (a) and hire-s1):
 * 1. The expanded weekly-report process list folds repeated identical finished tool rows into their first occurrence
 *    with 「（N 次）」 while keeping the summary line and non-adjacent reads unchanged.
 * 2. No label inside the hire name card breaks mid-word at 1440x900 or 390x844; desktop section labels stay aligned;
 *    phone stays single-column; nothing scrolls sideways.
 *
 * Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w6-steps/ for side-by-side comparison with run 54's
 * weekly-steps-*.png and hire-s1-*.png.
 *
 *   V3_PORT=3166 npx playwright test -c playwright.v3.config.ts e2e/v3/w6-steps.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockMemberApp } from './mockApi';
import {
  assistant,
  DRAFT_ID,
  mockCards,
  nativeRunCompleted,
  nativeToolCall,
  nativeUser,
  NEW_AGENT_ID,
  toolStep,
  user,
} from './cards.mocks';

const OUT_DIR = process.env.V3_OUT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w6-steps';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

test.beforeAll(async () => { await mkdir(OUT_DIR, { recursive: true }); });

async function open(page: Page, viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  page.on('pageerror', (error) => process.stderr.write(`[w6-steps] page error: ${error.message}\n`));
  return mockMemberApp(page, { theme: 'light' });
}

async function shoot(page: Page, name: string, viewport: (typeof viewports)[number]) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${OUT_DIR}/${name}-${viewport.name}.png` });
}

function execute(sequence: number, exitCode = 0) {
  const result = { code_execution_result: { exit_code: exitCode, timed_out: false } };
  const events = nativeToolCall(sequence, 'execute_code', exitCode === 0 ? 'success' : 'failed', undefined, result);
  Object.assign((events[1] as { payload: Record<string, unknown> }).payload, result);
  return events;
}

/** Run 54 weekly-report transcript: 17 native Session V2 tool calls matching weekly-steps-desktop.png. */
function run54WeeklyTranscript() {
  let seq = 2;
  const next = () => { const current = seq; seq += 3; return current; };
  return [
    nativeUser(1, '[E2E] 帮我写一份本周销售周报，用我习惯的格式，标题里写上日期区间，比如 11/30~12/06'),
    ...nativeToolCall(next(), 'load_memory', 'success', { kind: 'memory_read' }),
    ...nativeToolCall(next(), 'list_files', 'success', { kind: 'file_list' }),
    ...nativeToolCall(next(), 'read_file', 'success', { kind: 'file_read', filename: 'weekly-report-template.md' }),
    ...nativeToolCall(next(), 'read_file', 'success', { kind: 'file_read', filename: 'weekly-report-2026-11-30_2026-12-06.md' }),
    ...nativeToolCall(next(), 'list_files', 'success', { kind: 'file_list' }),
    ...execute(next(), 0),
    ...execute(next(), 0),
    ...execute(next(), 0),
    ...nativeToolCall(next(), 'search_company_kb', 'success', { kind: 'company_kb_search', found: false }),
    ...nativeToolCall(next(), 'read_file', 'success', { kind: 'file_read', filename: 'sales-run54-analysis.md' }),
    ...nativeToolCall(next(), 'read_file', 'success', { kind: 'file_read', filename: 'weekly-report-2026-11-30_2026-12-06-v3.md' }),
    ...nativeToolCall(next(), 'search_company_kb', 'success', { kind: 'company_kb_search', found: false }),
    ...nativeToolCall(next(), 'search_company_kb', 'success', { kind: 'company_kb_search', found: false }),
    ...nativeToolCall(next(), 'search_personal_kb', 'success', { kind: 'personal_kb_search', found: false }),
    ...nativeToolCall(next(), 'search_company_kb', 'success', { kind: 'company_kb_search', found: false }),
    ...nativeToolCall(next(), 'search_company_kb', 'success', { kind: 'company_kb_search', found: false }),
    ...nativeToolCall(next(), 'search_personal_kb', 'success', { kind: 'personal_kb_search', found: false }),
    nativeRunCompleted(seq),
  ];
}

/** Run 54 hire-s1 transcript: policy_direct blueprint with explicit first task 「你交代的首个任务」 and boundaries. */
function run54HireTranscript() {
  return [
    user(1, '[E2E] 帮我建一个数字员工，叫「[E2E] 第五十四轮助手」，负责整理每周销售数据；建好后让它先用一句话介绍自己能做什么'),
    toolStep(2, 'preview_agent_blueprint', {}, {
      durationMs: 800,
      result: JSON.stringify({
        status: 'preview',
        blueprint_id: DRAFT_ID,
        planned_agent_id: NEW_AGENT_ID,
        blueprint_version: 1,
        blueprint_hash: 'sha256:run54-draft',
        draft_status: 'awaiting_confirmation',
        creation_authorization: {
          mode: 'policy_direct',
          first_task: '请用一句话介绍自己能做什么，以及产出的大致形态。',
        },
        blueprint: {
          name: '[E2E] 第五十四轮助手',
          primary_users: ['test123'],
          core_outputs: ['每周销售数据汇总表', '周报草稿'],
          boundaries: '仅在用户已授权的数据源与数据范围内工作，不对外发送内容。',
          permission_scope: 'self',
          first_task_autostart: false,
        },
        summary: {
          mission: '面向销售团队的每周销售数据整理数字员工',
          first_mission: '请用一句话介绍自己能做什么，以及产出的大致形态。',
        },
        risk_class: 'standard',
        missing_gates: [],
      }),
    }),
    assistant(3, '「[E2E] 第五十四轮助手」的创建方案已在上面的卡片里，需要你点一下确认。\n确认后平台会自动把第一个任务派给它：用一句话介绍自己能做什么；它的自我介绍回来后我原样转给你。'),
  ];
}

/** Measures line count of each visible label (`h4`) inside the hire card using DOM Range client rects. */
async function measureCardLabels(page: Page) {
  return page.locator('.hr-blueprint-card.v3c-idc h4').evaluateAll((nodes) =>
    nodes
      .filter((node) => (node as HTMLElement).getBoundingClientRect().height > 0)
      .map((node) => {
        const element = node as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(element);
        const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
        // Distinct vertical lines (rects whose tops differ by more than 2px).
        const lineTops: number[] = [];
        for (const rect of rects) {
          if (!lineTops.some((top) => Math.abs(top - rect.top) <= 2)) lineTops.push(rect.top);
        }
        return {
          text: (element.textContent || '').trim(),
          lines: lineTops.length,
          left: Math.round(element.getBoundingClientRect().left),
          width: Math.round(element.getBoundingClientRect().width),
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        };
      }),
  );
}

for (const viewport of viewports) {
  test(`weekly-steps run 54 process list folds repeated rows ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { transcript: run54WeeklyTranscript() });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const line = page.locator('[data-testid="run-disclosure-block"] .v3-act-line');
    await expect(line.locator('.v3-act-parts')).toHaveText('看了 4 份文件 · 跑了 3 条命令');
    await line.click();
    const expected = [
      '读取了记忆',
      '列出了文件夹里的文件（2 次）',
      '看了 2 份文件：weekly-report-template.md、weekly-report-2026-11-30_2026-12-06.md',
      '跑了 3 条命令',
      '查找公司资料，没有找到相关内容（5 次）',
      '看了 2 份文件：sales-run54-analysis.md、weekly-report-2026-11-30_2026-12-06-v3.md',
      '查找个人资料，没有找到相关内容（2 次）',
    ];
    await expect(page.locator('[data-testid="run-disclosure-step"] .v3-step-text')).toHaveText(expected);
    const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(horizontalOverflow, 'no horizontal overflow').toBe(false);
    await shoot(page, 'weekly-steps', viewport);
  });

  test(`hire-s1 card labels stay on one line without mid-word break ${viewport.name}`, async ({ page }) => {
    const mock = await open(page, viewport);
    await mockCards(page, { transcript: run54HireTranscript(), draft: 'awaiting_confirmation' });
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-workbench').waitFor({ timeout: 90_000 });
    const card = page.locator('.hr-blueprint-card.v3c-idc');
    await expect(card).toBeVisible();
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await shoot(page, 'hire-s1', viewport);

    // Check collapsed card label ("你交代的首个任务").
    const collapsedLabels = await measureCardLabels(page);
    expect(collapsedLabels.map((item) => item.text)).toContain('你交代的首个任务');
    for (const label of collapsedLabels) {
      expect(label.lines, `label "${label.text}" must stay on one line at ${viewport.name}`).toBe(1);
    }

    // Expand 「完整设定」 and verify every label inside the card stays on one line and desktop columns align.
    await card.locator('details.hr-blueprint-more > summary').click();
    const allLabels = await measureCardLabels(page);
    expect(allLabels.map((item) => item.text)).toContain('边界');
    for (const label of allLabels) {
      expect(label.lines, `expanded label "${label.text}" must stay on one line at ${viewport.name}`).toBe(1);
    }

    const boundaryLayout = await card.locator('.hr-blueprint-boundaries').evaluateAll((sections) =>
      sections.map((section) => {
        const heading = section.querySelector('h4')!.getBoundingClientRect();
        const body = section.querySelector('p')!.getBoundingClientRect();
        return {
          labelLeft: Math.round(heading.left),
          labelBottom: Math.round(heading.bottom),
          bodyLeft: Math.round(body.left),
          bodyTop: Math.round(body.top),
        };
      }),
    );
    expect(boundaryLayout).toHaveLength(2);
    if (viewport.name === 'desktop') {
      // Both boundary sections share the exact same label and value column alignment on desktop.
      expect(boundaryLayout[0].labelLeft).toBe(boundaryLayout[1].labelLeft);
      expect(boundaryLayout[0].bodyLeft).toBe(boundaryLayout[1].bodyLeft);
      expect(boundaryLayout[0].bodyLeft).toBeGreaterThan(boundaryLayout[0].labelLeft);
    } else {
      // On mobile (390px), the label sits above its sentence (single column).
      for (const row of boundaryLayout) {
        expect(row.bodyTop).toBeGreaterThanOrEqual(row.labelBottom - 2);
        expect(Math.abs(row.bodyLeft - row.labelLeft)).toBeLessThanOrEqual(2);
      }
    }

    const overflow = await page.evaluate(() => {
      const cardEl = document.querySelector('.hr-blueprint-card.v3c-idc') as HTMLElement | null;
      return {
        page: document.documentElement.scrollWidth > window.innerWidth + 1,
        card: cardEl ? cardEl.scrollWidth > cardEl.clientWidth + 1 : false,
      };
    });
    expect(overflow, 'nothing scrolls sideways').toEqual({ page: false, card: false });
  });
}
