/**
 * Identity slice (v3 wave 2): colleague avatars are shapes, and the duty is one line of real text.
 *
 * The other v3 specs use short, hand-written duties. Run 50 stored a colleague named "[E2E] 第五十轮助手" whose
 * role_description is the generated prompt (hr.py `summary.mission = role_description`; the hire flow never writes
 * bio), so this spec feeds exactly that shape through the header, the hello line, the roster, the hire card, the
 * colleague settings and the admin list, and checks the same colleague looks the same on each.
 * Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w2-identity/<state>-<desktop|mobile>.png.
 *
 *   V3_PORT=3126 npx playwright test -c playwright.v3.config.ts e2e/v3/identity.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, TENANT_ID, USER_ID, mockMemberApp } from './mockApi';
import { DRAFT_ID, assistant, mockCards, toolStep, user } from './cards.mocks';
import { installSettingsMocks } from './settings.mocks';
import { installAdminMocks } from './admin.mocks';
import { emptyConversation } from './shell.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w2-identity';
const NAME = '[E2E] 第五十轮助手';
const PROMPT = '你是「[E2E] 第五十轮助手」，面向销售团队的每周销售数据整理数字员工。职责范围：在用户已授权的数据源与数据范围内，收集、清洗并汇总每周销售数据，识别本周主线，归并同类事项，把碎片化的任务、进展、问题、数据整理成逻辑连贯的中文周报草稿与结构化汇总表。工作方式：以可回溯的事实为先，所有结论都能指回原始数据；对数据缺失项、异常值与口径冲突显式标注「待确认」，绝不以推测或估算补数。';
const SHORT = '面向销售团队的每周销售数据整理数字员工';
const ID = COLLEAGUES[1].id;

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const original = { ...COLLEAGUES[1] };
test.beforeAll(async () => { await mkdir(OUT_DIR, { recursive: true }); });
// The member mock builds every colleague row from this shared list.
test.beforeEach(() => { Object.assign(COLLEAGUES[1], { name: NAME, role: PROMPT }); });
test.afterEach(() => { Object.assign(COLLEAGUES[1], original); });

const settle = async (page: Page) => {
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
  await page.waitForTimeout(300);
};

/** What the eye reads off an avatar: its tone class and its shape. */
const look = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => ({
  tone: Array.from(el.classList).find((c) => /^ui-avatar-t\d$/.test(c)) ?? null,
  glyph: el.getAttribute('data-glyph'),
  text: el.textContent,
}));

/** The shape sits inside its disc, centred, at about the prototype's proportion (19px in 32px). */
async function expectShapeInDisc(page: Page, selector: string) {
  const box = await page.locator(selector).first().evaluate((disc) => {
    const d = disc.getBoundingClientRect();
    const s = disc.querySelector('svg')!.getBoundingClientRect();
    return { disc: d.width, shape: s.width, dx: Math.abs((s.left + s.width / 2) - (d.left + d.width / 2)), dy: Math.abs((s.top + s.height / 2) - (d.top + d.height / 2)) };
  });
  expect(box.shape / box.disc).toBeGreaterThan(0.5);
  expect(box.shape / box.disc).toBeLessThan(0.65);
  expect(box.dx).toBeLessThan(1);
  expect(box.dy).toBeLessThan(1);
}

