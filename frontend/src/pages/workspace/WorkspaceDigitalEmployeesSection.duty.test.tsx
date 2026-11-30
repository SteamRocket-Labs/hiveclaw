// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { agentApi } from '../../api/domains/agents';
import { assistantApi } from '../../api/domains/assistant';
import { usersApi } from '../../api/domains/users';
import { useAuthStore } from '../../stores';
import WorkspaceDigitalEmployeesSection from './WorkspaceDigitalEmployeesSection';

vi.mock('../../api/domains/agents', () => ({ agentApi: {
  getHrAgent: vi.fn(), list: vi.fn(), listPendingRetirement: vi.fn(),
  deactivate: vi.fn(), restore: vi.fn(), transferOwnership: vi.fn(),
  ownerCandidates: vi.fn(), getPermissions: vi.fn(),
} }));
vi.mock('../../api/domains/assistant', () => ({ assistantApi: { get: vi.fn() } }));
vi.mock('../../api/domains/users', () => ({ usersApi: { list: vi.fn() } }));
vi.mock('../../components/AppDialogs', () => ({ showAppToast: vi.fn(), requestAppConfirm: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

// What GET /agents returns for the colleague hired in run 50: role_description is the generated prompt, cut at 320
// characters with "..." (backend AGENT_LIST_ROLE_DESCRIPTION_CHARS), bio is always null in the list.
const PROMPT = '你是「[E2E] 第五十轮助手」，面向销售团队的每周销售数据整理数字员工。职责范围：在用户已授权的数据源与数据范围内，收集、清洗并汇总每周销售数据，识别本周主线，归并同类事项，把碎片化的任务、进展、问题、数据整理成逻辑连贯的中文周报草稿与结构化汇总表。工作方式：以可回溯的事实为先，所有结论都能指回原始数据；对统计口径一致且基期数据齐全的核心指标说明同比与环比变化，且仅呈现可由数据验证的变化因素；对数据缺失项、异常值与口径冲突显式标注「待确认」，绝不以推测或估算补数。输出格式约定。';

it('shows one line of duty in the admin list, not the generated prompt, and a shape avatar instead of "["', async () => {
  await i18n.changeLanguage('zh');
  useAuthStore.setState({ user: { id: 'admin-1', role: 'org_admin', tenant_id: 'tenant' } as never });
  vi.mocked(agentApi.getHrAgent).mockResolvedValue(null as never);
  vi.mocked(assistantApi.get).mockResolvedValue({ state: 'active', agent: { id: 'assistant-1' } } as never);
  vi.mocked(agentApi.list).mockResolvedValue([
    { id: 'assistant-1', name: 'My Assistant', role_description: "The user's assistant", owner_user_id: 'admin-1' },
    { id: 'agent-50', name: '[E2E] 第五十轮助手', role_description: `${PROMPT.slice(0, 317)}...`, bio: null, owner_user_id: 'admin-1' },
    { id: 'agent-short', name: '数据核对', role_description: '你是长长的提示词。第二句不该出现。', bio: '帮同事复核数字，找出对不上的地方', owner_user_id: 'admin-1' },
  ] as never);
  vi.mocked(agentApi.listPendingRetirement).mockResolvedValue([]);
  vi.mocked(agentApi.getPermissions).mockResolvedValue({ scope_type: 'company' } as never);
  vi.mocked(usersApi.list).mockResolvedValue([{ id: 'admin-1', display_name: '管理员', email: 'a@example.test' }] as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={client}><MemoryRouter><WorkspaceDigitalEmployeesSection selectedTenantId="tenant" /></MemoryRouter></QueryClientProvider>,
  );
  expect(await screen.findByText('面向销售团队的每周销售数据整理数字员工')).toBeTruthy();
  expect(container.textContent).not.toContain('你是「');
  expect(container.textContent).not.toContain('职责范围');
  // The short field wins over the long text when it is set.
  expect(screen.getByText('帮同事复核数字，找出对不上的地方')).toBeTruthy();
  // The assistant keeps its localized default duty.
  expect(screen.getAllByText('为你处理工作的助理').length).toBe(1);
  const avatars = Array.from(container.querySelectorAll('.ui-avatar'));
  expect(avatars.length).toBe(3);
  for (const avatar of avatars) {
    expect(avatar.textContent).toBe('');
    expect(avatar.getAttribute('data-glyph')).toBeTruthy();
  }
  expect(container.querySelector('.ui-avatar-ink')?.getAttribute('data-glyph')).toBe('hex');
});
