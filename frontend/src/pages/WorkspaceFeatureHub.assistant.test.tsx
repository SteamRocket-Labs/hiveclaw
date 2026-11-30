import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import zh from '../i18n/zh.json';
import { translateFromCatalog } from '../test/i18nMock';

// The platform default assistant is stored as "My Assistant"; the viewer owns it and may schedule work for it.
const OWN = {
  id: 'own-assistant', name: 'My Assistant', role_description: "The user's assistant", status: 'running',
  creator_id: 'user-1', owner_user_id: 'user-1', is_owner: true, access_level: 'manage',
  action_capabilities: { can_use: true, can_manage: true, can_manage_schedule: true },
  created_at: '2026-06-20T00:00:00Z',
};

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: (options: { queryKey: unknown[] }) => {
    const key = String(options.queryKey[0]);
    if (key === 'agents') return { data: [OWN], isLoading: false };
    if (key === 'assistant') return { data: { state: 'active', agent: { id: 'own-assistant' } }, isLoading: false };
    return { data: [], isLoading: false };
  },
}));
vi.mock('../stores', () => ({
  useAuthStore: (selector?: (state: unknown) => unknown) => {
    const state = { user: { id: 'user-1', tenant_id: 'tenant-1', role: 'member', is_active: true } };
    return selector ? selector(state) : state;
  },
}));
vi.mock('react-router-dom', () => ({
  Link: ({ to, children, className }: { to: string; children: unknown; className?: string }) => (
    <a href={to} className={className}>{children as never}</a>
  ),
}));

import WorkspaceFeatureHub from './WorkspaceFeatureHub';

it('v3 w3: the new-automation agent select reads the stored "My Assistant" as 我的助理', () => {
  const markup = renderToStaticMarkup(<WorkspaceFeatureHub kind="automations" initialAutomationCreateOpen />);
  expect(markup).toContain('role="dialog"');
  expect(markup).toMatch(/<option value="own-assistant"[^>]*>我的助理<\/option>/);
  expect(markup).not.toContain('My Assistant');
});
