/**
 * Light/dark theme preference (v3: "follow system" is the default).
 *
 * Storage: localStorage 'theme' holds 'light' or 'dark' only when the user chose
 * one explicitly. No saved value means "follow system".
 * DOM: an explicit choice sets <html data-theme="light|dark">; "follow system"
 * removes the attribute, so styles/tokens.css answers prefers-color-scheme.
 *
 * The accent-colour helpers live in ./theme.ts and are unrelated.
 */

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

export function readThemePreference(): ThemePreference {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
}

/** Put the preference on <html>. Does not touch storage. */
export function applyThemePreference(preference: ThemePreference): void {
    const root = document.documentElement;
    if (preference === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', preference);
}

/** Remember an explicit choice ('system' forgets it) and apply it. */
export function saveThemePreference(preference: ThemePreference): void {
    if (preference === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, preference);
    applyThemePreference(preference);
}

export function systemPrefersDark(): boolean {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia(DARK_QUERY).matches;
}

/** The theme actually showing, for icons and labels. */
export function resolveTheme(preference: ThemePreference): ResolvedTheme {
    if (preference === 'system') return systemPrefersDark() ? 'dark' : 'light';
    return preference;
}

/** Call back when the operating system switches between light and dark. Returns an unsubscribe. */
export function onSystemThemeChange(listener: () => void): () => void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
    const query = window.matchMedia(DARK_QUERY);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
}
