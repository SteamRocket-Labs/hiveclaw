/**
 * Cards slice visual pass: every state of the slice at 1440x900 and 390x844 (light), plus the approval
 * card in dark. Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/cards/<state>-<desktop|mobile>.png
 * for a side-by-side with /Users/rocky243/hiveclaw-evidence/p1/ui-v3/proto/.
 *
 *   V3_PORT=3104 npx playwright test -c playwright.v3.config.ts e2e/v3/cards.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockMemberApp } from './mockApi';
import { mockCards, SCENARIOS, type ScenarioName } from './cards.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/cards';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;
type Viewport = (typeof viewports)[number];

interface State {
  /** The prototype state id, also the screenshot name. */
  name: string;
  scenario: ScenarioName;
  canvasClosed?: boolean;
  /** Bring the state on screen after the page loaded (open a drawer, tap a card). */
  act?: (page: Page, viewport: Viewport) => Promise<void>;
  ready: (page: Page) => Promise<void>;
  /** Frame the screenshot once the page has settled (the list scrolls itself to the bottom while it loads). */
  frame?: (page: Page) => Promise<void>;
  /** Also shoot a dark version (the brief asks for dark on one state). */
  dark?: boolean;
}

const canvasVisible = (page: Page) => expect(page.getByTestId('session-artifact-preview-inspector')).toBeVisible();
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const tapResultCard = async (page: Page, _viewport: Viewport) => {
  // On a phone the canvas never opens by itself: tapping the card opens it full screen.
  // v3 fix: on desktop too, a result already in the conversation when it opens stays a card
  // (controller decision 11-29); only a result that arrives while the member is there opens it.
  await page.getByTestId('chat-artifact-row-open').first().waitFor();
  await expect(page.getByTestId('session-artifact-preview-inspector')).toHaveCount(0);
  await page.getByTestId('chat-artifact-row-open').first().click();
};

// The card is taller than the space on a phone and the page opens scrolled to the bottom: centre the card so the screenshot shows its band.
const showNameCard = async (page: Page) => {
  const card = page.locator('.hr-blueprint-card.v3c-idc');
  await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
};

const states: State[] = [
  {
    name: 'report-s3', scenario: 'report', canvasClosed: true,
    ready: async (page) => { await expect(page.getByTestId('chat-artifacts-card')).toBeVisible(); },
  },
  { name: 'report-s3-canvas', scenario: 'report', act: tapResultCard, ready: async (page) => { await canvasVisible(page); } },
  {
    name: 'weekly-s3-canvas', scenario: 'weekly', act: tapResultCard,
    ready: async (page) => {
      await canvasVisible(page);
      await expect(page.getByRole('combobox', { name: '版本' })).toBeVisible();
    },
  },
  {
    name: 'report-s5', scenario: 'report', canvasClosed: true,
    act: async (page) => {
      await expect(page.getByTestId('chat-artifacts-card')).toBeVisible();
      // v3 fix: the member opens the steps and takes the 详细记录 link at their bottom; no synthetic window event.
      await page.locator('.v3-act-line').first().click();
      await page.getByTestId('run-open-record').click();
    },
    ready: async (page) => { await expect(page.getByTestId('detailed-record-drawer')).toBeVisible(); },
  },
  {
    name: 'fail-s3', scenario: 'fail',
    act: async (page) => { await page.getByTestId('failure-open-record').click(); },
    ready: async (page) => {
      await expect(page.getByTestId('detailed-record-drawer')).toBeVisible();
      // v3 fix: the failure scenario is native Session V2; the refused read shows a cross, not a green tick.
      await expect(page.locator('[data-testid="detailed-record-drawer"] [data-state="bad"]')).toHaveCount(1);
    },
  },
  {
    name: 'fail-s2', scenario: 'fail',
    ready: async (page) => {
      await expect(page.getByTestId('failure-follow-up')).toBeVisible();
      // v3 fix: one step really finished (the platform's own load_skill and the failed read do not count).
      await expect(page.getByTestId('failure-follow-up')).toContainText('已完成 1 步');
    },
  },
  {
    name: 'approve-s1', scenario: 'approve-waiting', dark: true,
    ready: async (page) => { await expect(page.getByRole('button', { name: '本次允许' })).toBeVisible(); },
  },
  {
    name: 'approve-s2', scenario: 'approve-done',
    ready: async (page) => { await expect(page.locator('details.v3c-receipt-fold')).toBeVisible(); },
  },
  {
    name: 'approve-s3', scenario: 'approve-denied',
    ready: async (page) => { await expect(page.locator('details.v3c-receipt-fold.is-no')).toBeVisible(); },
  },
  {
    name: 'weekly-s1', scenario: 'long-task',
    ready: async (page) => { await expect(page.getByTestId('chat-work-ledger-dock')).toBeVisible(); },
  },
  {
    name: 'weekly-s2', scenario: 'weekly-delegating',
    ready: async (page) => { await expect(page.getByTestId('delegation-card')).toBeVisible(); },
  },
  {
    name: 'weekly-s3', scenario: 'weekly', canvasClosed: true,
    ready: async (page) => {
      await expect(page.getByTestId('delegation-card')).toBeVisible();
      await expect(page.getByTestId('chat-artifacts-card')).toBeVisible();
    },
  },
  {
    name: 'hire-s1', scenario: 'hire-draft',
    ready: async (page) => { await expect(page.locator('.hr-blueprint-card.v3c-idc')).toBeVisible(); },
    frame: showNameCard,
  },
  {
    name: 'hire-s2', scenario: 'hire-done',
    ready: async (page) => { await expect(page.locator('.hr-blueprint-card.v3c-idc')).toBeVisible(); },
    frame: showNameCard,
  },
  {
    name: 'hire-s3', scenario: 'hire-first',
    ready: async (page) => { await expect(page.getByText('你好，我是周报助手')).toBeVisible(); },
  },
];

