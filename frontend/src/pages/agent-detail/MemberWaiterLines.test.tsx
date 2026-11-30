// @vitest-environment jsdom
// v3 w3 (wait, item 1): the honey line lists other conversations that wait for the member, never the one on screen.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { useAuthStore } from '../../stores';
import type { AgentChatMessage } from './chatRuntime';
import MemberWaiterLines from './MemberWaiterLines';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
      const value = key.split('.').reduce<any>((node, part) => node?.[part], zh);
      return String(value ?? (typeof fallback === 'string' ? fallback : key))
        .replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String((options ?? fallback as any)?.[name] ?? ''));
    },
    i18n: { language: 'zh' },
  }),
}));

const SESSION = '6d560b02-69d6-541a-88a6-74784826cb32';
const OWN_RUN = 'bc0612fd-844e-54c6-be33-d1b67a81c4ec';
const CHILD_SESSION = '3840a4c3-eb67-57bb-8062-4d9e88050e4b';

beforeEach(() => useAuthStore.setState({ user: { id: 'member', role: 'member' } as never }));
afterEach(() => { cleanup(); useAuthStore.setState({ user: null }); });

// What the backend returns in runtime_sections.runs for a web-chat turn (session_control_plane._runtime_task_payload):
// the turn's own session is both its parent and its child session, and the row says nothing about "enterable".
const ownTurn = (over: Record<string, unknown> = {}) => ({
  id: OWN_RUN, runtime_task_id: OWN_RUN, task_type: 'web_chat_turn', status: 'running',
  parent_session_id: SESSION, child_session_id: SESSION, metadata: {}, ...over,
});
// What it returns in runtime_sections.peer_a2a for a task handed to another colleague (_runtime_task_runtime_row): the label
// falls back to the task type, the colleague's name is its own field, child_agent_name, and metadata is what the orchestrator
// writes (it has no name for the colleague). v3 w3: this used to put the name in metadata.target_agent_name, a shape the
// backend never sends.
const handedOver = (over: Record<string, unknown> = {}) => ({
  runtime_task_id: 'delegation-run', task_type: 'delegation', runtime_kind: 'peer_a2a', label: 'delegation',
  child_agent_name: '周报助手', status: 'awaiting_approval', parent_session_id: SESSION, child_session_id: CHILD_SESSION, enterable: true,
  metadata: { message_count: 3, parent_agent_name: '我的助理', target_agent_id: 'a1b2c3d4-0000-4000-8000-000000000099' }, ...over,
});
// The card the member sees for a permission the conversation's own run is waiting on.
const approvalCard = (runId: string): AgentChatMessage => ({
  role: 'assistant', content: '', eventStatus: 'session_permission_required',
  sessionPermissionRequest: { permission_request_id: 'permission-1', requested_by_user_id: 'member', runtime_task_id: runId,
    session_id: SESSION, tool_name: 'plaza_create_post', arguments: {}, allow_session_allowed: true, destructive: false },
} as unknown as AgentChatMessage);

function lines(sections: Record<string, unknown[]>, messages: AgentChatMessage[], onSelectSession = vi.fn()) {
  render(<MemberWaiterLines messages={messages} activeSession={{ id: SESSION, title: '广场发帖' }}
    sessionWorkbench={{ schema: 'hive.session_workbench.v1', session: { id: SESSION }, runtime_sections: sections } as never}
    activeRunStatus="running" activeRunId={OWN_RUN} presentationStatus="waiting" onSelectSession={onSelectSession} />);
  return onSelectSession;
}

it('lists no line for the open conversation\'s own approval wait', () => {
  lines({ runs: [ownTurn()] }, [approvalCard(OWN_RUN)]);
  expect(screen.queryByTestId('member-waiters')).toBeNull();
  expect(document.body.textContent).not.toContain('在等你');
});

it('lists no line when the run stores this session as a compact UUID', () => {
  lines({ runs: [ownTurn({ child_session_id: SESSION.replace(/-/g, '').toUpperCase() })] }, [approvalCard(OWN_RUN)]);
  expect(screen.queryByTestId('member-waiters')).toBeNull();
});

it('lists one line, with the colleague\'s name, for a task handed to another colleague, and opens that conversation', () => {
  const onSelectSession = lines({ runs: [ownTurn()], peer_a2a: [handedOver()] }, [approvalCard(OWN_RUN)]);
  const rows = screen.getAllByTestId('member-waiter');
  expect(rows.map((row) => row.textContent)).toEqual(['周报助手 在等你']);
  fireEvent.click(rows[0]);
  expect(onSelectSession).toHaveBeenCalledWith(CHILD_SESSION);
});

it('keeps 一位同事 only when no name is known', () => {
  lines({ peer_a2a: [handedOver({ child_agent_name: undefined })] }, []);
  expect(screen.getAllByTestId('member-waiter').map((row) => row.textContent)).toEqual(['一位同事 在等你']);
});

