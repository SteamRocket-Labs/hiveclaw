// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Avatar, CountBadge, Switch, Tabs, avatarInitial, avatarToneIndex } from './index';

afterEach(cleanup);

describe('Avatar', () => {
    it('derives a stable tone t1..t6 from the id and shows the first character of the name', () => {
        const a = avatarToneIndex('agent-周报助手');
        expect(a).toBeGreaterThanOrEqual(1);
        expect(a).toBeLessThanOrEqual(6);
        expect(avatarToneIndex('agent-周报助手')).toBe(a);
        const seen = new Set(Array.from({ length: 60 }, (_, i) => avatarToneIndex(`agent-${i}`)));
        expect(seen.size).toBe(6);
        expect(avatarInitial('周报助手')).toBe('周');
        expect(avatarInitial('  data')).toBe('D');
        expect(avatarInitial('')).toBe('?');
    });

    it('renders the ink variant, sizes, and exposes a name only when asked', () => {
        const { container, rerender } = render(<Avatar id="x" name="我的助理" tone="ink" size="lg" />);
        const el = container.firstElementChild!;
        expect(el.className).toBe('ui-avatar ui-avatar-lg ui-avatar-ink');
        // v3 w2: the ink avatar is the solid hexagon, not the first character of the name.
        expect(el.textContent).toBe('');
        expect(el.getAttribute('data-glyph')).toBe('hex');
        expect(el.getAttribute('aria-hidden')).toBe('true');
        rerender(<Avatar id="x" name="周报助手" aria-label="周报助手" />);
        expect(screen.getByRole('img', { name: '周报助手' }).className).toBe(`ui-avatar ui-avatar-t${avatarToneIndex('x')}`);
    });
});

describe('CountBadge', () => {
    it('renders nothing for zero, the number for pending items, and 99+ above the cap', () => {
        const { container, rerender } = render(<CountBadge count={0} />);
        expect(container.firstChild).toBeNull();
        rerender(<CountBadge count={3} />);
        expect(container.textContent).toBe('3');
        rerender(<CountBadge count={140} />);
        expect(container.textContent).toBe('99+');
    });
});

describe('Switch', () => {
    it('is a role=switch that reports the next value and honours disabled', () => {
        const onChange = vi.fn();
        const { rerender } = render(<Switch checked={false} onChange={onChange} aria-label="Notify me" />);
        const sw = screen.getByRole('switch', { name: 'Notify me' });
        expect(sw.getAttribute('aria-checked')).toBe('false');
        fireEvent.click(sw);
        expect(onChange).toHaveBeenCalledWith(true);
        rerender(<Switch checked onChange={onChange} aria-label="Notify me" disabled />);
        expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
        fireEvent.click(screen.getByRole('switch'));
        expect(onChange).toHaveBeenCalledTimes(1);
    });
});

describe('Tabs', () => {
    function Harness() {
        const [value, setValue] = useState<'a' | 'b' | 'c'>('a');
        return (
            <Tabs
                aria-label="Sections"
                value={value}
                onChange={setValue}
                items={[
                    { value: 'a', label: 'Alpha' },
                    { value: 'b', label: 'Beta', count: 2 },
                    { value: 'c', label: 'Gamma', disabled: true },
                ]}
            >
                panel for {value}
            </Tabs>
        );
    }

    it('wires tablist, tab and tabpanel and moves with the arrow keys, skipping disabled tabs', () => {
        render(<Harness />);
        expect(screen.getByRole('tablist', { name: 'Sections' })).toBeTruthy();
        const alpha = screen.getByRole('tab', { name: 'Alpha' });
        const beta = screen.getByRole('tab', { name: /Beta/ });
        expect(alpha.getAttribute('aria-selected')).toBe('true');
        expect(alpha.getAttribute('tabindex')).toBe('0');
        expect(beta.getAttribute('tabindex')).toBe('-1');
        const panel = screen.getByRole('tabpanel');
        expect(panel.getAttribute('aria-labelledby')).toBe(alpha.id);
        expect(alpha.getAttribute('aria-controls')).toBe(panel.id);
        expect(panel.textContent).toBe('panel for a');

        fireEvent.keyDown(alpha, { key: 'ArrowRight' });
        expect(beta.getAttribute('aria-selected')).toBe('true');
        expect(document.activeElement).toBe(beta);
        expect(screen.getByRole('tabpanel').textContent).toBe('panel for b');
        expect(beta.textContent).toContain('2');

        fireEvent.keyDown(beta, { key: 'ArrowRight' });
        expect(alpha.getAttribute('aria-selected')).toBe('true');
        fireEvent.keyDown(alpha, { key: 'End' });
        expect(beta.getAttribute('aria-selected')).toBe('true');
        fireEvent.keyDown(beta, { key: 'Home' });
        expect(alpha.getAttribute('aria-selected')).toBe('true');
    });
});
