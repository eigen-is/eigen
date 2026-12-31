// The filter menu a filtered column's header button opens: what Apply hides after ticks on values, dates and colors, also
// when a peer moved the rows meanwhile, what its search, links, sorts and Clear filter do, and where the focus goes as
// it closes.

import { expect, jest, test } from 'bun:test';
import { eigenColor } from '@workspace/lib/constants/colors';
import { field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { nextTask } from '@workspace/ui/test/pointer-press';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { FilterMenu } = await import('../../../components/ContextMenu/FilterMenu');
const { applyOps } = await import('../../../engine/book/apply-ops');
const { workbookOf } = await import('../../book');
const { answeredLater, bookContext } = await import('../../state/factories/book-context');
const { SLOW_RULE_FILTER } = await import('../../../state/modules/filter-menu');
type Workbook = import('../../../engine/book/workbook').Workbook;
type Context = import('../../../state').Context;
type SheetSpec = import('../../book').SheetSpec;
type Op = import('@workspace/lib/sheets/ops').Op;
type Span = import('@workspace/lib/sheets/ops').Span;

// A1:A4 under a filter, with its menu open on column A.
const FRUIT: SheetSpec = {
    cells: { A1: 'Fruit', A2: 'apple', A3: 'pear', A4: 'fig' },
    records: { filter: { f: { rect: [0, 0, 3, 0] } } },
};

// A text and 15 March 2023 under a filter on A1:A3.
const DAYS: SheetSpec = {
    cells: { A1: 'Day', A2: 'pear', A3: 45_000 },
    looks: [['A3', { fa: 'yyyy-mm-dd' }]],
    records: { filter: { f: { rect: [0, 0, 2, 0] } } },
};

// 15 March, 16 March and 24 April (twice) 2023 and 27 July 2024 beside a text and a number, under a filter on A1:A8.
const SEARCHED: SheetSpec = {
    cells: { A1: 'Day', A2: 45_000, A3: 45_001, A4: 45_040, A5: 45_040, A6: 45_500, A7: 'Plan 2023-04', A8: 16 },
    looks: [['A2:A6', { fa: 'yyyy-mm-dd' }]],
    records: { filter: { f: { rect: [0, 0, 7, 0] } } },
};

// The fills of A2, A4 and A6 are yellow, and the filter by color left only them in view.
const YELLOW: SheetSpec = {
    cells: { A1: 'Fruit', A2: 'apple', A3: 'apple', A4: 'pear', A5: 'plum', A6: 'fig', A7: 'pear' },
    looks: [
        ['A2', { bg: '#ffff00' }],
        ['A4', { bg: '#ffff00' }],
        ['A6', { bg: '#ffff00' }],
    ],
    records: {
        filter: { f: { rect: [0, 0, 6, 0] } },
        filterColumn: {
            k: {
                filter: 'f',
                column: 0,
                rows: [
                    [2, 2],
                    [4, 4],
                    [6, 6],
                ],
            },
        },
    },
};

const openFilterMenu = async (spec: SheetSpec = FRUIT, extra?: (workbook: Workbook) => Partial<Context>) => {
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
            ...extra?.(workbook),
        },
        () => createElement(FilterMenu),
    );
    // A peer's edits, landed on the book while the menu stays open.
    const peerInsertsRow = (row: number) =>
        applyOps(workbook, [{ kind: 'lines', sheet: currentSheetId, rows: true, insert: true, spans: [[row, row]] }]);
    const peerTypes = (row: number, value: string) =>
        applyOps(workbook, [{ kind: 'input', sheet: currentSheetId, cells: [[row, 0, { v: value }]] }]);
    // The version of the book the grid draws after a peer's edit.
    const drawAgain = () =>
        menu.setContext((ctx) => {
            ctx.book = bookContext(workbook).book;
        });
    // The menu on a column, over the book with every batch the menu wrote landed.
    const openOn = (col: number) =>
        menu.setContext((ctx) => {
            for (const ops of menu.applied()) applyOps(workbook, ops);
            ctx.book = bookContext(workbook).book;
            ctx.filterContextMenu = { x: 0, y: 0, col };
        });
    return { ...menu, peerInsertsRow, peerTypes, drawAgain, openOn };
};

