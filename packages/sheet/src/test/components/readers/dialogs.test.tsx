import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { listRule } from '../../state/factories/validations';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { CustomSort } = await import('../../../components/CustomSort');
const { DropdownList } = await import('../../../components/DataValidation/DropdownList');
const { ResizeDialog } = await import('../../../components/ResizeDialog');
const { LinkEditDialog } = await import('../../../components/LinkEditCard/LinkEditDialog');
const { SplitColumn } = await import('../../../components/SplitColumn');
const { CustomNumberFormats } = await import('../../../components/FormatDialogs/CustomNumberFormats');
const { CustomDateTimeFormats } = await import('../../../components/FormatDialogs/CustomDateTimeFormats');
const { FilterMenu } = await import('../../../components/ContextMenu/FilterMenu');
const { SLOW_RULE_FILTER } = await import('../../../state/modules/filter-menu');
const { answeredLater } = await import('../../state/factories/book-context');
const { workbookOf } = await import('../../book');
const { bookParams } = await import('./book-params');
type InputOp = import('@workspace/lib/sheets/ops').InputOp;
type SheetSpec = import('../../book').SheetSpec;
type Context = import('../../../state').Context;
type ReactNode = import('react').ReactNode;

const A1_B3 = { row: [0, 2], column: [0, 1], row_focus: 0, column_focus: 0 };
const B3 = { row: [2, 2], column: [1, 1], row_focus: 2, column_focus: 1 };
const LIST = listRule(['Red', 'Green', 'Blue'], true);

const open = (dialog: ReactNode, spec: SheetSpec, params: Partial<Context> = {}, grid?: () => ReactNode) =>
    renderSheetDialog((d) => d.showDialog(dialog), { ...bookParams(workbookOf(spec)), ...params }, grid);
const options = () =>
    [...document.querySelectorAll<HTMLOptionElement>('[role="dialog"] select option')].map((o) => o.value);

const sortBy = () => document.querySelector('[role="dialog"] [role="combobox"]')?.textContent;
const tickHeaderRow = () =>
    act(async () => document.querySelector<HTMLElement>('[role="dialog"] [role="checkbox"]')?.click());

test("Custom sort names a column by the header row's text", async () => {
    await open(createElement(CustomSort), { cells: { A1: 'Name', B1: 7 } }, { selections: [A1_B3] });
    await tickHeaderRow();
    expect(sortBy()).toBe('Name');
});

test('Custom sort names a column by its value where the format shows none', async () => {
    await open(
        createElement(CustomSort),
        { cells: { A1: 7 }, looks: [['A1', { fa: ';;;' }]] },
        { selections: [A1_B3] },
    );
    await tickHeaderRow();
    expect(sortBy()).toBe('7');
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
    await renderSheetDialog(
        (d) =>
            d.showDialog(
                createElement(LinkEditDialog, {
                    link: { originText: '', originType: 'sheet', originAddress: '' },
                    draft: { text: '', type: 'sheet', address: 'Second' },
                }),
            ),
        bookParams(workbookOf({ name: 'First' }, { name: 'Second' })),
    );
    expect(options().filter((value) => value === 'First' || value === 'Second')).toEqual(['First', 'Second']);
});

const tickComma = () =>
    act(async () => {
        const comma = [...document.querySelectorAll('[role="dialog"] label')].find((l) => l.textContent === 'Comma');
        document.getElementById(comma?.getAttribute('for') ?? '')?.click();
    });

test.each([
    ['B1', []],
    ['B2', []],
    ['B1', ['B1:C1']],
])('Split text asks before it overwrites a value right of the column, in %s, merges %p', async (at, merges) => {
    const dialog = await open(
        createElement(SplitColumn),
        { cells: { A1: 'a,b', A2: 'c,d', [at]: 'kept' }, merges },
        { selections: [{ row: [0, 1], column: [0, 0], row_focus: 0, column_focus: 0 }] },
    );
    await tickComma();
    await dialog.click('Apply');
    expect(dialog.title()).toBe('Replace data?');
    expect(document.body.textContent).toContain("There's already data in B1:B2. Do you want to replace it?");
});

test('Split text does not ask about a value beside a row it leaves as it is', async () => {
    const dialog = await open(
        createElement(SplitColumn),
        {
            cells: { A1: 'a,b', B2: 'beside a blank', A3: 'x,y', B3: 'beside a filtered row' },
            records: {
                filter: { f: { rect: [0, 0, 2, 0] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[2, 2]] } },
            },
        },
        { selections: [{ row: [0, 2], column: [0, 0], row_focus: 0, column_focus: 0 }] },
    );
    await tickComma();
    await dialog.click('Apply');
    expect(dialog.dialogs()).toHaveLength(0);
    const cells: InputOp['cells'] = [
        [0, 0, { v: 'a' }],
        [0, 1, { v: 'b' }],
    ];
    expect(dialog.applied()).toEqual([[{ kind: 'input', sheet: 's1', cells }]]);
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
            filterContextMenu: { x: 0, y: 0, col: 2 },
        },
        () => createElement(FilterMenu),
    );
    expect(document.querySelector('[role="combobox"]')?.textContent).toBe('Greater than');
    expect(document.querySelector<HTMLInputElement>('input[placeholder="Enter filter value"]')?.value).toBe('10');
});

test('the filter by color says the colors are still being worked out, and offers them once they land', async () => {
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
                    look: { bg: '#ff0000' },
                    conditionName: 'formula',
                    conditionValue: ['=RC>0'],
                    ranges: [[0, 2, 4999, 2]],
                },
            },
        },
    });
    const { setContext } = await renderSheetDialog(
        () => {},
        {
            ...bookParams(workbook),
            rules: answeredLater(workbook),
            filterContextMenu: { x: 0, y: 0, col: 2 },
        },
        () => createElement(FilterMenu),
    );
    const byColor = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Filter by color');
    await act(async () => byColor?.click());
    expect(document.body.textContent).toContain(SLOW_RULE_FILTER);
    expect(document.body.textContent).not.toContain('Filter by cell color');
    // The answers land a task later, and the Session's version for them carries new rules.
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    await setContext((ctx) => {
        ctx.rules = ctx.rules.next();
    });
    expect(document.body.textContent).not.toContain(SLOW_RULE_FILTER);
    expect(document.body.textContent).toContain('Filter by cell color');
});