// v3 w3: the row label is no name source any more: the backend's label for a delegation is its task type, and a row built from a
// message gets an event type (a2a, delegation_run). Neither, and no id, is ever shown as a colleague's name.
it.each([
  ['the task type', { label: 'delegation' }],
  ['a message fallback label', { label: 'a2a', task_type: undefined }],
  ['an event type label', { label: 'delegation_run', task_type: undefined }],
  ['a compact UUID label', { label: SESSION.replace(/-/g, '') }],
  ['a compact UUID as the name', { child_agent_name: CHILD_SESSION.replace(/-/g, '').toUpperCase() }],
  ['a dashed UUID as the name', { child_agent_name: CHILD_SESSION }],
  ['a technical label as the name', { child_agent_name: 'delegation_run' }],
])('shows 一位同事, not %s', (_, over) => {
  lines({ peer_a2a: [handedOver({ child_agent_name: undefined, ...over })] }, []);
  expect(screen.getAllByTestId('member-waiter').map((row) => row.textContent)).toEqual(['一位同事 在等你']);
});

it('names a team member from member_name', () => {
  // _agent_team_section_item: the member keeps its name in member_name and has no label.
  lines({ agent_teams: [{ id: 'team-1', runtime_kind: 'agent_team', name: '周会小组', status: 'active', enterable: false, members: [{
    id: 'member-1', runtime_kind: 'team_member', member_name: '数据分析员', member_role: 'analyst', chat_session_id: CHILD_SESSION,
    runtime_task_id: 'team-run', runtime_task_type: 'team_member', status: 'awaiting_approval', enterable: true,
  }] }] }, []);
  expect(screen.getAllByTestId('member-waiter').map((row) => row.textContent)).toEqual(['数据分析员 在等你']);
});

// v3 w3 (wait, item C): only waits that are the member's to answer, in conversations handed to another colleague, are listed.
// What _runtime_task_user_blocker sends for a delegation that stopped at the company's run limit: an admin approves it.
const budgetWait = (over: Record<string, unknown> = {}) => handedOver({
  runtime_task_id: 'budget-run', status: 'pending', child_agent_name: '客服助手', child_session_id: '5e57a9e7-0000-4000-8000-000000000042',
  user_blocker: { kind: 'runtime_budget_approval', status: 'waiting', title: '等待运行额度批准', reason: '本任务达到公司设置的运行上限，尚未继续执行。',
    next_action: '你可以继续其他工作；管理员批准后本任务会自动恢复。', owner: 'company_admin', can_continue_other_work: true, auto_resume: true },
  ...over,
});

it('does not list a wait that a company admin decides, and still lists the member\'s own', () => {
  lines({ peer_a2a: [budgetWait(), handedOver()] }, []);
  expect(screen.getAllByTestId('member-waiter').map((row) => row.textContent)).toEqual(['周报助手 在等你']);
  cleanup();
  lines({ peer_a2a: [budgetWait()] }, []);
  expect(screen.queryByTestId('member-waiters')).toBeNull();
});

it('does not list a waiting workflow, background or run item that merely has a child session', () => {
  const waiting = { status: 'awaiting_approval', child_session_id: CHILD_SESSION, enterable: true };
  lines({
    workflows: [{ id: 'workflow-run', runtime_kind: 'workflow', task_type: 'workflow', label: '月度流程', ...waiting }],
    background: [{ id: 'background-run', runtime_kind: 'background_agent', label: 'background_task', ...waiting }],
    runs: [{ id: 'other-run', runtime_task_id: 'other-run', task_type: 'web_chat_turn', ...waiting }],
    peer_a2a: [handedOver()],
  }, []);
  expect(screen.getAllByTestId('member-waiter').map((row) => row.textContent)).toEqual(['周报助手 在等你']);
  cleanup();
  lines({ workflows: [{ id: 'workflow-run', runtime_kind: 'workflow', task_type: 'workflow', label: '月度流程', ...waiting }] }, []);
  expect(screen.queryByTestId('member-waiters')).toBeNull();
});

// v3 w3 (round 3): the backend sets user_blocker.owner only to company_admin or platform_admin (session_control_plane._runtime_task_user_blocker),
// and neither is the member. This is what _runtime_task_runtime_row sends for a delegation that stopped for a platform administrator's
// reconciliation: the task status needs_reconciliation, the blocker blocked and owned by platform_admin.
const reconciliationWait = (over: Record<string, unknown> = {}) => handedOver({
  runtime_task_id: 'reconcile-run', status: 'needs_reconciliation', child_agent_name: '资料助手', child_session_id: '7e57a9e7-0000-4000-8000-000000000043',
  user_blocker: { kind: 'runtime_reconciliation', status: 'blocked', title: '任务中断，等待核对', reason: '任务因运行异常中断，当前进度已保存。',
    next_action: '你可以继续其他工作；核对完成后可恢复或重新发起。', owner: 'platform_admin', can_continue_other_work: true, auto_resume: false, retry_available: false },
  ...over,
});

it('does not list a delegated row that waits for a platform administrator\'s reconciliation, and still lists the member\'s own', () => {
  lines({ peer_a2a: [reconciliationWait(), handedOver()] }, []);
  expect(screen.getAllByTestId('member-waiter').map((row) => row.textContent)).toEqual(['周报助手 在等你']);
  cleanup();
  lines({ peer_a2a: [reconciliationWait()] }, []);
  expect(screen.queryByTestId('member-waiters')).toBeNull();
});