const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[data-slot="popover-content"] button')].find(
        (b) => b.textContent === label,
    );
const labels = () => [...document.querySelectorAll('[data-slot="popover-content"] label')];
const boxIn = (label: Element | undefined) => label?.querySelector<HTMLElement>('[role="checkbox"]');
const valueBox = (text: string) => boxIn(labels().find((label) => label.textContent?.startsWith(text)));
const colorBoxes = (hex: string) =>
    labels()
        .filter((label) => label.querySelector('span')?.getAttribute('style')?.includes(hex))
        .map(boxIn);
const colorBox = (hex: string) => colorBoxes(hex)[0];
const click = (box: HTMLElement | null | undefined) => act(async () => box?.click());
const openColors = () => click(button('Filter by color'));
// The colors' popover opens last, so its Apply is the last one.
const applyColors = () =>
    click([...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === 'Apply').at(-1));
const ticked = (box: HTMLElement | null | undefined) => box?.getAttribute('aria-checked');
const filtered = (rows: Span[], column = 0): Op[][] => [
    [
        {
            kind: 'record',
            sheet: 's1',
            type: 'filterColumn',
            id: expect.any(String),
            set: { filter: 'f', column, rows },
            whole: 1,
        },
    ],
];

test('Cancel closes the menu and filters nothing', async () => {
    const menu = await openFilterMenu();
    await click(button('Cancel'));
    expect(menu.applied()).toEqual([]);
    expect(menu.context().filterContextMenu).toBeUndefined();
});

test('Apply hides the rows of the unticked values on its column and closes the menu', async () => {
    const menu = await openFilterMenu();
    await click(valueBox('pear'));
    await click(button('Apply'));
    expect(menu.applied()).toEqual(filtered([[2, 2]]));
    expect(menu.context().filterContextMenu).toBeUndefined();
});

test('Apply hides an unticked value where it stands then, after a peer inserts a row above it', async () => {
    const menu = await openFilterMenu();
    await click(valueBox('pear'));
    menu.peerInsertsRow(1);
    await click(button('Apply'));
    expect(menu.applied()).toEqual(filtered([[3, 3]]));
});

test('Apply of a color hides its rows where they stand then, after a peer inserts a row above them', async () => {
    const menu = await openFilterMenu({ ...FRUIT, looks: [['A3', { bg: '#ff0000' }]] });
    await openColors();
    await click(colorBox('#ff0000'));
    menu.peerInsertsRow(1);
    await applyColors();
    expect(menu.applied()).toEqual(filtered([[3, 3]]));
});

test('Apply of the values unchanged keeps the rows a filter by color left, where a peer moved them to', async () => {
    const menu = await openFilterMenu(YELLOW);
    expect(['apple', 'pear', 'plum', 'fig'].map((text) => ticked(valueBox(text)))).toEqual([
        'mixed',
        'mixed',
        'false',
        'true',
    ]);
    menu.peerInsertsRow(3);
    await click(button('Apply'));
    expect(menu.applied()).toEqual(
        filtered([
            [2, 2],
            [5, 5],
            [7, 7],
        ]),
    );
});

test('a click ticks a partly ticked value, and Check all takes the filter off the column', async () => {
    const menu = await openFilterMenu(YELLOW);
    await click(valueBox('pear'));
    expect(ticked(valueBox('pear'))).toBe('true');
    await click(button('Check all'));
    await click(button('Apply'));
    expect(menu.applied()).toEqual([[{ kind: 'record', sheet: 's1', type: 'filterColumn', id: 'k' }]]);
});

test('Inverse ticks a partly ticked value', async () => {
    const menu = await openFilterMenu(YELLOW);
    await click(button('Inverse'));
    await click(button('Apply'));
    expect(menu.applied()).toEqual(filtered([[5, 5]]));
});

