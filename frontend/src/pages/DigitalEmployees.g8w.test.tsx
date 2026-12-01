import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import zh from '../i18n/zh.json';
import { translateFromCatalog } from '../test/i18nMock';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
  }),
}));

const agent = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, role_description: '为你处理工作的助理', status: 'idle', creator_id: 'member-s', owner_user_id: 'member-s',
  is_owner: true, access_level: 'manage', created_at: '2026-11-30T00:00:00Z', agent_type: 'native', ...extra,
});

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    if (queryKey[0] === 'assistant') return { data: { state: 'active', agent: { id: 'a-me', name: 'My Assistant' } }, isLoading: false };
    if (queryKey[0] === 'agents') return {
      data: [agent('a-me', 'My Assistant'), agent('a-inherited', 'My Assistant'), agent('a-mac', 'MacBook', { agent_type: 'local_agent' })],
      isLoading: false,
    };
    return { data: [], isLoading: false };
  },
}));
vi.mock('react-router-dom', () => ({
  Link: ({ to, children, className }: any) => <a href={to} className={className}>{children}</a>,
}));
vi.mock('../stores', () => ({
  useAuthStore: (selector?: any) => {
    const state = { user: { id: 'member-s', role: 'member', tenant_id: 't-1' } };
    return typeof selector === 'function' ? selector(state) : state;
  },
}));

import DigitalEmployees from './DigitalEmployees';

// G8 run, shots/02-L-list-D.png and 12-S-directory-D.png.
describe('the colleague directory in plain Chinese (G8 items 1 and 6)', () => {
  const markup = renderToStaticMarkup(<DigitalEmployees />);

  it('says 同事目录 and 本地电脑 instead of AGENT 控制面 and 本地运行时', () => {
    expect(markup).toContain('同事目录');
    expect(markup).toContain('本地电脑');
    expect(markup).not.toContain('控制面');
    expect(markup).not.toContain('本地运行时');
  });

  it('calls only the bound assistant 我的助理; the inherited one reads 助理', () => {
    expect(markup.match(/<h2>我的助理<\/h2>/g)).toHaveLength(1);
    expect(markup).toContain('<h2>助理</h2>');
  });
});
