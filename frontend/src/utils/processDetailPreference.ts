/**
 * "Show detailed process" preference (v3 settings › 显示, off by default).
 *
 * Off: a run shows its live status line and, once finished, a one-line summary.
 * On: each step also shows its tool, arguments and duration.
 *
 * Shortcut: stored per browser in localStorage like the theme preference
 * (./themeMode.ts). Upgrade path: move it to a per-user server preference if
 * people need it to follow them across devices.
 */

import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'hc.showProcessDetail';
const listeners = new Set<() => void>();

function safeRead(): boolean {
    try {
        return localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
        return false;
    }
}

export function readShowProcessDetail(): boolean {
    return safeRead();
}

export function saveShowProcessDetail(on: boolean): void {
    try {
        if (on) localStorage.setItem(STORAGE_KEY, '1');
        else localStorage.removeItem(STORAGE_KEY);
    } catch {
        // Storage unavailable: the choice lasts until reload.
    }
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
        if (event.key === STORAGE_KEY) listener();
    };
    window.addEventListener('storage', onStorage);
    return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', onStorage);
    };
}

/** Current preference; re-renders when it changes in this tab or another. */
export function useShowProcessDetail(): boolean {
    return useSyncExternalStore(subscribe, safeRead, () => false);
}
