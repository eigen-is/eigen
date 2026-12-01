// The tab strip reads the book: a tab per sheet in tab order, named and colored as the book holds it, a hidden sheet's
// tab hidden, and All sheets listing the shown sheets with their colors. Its scroll buttons show once the tabs overflow
// the strip, measured again whenever the strip or a tab changes size, and its count and sum read the selection.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

const resizes: (() => void)[] = [];
installHappyDom({ onResizeObserver: (resize) => resizes.push(resize) });

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { SheetTab } = await import('../../../components/SheetTab');
const { workbookOf } = await import('../../book');
const { bookParams } = await import('./book-params');
type SheetsContext = import('../../state/factories/context').SheetsContext;

const openTabs = (params: Partial<SheetsContext> = {}) =>
    renderSheetDialog(
        () => {},
        {
            ...bookParams(
                workbookOf(
                    { name: 'First', fields: { color: '#ff0000' } },
                    { name: 'Gone', fields: { hide: 1 } },
                    { name: 'Last' },
                ),
            ),
            allowEdit: true,
            ...params,
        },
        () => createElement(SheetTab),
    );

const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="button"]')];

test('a tab per sheet in tab order, with its name, its color and a hidden one hidden', async () => {
    await openTabs();
    expect(tabs().map((tab) => tab.textContent)).toEqual(['First', 'Gone', 'Last']);
    expect(tabs().map((tab) => tab.classList.contains('hidden'))).toEqual([false, true, false]);
    expect(tabs()[0].querySelector<HTMLElement>('[aria-hidden="true"][style]')?.style.backgroundColor).toBe('#ff0000');
    expect(tabs()[2].querySelector('[style]')).toBeNull();
    expect(tabs()[0].getAttribute('aria-current')).toBe('true');
});

test('All sheets lists the shown sheets, each with its color', async () => {
    await openTabs();
    const all = document.querySelector<HTMLElement>('button[aria-label="All sheets"]');
    await act(async () => {
        all?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    const rows = [...document.querySelectorAll('[role="menuitemradio"]')];
    expect(rows.map((row) => row.textContent)).toEqual(['First', 'Last']);
    expect(rows[0].querySelector<HTMLElement>('[style]')?.style.backgroundColor).toBe('#ff0000');
});

test('the scroll buttons show once the strip measures the tabs wider than itself', async () => {
    await openTabs();
    const strip = tabs()[0].parentElement;
    if (!strip) throw new Error('no strip');
    expect(document.querySelector('button[aria-label="Scroll tabs right"]')).toBeNull();
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 500 });
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 200 });
    await act(async () => {
        for (const resize of resizes) resize();
    });
    expect(document.querySelector('button[aria-label="Scroll tabs right"]')).not.toBeNull();
});

test('New sheet says adding a sheet is not available yet', async () => {
    const dialog = await openTabs();
    await act(async () => document.querySelector<HTMLElement>('button[aria-label="New sheet"]')?.click());
    expect(dialog.context().warning).toBe('Adding a sheet is not available yet.');
});

const stats = () => document.querySelector('.ml-auto')?.textContent ?? '';
// The tabs with A1:A3 selected, or B1:B3 with `column` 1.
const selecting = (cells: Record<string, string | number>, column = 0) =>
    openTabs({
        ...bookParams(workbookOf({ cells })),
        selections: [{ row: [0, 2], column: [column, column], row_focus: 0, column_focus: column }],
    });

test('the selection shows its count, and the sum, average, max and min of its numbers', async () => {
    await selecting({ A1: 1, A2: 2, A3: 'x' });
    expect(stats()).toBe('Count: 3·Sum: 3.00·Average: 1.50·Max: 2.00·Min: 1.00');
});

test('a selection of text shows its count alone', async () => {
    await selecting({ A1: 'x' });
    expect(stats()).toBe('Count: 1');
});

test('a selection of empty cells shows no stats', async () => {
    await selecting({ A1: 'x' }, 1);
    expect(stats()).toBe('');
});
