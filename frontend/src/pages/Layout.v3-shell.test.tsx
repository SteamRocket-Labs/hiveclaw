// @vitest-environment jsdom
// v3 fix (B2, B4): every page inside the member Layout can open the colleague list / account menu
// when the list is not docked, and the opened panel behaves like a dialog.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import zh from '../i18n/zh.json';
import { useAuthStore } from '../stores';
import type { User } from '../types';
import Layout from './Layout';

const api = vi.hoisted(() => ({ agents: [] as Array<{ id: string; name: string }> }));
vi.mock('../api/domains/agents', () => ({ agentApi: { list: vi.fn(() => Promise.resolve(api.agents)) } }));
vi.mock('../api/domains/assistant', () => ({ assistantApi: { get: vi.fn().mockResolvedValue({ agent: null }) } }));
vi.mock('../api/domains/notifications', () => ({
  notificationsApi: { getUnreadCount: vi.fn().mockResolvedValue({ unread_count: 0 }), list: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../api/domains/system', () => ({ systemApi: { getVersion: vi.fn().mockResolvedValue({ version: '1.0.0' }) } }));
vi.mock('../components/TenantFeishuSettings', () => ({ TenantFeishuIdentity: () => null }));
vi.mock('../components/TenantCompanyIdentity', () => ({ default: () => null }));

const member = { id: 'member', tenant_id: 'company', role: 'member', username: 'Member', display_name: 'Member' } as User;

function colleagues(count: number) {
  return ['Alpha', 'Beta', 'Gamma'].slice(0, count).map((name) => ({ id: name.toLowerCase(), name }));
}

function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width') && width <= Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}</div>;
}

async function mount(opts: { width: number; agents: number; path: string }) {
  setViewport(opts.width);
  api.agents = colleagues(opts.agents);
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(new Response('[]'))));
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en }, zh: { translation: zh } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[opts.path]}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="knowledge" element={<div>Library page</div>} />
              <Route path="settings" element={<div>Settings page</div>} />
              <Route path="scheduled-work" element={<div>Scheduled page</div>} />
              <Route path="agents/:id" element={<div>Conversation page</div>} />
            </Route>
            <Route path="login" element={<div>Login page</div>} />
          </Routes>
          <Where />
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(view.container.querySelector('.v3-roster')).not.toBeNull());
  // The colleague list is "loading" until the agents request answers; wait for the settled shell.
  await act(async () => { await Promise.resolve(); });
  return view;
}

