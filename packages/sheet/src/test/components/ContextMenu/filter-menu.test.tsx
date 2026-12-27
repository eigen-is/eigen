// The filter menu a filtered column's header button opens: its footer says Apply, which hides the rows whose values or
// colors were unticked, where they stand at Apply, and closes the menu, and Cancel closes it with the filter as it was.
// Its sort rows sort the rows under the header by the column, and Clear filter takes the filter away and closes it.

import { expect, test } from 'bun:test';
import { field } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { FilterMenu } = await import('../../../components/ContextMenu/FilterMenu');
const { applyOps } = await import('../../../engine/book/apply-ops');
const { workbookOf } = await import('../../book');
const { bookContext } = await import('../../state/factories/book-context');
type SheetSpec = import('../../book').SheetSpec;
type Op = import('@workspace/lib/sheets/ops').Op;
type Span = import('@workspace/lib/sheets/ops').Span;

// A1:A4 under a filter, with its menu open on column A.
const FRUIT: SheetSpec = {
    cells: { A1: 'Fruit', A2: 'apple', A3: 'pear', A4: 'fig' },
    records: { filter: { f: { rect: [0, 0, 3, 0] } } },
};

const openFilterMenu = async (spec: SheetSpec = FRUIT) => {
    const workbook = workbookOf(spec);
    const { book, currentSheetId, visibledatarow, visibledatacolumn } = bookContext(workbook);
    const menu = await renderSheetDialog(
        () => {},
        {
            sheets: [],
            book,
            currentSheetId,
            visibledatarow,
            visibledatacolumn,
            filterContextMenu: { x: 0, y: 0, col: 0 },
        },
        () => createElement(FilterMenu),
    );
    // A peer's row inserted above `row`, landed on the book while the menu stays open.
    const peerInsertsRow = (row: number) =>
        applyOps(workbook, [{ kind: 'lines', sheet: currentSheetId, rows: true, insert: true, spans: [[row, row]] }]);
    return { ...menu, peerInsertsRow };
};

const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[data-slot="popover-content"] button')].find(
        (b) => b.textContent === label,
    );
const untick = (text: string) =>
    act(async () =>
        [...document.querySelectorAll('[data-slot="popover-content"] label')]
            .find((label) => label.textContent?.startsWith(text))
            ?.querySelector<HTMLElement>('[role="checkbox"]')
            ?.click(),
    );
const filtered = (rows: Span[]): Op[][] => [
    [
        {
            kind: 'record',
            sheet: 's1',
            type: 'filterColumn',
            id: expect.any(String),
            set: { filter: 'f', column: 0, rows },
            whole: 1,
        },
    ],
];

test('Cancel closes the menu and filters nothing', async () => {
    const menu = await openFilterMenu();
    await act(async () => button('Cancel')?.click());
    expect(menu.applied()).toEqual([]);
    expect(menu.context().filterContextMenu).toBeUndefined();
});

test('Apply hides the rows of the unticked values on its column and closes the menu', async () => {
    const menu = await openFilterMenu();
    await untick('pear');
    await act(async () => button('Apply')?.click());
    expect(menu.applied()).toEqual(filtered([[2, 2]]));
    expect(menu.context().filterContextMenu).toBeUndefined();
});

test('Apply hides an unticked value where it stands then, after a peer inserts a row above it', async () => {
    const menu = await openFilterMenu();
    await untick('pear');
    menu.peerInsertsRow(1);
    await act(async () => button('Apply')?.click());
    expect(menu.applied()).toEqual(filtered([[3, 3]]));
});

test('Apply of a color hides its rows where they stand then, after a peer inserts a row above them', async () => {
    const menu = await openFilterMenu({ ...FRUIT, looks: [['A3', { bg: '#ff0000' }]] });
    await act(async () => button('Filter by color')?.click());
    const red = [...document.querySelectorAll('[data-slot="popover-content"] label')].find((label) =>
        label.querySelector<HTMLElement>('span')?.getAttribute('style')?.includes('#ff0000'),
    );
    await act(async () => red?.querySelector<HTMLElement>('[role="checkbox"]')?.click());
    menu.peerInsertsRow(1);
    const apply = [...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === 'Apply');
    await act(async () => apply.at(-1)?.click());
    expect(menu.applied()).toEqual(filtered([[3, 3]]));
});

