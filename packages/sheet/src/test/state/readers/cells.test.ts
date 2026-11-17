// The cell readers on the book: a cell's link and the card it opens, a link to a sheet by its name, find over the shown
// sheets, the rule a cell's validation hint and tick box read, the frozen panes, a range's text, and the used extent a
// header click stops at.

import { describe, expect, test } from 'bun:test';
import { produce } from 'immer';
import type { Context } from '../../../state/context';
import { getRangetxt } from '../../../state/modules/cell';
import {
    getCellDataValidation,
    getValidationHint,
    isCheckboxClick,
    isDropdownChevronClick,
} from '../../../state/modules/data-validation';
import { freezeOf } from '../../../state/modules/freeze';
import { getCellHyperlink, goToLink, showLinkCard } from '../../../state/modules/hyperlink';
import { collectMatches } from '../../../state/modules/search-replace';
import { sortRange } from '../../../state/modules/sort';
import type { DataValidationRule } from '../../../state/types';
import { clipToUsedExtent } from '../../../state/utils';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

const LINK = { type: 'sheet' as const, address: "It's" };
const BOX: DataValidationRule = { type: 'checkbox', type2: '', value1: 'TRUE', value2: 'FALSE' };
const LIST: DataValidationRule = {
    type: 'dropdown',
    type2: '',
    value1: 'a,b',
    value2: '',
    hintShow: true,
    hintValue: 'Pick',
};
const NUMBER: DataValidationRule = { type: 'number', type2: 'between', value1: '1', value2: '9' };

describe('links', () => {
    const ctx = () =>
        bookContext(
            workbookOf(
                { cells: { A1: { v: 'Go', link: LINK }, B1: 7 } },
                { name: "It's" },
                { name: 'Hidden', fields: { hide: 1 } },
            ),
        );

    test("a cell's link, and the card that opens on it with the cell's text", () => {
        const c = ctx();
        expect(getCellHyperlink(c, 0, 0)).toEqual(LINK);
        expect(getCellHyperlink(c, 0, 1)).toBeUndefined();
        showLinkCard(c, 0, 0);
        expect([c.linkCard?.originText, c.linkCard?.originAddress, c.linkCard?.originType]).toEqual([
            'Go',
            "It's",
            'sheet',
        ]);
        showLinkCard(c, 0, 1);
        expect(c.linkCard).toBeUndefined();
    });

    test('a link to a sheet finds it by name, in any letter case', () => {
        const c = ctx();
        goToLink(c, 0, 0);
        expect(c.currentSheetId).toBe('s2');
    });

    test("a range on another sheet is written with that sheet's name, quoted where it needs it", () => {
        expect(getRangetxt(ctx(), 's2', { row: [0, 1], column: [0, 0] })).toBe("'It''s'!A1:A2");
        expect(getRangetxt(ctx(), 'gone', { row: [0, 1], column: [0, 0] })).toBe('');
    });
});

describe('find', () => {
    test('matches each shown sheet in tab order, row by row, a date, a boolean and a percent as they show', () => {
        const ctx = bookContext(
            workbookOf(
                {
                    name: 'One',
                    cells: { B1: 'apple 1', A2: 1234.5, A1: 45_000, C1: true, D1: 0.15 },
                    looks: [
                        ['A1', { fa: 'yyyy-mm-dd' }],
                        ['A2', { fa: '#,##0.00' }],
                        ['D1', { fa: '0%' }],
                    ],
                },
                { name: 'Gone', fields: { hide: 1 }, cells: { A1: 'apple' } },
                { name: 'Two', cells: { A1: '=1/0', B9: 'x1' } },
            ),
        );
        const found = (query: string) =>
            collectMatches(ctx, query, { matchCase: false, wholeWord: false, regex: false }).map(
                ({ sheetName, cellPosition, value }) => `${sheetName}!${cellPosition}=${value}`,
            );
        expect(found('1')).toEqual(['One!A1=2023-03-15', 'One!B1=apple 1', 'One!D1=15%', 'One!A2=1234.5', 'Two!B9=x1']);
        // As in Excel and Google, a boolean is found in either case.
        expect(found('true')).toEqual(['One!C1=TRUE']);
        expect(found('TRUE')).toEqual(['One!C1=TRUE']);
        expect(found('div')).toEqual(['Two!A1=#DIV/0!']);
        expect(found('apple')).toEqual(['One!B1=apple 1']);
    });
});

