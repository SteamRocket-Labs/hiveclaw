// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
    readShowProcessDetail,
    saveShowProcessDetail,
    useShowProcessDetail,
} from './processDetailPreference';

function Probe() {
    return <span>{useShowProcessDetail() ? 'on' : 'off'}</span>;
}

describe('processDetailPreference', () => {
    afterEach(() => localStorage.clear());

    it('is off by default', () => {
        expect(readShowProcessDetail()).toBe(false);
    });

    it('remembers the choice and re-renders readers', () => {
        render(<Probe />);
        expect(screen.getByText('off')).toBeTruthy();
        act(() => saveShowProcessDetail(true));
        expect(screen.getByText('on')).toBeTruthy();
        expect(readShowProcessDetail()).toBe(true);
        act(() => saveShowProcessDetail(false));
        expect(screen.getByText('off')).toBeTruthy();
        expect(localStorage.getItem('hc.showProcessDetail')).toBeNull();
    });
});
