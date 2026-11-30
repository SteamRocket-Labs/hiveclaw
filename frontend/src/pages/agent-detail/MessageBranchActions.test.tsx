// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import type { AgentChatMessage } from './chatRuntime';
import MessageBranchActions from './MessageBranchActions';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
  }),
}));

afterEach(() => {
  cleanup();
});

describe('MessageBranchActions (v3 w2 rewind label)', () => {
  it('labels the hover rewind action 从这里重来 in Chinese and keeps invoking onRewindMessage', () => {
    const onRewindMessage = vi.fn();
    const reply: AgentChatMessage = {
      id: 'assistant-1',
      role: 'assistant',
      content: '周报已整理完毕。',
    };
    const checkpoint: AgentChatMessage = {
      id: 'user-1',
      role: 'user',
      content: '帮我整理本周销售周报',
      transcriptEventId: 'evt-checkpoint-1',
    };

    render(
      <MessageBranchActions
        message={reply}
        checkpointMessage={checkpoint}
        isLeft
        onRewindMessage={onRewindMessage}
      />,
    );

    const button = screen.getByTestId('message-action-rewind');
    expect(button.getAttribute('aria-label')).toBe('从这里重来');
    expect(button.getAttribute('title')).toBe('从这里重来');
    expect(button.getAttribute('aria-label')).not.toContain('回溯');

    fireEvent.click(button);
    expect(onRewindMessage).toHaveBeenCalledWith(checkpoint);
  });

  it('uses 从这里重来 instead of 回溯 across Chinese rewind command copy', () => {
    expect(zh.agent.chat.actions.rewind).toBe('从这里重来');
    expect(zh.sessionWorkbench.commandPanel.rewind).toBe('从这里重来');
    expect(zh.sessionWorkbench.commandPanel.selectCheckpointTitle).not.toContain('回溯');
    expect(zh.sessionWorkbench.commandPanel.rewindCompleteTitle).not.toContain('回溯');
    expect(zh.sessionWorkbench.commandPanel.rewindMode.conversationDescription).not.toContain('回溯');
    expect(zh.sessionWorkbench.commandPanel.rewindMode.bothDescription).not.toContain('回溯');
  });
});