for (const viewport of viewports) {
  test(`identity-hello ${viewport.name}: header, hello and roster draw the same colleague`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    await emptyConversation(page);
    await page.goto(`/agents/${ID}#chat`);
    await expect(page.getByTestId('hello-greeting')).toBeVisible();
    await expect(page.locator('.swb-header-role')).toHaveText(SHORT);
    await expect(page.getByTestId('hello-greeting')).not.toContainText('你是「');
    const header = await look(page, '.swb-header-avatar');
    const hello = await look(page, '.v3-hello .ui-avatar');
    expect(header.glyph).toBeTruthy();
    expect(header.text).toBe('');
    expect(hello).toEqual(header);
    await expectShapeInDisc(page, '.swb-header-avatar');
    await settle(page);
    if (viewport.name === 'desktop') {
      // The colleague list is on the page: its row for this colleague is the same face.
      const row = await look(page, `a[href="/agents/${ID}#chat"] .ui-avatar`);
      expect(row).toEqual(header);
      await expectShapeInDisc(page, `a[href="/agents/${ID}#chat"] .ui-avatar`);
      // 我的助理 is the ink hexagon in the same list, with no character.
      const ink = await page.locator('.v3-roster-row .ui-avatar-ink').first().evaluate((el) => ({ glyph: el.getAttribute('data-glyph'), text: el.textContent }));
      expect(ink).toEqual({ glyph: 'hex', text: '' });
    }
    await page.screenshot({ path: `${OUT_DIR}/hello-run50-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });

  test(`identity-hire ${viewport.name}: the card shows one line of duty and a shape`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    // The preview result of a run-50 hire: summary.mission is the whole generated role_description.
    await mockCards(page, {
      draft: 'awaiting_confirmation',
      transcript: [
        user(1, '帮我建一个同事，以后每周一负责整理销售周报'),
        assistant(2, '好。我替它拟了一张名片，你看看：'),
        toolStep(3, 'preview_agent_blueprint', {}, { durationMs: 800, result: JSON.stringify({
          status: 'preview', blueprint_id: DRAFT_ID, blueprint_version: 1, blueprint_hash: 'sha256:draft', draft_status: 'awaiting_confirmation',
          blueprint: {
            name: NAME, primary_users: ['你'], core_outputs: ['读销售台账', '按你的格式写周报', '对比上周和去年同期'],
            boundaries: '对外发送、改动共享文件前先问你。', permission_scope: 'self', first_task_autostart: false,
          },
          summary: { mission: PROMPT, first_mission: '下周一 9:00 发你第一份草稿' },
          risk_class: 'standard', missing_gates: [],
        }) }),
      ],
    });
    await page.goto(mock.paths.conversation);
    const card = page.locator('.hr-blueprint-card.v3c-idc');
    await expect(card).toBeVisible();
    await expect(card.locator('.hr-blueprint-mission')).toHaveText(SHORT);
    await expect(card).not.toContainText('你是「');
    const avatar = await look(page, '.hr-blueprint-card .ui-avatar');
    expect(avatar.glyph).toBeTruthy();
    expect(avatar.text).toBe('');
    await expectShapeInDisc(page, '.hr-blueprint-card .ui-avatar');
    await settle(page);
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${OUT_DIR}/hire-run50-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });

  test(`identity-settings ${viewport.name}: the Role row is one line, the stored text is one tap away`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    await installSettingsMocks(page);
    await page.goto(`/agents/${ID}/settings/abilities`);
    await expect(page.getByRole('heading', { name: '它能用什么' })).toBeVisible();
    const row = page.locator('.v3-kv', { hasText: '职责' });
    await expect(row).toContainText(SHORT);
    const full = row.locator('details.v3-duty-full');
    await expect(full).not.toHaveAttribute('open', '');
    await expect(full.locator('p')).toBeHidden();
    const lead = await look(page, '.ui-avatar');
    expect(lead.glyph).toBeTruthy();
    expect(lead.text).toBe('');
    await settle(page);
    await page.screenshot({ path: `${OUT_DIR}/colleague-run50-${viewport.name}.png` });
    await full.locator('summary').click();
    await expect(full.locator('p')).toHaveText(PROMPT);
    await page.screenshot({ path: `${OUT_DIR}/colleague-run50-open-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });

  test(`identity-admin ${viewport.name}: the duty column is one line`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await installAdminMocks(page);
    // GET /agents cuts role_description at 320 characters with "..." and returns bio null (backend agents.py).
    const listed = (id: string, name: string, role: string) => ({
      tenant_id: TENANT_ID, id, name, role_description: role.length > 320 ? `${role.slice(0, 317)}...` : role, bio: null,
      status: 'idle', creator_id: USER_ID, owner_user_id: USER_ID, deactivated_at: null, primary_model_id: null,
      tokens_used_today: 8400, tokens_used_month: 234000, agent_type: 'native', created_at: '2026-10-12T08:00:00Z',
    });
    await page.route(/\/api\/agents\/?(\?.*)?$/, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({ json: [
        listed(ID, NAME, PROMPT),
        listed(COLLEAGUES[2].id, '数据核对', '面向中文职场场景的每周销售数据整理助手，负责在用户已授权的数据源与数据范围内收集、清洗并汇总周度销售数据。核心产出为结构化周度汇总表和可审阅的中文周报草稿。'),
        listed(COLLEAGUES[3].id, '行业观察', '每天看一遍行业新闻，挑出和你有关的'),
      ] });
    });
    await page.goto('/enterprise/digital-employees');
    await expect(page.getByRole('heading', { name: /数字员工/ })).toBeVisible();
    await expect(page.getByText(SHORT)).toBeVisible();
    await expect(page.getByText('面向中文职场场景的每周销售数据整理助手…')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('你是「');
    const faces = await page.locator('table .ui-avatar').evaluateAll((els) => els.map((el) => ({ glyph: el.getAttribute('data-glyph'), text: el.textContent })));
    expect(faces.length).toBeGreaterThanOrEqual(3);
    for (const face of faces) expect(face.glyph && face.text === '').toBeTruthy();
    await settle(page);
    await page.screenshot({ path: `${OUT_DIR}/admin-run50-${viewport.name}.png` });
    expect(mock.unmocked).toEqual([]);
  });
}
