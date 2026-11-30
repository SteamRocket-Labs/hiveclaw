// @vitest-environment jsdom
/**
 * Cold-start identity check: the stored login is dropped only when the server
 * says it is no longer valid. A request that never got an HTTP answer (network
 * error, abort) or a 5xx is not that verdict.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { StrictMode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import zh from './i18n/zh.json';
import { ApiError } from './api/core';
import { useAuthStore } from './stores';
import App from './App';

const mocks = vi.hoisted(() => ({ getMe: vi.fn() }));

vi.mock('./api/domains/auth', () => ({ authApi: { getMe: mocks.getMe } }));
vi.mock('./api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/core')>()),
  get: () => Promise.resolve({ enabled: false, text: '' }),
}));
vi.mock('./components/AppDialogs', () => ({ default: () => null }));
vi.mock('./pages/Login', () => ({ default: () => <div>login-page</div> }));
vi.mock('./pages/assistant/AssistantEntry', () => ({ default: () => <div>assistant-entry</div> }));
vi.mock('./surfaces/app/AppLayout', async () => {
  const { Outlet } = await import('react-router-dom');
  return { default: () => <div data-testid="app-shell"><Outlet /></div> };
});

const member = { id: 'member-1', username: 'member', role: 'member', tenant_id: 'company-1' };
const networkError = () => new ApiError(0, 'network failed', new TypeError('Failed to fetch'));
const abortError = () => new DOMException('The operation was aborted.', 'AbortError');
let logout: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  localStorage.clear();
  localStorage.setItem('token', 'stored-token');
  localStorage.setItem('current_tenant_id', 'company-1');
  const realLogout = useAuthStore.getState().logout;
  logout = vi.fn<() => void>(realLogout);
  useAuthStore.setState({ user: null, token: 'stored-token', logout });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function mount(strict = false) {
  const instance = createInstance();
  await instance.init({ lng: 'zh', resources: { zh: { translation: zh } } });
  const tree = (
    <I18nextProvider i18n={instance}>
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>
    </I18nextProvider>
  );
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

// Long enough for every fixed-delay retry to run; fake timers make it instant.
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(30_000); });

describe('cold start with a stored token', () => {
  it('keeps the login and opens the app when a network error is followed by success', async () => {
    mocks.getMe.mockRejectedValueOnce(networkError()).mockResolvedValue(member);

    await mount();
    await settle();

    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    expect(logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBe('stored-token');
    expect(useAuthStore.getState().user).toEqual(member);
    expect(screen.getByTestId('app-shell')).toBeTruthy();
    expect(screen.queryByText('login-page')).toBeNull();
  });

  it('treats an aborted request like a network error', async () => {
    mocks.getMe.mockRejectedValueOnce(abortError()).mockResolvedValue(member);

    await mount();
    await settle();

    expect(logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBe('stored-token');
    expect(useAuthStore.getState().user).toEqual(member);
  });

  it('does not log out on one aborted request while a StrictMode double mount is guarded', async () => {
    mocks.getMe.mockRejectedValueOnce(abortError()).mockResolvedValue(member);

    await mount(true);
    await settle();

    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    expect(logout).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toEqual(member);
  });

  it('shows the cannot-reach state, not the login form, when every attempt fails to connect', async () => {
    mocks.getMe.mockRejectedValue(networkError());

    await mount();
    await settle();

    // One attempt plus two retries: a small fixed number, then the page stops asking.
    expect(mocks.getMe).toHaveBeenCalledTimes(3);
    expect(zh.common.serverUnreachable).toContain('连不上服务器');
    expect(screen.getByText(zh.common.serverUnreachable)).toBeTruthy();
    expect(screen.getByRole('button', { name: zh.common.retry })).toBeTruthy();
    expect(screen.queryByText('login-page')).toBeNull();
    expect(screen.queryByTestId('app-shell')).toBeNull();
    expect(logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBe('stored-token');
    expect(localStorage.getItem('current_tenant_id')).toBe('company-1');
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('treats a server error that never clears as unreachable, not as an expired login', async () => {
    mocks.getMe.mockRejectedValue(new ApiError(503, 'unavailable'));

    await mount();
    await settle();

    expect(screen.getByText(zh.common.serverUnreachable)).toBeTruthy();
    expect(logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBe('stored-token');
  });

  it('runs the same check again when 重试 is pressed', async () => {
    mocks.getMe.mockRejectedValue(networkError());
    await mount();
    await settle();
    const before = mocks.getMe.mock.calls.length;

    mocks.getMe.mockResolvedValue(member);
    fireEvent.click(screen.getByRole('button', { name: zh.common.retry }));
    await settle();

    expect(mocks.getMe.mock.calls.length).toBe(before + 1);
    expect(screen.getByTestId('app-shell')).toBeTruthy();
    expect(screen.queryByText(zh.common.serverUnreachable)).toBeNull();
    expect(logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBe('stored-token');
    expect(useAuthStore.getState().user).toEqual(member);
  });

  it('logs out and shows the login page when the server answers 401', async () => {
    mocks.getMe.mockRejectedValue(new ApiError(401, 'Session expired'));

    await mount();
    await settle();

    expect(mocks.getMe).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('token')).toBeNull();
    expect(screen.getByText('login-page')).toBeTruthy();
    expect(screen.queryByText(zh.common.serverUnreachable)).toBeNull();
  });

  it('still logs out on a definite refusal that carries no company selection', async () => {
    localStorage.removeItem('current_tenant_id');
    mocks.getMe.mockRejectedValue(new ApiError(403, 'Company has been disabled'));

    await mount();
    await settle();

    expect(mocks.getMe).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.getByText('login-page')).toBeTruthy();
  });

  it('clears only a rejected company selection and keeps the login (stale selection 403)', async () => {
    mocks.getMe.mockRejectedValueOnce(new ApiError(403, 'Target tenant is disabled')).mockResolvedValue(member);

    await mount();
    await settle();

    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    expect(logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBe('stored-token');
    expect(useAuthStore.getState().user).toEqual(member);
  });

  it('logs out when the bearer is rejected even after the stale selection is cleared', async () => {
    mocks.getMe
      .mockRejectedValueOnce(new ApiError(404, 'Target tenant not found'))
      .mockRejectedValueOnce(new ApiError(401, 'Session expired'));

    await mount();
    await settle();

    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem('current_tenant_id')).toBeNull();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.getByText('login-page')).toBeTruthy();
  });

  it('keeps the login when the re-check after clearing a stale selection cannot connect', async () => {
    mocks.getMe
      .mockRejectedValueOnce(new ApiError(404, 'Target tenant not found'))
      .mockRejectedValue(networkError());

    await mount();
    await settle();

    expect(localStorage.getItem('current_tenant_id')).toBeNull();
    expect(logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBe('stored-token');
    expect(screen.getByText(zh.common.serverUnreachable)).toBeTruthy();
  });
});