test('Apply of the colors unchanged keeps the rows a filter by values hid', async () => {
    const plum = { k: { filter: 'f', column: 0, rows: [[4, 4]] satisfies Span[] } };
    const menu = await openFilterMenu({ ...YELLOW, records: { ...YELLOW.records, filterColumn: plum } });
    await openColors();
    expect(ticked(colorBox('#ffffff'))).toBe('mixed');
    await applyColors();
    expect(menu.applied()).toEqual(filtered([[4, 4]]));
});

test("a color hides none of the rows another column hides, so that column's unchanged Apply keeps its filter", async () => {
    const menu = await openFilterMenu({
        cells: { A1: 'Fruit', A2: 'apple', A3: 'pear', A4: 'fig' },
        looks: [['B2:B3', { bg: '#ff0000' }]],
        records: {
            filter: { f: { rect: [0, 0, 3, 1] } },
            filterColumn: { a: { filter: 'f', column: 0, rows: [[1, 1]] } },
        },
    });
    await menu.openOn(1);
    await openColors();
    await click(colorBox('#ff0000'));
    await applyColors();
    await menu.openOn(0);
    await click(button('Apply'));
    expect(menu.applied()).toEqual([...filtered([[2, 2]], 1), ...filtered([[1, 1]])]);
});

test('a tick made on one column does not reach the next one the menu opens on', async () => {
    const menu = await openFilterMenu({
        cells: { A1: 'Fruit', A2: 'pear', A3: 'fig', B1: 'Other', B2: 'fig', B3: 'pear' },
        records: { filter: { f: { rect: [0, 0, 2, 1] } } },
    });
    await click(valueBox('pear'));
    await menu.openOn(1);
    expect(ticked(valueBox('pear'))).toBe('true');
    await click(valueBox('fig'));
    await click(button('Apply'));
    expect(menu.applied()).toEqual(filtered([[1, 1]], 1));
});

test('ticking the fill of a hidden cell shows it, though its text color stays unticked', async () => {
    const menu = await openFilterMenu({
        ...FRUIT,
        looks: [['A3', { bg: '#ff0000', fc: '#880000' }]],
        records: { ...FRUIT.records, filterColumn: { k: { filter: 'f', column: 0, rows: [[2, 2]] } } },
    });
    await openColors();
    await click(colorBox('#ff0000'));
    expect(ticked(colorBox('#880000'))).toBe('false');
    await applyColors();
    expect(menu.applied()).toEqual([[{ kind: 'record', sheet: 's1', type: 'filterColumn', id: 'k' }]]);
});

test('unticking a text color hides its rows, and leaves the fill of the same color ticked', async () => {
    const menu = await openFilterMenu({
        ...FRUIT,
        looks: [
            ['A2', { fc: '#ff0000' }],
            ['A3', { bg: '#ff0000' }],
        ],
    });
    await openColors();
    const [, text] = colorBoxes('#ff0000');
    await click(text);
    expect(colorBoxes('#ff0000').map(ticked)).toEqual(['true', 'false']);
    await applyColors();
    expect(menu.applied()).toEqual(filtered([[1, 1]]));
});

test('a color box is named as the color picker names its color, and any other color by its hex', async () => {
    await openFilterMenu({
        ...FRUIT,
        looks: [
            ['A2', { bg: eigenColor('red', 500) }],
            ['A3', { bg: '#123456' }],
            ['A4', { fc: eigenColor('orange', 300) }],
        ],
    });
    await openColors();
    // The colors' popover opens last.
    const boxes = [...document.querySelectorAll('[data-slot="popover-content"]')]
        .at(-1)
        ?.querySelectorAll('[role="checkbox"]');
    const names = [...(boxes ?? [])].map((box) => box.getAttribute('aria-label'));
    expect(names).toEqual(['red-500', '#123456', '#ffffff', '#000000', 'orange-300']);
});

test("a color's tick stays as a peer's edit has the colors read again", async () => {
    const menu = await openFilterMenu({ ...FRUIT, looks: [['A3', { bg: '#ff0000' }]] });
    await openColors();
    await click(colorBox('#ff0000'));
    menu.peerTypes(3, 'plum');
    await menu.drawAgain();
    expect(ticked(colorBox('#ff0000'))).toBe('false');
    await applyColors();
    expect(menu.applied()).toEqual(filtered([[2, 2]]));
});

