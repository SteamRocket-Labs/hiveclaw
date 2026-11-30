/**
 * V3 slice ⑤b: 公司后台 (company console) visual screenshots for every state in
 * /tmp/hc-p1/missions/v3-ui-admin.md at 1440×900 (desktop) and 390×844 (mobile),
 * plus dark mode on admin-s1 and a reachability check for /admin/platform-settings.
 *
 * Run from frontend/:
 *   V3_PORT=3106 npx playwright test -c playwright.v3.config.ts e2e/v3/admin.visual.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockMemberApp } from './mockApi';
import { installAdminMocks } from './admin.mocks';

const OUT_DIR = process.env.V3_SHOT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/admin';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

type AdminStateSpec = {
  id: string;
  path: string;
  ready: (page: Page) => Promise<void>;
};

const STATES: AdminStateSpec[] = [
  {
    id: 'admin-s1',
    path: '/enterprise/users',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '成员和登录' })).toBeVisible();
      await expect(page.getByText('孙悦')).toBeVisible();
    },
  },
  {
    id: 'admin-s2',
    path: '/enterprise/users',
    ready: async (page) => {
      await expect(page.getByText('孙悦')).toBeVisible();
      const row = page.locator('tr', { hasText: '孙悦' });
      await row.getByRole('button').last().click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByText('合同助手')).toBeVisible();
      await expect(page.getByText(/1 知识授权/)).toBeVisible();
    },
  },
  {
    id: 'admin-s3',
    path: '/enterprise/digital-employees',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: /数字员工/ })).toBeVisible();
      await expect(page.getByText('周报助手')).toBeVisible();
      await expect(page.getByText('公司默认')).toBeVisible();
      // v3 w2: an admin can open a colleague's conversations from here; viewing is audited
      // v3 w3: row actions sit behind the per-row 更多 menu (role="menu"/"menuitem") so the 1440 table fits without clipping
      const row = page.locator('tr', { hasText: '周报助手' });
      await row.getByRole('button', { name: '更多' }).click();
      await expect(row.getByRole('menuitem', { name: '查看对话' })).toHaveAttribute('href', /\/agents\/[^/]+\?manage=true#chat$/);
      await page.keyboard.press('Escape');
      await expect(page.getByText('查看会记进审计日志', { exact: false })).toBeVisible();
    },
  },
  {
    id: 'admin-s4',
    path: '/enterprise/llm',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '模型和预算' })).toBeVisible();
      await expect(page.getByText('在用数字员工本月用量')).toBeVisible();
      await expect(page.getByText('MiniMax M3').first()).toBeVisible();
    },
  },
  {
    id: 'admin-s5',
    path: '/enterprise/extensions',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司连接' })).toBeVisible();
      await expect(page.getByText('飞书文档')).toBeVisible();
      await expect(page.getByRole('tab', { name: '更多' })).toBeVisible();
      await expect(page.getByRole('tab', { name: '本机连接' })).toHaveCount(0);
    },
  },
  {
    id: 'admin-s6',
    path: '/enterprise/knowledge',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司知识' })).toBeVisible();
      await expect(page.getByText('报销流程（市场部）')).toBeVisible();
    },
  },
  {
    id: 'admin-s7',
    path: '/enterprise/approvals',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '规则' })).toBeVisible();
      await expect(page.getByRole('heading', { name: '自动检查' })).toBeVisible();
      await expect(page.getByText('对外报价邮件提醒')).toBeVisible();
      await expect(page.getByText('等你批准')).toBeVisible();
      await expect(page.getByRole('button', { name: '新建自动检查' })).toHaveCount(0);
    },
  },
  {
    id: 'admin-s9',
    path: '/enterprise/audit',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '审计日志' })).toBeVisible();
      await expect(page.getByRole('button', { name: '导出当前列表' })).toBeVisible();
      await expect(page.getByText('旧版报价助手')).toBeVisible();
    },
  },
  {
    id: 'memory-s5',
    path: '/enterprise/knowledge?review=prop-reimb',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '报销流程（市场部）' })).toBeVisible();
      await expect(page.getByText('回到待审核')).toBeVisible();
      // v3 fix: match actual button labels 批准/要求修改/拒绝
      await expect(page.getByPlaceholder('写一句理由（批准、要求修改、拒绝都要写）')).toBeVisible();
    },
  },
];

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

for (const state of STATES) {
  for (const viewport of viewports) {
    test(`${state.id} ${viewport.name} light`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
      await installAdminMocks(page);
      await page.goto(state.path);
      await state.ready(page);
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT_DIR}/${state.id}-${viewport.name}.png` });
      expect(mock.unmocked, `unmocked APIs on ${state.id}`).toEqual([]);
    });
  }
}

test('admin-s1 desktop dark', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'dark', admin: true, lang: 'zh' });
  await installAdminMocks(page);
  await page.goto('/enterprise/users');
  await expect(page.getByRole('heading', { name: '成员和登录' })).toBeVisible();
  await expect(page.getByText('孙悦')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${OUT_DIR}/admin-s1-desktop-dark.png` });
  expect(mock.unmocked).toEqual([]);
});

test('company info page and platform-admin page stay reachable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const mock = await mockMemberApp(page, { theme: 'light', platformAdmin: true, lang: 'zh' });
  await installAdminMocks(page);

  await page.goto('/enterprise/info');
  await expect(page.getByRole('heading', { name: '公司信息' })).toBeVisible();

  await page.goto('/admin/platform-settings');
  await expect(page.locator('.main-content, main').first()).toBeVisible();
  expect(mock.unmocked).toEqual([]);
});
