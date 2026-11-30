// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import WorkspaceApprovalsSection from './WorkspaceApprovalsSection';

const { list, assistantGet } = vi.hoisted(() => ({ list: vi.fn(), assistantGet: vi.fn() }));
vi.mock('../../api/domains/enterprise', () => ({ enterpriseApi: { listApprovals: list, resolveApproval: vi.fn() } }));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: assistantGet } }));
vi.mock('../../stores', () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: 'admin', tenant_id: 'company', role: 'org_admin' } }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const NOW = new Date().toISOString();
const row = (over: Record<string, unknown>) => ({
  status: 'pending', expired: false, created_at: NOW, tool_name: null, execution_status: 'pending', ...over,
});
// Rows shaped like GET /enterprise/approvals: run 51's command card (the model wrote the reason, the command is raw
// shell), a paired computer's dispatch (the row's employee is the computer), and another member's default assistant.
const APPROVALS = [
  row({
    id: 'command', action_type: 'workspace.command.escalation', agent_id: 'own-assistant', agent_name: 'My Assistant',
    details: {
      reason: '沙箱执行通道（execute_code / run_command）在本会话反复在 120 秒超时，需要独立路径执行 wc。',
      command: 'cd workspace && wc -l sales-report.md',
    },
  }),
  row({
    id: 'computer', action_type: 'local_agent.execute', agent_id: 'computer-1', agent_name: 'rocky-MacBook-Pro.local',
    details: { reason: 'Owner approval is required before dispatch to the trusted local runtime.',
      reason_code: 'local_agent_owner_approval', attachment_count: 0 },
  }),
  row({
    id: 'other', action_type: 'workspace.command.escalation', agent_id: 'other-assistant', agent_name: 'My Assistant',
    details: { reason: '整理文件', command: 'ls workspace' },
  }),
];

const card = (title: string, nth = 0) => {
  const found = screen.getAllByText(title)[nth].closest('.card') as HTMLElement | null;
  if (!found) throw new Error(`no card for ${title}`);
  return found;
};
const textOutsideFold = (el: HTMLElement) => {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('details').forEach((fold) => fold.remove());
  return copy.textContent ?? '';
};

async function show(options: { assistantName?: boolean } = {}) {
  list.mockResolvedValue(APPROVALS);
  assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'own-assistant' } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><WorkspaceApprovalsSection selectedTenantId="company" /></QueryClientProvider>);
  await screen.findAllByText('运行一次工作区命令');
  if (options.assistantName) await screen.findByText(/我的助理/);
  return client;
}

it('v3 w3: a waiting command card keeps the raw command and the model\'s reason behind 详情 and nothing technical outside it', async () => {
  const client = await show();
  const own = card('运行一次工作区命令', 0);
  const outside = textOutsideFold(own);
  expect(outside).toContain('运行一次工作区命令');
  expect(outside).not.toMatch(/execute_code|run_command|cd workspace|wc -l/);
  const fold = own.querySelector('details') as HTMLElement;
  expect(fold.querySelector('summary')?.textContent).toBe('详情');
  expect(fold.textContent).toContain('cd workspace && wc -l sales-report.md');
  // The model wrote this reason; it cannot be translated, so it only appears inside the fold.
  expect(fold.textContent).toContain('execute_code / run_command');
  client.clear();
});

it('v3 w3: the card names who asked as 我的助理 for the viewer\'s own assistant', async () => {
  const client = await show({ assistantName: true });
  const outside = textOutsideFold(card('运行一次工作区命令', 0));
  expect(outside).toContain('我的助理');
  expect(outside).not.toContain('My Assistant');
  client.clear();
});

it('v3 w3: a paired computer card says which computer, with its Chinese reason in view and no English audit text', async () => {
  const client = await show();
  const computer = card('向已连接的本地员工派发工作');
  const outside = textOutsideFold(computer);
  // v3 w4: strip .local suffix from paired computer host name on rules page
  expect(outside).toContain('已配对的电脑「rocky-MacBook-Pro」');
  expect(outside).not.toContain('.local');
  expect(outside).toContain('这项工作会交给一台已配对的电脑去做，确认后才会开始。');
  expect(computer.textContent).not.toMatch(/Owner approval|runtime|dispatch/i);
  client.clear();
});

it('v3 w3: another member\'s stored "My Assistant" reads as a neutral 助理, never as 我的助理 or English', async () => {
  const client = await show({ assistantName: true });
  const theirs = textOutsideFold(card('运行一次工作区命令', 1));
  expect(theirs).not.toContain('我的助理');
  expect(theirs).toMatch(/助理 ·/);
  expect(document.body.textContent).not.toContain('My Assistant');
  client.clear();
});

// v3 w3: a command escalation is a tool row. resolve_approval keeps it out of auto-rejection past its 30 minutes, so the
// page still offers both buttons; 确认 then makes the assistant ask again, and the card says so in one line.
const MINUTES = 60_000;
const lateTool = row({
  id: 'late-tool', action_type: 'workspace.command.escalation', agent_id: 'own-assistant', agent_name: 'My Assistant',
  tool_name: 'run_command', created_at: new Date(Date.now() - 45 * MINUTES).toISOString(),
  expires_at: new Date(Date.now() - 15 * MINUTES).toISOString(),
  details: { reason: '整理文件', command: 'ls workspace' },
});
const freshTool = row({
  id: 'fresh-tool', action_type: 'workspace.command.escalation', agent_id: 'own-assistant', agent_name: 'My Assistant',
  tool_name: 'run_command', expires_at: new Date(Date.now() + 25 * MINUTES).toISOString(),
  details: { reason: '整理文件', command: 'ls workspace' },
});
const lateNoTool = row({
  id: 'late-plain', action_type: 'local_agent.execute', agent_id: 'computer-1', agent_name: 'rocky-MacBook-Pro.local',
  expired: true, expires_at: new Date(Date.now() - 15 * MINUTES).toISOString(),
  details: { reason_code: 'local_agent_owner_approval' },
});

it('v3 w3: a tool row past its deadline that is still waiting keeps 确认 and 拒绝 and says confirming now makes the assistant ask again', async () => {
  list.mockResolvedValue([lateTool, freshTool, lateNoTool]);
  assistantGet.mockResolvedValue({ state: 'active', agent: { id: 'own-assistant' } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><WorkspaceApprovalsSection selectedTenantId="company" /></QueryClientProvider>);
  await screen.findAllByText('运行一次工作区命令');
  await screen.findAllByText(/我的助理/);

  const late = card('运行一次工作区命令', 0);
  const buttons = Array.from(late.querySelectorAll('button')).map((button) => button.textContent);
  expect(buttons).toEqual(expect.arrayContaining(['确认', '拒绝']));
  expect(late.textContent).toContain('这条已过确认时限。现在确认不会马上执行，我的助理会再来请你确认一次。');

  // A row still inside its deadline, and a row nobody can decide any more, get no such line.
  const fresh = card('运行一次工作区命令', 1);
  expect(fresh.querySelectorAll('button').length).toBe(2);
  expect(fresh.textContent).not.toContain('会再来请你确认一次');
  const history = card('向已连接的本地员工派发工作');
  expect(history.querySelectorAll('button').length).toBe(0);
  expect(history.textContent).toContain('已过期');
  expect(history.textContent).not.toContain('会再来请你确认一次');
  client.clear();
});