test('Apply while a rule still works out the colors leaves the filter as it is and says why', async () => {
    const menu = await openFilterMenu(
        {
            cells: { A1: 'n', A2: 1, A3: 0, A4: 1 },
            records: {
                filter: { f: { rect: [0, 0, 3, 0] } },
                filterColumn: { k: { filter: 'f', column: 0, rows: [[2, 2]] } },
                conditionalFormat: {
                    r: {
                        type: 'default',
                        order: 'a0',
                        look: { bg: '#ff0000' },
                        conditionName: 'formula',
                        conditionValue: ['=RC>0'],
                        ranges: [[0, 0, 3, 0]],
                    },
                },
            },
        },
        (workbook) => ({ rules: answeredLater(workbook) }),
    );
    await nextTask();
    await menu.setContext((ctx) => {
        ctx.rules = ctx.rules.next();
    });
    await openColors();
    await click(colorBox('#ff0000'));
    // A value changed, and the rule's answers for it are still on their way.
    menu.context().rules.forget([['s1', [2, 0, 2, 0]]]);
    await applyColors();
    expect(menu.applied()).toEqual([]);
    expect(menu.context().warning).toBe(SLOW_RULE_FILTER);
    expect(menu.context().filterContextMenu).toBeUndefined();
});

test('Apply of an unticked date hides its row where it stands then, after a peer inserts a row above it', async () => {
    const menu = await openFilterMenu(DAYS);
    await click(field('2023'));
    menu.peerInsertsRow(1);
    await click(button('Apply'));
    expect(menu.applied()).toEqual(filtered([[3, 3]]));
});

test("Apply of a saved condition hides the rows under the header that fail it, never the header's", async () => {
    const condition = { name: 'textContains', values: ['e'] };
    const menu = await openFilterMenu({
        ...FRUIT,
        records: { ...FRUIT.records, filterColumn: { k: { filter: 'f', column: 0, rows: [[3, 3]], condition } } },
    });
    await click(button('Apply'));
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
    await click(button('Descending sort'));
    expect(menu.derived()).toEqual([
        { kind: 'sort', sheet: 's1', rect: [1, 0, 3, 0], keys: [{ column: 0, ascending: false }] },
    ]);
});

