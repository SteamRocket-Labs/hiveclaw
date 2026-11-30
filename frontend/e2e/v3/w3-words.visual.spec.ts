/**
 * V3 wave 3, words slice: the two states a member or admin sees with changed words.
 *   words-s1  the slash menu lists /skill in Chinese (run 51 showed the backend's English sentence)
 *   words-s2  the 规则 page: two waiting approvals (a command the viewer's own assistant asks to run, with the command
 *             behind 详情, and a paired computer's work with a Chinese reason) each with 确认/拒绝, two expired rows
 *             kept as history with no buttons, and the nav number equal to what the page waits on. The stored name
 *             "My Assistant" reads 我的助理.
 *   words-s3  the 规则 page: a command escalation (a tool row) past its 30 minutes but inside 7 days. A decision on it is
 *             still honoured, so it keeps 确认 / 拒绝 and says in one line that confirming now makes the assistant ask again.
 * Both at 1440×900 and 390×844. Mock data uses the field names and values the backend returns (command_registry.py
 * index_entry; ApprovalRequestOut and _request_message_approval details).
 *
 *   V3_PORT=3145 npx playwright test -c playwright.v3.config.ts e2e/v3/w3-words.visual.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { COLLEAGUES, mockMemberApp } from './mockApi';
import { installAdminMocks } from './admin.mocks';

const OUT_DIR = process.env.V3_SHOT_DIR ?? '/Users/rocky243/hiveclaw-evidence/p1/ui-v3/w3-words';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

// GET /agents/{id}/commands?surface=user: the entries build_default_command_registry().visible_index("user") returns.
const commandEntry = (name: string, description: string, category: string, source: string, executionMode: string) => ({
  name,
  canonical_name: name,
  aliases: [],
  description,
  category,
  source,
  execution_mode: executionMode,
  permission_mode: 'default',
  bridge_safe: true,
  remote_safe: true,
});
const COMMAND_INDEX = [
  commandEntry('compact', 'Run manual compaction with pre/post compaction hooks.', 'session', 'builtin', 'metadata'),
  commandEntry('permissions', 'Inspect or request permission changes through governed hooks.', 'governance', 'builtin', 'metadata'),
  commandEntry('skill', 'List or invoke installed Skills. Individual Skills also appear as slash commands.', 'skill', 'skill', 'runtime'),
  commandEntry('usage', 'Read-only usage diagnostic command.', 'diagnostic', 'diagnostic', 'metadata'),
];

// What _request_message_approval writes for a paired computer's work, and the rows run 51 listed on the 规则 page.
const LOCAL_AGENT_DETAILS = {
  requested_by: 'u-test123-0000-0000-000000000001',
  reason: 'Owner approval is required before dispatch to the trusted local runtime.',
  reason_code: 'local_agent_owner_approval',
  origin: { type: 'local_agent_channel', session_id: 'c0a8d1f2-0000-4000-8000-000000000001', source: 'web' },
  attachment_count: 0,
};
// Stored as the backend stores it: the platform default assistant is named "My Assistant"; a paired computer's agent is
// named after the computer (local_bridge_service.py derives Agent.name from pairing.device_name).
const approvalRow = (over: Record<string, unknown>) => ({
  agent_id: COLLEAGUES[0].id,
  agent_name: 'My Assistant',
  resolved_at: null,
  resolved_by: null,
  decision_id: null,
  tool_name: null,
  execution_status: 'pending',
  expired: false,
  ...over,
});
const COMPUTER = { agent_id: 'c0a8d1f2-0000-4000-8000-0000000000c1', agent_name: 'rocky-MacBook-Pro.local' };
const COMMAND = 'cd workspace && wc -l sales-report.md';
const APPROVALS = [
  approvalRow({
    id: 'a-waiting-command',
    action_type: 'workspace.command.escalation',
    status: 'pending',
    created_at: '2026-11-30T09:50:00Z',
    expires_at: '2026-11-30T10:20:00Z',
    details: {
      reason: '沙箱执行通道（execute_code / run_command）在本会话反复在 120 秒超时，需要独立路径执行 wc。',
      command: COMMAND,
    },
  }),
  approvalRow({
    id: 'a-waiting',
    ...COMPUTER,
    action_type: 'local_agent.execute',
    status: 'pending',
    created_at: '2026-11-30T09:40:00Z',
    expires_at: '2026-11-30T10:10:00Z',
    details: LOCAL_AGENT_DETAILS,
  }),
  approvalRow({
    id: 'a-stale-command',
    action_type: 'workspace.command.escalation',
    status: 'pending',
    created_at: '2026-11-08T02:34:01Z',
    expires_at: '2026-11-08T03:04:01Z',
    expired: true,
    details: { reason: '统计刚生成的报告行数与字节数。', command: 'wc -l sales-report.md' },
  }),
  approvalRow({
    id: 'a-stale-local',
    ...COMPUTER,
    action_type: 'local_agent.execute',
    status: 'pending',
    created_at: '2026-09-07T19:57:37Z',
    expires_at: '2026-09-07T20:27:37Z',
    expired: true,
    details: { reason: 'Owner approval is required before dispatch to the trusted local runtime.', attachment_count: 0 },
  }),
  approvalRow({
    id: 'a-done',
    ...COMPUTER,
    action_type: 'local_agent.execute',
    status: 'approved',
    created_at: '2026-09-08T20:43:31Z',
    resolved_at: '2026-09-08T20:44:10Z',
    execution_status: 'approved',
    details: { reason: 'Owner approval is required before dispatch to the trusted local runtime.', attachment_count: 0 },
  }),
];

// run_command is the tool a command escalation carries (command_escalation_service.py); the row is 45 minutes old, past the
// 30-minute deadline request_approval gives, so resolve_approval would still take either decision.
const LATE_COMMAND = approvalRow({
  id: 'a-late-command',
  action_type: 'workspace.command.escalation',
  tool_name: 'run_command',
  status: 'pending',
  created_at: '2026-11-30T09:00:00Z',
  expires_at: '2026-11-30T09:30:00Z',
  details: { reason: '整理报告前先统计行数。', command: COMMAND, tool: 'run_command', escalation: true },
});

test.beforeAll(async () => {
  await mkdir(OUT_DIR, { recursive: true });
});

async function sizePage(page: Page, viewport: (typeof viewports)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

for (const viewport of viewports) {
  test(`words-s1 slash menu ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', lang: 'zh' });
    await page.route(/\/api\/agents\/[^/]+\/commands(\?.*)?$/, (route) => route.fulfill({ json: COMMAND_INDEX }));
    await page.goto(mock.paths.conversation);
    await page.getByTestId('session-composer-input').fill('/sk');
    const menu = page.getByTestId('slash-command-menu');
    await expect(menu).toBeVisible();
    await expect(menu).toContainText('/skill');
    await expect(menu).toContainText('查看或使用已安装的技能。');
    await expect(menu).not.toContainText('List or invoke');
    await expect(menu).not.toContainText('Skills');
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${OUT_DIR}/words-s1-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on words-s1').toEqual([]);
  });

  test(`words-s2 rules page ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await installAdminMocks(page);
    // Two approvals wait; the admin mock also has one automatic check waiting for approval: the nav number is 3.
    await page.route(/\/api\/enterprise\/approvals(\?.*)?$/, (route) => route.fulfill({ json: APPROVALS }));
    await page.route(/\/api\/admin\/pending-counts(\?.*)?$/, (route) =>
      route.fulfill({ json: { members: 1, digital_employees: 1, connections: 2, knowledge: 2, rules: 3 } }),
    );
    await page.goto('/enterprise/approvals');
    await expect(page.getByRole('heading', { name: '规则' })).toBeVisible();
    await expect(page.getByText('这项工作会交给一台已配对的电脑去做，确认后才会开始。')).toBeVisible();
    // The waiting command card says the kind of action and who asked in plain Chinese; the exact command is behind 详情.
    const waitingCommand = page.locator('.card')
      .filter({ hasText: '运行一次工作区命令' })
      .filter({ has: page.getByRole('button', { name: '确认', exact: true }) });
    await expect(waitingCommand).toHaveCount(1);
    await expect(waitingCommand).toContainText('我的助理');
    await expect(waitingCommand).not.toContainText('My Assistant');
    // The paired computer's work names the computer, not the colleague; the two expired rows and the decided one are history.
    // v3 w4: strip .local suffix from paired computer host name on rules page
    const waitingComputer = page.locator('.card')
      .filter({ hasText: '已配对的电脑「rocky-MacBook-Pro」' })
      .filter({ has: page.getByRole('button', { name: '确认', exact: true }) });
    await expect(waitingComputer).toHaveCount(1);
    await expect(page.getByText('My Assistant')).toHaveCount(0);
    await expect(page.getByText(COMMAND)).toBeHidden();
    await expect(page.getByText('execute_code')).toBeHidden();
    // One 详情 fold per waiting card (the computer's holds only its attachment count); nothing else carries one.
    await expect(page.getByText('详情', { exact: true })).toHaveCount(2);
    // Only the two waiting rows offer 确认 / 拒绝; the two expired rows read 已过期 and show no reason, command or button.
    await expect(page.getByRole('button', { name: '确认', exact: true })).toHaveCount(2);
    await expect(page.getByRole('button', { name: '拒绝', exact: true })).toHaveCount(2);
    await expect(page.getByText('已过期')).toHaveCount(2);
    await expect(page.getByText('wc -l sales-report.md')).toBeHidden();
    await expect(page.getByText('Owner approval is required')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    // The phone shows the page from the top; bring the approval cards into the frame so the shot shows what changed.
    if (viewport.name === 'mobile') await waitingCommand.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${OUT_DIR}/words-s2-${viewport.name}.png` });
    // Open the fold: the exact command and the model's own reason are there for whoever wants them.
    await waitingCommand.getByText('详情', { exact: true }).click();
    await expect(page.getByText(COMMAND)).toBeVisible();
    await expect(page.getByText('execute_code')).toBeVisible();
    await page.screenshot({ path: `${OUT_DIR}/words-s2-fold-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on words-s2').toEqual([]);
  });

  test(`words-s3 a late command still waits ${viewport.name}`, async ({ page }) => {
    await sizePage(page, viewport);
    const mock = await mockMemberApp(page, { theme: 'light', admin: true, lang: 'zh' });
    await installAdminMocks(page);
    await page.route(/\/api\/enterprise\/approvals(\?.*)?$/, (route) => route.fulfill({ json: [LATE_COMMAND] }));
    await page.route(/\/api\/admin\/pending-counts(\?.*)?$/, (route) =>
      route.fulfill({ json: { members: 1, digital_employees: 1, connections: 2, knowledge: 2, rules: 2 } }),
    );
    await page.goto('/enterprise/approvals');
    await expect(page.getByRole('heading', { name: '规则' })).toBeVisible();
    const late = page.locator('.card').filter({ hasText: '运行一次工作区命令' });
    await expect(late).toHaveCount(1);
    // Still decidable: both buttons, no 已过期 badge, and one plain line that confirming now makes the assistant ask again.
    await expect(late.getByRole('button', { name: '确认', exact: true })).toBeVisible();
    await expect(late.getByRole('button', { name: '拒绝', exact: true })).toBeVisible();
    await expect(late).toContainText('这条已过确认时限。现在确认不会马上执行，我的助理会再来请你确认一次。');
    await expect(page.getByText('已过期')).toHaveCount(0);
    await expect(page.getByText('My Assistant')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    if (viewport.name === 'mobile') await late.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${OUT_DIR}/words-s3-${viewport.name}.png` });
    expect(mock.unmocked, 'unmocked APIs on words-s3').toEqual([]);
  });
}
