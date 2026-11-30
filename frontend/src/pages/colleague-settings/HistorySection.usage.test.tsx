// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import type { Agent } from '../../types';
import HistorySection from './HistorySection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
  }),
}));

vi.mock('../../api/domains/tasks', () => ({ taskApi: { list: vi.fn().mockResolvedValue([]) } }));
vi.mock('../../api/domains/triggers', () => ({ triggerApi: { list: vi.fn().mockResolvedValue([]) } }));
vi.mock('../../api/domains/chat', () => ({ chatApi: { listSessions: vi.fn().mockResolvedValue([]) } }));
vi.mock('../../api/domains/activity', () => ({ activityApi: { list: vi.fn().mockResolvedValue([]) } }));
vi.mock('../ScheduledWork', () => ({ default: () => <div data-testid="scheduled-work-mock" /> }));

afterEach(() => {
  cleanup();
});

const baseAgent: Agent = {
  id: 'agent-15',
  name: '第十五轮助手',
  role_description: '整理周报',
  status: 'idle',
  creator_id: 'u-1',
  owner_user_id: 'u-1',
  access_level: 'manage',
  is_owner: true,
  primary_model_id: 'm-1',
  tokens_used_today: 85100,
  tokens_used_month: 11_600_000,
  heartbeat_enabled: false,
  heartbeat_interval_minutes: 60,
  heartbeat_active_hours: '09:00-18:00',
  created_at: '2026-11-01T00:00:00Z',
};

function renderHistory(agent: Agent) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <HistorySection agent={agent} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('HistorySection usage unit and limit (v3 w2 item 3)', () => {
  it('explains usage in plain Chinese without the word token or invented cost, and states 没有设上限 when no quota exists', () => {
    const { container } = renderHistory({
      ...baseAgent,
      // Dead client-only field not serialized by backend AgentOut must not be treated as a real limit
      max_tokens_per_month: 500_000,
    });

    expect(screen.getByText('本月用量')).toBeTruthy();
    expect(container.textContent).toContain('11.6M');
    expect(container.textContent).toContain('文本单位');
    expect(container.textContent).toContain('按读写文本量计');
    expect(container.textContent).toContain('今日 85.1K');
    expect(container.textContent).toContain('没有设上限');
    expect(container.textContent).not.toMatch(/token/i);
    expect(container.textContent).not.toMatch(/[¥$]/);
    expect(container.textContent).not.toContain('500.0K');
  });

  it('shows the real monthly quota when backend provides quota_tokens_per_month', () => {
    const { container } = renderHistory({
      ...baseAgent,
      quota_tokens_per_month: 20_000_000,
    } as Agent & { quota_tokens_per_month?: number | null });

    expect(container.textContent).toContain('本月上限 20.0M');
    expect(container.textContent).not.toContain('没有设上限');
    expect(container.textContent).not.toMatch(/token/i);
  });
});
