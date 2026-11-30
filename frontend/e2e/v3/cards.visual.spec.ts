/**
 * Cards slice visual pass: every state of the slice at 1440x900 and 390x844 (light), plus the approval
 * card in dark. Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w2-cards/<state>-<desktop|mobile>.png
 * for a side-by-side with /Users/rocky243/hiveclaw-evidence/p1/ui-v3/proto/ and .../compare/run50/.
 * v3 w2 (cards): the *-run50 and *-native states reproduce what run 50 showed (a "[E2E] ..." name card, an approval that
 * waited two minutes) and each carries its own checks of layout, colour and wording.
 *
 *   V3_PORT=3122 npx playwright test -c playwright.v3.config.ts e2e/v3/cards.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockMemberApp } from './mockApi';
import { APPROVAL_DECIDED_AT, LONG_NAME, mockCards, SCENARIOS, type ScenarioName } from './cards.mocks';

// v3 w3: V3_SHOTS_DIR re-takes the shots into a wave's own folder; unset, they go where wave 2 put them.
const OUT_DIR = process.env.V3_SHOTS_DIR || '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w2-cards';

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
  /** Assertions on the settled state (what the member can read, not only how it looks). */
  check?: (page: Page, viewport: Viewport) => Promise<void>;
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

// ---- v3 w2 (cards) checks -------------------------------------------------------------------------------------

/** The colour a theme token resolves to in the page's current theme, as the browser prints it. */
const tokenColour = (page: Page, token: string) => page.evaluate((name) => {
  const probe = document.createElement('span');
  probe.style.color = `var(${name})`;
  document.body.appendChild(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}, token);
/** True when a printed colour leans blue (the accent family), so "ink, not blue" is measured, not eyeballed. */
const bluish = (printed: string) => (printed.match(/rgba?\(([^)]+)\)/g) || []).some((colour) => {
  const [r, g, b, a] = colour.replace(/rgba?\(|\)/g, '').split(',').map((part) => Number(part.trim()));
  return (a ?? 1) > 0.05 && b > r + 24 && b >= g;
});
/** The control is inside the viewport and nothing (the composer, a pinned bar) sits over its centre. */
const reachable = async (page: Page, selector: string, viewport: Viewport) => {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, `${selector} is rendered`).not.toBeNull();
  expect(box!.y, `${selector} top`).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height, `${selector} bottom`).toBeLessThanOrEqual(viewport.height);
  const covered = await page.locator(selector).first().evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return !(top && (element === top || element.contains(top)));
  });
  expect(covered, `${selector} is covered by something`).toBe(false);
};

const checkLongNameCard = async (page: Page, viewport: Viewport) => {
  const card = page.locator('.hr-blueprint-card.v3c-idc');
  // The long sections wait in one closed fold; the duty slot and the first thing stay out of it.
  await expect(card.locator('details.hr-blueprint-more')).not.toHaveJSProperty('open', true);
  await expect(card.locator('.hr-blueprint-mission')).toBeVisible();
  await expect(card.locator('footer .btn-primary')).toHaveText('就这样，建吧');
  await expect(card.locator('footer .btn-ghost')).toHaveText('拒绝');
  if (viewport.name === 'mobile') {
    // Name, duty slot and both buttons are on the first screen together, with nothing over them.
    for (const selector of ['.hr-blueprint-card h3', '.hr-blueprint-card .hr-blueprint-mission',
      '.hr-blueprint-card footer .btn-primary', '.hr-blueprint-card footer .btn-ghost']) {
      await reachable(page, selector, viewport);
    }
    expect((await page.locator('.hr-blueprint-card').boundingBox())!.height, 'the card fits the screen').toBeLessThan(viewport.height);
  }
  // 等待你确认 is honey (the only colour), measured against the token, not eyeballed.
  const pill = card.locator('.hr-blueprint-status.is-waiting');
  await expect(pill).toBeVisible();
  await expect(pill).toHaveText('等待你确认');
  expect(await pill.evaluate((element) => getComputedStyle(element).color), 'the waiting pill is honey').toBe(await tokenColour(page, '--honey'));
};

