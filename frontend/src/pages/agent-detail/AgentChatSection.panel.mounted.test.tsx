// @vitest-environment jsdom
// v3 w2 (shell): the workspace rail on the right of the conversation. The contract (RESULT.md §9) keeps tools, steps and
// timings behind 我的设置 › 显示 › 显示详细过程 (off by default) and the workspace behind 同事设置; a member's conversation
// shows the conversation only. The rail is mounted for the operator view, or when the member turned process detail on.
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { saveShowProcessDetail } from '../../utils/processDetailPreference';
import type { AgentChatMessage } from './chatRuntime';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string | Record<string, unknown>, values?: Record<string, unknown>) => {
      const template = typeof fallback === 'string' ? fallback : (typeof fallback?.defaultValue === 'string' ? fallback.defaultValue : _key);
      const interpolation = typeof fallback === 'object' ? fallback : values;
      return Object.entries(interpolation || {}).reduce((text, [key, value]) => text.replace(`{{${key}}}`, String(value)), template);
    },
    i18n: { language: 'en' },
  }),
}));

// v3 w2: the header reads the query client's context (process slice, to follow a hire card's draft), so the stub passes the
// real exports through and only replaces the hooks; no assertion in this file changed.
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

afterEach(() => {
  cleanup();
  saveShowProcessDetail(false);
});

function props(sessionId: string, overrides: Record<string, unknown> = {}, session: Record<string, unknown> = {}) {
  return {
    agentId: 'agent-1',
    agent: { id: 'agent-1', name: 'Assistant', access_level: 'use' },
    currentUser: { id: 'member', tenant_id: 'company' },
    isAdmin: false,
    operatorReason: '',
    chatScope: 'all' as const,
    onSetChatScope: vi.fn(),
    onLoadAllSessions: vi.fn(),
    onCreateNewSession: vi.fn(),
    sessionsLoading: false,
    sessions: [],
    activeSession: { id: sessionId, agent_id: 'agent-1', user_id: 'member', title: 'Session', read_only: false,
      is_current_user_session: true, operator_view: false, ...session },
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
    chatMessages: [] as AgentChatMessage[],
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
    ...overrides,
  };
}

it('a member sees no workspace rail by default', () => {
  const { container } = render(<AgentChatSection {...props('session')} />);
  expect(container.querySelector('[data-testid="session-runtime-panel"]')).toBeNull();
  // The conversation itself is still there: the composer is the member's whole surface.
  expect(container.querySelector('[data-testid="session-composer-input"]')).not.toBeNull();
});

it('a member who turned on 显示详细过程 gets the rail', () => {
  saveShowProcessDetail(true);
  const { container } = render(<AgentChatSection {...props('session')} />);
  expect(container.querySelector('[data-testid="session-runtime-panel"]')).not.toBeNull();
});

it('the operator view keeps the rail whatever the preference is', () => {
  const { container } = render(
    <AgentChatSection {...props('session', { isAdmin: true, operatorReason: 'Checking a reported failure' }, { operator_view: true, user_id: 'someone-else', read_only: true })} />,
  );
  expect(container.querySelector('[data-testid="session-runtime-panel"]')).not.toBeNull();
});
