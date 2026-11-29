// The dialogs read the book they open over: Custom sort names columns by the header row's text, Data validation opens
// on the focus cell's rule, Row height on the rows' shared size, the link dialog lists the book's sheets in tab order,
// Split text asks before it overwrites a value, the custom formats open on the anchor cell's format and value, a list
// ticks the values the cell holds, and the filter menu opens on the column's saved condition and offers no color to
// filter by when a rule is too slow to give them.

import { expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { CustomSort } = await import('../../../components/CustomSort');
const { DataValidation } = await import('../../../components/DataValidation');
const { DropdownList } = await import('../../../components/DataValidation/DropdownList');
const { ResizeDialog } = await import('../../../components/ResizeDialog');
const { LinkEditDialog } = await import('../../../components/LinkEditCard/LinkEditDialog');
const { SplitColumn } = await import('../../../components/SplitColumn');
const { CustomNumberFormats } = await import('../../../components/FormatDialogs/CustomNumberFormats');
const { CustomDateTimeFormats } = await import('../../../components/FormatDialogs/CustomDateTimeFormats');
const { FilterMenu } = await import('../../../components/ContextMenu/FilterMenu');
const { SLOW_RULE_FILTER } = await import('../../../state/modules/filter');
const { workbookOf } = await import('../../book');
const { bookParams } = await import('./book-params');
type SheetSpec = import('../../book').SheetSpec;
type Context = import('../../../state').Context;
type ReactNode = import('react').ReactNode;

const A1_B3 = { row: [0, 2], column: [0, 1], row_focus: 0, column_focus: 0 };
const B3 = { row: [2, 2], column: [1, 1], row_focus: 2, column_focus: 1 };
const LIST = { type: 'dropdown', type2: 'true', value1: 'Red,Green,Blue', value2: '' };

const open = (dialog: ReactNode, spec: SheetSpec, params: Partial<Context> = {}, grid?: () => ReactNode) =>
    renderSheetDialog((d) => d.showDialog(dialog), { ...bookParams(workbookOf(spec)), ...params }, grid);
const options = () =>
    [...document.querySelectorAll<HTMLOptionElement>('[role="dialog"] select option')].map((o) => o.value);

const sortBy = () => document.querySelector('[role="dialog"] [role="combobox"]')?.textContent;
const tickHeaderRow = () =>
    act(async () => document.querySelector<HTMLElement>('[role="dialog"] [role="checkbox"]')?.click());

test("Custom sort names a column by the header row's text", async () => {
    await open(
        createElement(CustomSort, { selection: A1_B3 }),
        { cells: { A1: 'Name', B1: 7 } },
        { selections: [A1_B3] },
    );
    await tickHeaderRow();
    expect(sortBy()).toBe('Name');
});

test('Custom sort names a column by its value where the format shows none', async () => {
    await open(
        createElement(CustomSort, { selection: A1_B3 }),
        { cells: { A1: 7 }, looks: [['A1', { fa: ';;;' }]] },
        { selections: [A1_B3] },
    );
    await tickHeaderRow();
    expect(sortBy()).toBe('7');
});

test("Data validation opens on the focus cell's rule", async () => {
    const dialog = await open(
        createElement(DataValidation),
        { records: { validation: { 's1/v': { ranges: [[0, 1, 9, 1]], order: 'a0', rule: LIST } } } },
        { selections: [B3] },
    );
    expect(dialog.field('Cell range').value).toBe('B3');
    expect(dialog.field('Options').value).toBe('Red,Green,Blue');
});

test("Row height opens on the selected rows' shared size", async () => {
    const dialog = await open(
        createElement(ResizeDialog, { mode: 'row' }),
        { rows: [[[0, 1], { size: 30 }]] },
        { selections: [{ row: [0, 1], column: [0, 3], row_focus: 0, column_focus: 0, row_select: true }] },
    );
    expect(dialog.field('Row height in pixels').value).toBe('30');
});

test('Column width opens empty on columns of different widths', async () => {
    const dialog = await open(
        createElement(ResizeDialog, { mode: 'column' }),
        { columns: [[[1, 1], { size: 120 }]] },
        { selections: [{ row: [0, 3], column: [0, 1], row_focus: 0, column_focus: 0, column_select: true }] },
    );
    expect(dialog.field('Column width in pixels').value).toBe('');
});

test("the link dialog lists the book's sheets in tab order", async () => {
    const link = {
        r: 0,
        c: 0,
        originText: '',
        originType: 'sheet' as const,
        originAddress: '',
        rc: '0_0',
        sheetId: 's1',
    };
    await renderSheetDialog(
        (d) =>
            d.showDialog(
                createElement(LinkEditDialog, {
                    link: { ...link, position: { left: 0, top: 0, right: 74, bottom: 20 }, isEditing: true },
                    draft: { text: '', type: 'sheet', address: 'Second' },
                }),
            ),
        bookParams(workbookOf({ name: 'First' }, { name: 'Second' })),
    );
    expect(options().filter((value) => value === 'First' || value === 'Second')).toEqual(['First', 'Second']);
});

// The preview still reads the old cell, so only the book holds the value the pieces would overwrite.
test('Split text asks before its pieces overwrite a value right of the column', async () => {
    const { book } = bookParams(workbookOf({ cells: { A1: 'a,b', B1: 'kept' } }));
    const dialog = await renderSheetDialog((d) => d.showDialog(createElement(SplitColumn)), {
        sheets: [{ id: 's1', name: 'Sheet1', order: 0, config: {}, data: [[{ v: 'a,b', m: 'a,b' }, null]] }],
        book,
        currentSheetId: 's1',
        selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
    });
    await act(async () => {
        const comma = [...document.querySelectorAll('[role="dialog"] label')].find((l) => l.textContent === 'Comma');
        document.getElementById(comma?.getAttribute('for') ?? '')?.click();
    });
    await dialog.click('Apply');
    expect(dialog.title()).toBe('Replace data?');
    expect(document.body.textContent).toContain("There's already data in B1. Do you want to replace it?");
});

test("Custom number formats open on the anchor cell's format and preview its value", async () => {
    const dialog = await open(
        createElement(CustomNumberFormats),
        { cells: { A1: 1234.5 }, looks: [['A1', { fa: '0.0' }]] },
        { selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }] },
    );
    expect(dialog.field('Number format').value).toBe('0.0');
    expect(dialog.dialogs()[0]?.textContent).toContain('Preview: 1234.5');
});