test('Apply of an unticked date hides its row where it stands then, after a peer inserts a row above it', async () => {
    const menu = await openFilterMenu({
        cells: { A1: 'Day', A2: 'pear', A3: 45_000 },
        looks: [['A3', { fa: 'yyyy-mm-dd' }]],
        records: { filter: { f: { rect: [0, 0, 2, 0] } } },
    });
    await act(async () => field('2023').click());
    menu.peerInsertsRow(1);
    await act(async () => button('Apply')?.click());
    expect(menu.applied()).toEqual(filtered([[3, 3]]));
});

test("Apply of a saved condition hides the rows under the header that fail it, never the header's", async () => {
    const condition = { name: 'textContains', values: ['e'] };
    const menu = await openFilterMenu({
        ...FRUIT,
        records: { ...FRUIT.records, filterColumn: { k: { filter: 'f', column: 0, rows: [[3, 3]], condition } } },
    });
    await act(async () => button('Apply')?.click());
    expect(menu.applied()).toEqual([
        [
            {
                kind: 'record',
                sheet: 's1',
                type: 'filterColumn',
                id: 'k',
                set: { filter: 'f', column: 0, rows: [[3, 3]], condition },
                whole: 1,
            },
        ],
    ]);
});

test('a sort sorts the rows below the header by its column', async () => {
    const menu = await openFilterMenu();
    await act(async () => button('Descending sort')?.click());
    expect(menu.derived()).toEqual([
        { kind: 'sort', sheet: 's1', rect: [1, 0, 3, 0], keys: [{ column: 0, ascending: false }] },
    ]);
});

test('Clear filter takes the filter away and closes the menu', async () => {
    const menu = await openFilterMenu();
    await act(async () => button('Clear filter')?.click());
    expect(menu.applied()).toEqual([[{ kind: 'record', sheet: 's1', type: 'filter', id: 'f' }]]);
    expect(menu.context().filterContextMenu).toBeUndefined();
});

test.each([
    [{ name: 'textContains', values: ['e'] }, { Value: 'e' }],
    [
        { name: 'between', values: ['1', '9'] },
        { 'Value 1': '1', 'Value 2': '9' },
    ],
])('the condition select, its value boxes and the search box have names: %j', async (condition, boxes) => {
    await openFilterMenu({
        ...FRUIT,
        records: { ...FRUIT.records, filterColumn: { k: { filter: 'f', column: 0, rows: [], condition } } },
    });
    expect(field('Condition').getAttribute('role')).toBe('combobox');
    expect(field('Filter by values')).toBeInstanceOf(HTMLInputElement);
    const shown = [...document.querySelectorAll('input[placeholder="Enter filter value"]')].map((box) =>
        box instanceof HTMLInputElement ? [box.getAttribute('aria-label'), box.value] : [],
    );
    expect(Object.fromEntries(shown)).toEqual(boxes);
});

test('a year folds and unfolds from its toggle button, which says whether it is open', async () => {
    await openFilterMenu({
        cells: { A1: 'Day', A2: 'pear', A3: 45_000 },
        looks: [['A3', { fa: 'yyyy-mm-dd' }]],
        records: { filter: { f: { rect: [0, 0, 2, 0] } } },
    });
    const toggle = (name: string) =>
        document.querySelector<HTMLButtonElement>(`[data-slot="popover-content"] button[aria-label="Toggle ${name}"]`);
    const menuText = () => document.querySelector('[data-slot="popover-content"]')?.textContent ?? '';
    expect(toggle('2023')?.getAttribute('aria-expanded')).toBe('true');
    expect(menuText()).toContain('March');
    await act(async () => toggle('2023')?.click());
    expect(toggle('2023')?.getAttribute('aria-expanded')).toBe('false');
    expect(menuText()).not.toContain('March');
    await act(async () => toggle('2023')?.click());
    expect(toggle('2023')?.getAttribute('aria-expanded')).toBe('true');
    expect(menuText()).toContain('March');
});
