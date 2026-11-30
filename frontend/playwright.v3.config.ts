/**
 * Visual harness for the v3 UI rebuild (slice F0 and the page slices after it).
 *
 * Same idea as playwright.config.ts: the real Vite app, /api mocked per test with page.route().
 * Differences: testDir is ./e2e/v3, every worker picks its own port with V3_PORT
 * (default 3101; the other slices use 3102–3106), the dev server is never reused,
 * and the viewport is set per test with page.setViewportSize() (see e2e/v3/f0.visual.spec.ts).
 *
 *   V3_PORT=3101 npx playwright test -c playwright.v3.config.ts
 */

import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.V3_PORT || 3101);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './e2e/v3',
  timeout: 60_000,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: 'list',
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    colorScheme: 'light',
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'chromium',
      // Desktop Chrome supplies the browser; each test sets its own viewport with page.setViewportSize().
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `npx vite --port ${port} --strictPort --host 127.0.0.1`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
