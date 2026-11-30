import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.resetModules(); });

describe('graphemes', () => {
    it('keeps a ZWJ sequence, a flag, a variation selector and a skin tone as one character each', async () => {
        const { graphemes } = await import('./graphemes');
        expect(graphemes('👨‍👩‍👧‍👦🇨🇳❤️👩🏽‍💻中a')).toEqual(['👨‍👩‍👧‍👦', '🇨🇳', '❤️', '👩🏽‍💻', '中', 'a']);
        expect(graphemes('')).toEqual([]);
    });

    it('falls back to code points when the browser has no Intl.Segmenter', async () => {
        const original = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')!;
        Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true, writable: true });
        try {
            vi.resetModules();
            const { graphemes } = await import('./graphemes');
            expect(graphemes('a中😀')).toEqual(['a', '中', '😀']);
        } finally {
            Object.defineProperty(Intl, 'Segmenter', original);
        }
    });
});
