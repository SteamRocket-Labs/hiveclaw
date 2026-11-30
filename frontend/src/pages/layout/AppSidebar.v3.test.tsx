// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import en from '../../i18n/en.json';
import type { SidebarConversation } from '../../api/domains/chat';
import AppSidebar from './AppSidebar';

vi.mock('../../api/domains/assistant', () => ({
  assistantApi: { get: vi.fn().mockResolvedValue({ agent: null }) },
}));

const props = {
  user: { id: 'member', tenant_id: 'company', role: 'member' },
  isSidebarCollapsed: false, onToggleSidebar: vi.fn(),
  tenants: [{ id: 'company', name: 'Company' }], currentTenant: 'company', onSwitchTenant: vi.fn(),
  isChinese: true, onOpenNotifications: vi.fn(), unreadCount: 0,
  accountMenuRef: React.createRef<HTMLDivElement>(), showAccountMenu: false, onToggleAccountMenu: vi.fn(),
  onOpenAccountSettings: vi.fn(), onLogout: vi.fn(), versionDisplay: null,
};
const agents = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map(name => ({ id: name.toLowerCase(), name }));
let client: QueryClient;

afterEach(() => {
  cleanup();
  client?.clear();
  vi.unstubAllGlobals();
});

async function mount(rows: SidebarConversation[], overrides: Partial<typeof props> & { overlay?: boolean; agentsLoading?: boolean; agents?: typeof agents } = {}) {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(rows)))));
  const i18n = createInstance();
  await i18n.init({ lng: 'zh', resources: { en: { translation: en }, zh: { translation: zh } } });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}><MemoryRouter><AppSidebar {...props} agents={agents} {...overrides} /></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
}

const names = (container: HTMLElement) => [...container.querySelectorAll('.v3-roster-name')].map(node => node.textContent);

it('floats rows that need the member to the top: waiting, then failed, then running, the rest keep their order', async () => {
  const at = new Date(2026, 10, 18, 9).toISOString();
  const { container } = await mount([
    { agent_id: 'beta', session_id: 'b', state: 'running', preview: null, last_message_at: at },
    { agent_id: 'delta', session_id: 'd', state: 'waiting', preview: null, last_message_at: at },
    { agent_id: 'epsilon', session_id: 'e', state: 'failed', preview: null, last_message_at: at },
  ]);
  await waitFor(() => expect(container.querySelector('.v3-roster-sub')).not.toBeNull());
  expect(names(container)).toEqual(['Delta', 'Epsilon', 'Beta', 'Alpha', 'Gamma']);
  const states = [...container.querySelectorAll('.v3-roster-sub')].map(node => [node.getAttribute('data-state'), node.textContent]);
  expect(states).toEqual([['waiting', '等你决定'], ['failed', '没做完'], ['running', '在办']]);
});

it('ends the list with exactly 资料, 新同事 and 设置, and keeps the company console out of it', async () => {
  const { container } = await mount([], { user: { id: 'member', tenant_id: 'company', role: 'org_admin' } });
  const items = [...container.querySelectorAll('.v3-roster-foot .v3-roster-foot-item')];
  expect(items.map(node => node.textContent)).toEqual(['资料', '新同事', '设置']);
  expect(container.querySelector('.v3-roster-foot a[href="/knowledge"]')).not.toBeNull();
  expect(container.querySelector('.v3-roster-foot a[href="/settings"]')).not.toBeNull();
  expect(container.querySelector('.v3-roster-foot a[href^="/enterprise"]')).toBeNull();
  // v3 fix: the list's root is a div with role=navigation (role=dialog while it is an open panel), so it can be a dialog; the label is unchanged.
  expect(container.querySelector('[role="navigation"]')?.getAttribute('aria-label')).toBe('同事');
});

it('offers a close button only while the list is a panel over the page', async () => {
  const docked = await mount([]);
  expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
  docked.unmount();
  const overlay = await mount([], { overlay: true });
  expect(overlay.container.querySelector('.v3-roster')?.className).toContain('is-overlay');
  expect(screen.getByRole('button', { name: '关闭' })).toBeTruthy();
});

// v3 fix: 我的设置 now hosts 本机连接 (设置/本机连接), 连接 (设置/连接), 定时任务 (设置/定时任务), the theme and the
// language (设置/显示), so the brand menu stops repeating them. It keeps what 设置 does not offer: account
// settings, notifications, the company console for admins, platform settings, and log out.
it('does not repeat theme and language in the brand menu, and keeps account settings, notifications and log out', async () => {
  const onLogout = vi.fn();
  await mount([], { showAccountMenu: true, onLogout });
  expect(screen.queryByRole('button', { name: '主题' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'English' })).toBeNull();
  expect(screen.queryByRole('button', { name: '中文' })).toBeNull();
  expect(screen.getByRole('button', { name: '账户设置' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '通知' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
  expect(onLogout).toHaveBeenCalledTimes(1);
});

// v3 fix: was "keeps the local bridge, connections, scheduled work and the company admin entry in the brand menu until
// 我的设置 hosts them". 我的设置 hosts the first three now; only the role-gated console links stay (and the old
// 保险箱 label on 连接 goes with the entry).
it('keeps only the company console links in the brand menu: none for a member, the console for an admin, platform settings too for a platform admin', async () => {
  const hrefs = () => [...document.querySelectorAll('.v3-roster-menu a')].map(link => link.getAttribute('href'));
  const member = await mount([], { showAccountMenu: true });
  expect(hrefs()).toEqual([]);
  member.unmount();
  const admin = await mount([], { showAccountMenu: true, user: { id: 'member', tenant_id: 'company', role: 'org_admin' } });
  expect(hrefs()).toEqual(['/enterprise/users']);
  admin.unmount();
  await mount([], { showAccountMenu: true, user: { id: 'member', tenant_id: 'company', role: 'platform_admin' } });
  expect(hrefs()).toEqual(['/enterprise/users', '/admin/platform-settings']);
  expect(screen.queryByText('保险箱')).toBeNull();
});

it('says nobody is here yet only once the colleague list has loaded', async () => {
  const loading = await mount([], { agents: [], agentsLoading: true });
  expect(loading.container.querySelector('.v3-roster-empty')).toBeNull();
  loading.unmount();
  const loaded = await mount([], { agents: [] });
  expect(loaded.container.querySelector('.v3-roster-empty')).not.toBeNull();
});
