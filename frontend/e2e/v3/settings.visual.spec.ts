/**
 * V3 Settings Slice (⑤c) visual specs: 我的设置, 同事设置, 本机连接.
 *
 * Screenshots every state listed in /tmp/hc-p1/missions/v3-ui-set.md at
 * 1440×900 (desktop) and 390×844 (mobile), plus dark mode for settings-s2,
 * saved to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/settings/.
 *
 * Run:
 *   cd frontend && V3_PORT=3107 npx playwright test -c playwright.v3.config.ts e2e/v3/settings.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp } from './mockApi';
import { installSettingsMocks, type SettingsMockOptions } from './settings.mocks';

const OUT_DIR = process.env.V3_SHOT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/settings';
const ME_ID = COLLEAGUES[0].id;
const WEEKLY_ID = COLLEAGUES[1].id;

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

type StateSpec = {
  id: string;
  path: string;
  admin?: boolean;
  mockOpts?: SettingsMockOptions;
  ready: (page: Page) => Promise<void>;
  dark?: boolean;
};

const states: StateSpec[] = [
  {
    id: 'settings-s1',
    path: '/settings/account',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '账户' })).toBeVisible();
      await expect(page.getByText('飞书', { exact: true })).toBeVisible();
    },
  },
  {
    id: 'settings-s2',
    path: '/settings/display',
    dark: true,
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '显示' })).toBeVisible();
      await expect(page.getByRole('switch', { name: '显示详细过程' })).toBeVisible();
    },
  },
  {
    id: 'settings-s3',
    path: '/settings/connections',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '连接' })).toBeVisible();
      await expect(page.getByText('GitHub')).toBeVisible();
    },
  },
  {
    id: 'settings-s4',
    path: '/settings/vault',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '保险箱' })).toBeVisible();
      await expect(page.getByText('行业数据库登录密码')).toBeVisible();
    },
  },
  {
    id: 'settings-s5',
    path: '/settings/always-allow',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '以后都允许' })).toBeVisible();
      await expect(page.getByText('读你的资料')).toBeVisible();
    },
  },
  {
    id: 'settings-s6',
    path: '/settings/scheduled',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '定时任务' })).toBeVisible();
      await expect(page.getByText('每周一 9:00 写销售周报')).toBeVisible();
    },
  },
  {
    id: 'local-s1',
    path: '/settings/local',
    mockOpts: { localConnected: false },
    ready: async (page) => {
      await expect(page.getByText('连接一台电脑')).toBeVisible();
      await expect(page.getByText('hive-connect login')).toBeVisible();
    },
  },
  {
    id: 'local-s2',
    path: '/settings/local?user_code=HIVE-HQ7K-29PX',
    mockOpts: { localConnected: false },
    ready: async (page) => {
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByText('HIVE-HQ7K-29PX')).toBeVisible();
    },
  },
  {
    id: 'local-s3',
    path: '/settings/local',
    mockOpts: { localConnected: true },
    ready: async (page) => {
      await expect(page.getByText('李想的 MacBook Pro')).toBeVisible();
      await expect(page.getByText('在线', { exact: true })).toBeVisible();
      await expect(page.getByText('能用 Hive Connect')).toHaveCount(0);
    },
  },
  {
    id: 'colleague-s1',
    path: `/agents/${WEEKLY_ID}/settings/abilities`,
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '它能用什么' })).toBeVisible();
      await expect(page.getByText('读销售台账')).toBeVisible();
      // v3 w3: members see the model name with the admin lock and hint, and no 更换模型 control
      await expect(page.getByText('管理员设', { exact: true })).toBeVisible();
      await expect(page.getByText('公司管理员给它选的。想换，跟管理员说一声。')).toBeVisible();
      await expect(page.getByRole('button', { name: '更换模型' })).toHaveCount(0);
    },
  },
  {
    id: 'colleague-s1-admin',
    path: `/agents/${WEEKLY_ID}/settings/abilities`,
    admin: true,
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '它能用什么' })).toBeVisible();
      await expect(page.getByRole('button', { name: '更换模型' })).toBeVisible();
      await expect(page.getByText('管理员设', { exact: true })).toHaveCount(0);
    },
  },
  {
    id: 'colleague-s2',
    path: `/agents/${WEEKLY_ID}/settings/history`,
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '它做过什么' })).toBeVisible();
      await expect(page.getByText('写本周销售周报')).toBeVisible();
    },
  },
  {
    id: 'colleague-s3',
    path: `/agents/${WEEKLY_ID}/settings/rules`,
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '规则' })).toBeVisible();
      await expect(page.getByText('周报用表格，一页以内')).toBeVisible();
      // v3 w2: 公司规定 lists what applies to this colleague, one line each, read only
      await expect(page.getByRole('heading', { name: '公司规定' })).toBeVisible();
      await expect(page.getByText('对外发送的操作')).toBeVisible();
    },
  },
  {
    id: 'colleague-s3-empty',
    path: `/agents/${WEEKLY_ID}/settings/rules`,
    mockOpts: { noCompanyRules: true },
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: '公司规定' })).toBeVisible();
      await expect(page.getByText('目前没有适用于这位同事的公司规定。')).toBeVisible();
    },
  },
  {
    id: 'colleague-s3-me',
    path: `/agents/${ME_ID}/settings/rules`,
    ready: async (page) => {
      await expect(page.getByText('我的助理 · 设置')).toBeVisible();
      await expect(page.getByText('你在市场部，报销走部门预算')).toBeVisible();
    },
  },
  {
    id: 'colleague-s4',
    path: `/agents/${WEEKLY_ID}/settings/rules`,
    admin: true,
    mockOpts: { canManagePermissions: true },
    ready: async (page) => {
      await expect(page.getByRole('button', { name: '更改使用范围' })).toBeVisible();
      await page.getByRole('button', { name: '更改使用范围' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
    },
  },
];

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

for (const state of states) {
  for (const viewport of viewports) {
    test(`${state.id} ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      const mock = await mockMemberApp(page, { theme: 'light', admin: state.admin });
      await installSettingsMocks(page, state.mockOpts);
      await page.goto(state.path);
      await state.ready(page);
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT_DIR}/${state.id}-${viewport.name}.png` });
      expect(mock.unmocked, 'every /api request should be mocked').toEqual([]);
    });

    if (state.dark) {
      test(`${state.id} ${viewport.name} dark`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
        const mock = await mockMemberApp(page, { theme: 'dark', admin: state.admin });
        await installSettingsMocks(page, state.mockOpts);
        await page.goto(state.path);
        await state.ready(page);
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: `${OUT_DIR}/${state.id}-${viewport.name}-dark.png` });
        expect(mock.unmocked, 'every /api request should be mocked').toEqual([]);
      });
    }
  }
}