test("Custom date and time formats open on the anchor cell's date format", async () => {
    const dialog = await open(
        createElement(CustomDateTimeFormats),
        { cells: { A1: 45000 }, looks: [['A1', { fa: 'yyyy-MM-dd' }]] },
        { selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }] },
    );
    expect(dialog.dialogs()[0]?.textContent).toContain('Preview: 1930-08-05');
});

test('a list that allows several values ticks the ones the cell holds', async () => {
    await renderSheetDialog(
        () => {},
        {
            ...bookParams(
                workbookOf({
                    cells: { B3: 'Red,Blue' },
                    records: { validation: { 's1/v': { ranges: [[2, 1, 2, 1]], order: 'a0', rule: LIST } } },
                }),
            ),
            selections: [B3],
            validationListOpen: true,
        },
        () => createElement(DropdownList),
    );
    const ticked = [...document.querySelectorAll('[role="menuitemcheckbox"]')].map((item) => [
        item.textContent,
        item.getAttribute('aria-checked'),
    ]);
    expect(ticked).toEqual([
        ['Red', 'true'],
        ['Green', 'false'],
        ['Blue', 'true'],
    ]);
});

test("the filter menu opens on the column's saved condition", async () => {
    await renderSheetDialog(
        () => {},
        {
            ...bookParams(
                workbookOf({
                    cells: { C1: 'Price', C2: 5, C3: 12 },
                    records: {
                        filter: { s1: { rect: [0, 1, 2, 2] } },
                        filterColumn: {
                            's1/1': {
                                filter: 's1',
                                column: 2,
                                condition: { name: 'greaterThan', values: ['10'] },
                                rows: [[1, 1]],
                            },
                        },
                    },
                }),
            ),
            filterContextMenu: { x: 0, y: 0, col: 2, startRow: 0, endRow: 2, startCol: 1, endCol: 2 },
        },
        () => createElement(FilterMenu),
    );
    expect(document.querySelector('[role="combobox"]')?.textContent).toBe('Greater than');
    expect(document.querySelector<HTMLInputElement>('input[placeholder="Enter filter value"]')?.value).toBe('10');
});

test('the filter by color says the colors cannot be worked out when a rule is too slow', async () => {
    const cells: Record<string, number> = { C1: 0 };
    for (let r = 2; r <= 5000; r += 1) cells[`C${r}`] = r % 2;
    const workbook = workbookOf({
        cells,
        records: {
            filter: { s1: { rect: [0, 2, 4999, 2] } },
            conditionalFormat: {
                r: {
                    type: 'default',
                    order: 'a0',
                    format: { textColor: null, cellColor: '#ff0000' },
                    conditionName: 'formula',
                    conditionValue: ['=C1>0'],
                    ranges: [[0, 2, 4999, 2]],
                },
            },
        },
    });
    // Each ask takes a millisecond of a clock only the asks move.
    let now = 0;
    const clock = spyOn(performance, 'now').mockImplementation(() => now);
    const compile = workbook.engine.compile.bind(workbook.engine);
    spyOn(workbook.engine, 'compile').mockImplementation((sheet, stored) => {
        const ask = compile(sheet, stored);
        return (row, column) => {
            now += 1;
            return ask(row, column);
        };
    });
    try {
        await renderSheetDialog(
            () => {},
            {
                ...bookParams(workbook),
                filterContextMenu: { x: 0, y: 0, col: 2, startRow: 0, endRow: 4999, startCol: 2, endCol: 2 },
            },
            () => createElement(FilterMenu),
        );
        const byColor = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Filter by color');
        await act(async () => byColor?.click());
        expect(document.body.textContent).toContain(SLOW_RULE_FILTER);
        expect(document.body.textContent).not.toContain('Filter by cell color');
    } finally {
        clock.mockRestore();
    }
});