describe('validation', () => {
    const ctx = () =>
        bookContext(
            workbookOf({
                cells: { A1: true, A2: 'Maybe', B1: 'c', C1: 12, C2: 5 },
                looks: [['A1', { ht: 1, vt: 1 }]],
                records: {
                    validation: {
                        box: { ranges: [[0, 0, 1, 0]], order: 'a0', rule: BOX },
                        list: { ranges: [[0, 1, 0, 1]], order: 'a1', rule: LIST },
                        number: { ranges: [[0, 2, 1, 2]], order: 'a2', rule: NUMBER },
                        late: { ranges: [[1, 2, 1, 2]], order: 'a3', rule: { ...NUMBER, value2: '3' } },
                    },
                },
            }),
        );
    const box = { left: 0, top: 0, width: 100, height: 20 };

    test("a cell's rule is the last in order over it", () => {
        expect(getCellDataValidation(ctx(), 0, 2)).toEqual(NUMBER);
        expect(getCellDataValidation(ctx(), 1, 2)).toEqual({ ...NUMBER, value2: '3' });
        expect(getCellDataValidation(ctx(), 5, 5)).toBeUndefined();
    });

    test('a tick box takes a click where its cell aligns it, and a value the rule refuses shows no box to click', () => {
        // Left and top: the box sits 2 px in from the box's corner.
        expect(isCheckboxClick(ctx(), 0, 0, box, 3, 3)).toBe(true);
        expect(isCheckboxClick(ctx(), 0, 0, box, 50, 10)).toBe(false);
        expect(isCheckboxClick(ctx(), 1, 0, box, 3, 3)).toBe(false);
    });

    test('a list cell answers a click on its chevron', () => {
        expect(isDropdownChevronClick(ctx(), 0, 1, box, 95, 10)).toBe(true);
        expect(isDropdownChevronClick(ctx(), 0, 0, box, 95, 10)).toBe(false);
    });

    test('the hint says why a value is refused, or what to type', () => {
        expect(getValidationHint(ctx(), 0, 2)?.text).toBe('Input must be a number between 1 and 9.');
        expect(getValidationHint(ctx(), 1, 2)?.text).toBe('Input must be a number between 1 and 3.');
        expect(getValidationHint(ctx(), 0, 1)?.text).toBe('Input must be an item on the specified list.');
        expect(getValidationHint(ctx(), 1, 0)?.kind).toBe('invalid');
        expect(getValidationHint(ctx(), 0, 0)).toBeUndefined();
    });
});

describe('the frozen panes and the used extent', () => {
    test("the panes end at the book's frozen rows and columns", () => {
        const ctx = bookContext(workbookOf({ fields: { frozenRows: 2, frozenColumns: 1 } }));
        expect(freezeOf(ctx)).toEqual({ rows: { pos: 40, boundary: 2 }, columns: { pos: 100, boundary: 1 } });
        expect(freezeOf(bookContext(workbookOf({})))).toBeUndefined();
    });

    test('a header click stops at the last value, look or merge, and at a border only along its own axis', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { B3: 1 },
                looks: [
                    ['A5', { bg: '#ff0000' }],
                    ['B12', { bdb: { style: 1, color: '#000' } }],
                    ['F2', { bdb: { style: 1, color: '#000' } }],
                ],
                merges: ['C6:D7'],
            }),
            { rows: 20 },
        );
        const column = { row: [0, 19], column: [1, 1], row_focus: 0, column_focus: 1, column_select: true };
        const row = { row: [1, 1], column: [0, 9], row_focus: 1, column_focus: 0, row_select: true };
        const [down, across] = clipToUsedExtent(ctx, [column, row]);
        expect(down.row).toEqual([0, 11]);
        expect(across.column).toEqual([0, 5]);
        const other = { ...column, column: [0, 0] };
        expect(clipToUsedExtent(ctx, [other])[0].row).toEqual([0, 6]);
    });
});

describe('a sort', () => {
    test('a merge in the range leaves it as it is', () => {
        const ctx = bookContext(workbookOf({ cells: { A1: 'b', A2: 'a' }, merges: ['B1:B2'] }));
        ctx.sheets[0].data = [
            [{ v: 'b' }, null],
            [{ v: 'a' }, null],
        ];
        const next = produce(ctx, (draft: Context) => sortRange(draft, { row: [0, 1], column: [0, 1] }, true));
        expect(next.sheets[0].data?.map((r) => r[0]?.v)).toEqual(['b', 'a']);
    });

    test('a merged cell in the first column ends the range above it, so the rows above it still sort', () => {
        const ctx = bookContext(workbookOf({ cells: { A1: 'b', A2: 'a', A3: 'z' }, merges: ['A3:A4'] }));
        ctx.sheets[0].data = [[{ v: 'b' }], [{ v: 'a' }], [{ v: 'z' }], [null]];
        const next = produce(ctx, (draft: Context) => sortRange(draft, { row: [0, 3], column: [0, 0] }, true));
        expect(next.sheets[0].data?.map((r) => r[0]?.v)).toEqual(['a', 'b', 'z', undefined]);
    });

    test('the range runs from the first to the last row with a value in its first column, and sorts that', () => {
        const ctx = bookContext(workbookOf({ cells: { A2: 'b', A3: 'a' } }));
        ctx.sheets[0].data = [[null], [{ v: 'b' }], [{ v: 'a' }], [null]];
        const next = produce(ctx, (draft: Context) => sortRange(draft, { row: [0, 3], column: [0, 0] }, true));
        expect(next.sheets[0].data?.map((r) => r[0]?.v)).toEqual([undefined, 'a', 'b', undefined]);
    });
});
