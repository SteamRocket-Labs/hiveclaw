/**
 * Wave 9 (run 57, hire-s3): a colleague whose only conversation is the one 我的助理 started with it (a delegation, which
 * the member can read but not write in) opened on that transcript: the old 「🤖 委派对话」 banner, the assistant's
 * instruction as a right-hand bubble, and no composer. Opening a colleague now lands where the member can write: the
 * latest conversation they can write in, else a new conversation with the colleague's greeting. The delegation stays
 * in History.
 *
 * Screenshots go to /Users/rocky243/hiveclaw-evidence/p1/ui-v3/w9-hire/.
 *
 *   V3_PORT=3166 npx playwright test -c playwright.v3.config.ts e2e/v3/w9-hire.visual.spec.ts
 */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp } from './mockApi';

const OUT_DIR = process.env.V3_OUT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w9-hire';
const NEW_COLLEAGUE = COLLEAGUES[1];

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

test.beforeAll(async () => { await mkdir(OUT_DIR, { recursive: true }); });

/** The new colleague's session list: only the conversation 我的助理 started with it right after it was created. */
async function onlyTheDelegation(page: Page) {
  const delegation = {
    id: '8e57a9e7-0000-4000-8000-000000000090',
    title: '请用一句话介绍你能做什么',
    agent_id: NEW_COLLEAGUE.id,
    source_channel: 'agent',
    participant_type: 'agent',
    session_kind: 'delegation_run',
    runtime_source: 'delegation',
    created_at: '2026-11-29T08:58:00Z',
    updated_at: '2026-11-29T08:59:00Z',
    last_message_at: '2026-11-29T08:59:00Z',
    message_count: 2,
  };
  await page.route(new RegExp(`/api/agents/${NEW_COLLEAGUE.id}/sessions(\\?.*)?$`), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([delegation]) });
  });
}

for (const viewport of viewports) {
  test(`a new colleague opens where the member can write ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const mock = await mockMemberApp(page, { theme: 'light' });
    await onlyTheDelegation(page);
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/messages|\/chat\b|\/runs\b/.test(new URL(request.url()).pathname)) sent.push(request.url());
    });

    await page.goto(`/agents/${NEW_COLLEAGUE.id}#chat`);
    const header = page.getByTestId('session-workbench-header');
    await expect(header.getByText(NEW_COLLEAGUE.name).first()).toBeVisible();
    await expect(page.getByTestId('session-composer-input'), 'the default view has the composer').toBeVisible();
    await expect(page.getByTestId('hello-greeting')).toBeVisible();
    await expect(page.getByText('委派对话')).toHaveCount(0);
    await expect(page.getByText('请用一句话介绍你能做什么')).toHaveCount(0);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT_DIR}/hire-s3-${viewport.name}.png` });
    expect(sent, 'opening a colleague sends nothing').toEqual([]);
    expect(mock.unmocked).toEqual([]);
  });
}