beforeEach(() => {
  useAuthStore.getState().setAuth(member, 'synthetic-layout-token');
  localStorage.setItem('current_tenant_id', 'company');
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().logout();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const panel = (container: HTMLElement) => container.querySelector('.v3-roster') as HTMLElement;
const isShowing = (container: HTMLElement) => !panel(container).classList.contains('collapsed');

it('B2: a page outside the conversation has a visible opener for the list on a phone, and it opens the list', async () => {
  const { container } = await mount({ width: 390, agents: 3, path: '/knowledge' });
  expect(screen.getByText('Library page')).toBeTruthy();
  expect(isShowing(container)).toBe(false);
  const opener = await screen.findByRole('button', { name: 'Back to colleagues' });
  fireEvent.click(opener);
  expect(isShowing(container)).toBe(true);
  expect(within(panel(container)).getByText('Alpha')).toBeTruthy();
});

it('B2: the same opener is on /settings and /scheduled-work (every page inside the Layout)', async () => {
  for (const path of ['/settings', '/scheduled-work']) {
    const view = await mount({ width: 390, agents: 3, path });
    expect(await screen.findByRole('button', { name: 'Back to colleagues' })).toBeTruthy();
    view.unmount();
  }
});

it('B2: with one colleague on a desktop the page opens the side panel (资料, 新同事, 设置 live there)', async () => {
  const { container } = await mount({ width: 1440, agents: 1, path: '/settings' });
  expect(isShowing(container)).toBe(false);
  fireEvent.click(await screen.findByRole('button', { name: 'Open sidebar' }));
  expect(isShowing(container)).toBe(true);
  const foot = [...container.querySelectorAll('.v3-roster-foot .v3-roster-foot-item')].map((node) => node.textContent);
  expect(foot).toEqual(['Library', 'New colleague', 'Settings']);
});

it('B2: with no colleague at all the list still opens, and the account menu reaches log out', async () => {
  const { container } = await mount({ width: 1440, agents: 0, path: '/scheduled-work' });
  await waitFor(() => expect(container.querySelector('.v3-shell')?.className).toContain('no-roster'));
  fireEvent.click(await screen.findByRole('button', { name: 'Open sidebar' }));
  expect(isShowing(container)).toBe(true);
  expect([...container.querySelectorAll('.v3-roster-foot .v3-roster-foot-item')]).toHaveLength(3);
  fireEvent.click(within(panel(container)).getByRole('button', { name: /HiveClaw/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/login'));
  expect(useAuthStore.getState().user).toBeNull();
});

it('B2: a docked list (desktop, two or more colleagues) needs no opener', async () => {
  const { container } = await mount({ width: 1440, agents: 3, path: '/knowledge' });
  expect(isShowing(container)).toBe(true);
  expect(screen.queryByRole('button', { name: 'Back to colleagues' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open sidebar' })).toBeNull();
});

// ── B4: the opened list is a dialog ─────────────────────────────────────────────────────────────

const main = (container: HTMLElement) => container.querySelector('main.main-content') as HTMLElement;

it('B4: the phone list opens as a labelled modal dialog, takes focus, and the page behind cannot be tabbed into', async () => {
  const { container } = await mount({ width: 390, agents: 3, path: '/knowledge' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(main(container).hasAttribute('inert')).toBe(false);
  fireEvent.click(await screen.findByRole('button', { name: 'Back to colleagues' }));
  const dialog = screen.getByRole('dialog', { name: 'Colleagues' });
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(main(container).hasAttribute('inert')).toBe(true);
});

it('B4: Escape closes the phone list and focus goes back to the control that opened it', async () => {
  const { container } = await mount({ width: 390, agents: 3, path: '/knowledge' });
  const opener = await screen.findByRole('button', { name: 'Back to colleagues' });
  opener.focus();
  fireEvent.click(opener);
  expect(isShowing(container)).toBe(true);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(isShowing(container)).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(main(container).hasAttribute('inert')).toBe(false);
});

it('B4: the solo panel (one colleague, desktop) is a dialog too: Escape closes it and focus returns', async () => {
  const { container } = await mount({ width: 1440, agents: 1, path: '/settings' });
  const opener = await screen.findByRole('button', { name: 'Open sidebar' });
  opener.focus();
  fireEvent.click(opener);
  expect(screen.getByRole('dialog', { name: 'Colleagues' }).getAttribute('aria-modal')).toBe('true');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(isShowing(container)).toBe(false);
  expect(document.activeElement).toBe(opener);
});

it('B4: the close button also returns focus to the opener', async () => {
  const { container } = await mount({ width: 390, agents: 3, path: '/knowledge' });
  const opener = await screen.findByRole('button', { name: 'Back to colleagues' });
  opener.focus();
  fireEvent.click(opener);
  expect(panel(container).contains(document.activeElement)).toBe(true);
  fireEvent.click(within(panel(container)).getByRole('button', { name: 'Close' }));
  expect(isShowing(container)).toBe(false);
  expect(document.activeElement).toBe(opener);
});

it('B4: choosing the colleague you are already talking to closes the list', async () => {
  const { container } = await mount({ width: 390, agents: 3, path: '/agents/alpha#chat' });
  fireEvent.click(await screen.findByRole('button', { name: 'Back to colleagues' }));
  expect(isShowing(container)).toBe(true);
  fireEvent.click(within(panel(container)).getByRole('link', { name: 'Open Alpha' }));
  expect(screen.getByTestId('where').textContent).toBe('/agents/alpha');
  expect(isShowing(container)).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('B4: Escape with the account menu open closes only the menu; the panel stays until the next Escape', async () => {
  const { container } = await mount({ width: 1440, agents: 0, path: '/scheduled-work' });
  fireEvent.click(await screen.findByRole('button', { name: 'Open sidebar' }));
  fireEvent.click(within(panel(container)).getByRole('button', { name: /HiveClaw/ }));
  expect(screen.getByRole('button', { name: 'Sign Out' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('button', { name: 'Sign Out' })).toBeNull();
  expect(isShowing(container)).toBe(true);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(isShowing(container)).toBe(false);
});

it('B4: a docked list stays plain navigation: not a dialog, nothing inert', async () => {
  const { container } = await mount({ width: 1440, agents: 3, path: '/knowledge' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Colleagues' })).toBeTruthy();
  expect(main(container).hasAttribute('inert')).toBe(false);
});
