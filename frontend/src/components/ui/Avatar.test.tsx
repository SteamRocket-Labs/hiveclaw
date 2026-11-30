// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Avatar, avatarInitial, avatarToneIndex } from './index';
import { avatarGlyph } from './Avatar';

afterEach(cleanup);

// The ink hexagon as the prototype draws it (research/2026-11-28-ui-after-v1/design.html GLYPH.hex).
const HEX_PATH = 'M12 3.4l7.4 4.3v8.6L12 20.6l-7.4-4.3V7.7z';

const draw = (props: Parameters<typeof Avatar>[0]) => {
    const { container, unmount } = render(<Avatar {...props} />);
    const el = container.firstElementChild as HTMLElement;
    const snapshot = { glyph: el.getAttribute('data-glyph'), cls: el.className, html: el.innerHTML, text: el.textContent, hasSvg: Boolean(el.querySelector('svg')) };
    unmount();
    return snapshot;
};

describe('Avatar shapes', () => {
    it('gives the same colleague the same shape and tone on every draw, whatever the size or name', () => {
        const id = '245a4e6f-8e71-469e-af55-8fbc72217ccb';
        const a = draw({ id, name: '[E2E] 第五十轮助手' });
        const b = draw({ id, name: '周报助手', size: 'lg' });
        const c = draw({ id, name: '', size: 'sm' });
        expect(a.glyph).toBeTruthy();
        expect(a.glyph).toBe(b.glyph);
        expect(a.glyph).toBe(c.glyph);
        expect(a.html).toBe(b.html);
        expect(a.cls).toContain(`ui-avatar-t${avatarToneIndex(id)}`);
        expect(b.cls).toContain(`ui-avatar-t${avatarToneIndex(id)}`);
        expect(avatarGlyph(id)).toBe(a.glyph);
    });

    it('spreads colleagues over a dozen shapes, never the hexagon, and shape does not follow tone', () => {
        const ids = Array.from({ length: 240 }, (_, i) => `agent-${i}`);
        const glyphs = new Set(ids.map(avatarGlyph));
        expect(glyphs.size).toBe(12);
        expect(glyphs.has('hex' as never)).toBe(false);
        // Each tone shows several shapes, so a tone is not a shape.
        for (let tone = 1; tone <= 6; tone += 1) {
            const inTone = new Set(ids.filter((id) => avatarToneIndex(id) === tone).map(avatarGlyph));
            expect(inTone.size).toBeGreaterThan(4);
        }
    });

    it('draws the solid hexagon for the ink tone, with no letter', () => {
        const ink = draw({ id: 'assistant-1', name: '我的助理', tone: 'ink' });
        expect(ink.glyph).toBe('hex');
        expect(ink.cls).toBe('ui-avatar ui-avatar-ink');
        expect(ink.text).toBe('');
        expect(ink.html).toContain(`d="${HEX_PATH}"`);
        expect(ink.html).toContain('fill="currentColor"');
    });

    it('never shows a bracket or any letter of the name on a colleague avatar', () => {
        for (const name of ['[E2E] 第五十轮助手', '[', '【测试】周报助手', '  data']) {
            const shape = draw({ id: 'agent-x', name });
            expect(shape.hasSvg).toBe(true);
            expect(shape.text).toBe('');
        }
    });

    it('keeps the initial for a person, and skips a system prefix like [E2E]', () => {
        const person = draw({ id: 'user-1', name: '周明', person: true });
        expect(person.glyph).toBeNull();
        expect(person.hasSvg).toBe(false);
        expect(person.text).toBe('周');
        expect(person.cls).toBe('ui-avatar ui-avatar-person');
        expect(draw({ id: 'user-2', name: '[E2E] 第五十轮助手', person: true }).text).toBe('第');
        expect(avatarInitial('[E2E] 第五十轮助手')).toBe('第');
        expect(avatarInitial('【测试】Weekly')).toBe('W');
        expect(avatarInitial('[')).toBe('?');
        expect(avatarInitial('周报助手')).toBe('周');
        expect(avatarInitial('  data')).toBe('D');
        expect(avatarInitial('')).toBe('?');
    });

    it('keeps the class contract and the accessible-name switch', () => {
        const { container } = render(<Avatar id="x" name="周报助手" size="lg" aria-label="周报助手" />);
        const el = container.firstElementChild!;
        expect(el.className).toBe(`ui-avatar ui-avatar-lg ui-avatar-t${avatarToneIndex('x')}`);
        expect(el.getAttribute('role')).toBe('img');
        expect(el.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    });

    // v3 w2 repair, review finding 2: the initial is one whole character as the eye sees it.
    it('takes the initial of a person as a whole emoji sequence, a flag included', () => {
        expect(avatarInitial('🇨🇳中国区')).toBe('🇨🇳');
        expect(avatarInitial('👩🏽‍💻开发')).toBe('👩🏽‍💻');
        expect(avatarInitial('❤️客服')).toBe('❤️');
        expect(avatarInitial('[E2E] 👨‍👩‍👧‍👦家庭')).toBe('👨‍👩‍👧‍👦');
    });

    // v3 w2 repair, review finding 9: a solid shape has a fill and no outline, or it is heavier than the others.
    it('draws every solid shape with fill and no stroke, six of the twelve', () => {
        const idFor = new Map<string, string>();
        for (let i = 0; idFor.size < 12 && i < 2000; i += 1) {
            const id = `agent-${i}`;
            if (!idFor.has(avatarGlyph(id))) idFor.set(avatarGlyph(id), id);
        }
        expect(idFor.size).toBe(12);
        const solid: string[] = [];
        for (const [glyph, id] of idFor) {
            const { container, unmount } = render(<Avatar id={id} name="x" />);
            const filled = Array.from(container.querySelectorAll('svg [fill="currentColor"]'));
            if (filled.length > 0) solid.push(glyph);
            for (const node of filled) expect(node.getAttribute('stroke'), `${glyph} is solid, so it has no outline`).toBe('none');
            unmount();
        }
        expect(solid.sort()).toEqual(['bars', 'bookmark', 'diamond', 'grid', 'spark', 'zap']);
    });
});
