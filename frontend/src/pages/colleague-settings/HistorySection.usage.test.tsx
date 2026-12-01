// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { useAuthStore } from '../../stores';
import { translateFromCatalog } from '../../test/i18nMock';
import type { Agent, User } from '../../types';
import HistorySection from './HistorySection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));

vi.mock('../../api/domains/tasks', () => ({ taskApi: { list: vi.fn().mockResolvedValue([]) } }));
vi.mock('../../api/domains/triggers', () => ({ triggerApi: { list: vi.fn().mockResolvedValue([]) } }));
vi.mock('../../api/domains/chat', () => ({ chatApi: { listSessions: vi.fn().mockResolvedValue([]) } }));
vi.mock('../../api/domains/activity', () => ({ activityApi: { list: vi.fn().mockResolvedValue([]) } }));
vi.mock('../ScheduledWork', () => ({ default: () => <div data-testid="scheduled-work-mock" /> }));

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
});

// AgentOut (backend/app/schemas/schemas.py:133-176) has no quota field, only the colleague's own usage counters.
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

// What GET /auth/me returns: UserOut (schemas.py:40-64) carries the member's own quota_tokens_per_month (null = no member cap).
function meUser(role: User['role'], quotaMonth: number | null): User {
  return {
    id: 'u-1',
    username: 'member1',
    email: 'member1@example.com',
    display_name: '成员一',
    role,
    tenant_id: 't-1',
    is_active: true,
    quota_tokens_per_day: null,
    quota_tokens_per_month: quotaMonth,
    tokens_used_today: 0,
    tokens_used_month: 0,
    tokens_used_total: 0,
    created_at: '2026-10-01T00:00:00Z',
  } as User;
}

function renderHistory(user: User | null) {
  useAuthStore.setState({ user });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <HistorySection agent={baseAgent} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('HistorySection usage unit and limit (v3 w2 item 3)', () => {
  it('counts in 万 / plain numbers inside Chinese text, explains what is counted, and never invents a cost', () => {
    const { container } = renderHistory(meUser('member', null));

    expect(screen.getByText('本月用量')).toBeTruthy();
    // v3 w2: was '11.6M' / '今日 85.1K'; K/M letters inside Chinese text read as engineering output, so the card uses 万.
    expect(container.textContent).toContain('1160万');
    // G8 item 6: 「文本单位」 is a made-up unit; the number stands alone and the line below says what is counted.
    expect(container.textContent).not.toContain('文本单位');
    expect(container.textContent).toContain('按读写文本量计');
    expect(container.textContent).toContain('今日 8.5万');
    expect(container.textContent).not.toMatch(/\d\s?[KM]\b/);
    expect(container.textContent).not.toMatch(/token/i);
    expect(container.textContent).not.toMatch(/[¥$]/);
  });

  it('says nothing about a limit when the member has no personal cap, because company and colleague caps are not visible here', () => {
    // v3 w2: was `toContain('没有设上限')`. quota_guard.py:112-196 also stops a run at the company cap and the
    // colleague's own cap, neither of which the client can read, so a null member cap cannot support "no limit".
    const { container } = renderHistory(meUser('member', null));

    expect(container.textContent).not.toContain('没有设上限');
    expect(container.textContent).not.toContain('额度');
    expect(container.textContent).not.toContain('上限');
  });

  it('shows the member\'s own monthly cap from /auth/me, labelled as theirs and as a total across their work', () => {
    // v3 w2: replaces the old second test, which fed quota_tokens_per_month on the colleague record; AgentOut never sends it
    // (the cap belongs to the member who asks: invoker.py:1781-1803, quota_guard.py:212-224).
    const { container } = renderHistory(meUser('member', 20_000_000));

    expect(container.textContent).toContain('你的本月额度上限 2000万');
    expect(container.textContent).toContain('你发起的所有工作合计');
    expect(container.textContent).not.toContain('没有设上限');
    expect(container.textContent).not.toMatch(/token/i);
  });

  it('does not present the personal cap to an admin, because admins are exempt from it', () => {
    // quota_guard.py:209: org_admin and platform_admin skip the personal cap (tenant and colleague caps still apply).
    for (const role of ['org_admin', 'platform_admin'] as const) {
      const { container } = renderHistory(meUser(role, 5_000_000));
      expect(container.textContent).not.toContain('额度');
      expect(container.textContent).not.toContain('上限');
      expect(container.textContent).not.toContain('没有设上限');
      cleanup();
    }
  });
});
