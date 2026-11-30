/**
 * V3 slice ⑤a visual verification for 资料 (library) and member-side company knowledge.
 * Captures all 7 brief states at 1440x900 (desktop) and 390x844 (mobile), plus dark mode
 * for library-s2, into /Users/rocky243/hiveclaw-evidence/p1/ui-v3/library/.
 *
 *   cd frontend && V3_PORT=3105 npx playwright test -c playwright.v3.config.ts e2e/v3/library.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockMemberApp } from './mockApi';
import { mockLibraryApi, type LibraryMockScenario } from './library.mocks';

const OUT_DIR = '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/library';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

type StateSpec = {
  id: string;
  scenario: LibraryMockScenario;
  path: string;
  setup: (page: Page) => Promise<void>;
};

const states: StateSpec[] = [
  {
    id: 'library-s1',
    scenario: 'default',
    path: '/knowledge?tab=results',
    setup: async (page) => {
      await expect(page.getByRole('heading', { name: '成果' })).toBeVisible();
      await expect(page.getByText('销售分析报告.md')).toBeVisible();
    },
  },
  {
    id: 'library-s2',
    scenario: 'default',
    path: '/knowledge?tab=mine',
    setup: async (page) => {
      await expect(page.getByRole('heading', { name: '我的资料' })).toBeVisible();
      await expect(page.getByText('报销流程（市场部）')).toBeVisible();
      await expect(page.getByText('sales.csv')).toBeVisible();
    },
  },
  {
    id: 'library-s3',
    scenario: 'default',
    path: '/knowledge?tab=pending',
    setup: async (page) => {
      await expect(page.getByRole('heading', { name: '等你确认' })).toBeVisible();
      await expect(page.getByText('想存：周会纪要（11-28）')).toBeVisible();
    },
  },
  {
    id: 'library-s4',
    scenario: 'default',
    path: '/knowledge?tab=company',
    setup: async (page) => {
      await expect(page.getByRole('heading', { name: '公司知识' })).toBeVisible();
      await expect(page.getByText('报销制度 2026')).toBeVisible();
      await expect(page.getByText('报销流程（市场部）')).toBeVisible();
    },
  },
  {
    id: 'memory-s3',
    scenario: 'preSubmit',
    path: '/knowledge?tab=mine',
    setup: async (page) => {
      await expect(page.getByText('报销流程（市场部）')).toBeVisible();
      await page.getByRole('button', { name: '更多' }).first().click();
      await page.getByRole('menuitem', { name: '提交到公司知识库' }).click();
      await expect(page.getByRole('dialog', { name: '提交到公司知识库' })).toBeVisible();
      await page.getByPlaceholder(/写一句给审核人的理由/).fill('新人报销老出错，按这份做能少走弯路');
      await page.getByRole('checkbox').check();
      await expect(page.getByRole('button', { name: '提交审核' })).toBeEnabled();
    },
  },
  {
    id: 'memory-s4',
    scenario: 'preSubmit',
    path: '/knowledge?tab=mine',
    setup: async (page) => {
      await expect(page.getByText('报销流程（市场部）')).toBeVisible();
      await page.getByRole('button', { name: '更多' }).first().click();
      await page.getByRole('menuitem', { name: '提交到公司知识库' }).click();
      await page.getByPlaceholder(/写一句给审核人的理由/).fill('新人报销老出错，按这份做能少走弯路');
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: '提交审核' }).click();
      // v3 fix: default promotion namespace restored to general (通用).
      await expect(page.getByText(/审核中 · 通用/)).toBeVisible();
    },
  },
  {
    id: 'memory-s6',
    scenario: 'publishedCited',
    path: '/knowledge?tab=company',
    setup: async (page) => {
      await expect(page.getByText('报销流程（市场部）')).toBeVisible();
      await page.getByText('报销流程（市场部）').click();
      // v3 fix: fake citation badge and citation_count removed (backend has no citation data).
      await expect(page.getByText(/在飞书「报销」里提单/)).toBeVisible();
      await expect(page.getByText(/被引用/)).toHaveCount(0);
    },
  },
];

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

for (const viewport of viewports) {
  for (const state of states) {
    test(`${state.id} ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
      await mockLibraryApi(page, state.scenario);
      await page.goto(state.path);
      await state.setup(page);
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT_DIR}/${state.id}-${viewport.name}.png` });
      expect(mock.unmocked, 'every /api request of this screen should be mocked').toEqual([]);
    });
  }

  // Dark theme check for library-s2
  test(`library-s2 ${viewport.name} dark`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'dark', lang: 'zh' });
    await mockLibraryApi(page, 'default');
    await page.goto('/knowledge?tab=mine');
    await expect(page.getByRole('heading', { name: '我的资料' })).toBeVisible();
    await expect(page.getByText('报销流程（市场部）')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/library-s2-${viewport.name}-dark.png` });
    expect(mock.unmocked, 'every /api request of this screen should be mocked').toEqual([]);
  });
}
