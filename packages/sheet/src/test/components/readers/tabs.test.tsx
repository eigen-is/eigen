// The tab strip reads the book: a tab per sheet in tab order, named and colored as the book holds it, a hidden sheet's
// tab hidden, and All sheets listing the shown sheets with their colors. Its scroll buttons show once the tabs overflow
// the strip, measured again whenever the strip or a tab changes size, an added one included but not on an edit of a
// cell, a scroll off the start fades the left edge in, and its count and sum read the selection.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();
// A resize reaches only the observers watching that element, so a tab nobody observes changes nothing.
const watchers = new Map<Element, Set<TargetResizeObserver>>();
class TargetResizeObserver {
    private readonly callback: ResizeObserverCallback;
    public constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
    }
    public observe(target: Element) {
        watchers.set(target, (watchers.get(target) ?? new Set()).add(this));
    }
    public unobserve(target: Element) {
        watchers.get(target)?.delete(this);
    }
    public disconnect() {
        for (const observers of watchers.values()) observers.delete(this);
    }
    public fire() {
        this.callback([], this);
    }
}
globalThis.ResizeObserver = TargetResizeObserver;
const resize = (target: Element) => {
    for (const observer of watchers.get(target) ?? []) observer.fire();
};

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

test('a tab follows its sheet to its new place, name and color', async () => {
    const dialog = await openTabs(bookParams(workbookOf({ id: 's1', name: 'First' }, { id: 's2', name: 'Last' })));
    await dialog.setContext((ctx) => {
        ctx.book = bookParams(
            workbookOf({ id: 's2', name: 'Last' }, { id: 's1', name: 'Renamed', fields: { color: '#00ff00' } }),
        ).book;
    });
    expect(tabs().map((tab) => tab.textContent)).toEqual(['Last', 'Renamed']);
    const color = (tab: HTMLElement) =>
        tab.querySelector<HTMLElement>('[aria-hidden="true"][style]')?.style.backgroundColor;
    expect(tabs().map(color)).toEqual([undefined, '#00ff00']);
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

// The strip, its tabs 500 wide inside 200 from the next measure on.
function narrowStrip() {
    const strip = tabs()[0].parentElement;
    if (!strip) throw new Error('no strip');
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 500 });
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 200 });
    return strip;
}

// The strip, measured too narrow after its last tab grew.
async function overflowing() {
    await openTabs();
    const strip = narrowStrip();
    await act(async () => resize(tabs()[2]));
    return strip;
}

test('the scroll buttons show once a tab grows the tabs wider than the strip', async () => {
    await openTabs();
    expect(document.querySelector('button[aria-label="Scroll tabs right"]')).toBeNull();
    await overflowing();
    expect(document.querySelector('button[aria-label="Scroll tabs right"]')).not.toBeNull();
});

// The strip's observers before and after the book became one of these sheets.
async function rebooked(...specs: Parameters<typeof workbookOf>) {
    const dialog = await openTabs(bookParams(workbookOf({ cells: { A1: false } }, {})));
    const observers = () => [...(watchers.get(narrowStrip()) ?? [])];
    const before = observers();
    await dialog.setContext((ctx) => {
        ctx.book = bookParams(workbookOf(...specs)).book;
    });
    return { before, after: observers() };
}

test('an edit of a cell keeps the observer, as a new one measures at once on every edit', async () => {
    const { before, after } = await rebooked({ cells: { A1: true } }, {});
    expect(before.length).toBe(1);
    expect(after.length).toBe(1);
    expect(after[0] === before[0]).toBe(true);
});

test('the scroll buttons show once an added tab makes the tabs wider than the strip', async () => {
    await rebooked({}, {}, {});
    expect(tabs().length).toBe(3);
    await act(async () => resize(tabs()[2]));
    expect(document.querySelector('button[aria-label="Scroll tabs right"]')).not.toBeNull();
});

test('the first scroll right from the start fades the left edge in', async () => {
    const strip = await overflowing();
    strip.scrollBy = () => {};
    expect(document.querySelector('.bg-gradient-to-r')).toBeNull();
    await act(async () => document.querySelector<HTMLElement>('button[aria-label="Scroll tabs right"]')?.click());
    expect(document.querySelector('.bg-gradient-to-r')).not.toBeNull();
});

test('New sheet applies one blank tab, named past the tabs there are', async () => {
    const dialog = await openTabs();
    await act(async () => document.querySelector<HTMLElement>('button[aria-label="New sheet"]')?.click());
    const [[op]] = dialog.applied();
    expect(op?.kind === 'sheet' && 'add' in op && op.add.map(({ fields }) => fields.name)).toEqual([
        `Sheet${dialog.context().book.sheets().length + 1}`,
    ]);
    expect(dialog.context().warning).toBeUndefined();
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