test('Clear filter takes the filter away and closes the menu', async () => {
    const menu = await openFilterMenu();
    await click(button('Clear filter'));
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

// Types a search and waits until the list shows it. What `meanwhile` does comes before that.
const search = async (text: string, meanwhile?: () => Promise<unknown>) => {
    jest.useFakeTimers();
    try {
        await type('Filter by values', text);
        await meanwhile?.();
        await act(async () => void jest.advanceTimersByTime(300));
    } finally {
        jest.useRealTimers();
    }
};
// The names of the boxes in the list, all of them or those of one tick.
const listed = (tick?: 'true' | 'false' | 'mixed') =>
    [...document.querySelectorAll('[data-slot="popover-content"] [role="checkbox"]')].flatMap((box) =>
        tick && box.getAttribute('aria-checked') !== tick ? [] : [box.nextElementSibling?.textContent],
    );

test('a tick on a year under a search takes only the days found, and Apply the days it left out too', async () => {
    const all = ['2023', 'March', '15', '16', 'April', '24', '2024', 'July', '27', 'Plan 2023-04', '16'];
    const menu = await openFilterMenu(SEARCHED);
    expect(listed()).toEqual(all);
    await click(field('27'));
    await search('2023-04');
    expect(listed()).toEqual(['2023', 'April', '24', 'Plan 2023-04']);
    expect(field('2023').parentElement?.textContent).toBe('2023(2)');
    await click(field('2023'));
    expect(listed('false')).toEqual(['2023', 'April', '24']);
    await search('');
    expect(listed()).toEqual(all);
    expect(listed('mixed')).toEqual(['2023']);
    expect(listed('false')).toEqual(['April', '24', '2024', 'July', '27']);
    await search('2023-04');
    await click(button('Apply'));
    expect(menu.applied()).toEqual(filtered([[3, 5]]));
});

test.each([
    ['Check all', [], ['15']],
    ['Clear', ['2023', 'April', '24', 'Plan 2023-04'], ['15', 'April', '24', 'Plan 2023-04']],
    ['Inverse', ['Plan 2023-04'], ['15', 'Plan 2023-04']],
])('%s under a search changes the values and days found and leaves the others', async (label, found, all) => {
    await openFilterMenu(SEARCHED);
    await click(field('15'));
    await click(field('24'));
    await search('2023-04');
    await click(button(label));
    expect(listed('false')).toEqual(found);
    await search('');
    expect(listed('false')).toEqual(all);
});

test.each([
    ['Check all', ['15']],
    ['Clear', ['15', 'April', '24', 'Plan 2023-04']],
    ['Inverse', ['15', 'Plan 2023-04']],
])('%s right after typing changes what the typed text finds, before the list shows it', async (label, all) => {
    await openFilterMenu(SEARCHED);
    await click(field('15'));
    await click(field('24'));
    await search('2023-04', () => click(button(label)));
    await search('');
    expect(listed('false')).toEqual(all);
});

test('a folded year stays folded after a search that left it out', async () => {
    await openFilterMenu(SEARCHED);
    await click(field('Toggle 2023'));
    await search('july');
    expect(listed()).toEqual(['2024', 'July', '27']);
    await search('');
    expect(listed()).toEqual(['2023', '2024', 'July', '27', 'Plan 2023-04', '16']);
});

test('a folded year is open again when the menu is closed and opened again', async () => {
    const menu = await openFilterMenu(SEARCHED);
    await click(field('Toggle 2023'));
    await click(button('Cancel'));
    await menu.openOn(0);
    expect(field('Toggle 2023').getAttribute('aria-expanded')).toBe('true');
});

test('a year folds from its row and from its toggle button, which says whether it is open', async () => {
    await openFilterMenu(DAYS);
    const toggle = () => field('Toggle 2023');
    const shown = () => ({
        open: toggle().getAttribute('aria-expanded'),
        march: document.querySelectorAll('[aria-label="March"]').length,
    });
    expect(shown()).toEqual({ open: 'true', march: 1 });
    await click(toggle().parentElement);
    expect(shown()).toEqual({ open: 'false', march: 0 });
    await click(toggle());
    expect(shown()).toEqual({ open: 'true', march: 1 });
});

test('Tab stops at the arrow and the tick box of a year and a month, and only at the tick box of a day', async () => {
    await openFilterMenu(DAYS);
    const row = (name: string) => field(name).parentElement;
    const stops = (name: string) =>
        [row(name), ...(row(name)?.querySelectorAll('*') ?? [])].flatMap((element) =>
            element instanceof HTMLElement && element.tabIndex >= 0 ? [element.getAttribute('aria-label')] : [],
        );
    expect(stops('2023')).toEqual(['Toggle 2023', '2023']);
    expect(stops('March')).toEqual(['Toggle March', 'March']);
    expect(stops('15')).toEqual(['15']);
});

test.each([
    ['Apply', () => click(button('Apply'))],
    ['Cancel', () => click(button('Cancel'))],
    ['Clear filter', () => click(button('Clear filter'))],
    [
        'Escape',
        () =>
            act(async () => {
                document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            }),
    ],
])('%s hands the focus to the grid', async (_, close) => {
    const menu = await openFilterMenu();
    await close();
    await nextTask();
    expect(menu.context().filterContextMenu).toBeUndefined();
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
});

test('what takes the focus as the menu closes keeps it', async () => {
    const menu = await openFilterMenu();
    const other = document.body.appendChild(document.createElement('input'));
    await act(async () => other.focus());
    await nextTask();
    expect(menu.context().filterContextMenu).toBeUndefined();
    expect(document.activeElement === other).toBe(true);
    other.remove();
});
