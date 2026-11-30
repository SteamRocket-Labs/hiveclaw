// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    applyThemePreference,
    onSystemThemeChange,
    readThemePreference,
    resolveTheme,
    saveThemePreference,
} from './themeMode';

function mockSystemTheme(dark: boolean) {
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query.includes('dark') ? dark : false,
        addEventListener: (_: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }));
    return listeners;
}

beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
});
afterEach(() => vi.unstubAllGlobals());

describe('theme preference', () => {
    it('follows the system when nothing is saved and leaves data-theme off', () => {
        expect(readThemePreference()).toBe('system');
        applyThemePreference(readThemePreference());
        expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    });

    it('ignores a stale or unknown stored value', () => {
        localStorage.setItem('theme', 'sepia');
        expect(readThemePreference()).toBe('system');
    });

    it('stores and applies an explicit choice, and "system" forgets it again', () => {
        saveThemePreference('dark');
        expect(localStorage.getItem('theme')).toBe('dark');
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
        expect(readThemePreference()).toBe('dark');
        saveThemePreference('system');
        expect(localStorage.getItem('theme')).toBeNull();
        expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    });

    it('resolves the theme actually showing from the system when following it', () => {
        mockSystemTheme(true);
        expect(resolveTheme('system')).toBe('dark');
        expect(resolveTheme('light')).toBe('light');
        mockSystemTheme(false);
        expect(resolveTheme('system')).toBe('light');
    });

    it('notifies on system changes and stops after unsubscribe', () => {
        const listeners = mockSystemTheme(false);
        const spy = vi.fn();
        const stop = onSystemThemeChange(spy);
        expect(listeners.size).toBe(1);
        listeners.forEach((fn) => fn());
        expect(spy).toHaveBeenCalledTimes(1);
        stop();
        expect(listeners.size).toBe(0);
    });
});