test.beforeAll(async () => { await mkdir(OUT_DIR, { recursive: true }); });

// Some states keep polling (a live ledger, a retry), so networkidle is a best effort, not a gate.
const settle = async (page: Page) => {
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
  await page.waitForTimeout(300);
};

async function open(page: Page, state: State, viewport: Viewport, theme: 'light' | 'dark') {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme });
  const cards = await mockCards(page, { ...SCENARIOS[state.scenario], canvasClosed: state.canvasClosed });
  await page.goto(mock.paths.conversation);
  if (state.act) await state.act(page, viewport);
  await state.ready(page);
  await settle(page);
  if (state.frame) { await state.frame(page); await page.waitForTimeout(150); }
  return { mock, cards };
}

for (const viewport of viewports) {
  for (const state of states) {
    test(`${state.name} ${viewport.name}`, async ({ page }) => {
      const { mock } = await open(page, state, viewport, 'light');
      await page.screenshot({ path: `${OUT_DIR}/${state.name}-${viewport.name}.png` });
      expect(mock.unmocked, 'every /api request of this state should be mocked').toEqual([]);
    });
    if (state.dark) {
      test(`${state.name} ${viewport.name} dark`, async ({ page }) => {
        const { mock } = await open(page, state, viewport, 'dark');
        await page.screenshot({ path: `${OUT_DIR}/${state.name}-${viewport.name}-dark.png` });
        expect(mock.unmocked).toEqual([]);
      });
    }
  }
}

// memory-s2: a file the member sends is saved in their materials, and the note offers to take it back out.
// Driven through the real composer: attach, send, look at the chip the conversation shows.
for (const viewport of viewports) {
  test(`memory-s2 ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    const cards = await mockCards(page, { ...SCENARIOS['hire-first'], transcript: [] });
    const source = `agent:${mock.paths.conversation.split('/')[2].split('?')[0]}:workspace/uploads/sales.csv`;
    cards.personalDocuments.push({
      document_id: 'doc-sales-1', title: 'sales', source_kind: 'chat_attachment', source_uri: source, source_sha256: '', source_ref: '',
      canonical_md_path: '', status: 'ready', sensitivity: 'internal', agent_searchable: true, segment_count: 1,
      created_at: '2026-11-29T09:18:00Z', updated_at: '2026-11-29T09:18:00Z', metadata: {},
    });
    await page.route('**/api/chat/upload', (route) => route.fulfill({ json: {
      filename: 'sales.csv', saved_filename: 'sales.csv', size: 1024, extracted_text: 'date,revenue', workspace_path: 'workspace/uploads/sales.csv',
      is_image: false, conversion: null, original_attachment: null,
      personal_kb_candidate: { skipped: false, document_id: 'doc-sales-1', status: 'queued', warnings: [] },
    } }));
    await page.goto(mock.paths.conversation);
    await page.locator('input[type="file"]').first().setInputFiles({ name: 'sales.csv', mimeType: 'text/csv', buffer: Buffer.from('date,revenue\n11-16,1500\n') });
    await page.getByRole('textbox').last().fill('读这个文件，写一份简短的销售分析报告给我');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('personal-save-note')).toBeVisible();
    await expect(page.getByText('已存进你的资料')).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `${OUT_DIR}/memory-s2-${viewport.name}.png` });
    // v3 fix: the file name stays readable at 390 px (it was cut down to "s.csv"): the type and size wrap under it instead.
    const fileName = page.locator('.is-upload .chat-artifact-stem').first();
    expect(await fileName.evaluate((element) => element.scrollWidth <= element.clientWidth), 'the file name is cut off').toBe(true);
    // Removing goes through the existing archive call and the note says so.
    await page.getByTestId('personal-save-note').getByRole('button', { name: '移除' }).click();
    await expect(page.getByText(/已从你的资料移除/)).toBeVisible();
    expect(cards.archived).toEqual(['PATCH /api/knowledge/personal/documents/doc-sales-1 {"status":"archived"}']);
    expect(mock.unmocked, 'every /api request of this state should be mocked').toEqual([]);
  });
}
