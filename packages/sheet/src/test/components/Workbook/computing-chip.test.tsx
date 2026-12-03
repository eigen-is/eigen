// The chip that says the workbook still computes: its status region is in the page from the start, so a screen reader
// hears the text when it appears, and the chip shows only once the work has lasted a second, and goes when it ends.

import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { ComputingChip } = await import('../../../components/Workbook/computing-chip');

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

const region = () => document.querySelectorAll('[role="status"]');

test('the status region stays mounted, and the chip shows after a second of computing and goes when it ends', async () => {
    const { setContext } = await renderSheetDialog(
        () => {},
        { computing: true },
        () => createElement(ComputingChip),
    );
    expect(region()).toHaveLength(1);
    expect(region()[0].textContent).toBe('');
    await act(async () => void jest.advanceTimersByTime(999));
    expect(region()[0].textContent).toBe('');
    await act(async () => void jest.advanceTimersByTime(1));
    const [shown] = region();
    expect(shown.textContent).toContain('Calculating…');
    expect(shown.querySelector('svg[aria-label="Loading"]')).not.toBeNull();
    await setContext((ctx) => {
        ctx.computing = false;
    });
    expect(region()).toHaveLength(1);
    expect(region()[0]).toBe(shown);
    expect(shown.textContent).toBe('');
});
