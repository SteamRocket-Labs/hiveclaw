// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HelloGreeting from '../assistant/HelloGreeting';
import { ShellContext } from '../layout/shellContext';
import { SessionWorkbenchHeader } from '../session-workbench/SessionWorkbenchChrome';
import { AgentIdentityProvider } from './AgentDetailHeader';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string | Record<string, string>, options?: Record<string, string>) => {
      if (key === 'assistant.role') return '为你处理工作的助理';
      const text = typeof fallback === 'string' ? fallback : key;
      const values = (typeof fallback === 'string' ? options : fallback) ?? {};
      return text.replace(/\{\{(\w+)\}\}/g, (_match, name) => values[name] ?? '');
    },
    i18n: { language: 'zh' },
  }),
}));
vi.mock('../assistant/assistantScope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../assistant/assistantScope')>()),
  useAssistantAgentId: () => 'agent-me',
}));
afterEach(cleanup);

// The agent as the detail endpoint returns it for the colleague hired in run 50 (backend AgentOut: role_description
// holds the generated prompt; bio exists but the hire flow never writes it).
const RUN50_NAME = '[E2E] 第五十轮助手';
const RUN50_PROMPT = '你是「[E2E] 第五十轮助手」，面向销售团队的每周销售数据整理数字员工。职责范围：在用户已授权的数据源与数据范围内，收集、清洗并汇总每周销售数据。';
const SHORT = '面向销售团队的每周销售数据整理数字员工';

function mount(agent: Record<string, unknown>, agentId: string, children: React.ReactNode) {
  return render(
    <MemoryRouter>
      <ShellContext.Provider value={null}>
        <AgentIdentityProvider agent={agent} agentId={agentId}>{children}</AgentIdentityProvider>
      </ShellContext.Provider>
    </MemoryRouter>,
  );
}
const header = <SessionWorkbenchHeader model={{ title: 'Session', status: 'idle', modelLabel: 'Claude' }} />;

describe('the conversation header says the duty in one line', () => {
  it('shows the short duty, not the generated prompt, and no bracket in the avatar', () => {
    const { container } = mount({ name: RUN50_NAME, role_description: RUN50_PROMPT }, 'agent-50', header);
    expect(container.querySelector('.swb-header-role')?.textContent).toBe(SHORT);
    expect(container.textContent).not.toContain('你是「');
    const avatar = container.querySelector('.ui-avatar');
    expect(avatar?.getAttribute('data-glyph')).toBeTruthy();
    expect(avatar?.textContent).not.toContain('[');
  });

  it('shows the short field when the colleague has one', () => {
    const { container } = mount({ name: '周报助手', role_description: RUN50_PROMPT, bio: '每周一整理销售数据，写好周报草稿给你看' }, 'agent-7', header);
    expect(container.querySelector('.swb-header-role')?.textContent).toBe('每周一整理销售数据，写好周报草稿给你看');
  });

  it('keeps the assistant on the ink hexagon with its localized default duty', () => {
    const { container } = mount({ name: 'My Assistant', role_description: "The user's assistant" }, 'agent-me', header);
    expect(container.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe('hex');
    expect(container.querySelector('.ui-avatar-ink')).toBeTruthy();
    expect(container.querySelector('.swb-header-role')?.textContent).toBe('为你处理工作的助理');
  });

  it('feeds the same short duty into the hello line of an empty conversation', () => {
    const { container } = mount({ name: RUN50_NAME, role_description: RUN50_PROMPT }, 'agent-50', <HelloGreeting inputValue="" onPickExample={() => undefined} />);
    const hello = container.querySelector('[data-testid="hello-greeting"]')!;
    expect(hello.textContent).toContain(`${SHORT}.`);
    expect(hello.textContent).not.toContain('你是「');
    expect(hello.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBeTruthy();
  });
});