const checkJoinedCard = async (page: Page, _viewport: Viewport) => {
  const card = page.locator('.hr-blueprint-card.v3c-idc.is-joined');
  const pill = card.locator('.hr-blueprint-status.is-joined');
  await expect(pill).toBeVisible();
  await expect(pill.locator('svg')).toHaveCount(1);
  const ink = await tokenColour(page, '--ink');
  const [colour, ring, fill] = await pill.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.color, style.borderTopColor, style.backgroundColor];
  });
  expect(colour, 'the joined pill is in ink').toBe(ink);
  for (const printed of [colour, ring, fill]) expect(bluish(printed), `blue in the joined pill: ${printed}`).toBe(false);
  // v3 w2 (round 3): this used to assert "no blue in the band" for an ink band. The prototype (hire-s2) keeps the band in the
  // colleague's own tone after joining and only the pill says 已加入 (an ink band read near-white in dark theme), so the
  // band must equal the tone gradient the card sets for that colleague.
  const [actual, expected] = await card.locator('.v3c-idc-band').evaluate((element) => {
    const probe = document.createElement('div');
    probe.style.backgroundImage = 'linear-gradient(120deg, var(--av-from), var(--av-to))';
    element.parentElement!.appendChild(probe);
    const wanted = getComputedStyle(probe).backgroundImage;
    probe.remove();
    return [getComputedStyle(element).backgroundImage, wanted];
  });
  expect(actual, 'the joined band keeps the colleague\'s tone').toBe(expected);
  expect(actual).not.toBe('none');
};

const checkCanvasFoot = async (page: Page, viewport: Viewport) => {
  const foot = await page.locator('.v3c-canvas-foot').boundingBox();
  const continuation = page.locator('.artifact-continuation');
  const box = await continuation.boundingBox();
  expect(foot && box, 'the canvas shows its footer and the continue area').toBeTruthy();
  const pinned = (foot ? foot.height : 0) + (box ? box.height : 0);
  if (viewport.name === 'mobile') {
    // v3 w2: the form waits behind one button (it was about a third of the screen).
    expect(pinned, `footer + continue area = ${pinned}px`).toBeLessThanOrEqual(120);
    await expect(page.getByRole('textbox', { name: /继续|Continue/ })).toHaveCount(0);
    await page.getByRole('button', { name: '继续改' }).click();
    const box = page.getByRole('textbox', { name: /继续|Continue/ });
    await expect(box).toBeVisible();
    // v3 w2 (round 3): opening moves focus into the text, and the open form can be folded back with 收起.
    await expect(box).toBeFocused();
    await page.getByRole('button', { name: '收起' }).click();
    await expect(box).toHaveCount(0);
    await expect(page.getByRole('button', { name: '继续改' })).toBeFocused();
  } else {
    await expect(page.getByRole('button', { name: '继续改' })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: /继续|Continue/ })).toBeVisible();
  }
};

