// @vitest-environment jsdom
// G8 run, member S after an offboarding handover: the assistant S inherited from L read 「我的助理」 in the conversation
// header and the composer (「交给我的助理…」), the same name as S's own assistant. Only the bound assistant keeps it.
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { ShellContext } from '../layout/shellContext';
import { SessionWorkbenchHeader } from '../session-workbench/SessionWorkbenchChrome';
import type { AgentChatMessage } from './chatRuntime';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));
vi.mock('../assistant/assistantScope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../assistant/assistantScope')>()),
  useAssistantAgentId: () => 'agent-me',
}));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: [], isLoading: false, refetch: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('../../components/MarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => <div>{content}</div>,
}));

import AgentChatSection from './AgentChatSection';
import { AgentIdentityProvider } from './AgentDetailHeader';

afterEach(cleanup);

function chatProps(agent: Record<string, unknown>) {
  const sessionId = 'session';
  return {
    agentId: String(agent.id),
    agent,
    currentUser: { id: 'member', tenant_id: 'company' },
    isAdmin: false,
    operatorReason: '',
    chatScope: 'all' as const,
    onSetChatScope: vi.fn(),
    onLoadAllSessions: vi.fn(),
    onCreateNewSession: vi.fn(),
    sessionsLoading: false,
    sessions: [],
    activeSession: { id: sessionId, agent_id: agent.id, user_id: 'member', title: 'Session', read_only: false,
      is_current_user_session: true, operator_view: false },
    branchLineage: [],
    branchLineageLoading: false,
    onSelectBranchSession: vi.fn(),
    wsConnected: false,
    allSessions: [],
    allSessionsLoading: false,
    allUserFilter: '',
    onSetAllUserFilter: vi.fn(),
    onSelectSession: vi.fn(),
    onDeleteSession: vi.fn(),
    historyContainerRef: React.createRef<HTMLDivElement>(),
    onHistoryScroll: vi.fn(),
    historyMsgs: [] as AgentChatMessage[],
    historyMessagesSessionId: sessionId,
    showHistoryScrollBtn: false,
    onScrollHistoryToBottom: vi.fn(),
    chatContainerRef: React.createRef<HTMLDivElement>(),
    onChatScroll: vi.fn(),
    chatMessages: [{ role: 'user', content: '你好', timestamp: '2026-12-01T00:00:00Z' }] as unknown as AgentChatMessage[],
    chatMessagesSessionId: sessionId,
    runtimeSummary: null,
    transportNotice: null,
    isWaiting: false,
    chatEndRef: React.createRef<HTMLDivElement>(),
    showScrollBtn: false,
    onScrollToBottom: vi.fn(),
    agentExpired: false,
    attachedFiles: [],
    onRemoveAttachedFile: vi.fn(),
    fileInputRef: React.createRef<HTMLInputElement>(),
    onHandleChatFile: vi.fn(),
    uploading: false,
    uploadProgress: -1,
    uploadAbortRef: { current: null },
    chatInputRef: React.createRef<HTMLTextAreaElement>(),
    chatInput: '',
    onSetChatInput: vi.fn(),
    onHandlePaste: vi.fn(),
    onSendChatMsg: vi.fn(),
    isStreaming: false,
    onAbortGeneration: vi.fn(),
  };
}

const header = <SessionWorkbenchHeader model={{ title: 'Session', status: 'idle', modelLabel: 'Claude' }} />;
function mountHeader(agent: Record<string, unknown>) {
  return render(
    <MemoryRouter>
      <ShellContext.Provider value={null}>
        <AgentIdentityProvider agent={agent} agentId={String(agent.id)}>{header}</AgentIdentityProvider>
      </ShellContext.Provider>
    </MemoryRouter>,
  );
}
function composerPlaceholder(agent: Record<string, unknown>) {
  const { container } = render(<AgentChatSection {...chatProps(agent)} />);
  return container.querySelector('[data-testid="session-composer-input"]')?.getAttribute('placeholder');
}

describe('an inherited assistant is not called 我的助理 in the conversation (G8 item 1)', () => {
  const inherited = { id: 'agent-inherited', name: 'My Assistant', access_level: 'use' };
  const own = { id: 'agent-me', name: 'My Assistant', access_level: 'use' };

  it('header: the bound assistant keeps 我的助理, the inherited one reads 助理', () => {
    expect(mountHeader(own).container.textContent).toContain('我的助理');
    cleanup();
    const { container } = mountHeader(inherited);
    expect(container.textContent).not.toContain('我的助理');
    expect(container.querySelector('.ui-avatar-ink')).toBeNull();
    expect(container.textContent).toContain('助理');
  });

  it('composer: 交给我的助理… only for the bound assistant, 交给助理… for the inherited one', () => {
    expect(composerPlaceholder(own)).toBe('交给我的助理…');
    cleanup();
    expect(composerPlaceholder(inherited)).toBe('交给助理…');
  });
});