const checkApprovalWaiting = async (page: Page) => {
  // v3 w3 (ask): three choices that say the action; the second says its scope is this conversation, never 以后.
  const choices = page.locator('.v3c-ask-actions button');
  await expect(choices).toHaveText(['发出', '发出，这次对话里同样的帖子不再问我', '先别发']);
  // Every choice button stays inside the approval card's padding (even on a 390px phone).
  const overflow = await page.locator('.thread-item-approval_request').evaluate((card) => {
    const style = getComputedStyle(card);
    const innerRight = card.getBoundingClientRect().right - parseFloat(style.paddingRight);
    return Array.from(card.querySelectorAll('.v3c-ask-actions button'))
      .map((btn) => Math.round(btn.getBoundingClientRect().right - innerRight))
      .filter((delta) => delta > 1);
  });
  expect(overflow, 'approval buttons stay inside the card padding').toEqual([]);
  // The card quotes what will be sent, right on the card (not behind the fold).
  const preview = page.getByTestId('approval-preview');
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('本周销售周报已经发到销售群');
  await expect(preview).not.toContainText('plaza_create_post');
  // v3 w2 (round 3): the four-line clamp sits on an element with no padding of its own, so no part of a fifth line shows inside
  // the quote's padding; the post here is long enough to clamp, so the clamped box is exactly four lines.
  const clamp = await preview.evaluate((quote) => {
    const holder = [quote, ...Array.from(quote.querySelectorAll('*'))]
      .find((element) => getComputedStyle(element).getPropertyValue('-webkit-line-clamp') === '4') as HTMLElement | undefined;
    if (!holder) return null;
    const style = getComputedStyle(holder);
    return { top: style.paddingTop, bottom: style.paddingBottom, height: holder.getBoundingClientRect().height,
      line: parseFloat(style.lineHeight), cut: holder.scrollHeight > holder.clientHeight + 1 };
  });
  expect(clamp, 'one element carries the four-line clamp').not.toBeNull();
  expect([clamp!.top, clamp!.bottom], 'the clamped element has no padding').toEqual(['0px', '0px']);
  expect(Math.abs(clamp!.height - 4 * clamp!.line), `clamped height ${clamp!.height}px vs four lines of ${clamp!.line}px`).toBeLessThan(1.5);
  expect(clamp!.cut, 'the post is long enough to be cut').toBe(true);
};

const checkApprovalDecided = async (page: Page, _viewport: Viewport) => {
  const summary = page.locator('details.v3c-receipt-fold summary');
  // The decision time (18:14 in Asia/Shanghai), not the minute the card appeared (18:12), and the viewer is "你".
  const decided = new Date(APPROVAL_DECIDED_AT);
  const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' }).format(decided);
  expect(clock).toBe('18:14');
  await expect(summary).toContainText(/你(批准|拒绝)于 18:14/);
  // v3 w3 (ask, r2): the decision event is written before the tool runs, so an approved record states the member's decision
  // (已同意发出) rather than claiming the post already landed on the plaza.
  await expect(summary).toContainText('已同意发出');
  await expect(summary).not.toContainText('已发到公司广场');
  await expect(summary).not.toContainText('已允许');
  await expect(summary).toContainText('18:14');
  await expect(summary).not.toContainText('18:12');
  // The chevron never sits alone on a line: it is level with the time it is grouped with (at 390 it had dropped below).
  const time = (await page.locator('details.v3c-receipt-fold .v3c-receipt-time').boundingBox())!;
  const chevron = (await page.locator('details.v3c-receipt-fold svg.v3c-receipt-chev').boundingBox())!;
  expect(Math.abs((chevron.y + chevron.height / 2) - (time.y + time.height / 2)), 'the chevron is on its own line').toBeLessThan(time.height / 2);
};

const states: State[] = [
  {
    name: 'report-s3', scenario: 'report', canvasClosed: true,
    ready: async (page) => { await expect(page.getByTestId('chat-artifacts-card')).toBeVisible(); },
  },
  { name: 'report-s3-canvas', scenario: 'report', act: tapResultCard, ready: async (page) => { await canvasVisible(page); }, check: checkCanvasFoot },
  {
    // v3 w2 (round 3): the form opened with 继续改 on a phone (on desktop it is open already).
    name: 'report-s3-canvas-form', scenario: 'report',
    act: async (page, viewport) => {
      await tapResultCard(page, viewport);
      await canvasVisible(page);
      if (viewport.name === 'mobile') await page.getByRole('button', { name: '继续改' }).click();
    },
    ready: async (page) => { await expect(page.getByRole('textbox', { name: /继续|Continue/ })).toBeVisible(); },
  },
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
    // v3 w3 (ask): the card's choices name the action (a plaza post: 发出 / 先别发), not the permission (本次允许).
    ready: async (page) => { await expect(page.getByRole('button', { name: '发出', exact: true })).toBeVisible(); },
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
    // v3 w3 (ask, item 3): the waiting card already draws the created colleague's tone and glyph (uuid5 of DRAFT_ID).
    check: async (page) => {
      const card = page.locator('.hr-blueprint-card.v3c-idc');
      await expect(card).toHaveClass(/\btone-1\b/);
      await expect(card.locator('.ui-avatar')).toHaveAttribute('data-glyph', 'wave');
      await expect(card.locator('.ui-avatar')).toHaveClass(/\bui-avatar-t1\b/);
    },
    frame: showNameCard,
  },
  {
    name: 'hire-s2', scenario: 'hire-done',
    ready: async (page) => { await expect(page.locator('.hr-blueprint-card.v3c-idc.is-joined')).toBeVisible(); },
    // v3 w3 (ask, item 3): the joined card keeps the exact same avatar as the waiting card and the roster row for 周报助手.
    check: async (page, viewport) => {
      const card = page.locator('.hr-blueprint-card.v3c-idc.is-joined');
      await expect(card).toHaveClass(/\btone-1\b/);
      await expect(card.locator('.ui-avatar')).toHaveAttribute('data-glyph', 'wave');
      await expect(card.locator('.ui-avatar')).toHaveClass(/\bui-avatar-t1\b/);
      if (viewport.name === 'desktop') {
        const rosterAvatar = page.locator('.v3-roster-row', { hasText: '周报助手' }).locator('.ui-avatar');
        await expect(rosterAvatar).toHaveAttribute('data-glyph', 'wave');
        await expect(rosterAvatar).toHaveClass(/\bui-avatar-t1\b/);
      }
    },
    frame: showNameCard,
  },
  {
    name: 'hire-s1-run50', scenario: 'hire-long',
    ready: async (page) => { await expect(page.locator('.hr-blueprint-card.v3c-idc')).toBeVisible(); await expect(page.getByText(LONG_NAME, { exact: true })).toBeVisible(); },
    check: checkLongNameCard,
  },
  {
    name: 'hire-s2-run50', scenario: 'hire-long-done', dark: true,
    ready: async (page) => { await expect(page.locator('.hr-blueprint-card.v3c-idc.is-joined')).toBeVisible(); },
    check: checkJoinedCard,
  },
  {
    name: 'approve-s1-native', scenario: 'approve-native-waiting',
    // v3 w3 (ask): see approve-s1.
    ready: async (page) => { await expect(page.getByRole('button', { name: '发出', exact: true })).toBeVisible(); },
    check: checkApprovalWaiting,
  },
  {
    name: 'approve-s2-native', scenario: 'approve-native-done',
    ready: async (page) => { await expect(page.locator('details.v3c-receipt-fold')).toBeVisible(); },
    check: checkApprovalDecided,
  },
  {
    // v3 w3 (ask): a refused plaza post reads 没有发 · 你选了先别发 (the prototype's approve-s3), not 已拒绝.
    name: 'approve-s3-native', scenario: 'approve-native-denied',
    ready: async (page) => { await expect(page.locator('details.v3c-receipt-fold.is-no')).toBeVisible(); },
    check: async (page) => {
      const summary = page.locator('details.v3c-receipt-fold summary');
      await expect(summary).toContainText('没有发 · 你选了先别发');
      await expect(summary).toContainText('你拒绝于 18:14');
      await expect(summary).not.toContainText('已拒绝');
    },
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
      if (state.check) await state.check(page, viewport);
      expect(mock.unmocked, 'every /api request of this state should be mocked').toEqual([]);
    });
    if (state.dark) {
      test(`${state.name} ${viewport.name} dark`, async ({ page }) => {
        const { mock } = await open(page, state, viewport, 'dark');
        await page.screenshot({ path: `${OUT_DIR}/${state.name}-${viewport.name}-dark.png` });
        if (state.check) await state.check(page, viewport);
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
