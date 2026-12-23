// The writers of the layout and of the sheet list in the editor's terms: a line sized, fitted, hidden or shown, a pane
// frozen, and a tab added, deleted, renamed, colored, hidden, shown or moved. Each batch is read as the wire reads it
// and landed on the workbook the context reads, which then lays the view out as a version does.

import { describe, expect, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import type { Op } from '@workspace/lib/sheets/ops';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Context } from '../../../state/context';
import { revealSearchMatch } from '../../../state/modules/search-replace';
import { selectedRanges } from '../../../state/modules/selection';
import type { Apply } from '../../../state/session';
import { settleView } from '../../../state/view';
import {
    addSheet,
    colorSheet,
    deleteSheet,
    dragLine,
    fitColumn,
    freeze,
    freezeAtFocus,
    hideLines,
    hideSheet,
    moveSheet,
    placeSheet,
    renameSheet,
    resizeLines,
    selectSheet,
    showLines,
    showSheet,
} from '../../../state/writers/layout';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { listRule } from '../factories/validations';

installHappyDom();

// A grid that may edit, whose every batch is kept, read as the wire reads it, landed and computed, and then shown in a
// new version of the book, laid out.
function grid(...specs: SheetSpec[]) {
    const book = workbookOf(...specs);
    const ctx: Context = bookContext(book, { allowEdit: true });
    const batches: Op[][] = [];
    const apply = (ops: Op[]) => {
        const batch = readEntry(JSON.stringify({ g: book.g, now: 45_000, seed: 1, ops }));
        if (!batch) throw new Error(`no batch on the wire: ${JSON.stringify(ops)}`);
        batches.push(ops);
        applyOps(book, batch.ops);
        book.engine.recalc();
        ctx.book = reader(book);
        settleView(ctx, 'all', true);
        return true;
    };
    const sheet = (id = ctx.currentSheetId) => {
        const found = ctx.book.sheet(id);
        if (!found) throw new Error(`no sheet ${id}`);
        return found;
    };
    return { ctx, apply, batches, sheet, tabs: () => ctx.book.sheets().map(({ fields }) => fields.name) };
}

// Every character 7 px wide, on a canvas in place of the grid's own.
function measuring(ctx: Context) {
    const context = {
        font: '',
        textBaseline: 'alphabetic',
        save: () => {},
        restore: () => {},
        measureText: (text: string) => ({
            width: text.length * 7,
            actualBoundingBoxAscent: 8,
            actualBoundingBoxDescent: 3,
        }),
    };
    Object.assign(ctx.getRefs().canvas, { current: { getContext: () => context } });
}

const at = (row: number, column: number) => ({
    row: [row, row],
    column: [column, column],
    row_focus: row,
    column_focus: column,
});

describe('line sizes', () => {
    test('the dialog sets every line of every selection, joined into one op, sized by hand', () => {
        const { ctx, apply, sheet, batches } = grid({});
        ctx.selections = [
            { row: [1, 2], column: [0, 0] },
            { row: [3, 3], column: [4, 4] },
            { row: [6, 6], column: [0, 0] },
        ];
        resizeLines(ctx, apply, true, 48);
        expect(batches).toEqual([
            [
                {
                    kind: 'format',
                    sheet: 's1',
                    lines: 'rows',
                    spans: [
                        [1, 3],
                        [6, 6],
                    ],
                    set: { size: 48, custom: 1 },
                },
            ],
        ]);
        expect([0, 1, 3, 4, 6].map((row) => sheet().row(row).size)).toEqual([undefined, 48, 48, undefined, 48]);
        resizeLines(ctx, apply, false, 120);
        expect([0, 4].map((column) => sheet().column(column))).toEqual([
            { size: 120, custom: 1 },
            { size: 120, custom: 1 },
        ]);
        expect(ctx.visibledatacolumn[0]).toBe(120);
    });

    test('a drag sizes the grabbed line from the size it holds, and every header-selected line with it', () => {
        const { ctx, apply, sheet } = grid({ rows: [[[2, 2], { size: 40 }]] });
        ctx.selections = [{ ...at(0, 0) }];
        dragLine(ctx, apply, true, 2, 12.4);
        expect([1, 2, 3].map((row) => sheet().row(row).size)).toEqual([undefined, 53, undefined]);
        ctx.selections = [
            { row: [4, 5], column: [0, 25], row_select: true },
            { row: [8, 8], column: [0, 25], row_select: true },
        ];
        dragLine(ctx, apply, true, 5, 10);
        expect([4, 5, 6, 8].map((row) => sheet().row(row).size)).toEqual([
            ctx.defaultrowlen + 10,
            ctx.defaultrowlen + 10,
            undefined,
            ctx.defaultrowlen + 10,
        ]);
        dragLine(ctx, apply, true, 6, 10);
        expect([5, 6].map((row) => sheet().row(row).size)).toEqual([ctx.defaultrowlen + 10, ctx.defaultrowlen + 10]);
        expect(sheet().row(7).size).toBeUndefined();
    });

    test("a drag stops at the dialog's most: a row at 545 px, a column at 2038 px", () => {
        const { ctx, apply, sheet } = grid({});
        dragLine(ctx, apply, true, 0, 5000);
        dragLine(ctx, apply, false, 0, 5000);
        expect([sheet().row(0).size, sheet().column(0).size]).toEqual([545, 2038]);
    });

    test('a drag of a column takes the column selections, and leaves a line at least 10 px', () => {
        const { ctx, apply, sheet } = grid({});
        ctx.selections = [{ row: [0, 99], column: [1, 2], column_select: true }];
        dragLine(ctx, apply, false, 2, -500);
        expect([1, 2, 3].map((column) => sheet().column(column).size)).toEqual([10, 10, undefined]);
        expect(sheet().column(1).custom).toBe(1);
    });

    test('a column fits its widest shown text, a merge across columns aside, and with none goes back to the default', () => {
        const { ctx, apply, sheet, batches } = grid({
            cells: { B1: 'short', B2: 'the longest text', B3: 'a merge across two columns', C1: 'x' },
            columns: [[[2, 2], { size: 300, custom: 1 }]],
            merges: ['B3:C3'],
        });
        measuring(ctx);
        fitColumn(ctx, apply, 1);
        expect(sheet().column(1)).toEqual({ size: 'the longest text'.length * 7 + 14, custom: 1 });
        fitColumn(ctx, apply, 3);
        expect(batches.at(-1)).toEqual([
            { kind: 'format', sheet: 's1', lines: 'columns', spans: [[3, 3]], clear: ['size', 'custom'] },
        ]);
        expect(sheet().column(3)).toEqual({});
    });
});

describe('hidden lines', () => {
    test('hides every selected row, and the selection moves to the next shown row after them', () => {
        const { ctx, apply, sheet } = grid({ rows: [[[3, 3], { hidden: 1 }]] });
        ctx.selections = [at(1, 2), at(2, 0)];
        hideLines(ctx, apply, true);
        expect([0, 1, 2, 3, 4].map((row) => sheet().row(row).hidden)).toEqual([undefined, 1, 1, 1, undefined]);
        expect(ctx.selections?.map(({ row, column, row_focus }) => [row, column, row_focus])).toEqual([
            [[4, 4], [0, 0], 4],
        ]);
        expect(ctx.selections?.[0].top).toBe(ctx.visibledatarow[3]);
    });

    test('at the end of the grid the selection moves to the last shown column before them', () => {
        const { ctx, apply, sheet } = grid({ columns: [[[23, 23], { hidden: 1 }]] });
        ctx.selections = [{ row: [0, 99], column: [24, 25], row_focus: 0, column_focus: 24, column_select: true }];
        hideLines(ctx, apply, false);
        expect(sheet().column(25).hidden).toBe(1);
        expect(
            ctx.selections?.map(({ column, column_focus, column_select }) => [column, column_focus, column_select]),
        ).toEqual([[[22, 22], 22, true]]);
    });

    test('a hidden row in a whole column leaves one cell selected', () => {
        const { ctx, apply } = grid({});
        ctx.selections = [{ row: [3, 4], column: [1, 1], row_focus: 3, column_focus: 1, column_select: true }];
        hideLines(ctx, apply, true);
        expect(selectedRanges(ctx)).toEqual([[5, 1, 5, 1]]);
    });

    test('shows the hidden lines in every selection and no others', () => {
        const { ctx, apply, sheet } = grid({
            columns: [
                [[1, 1], { hidden: 1 }],
                [[4, 5], { hidden: 1, size: 30 }],
            ],
        });
        ctx.selections = [{ row: [0, 0], column: [3, 4] }];
        showLines(ctx, apply, false);
        expect([1, 4, 5].map((column) => sheet().column(column))).toEqual([
            { hidden: 1 },
            { size: 30 },
            { hidden: 1, size: 30 },
        ]);
    });

    test('no selection, no op', () => {
        const { ctx, apply, batches } = grid({});
        ctx.selections = undefined;
        hideLines(ctx, apply, true);
        showLines(ctx, apply, true);
        resizeLines(ctx, apply, true, 30);
        expect(batches).toEqual([]);
    });
});

describe('a freeze', () => {
    test('sets one axis and keeps the other, 0 drops it, and the same count is no batch', () => {
        const { ctx, apply, sheet, batches } = grid({ fields: { frozenRows: 3 } });
        freeze(ctx, apply, { columns: 2 });
        expect([sheet().fields.frozenRows, sheet().fields.frozenColumns]).toEqual([3, 2]);
        freeze(ctx, apply, { rows: 0 });
        expect([sheet().fields.frozenRows, sheet().fields.frozenColumns]).toEqual([undefined, 2]);
        freeze(ctx, apply, { rows: 0, columns: 2 });
        expect(batches).toEqual([
            [{ kind: 'record', sheet: 's1', type: 'sheet', id: 's1', set: { frozenColumns: 2 } }],
            [{ kind: 'record', sheet: 's1', type: 'sheet', id: 's1', set: { frozenRows: null } }],
        ]);
    });

    test("the menu freezes up to the focus cell's row, its column or both, a merge's far end, or cancels", () => {
        const { ctx, apply, sheet } = grid({ merges: ['C3:D5'] });
        const frozen = () => [sheet().fields.frozenRows, sheet().fields.frozenColumns];
        ctx.selections = [at(1, 1)];
        freezeAtFocus(ctx, apply, true, true);
        expect(frozen()).toEqual([2, 2]);
        freezeAtFocus(ctx, apply, true, false);
        expect(frozen()).toEqual([2, undefined]);
        ctx.selections = [{ row: [2, 4], column: [2, 3], row_focus: 2, column_focus: 2 }];
        freezeAtFocus(ctx, apply, false, true);
        expect(frozen()).toEqual([undefined, 4]);
        freezeAtFocus(ctx, apply, false, false);
        expect(frozen()).toEqual([undefined, undefined]);
    });

    test('with several selections the menu freezes at the focus of the last one made', () => {
        const { ctx, apply, sheet } = grid({});
        ctx.selections = [at(1, 1), at(4, 5)];
        freezeAtFocus(ctx, apply, true, true);
        expect([sheet().fields.frozenRows, sheet().fields.frozenColumns]).toEqual([5, 6]);
    });
});

describe('a switch to another tab', () => {
    // Two tabs, with the editor open on B3 of the first and `text` typed in it.
    function typing(text: string, rule?: DataValidationRule) {
        const first: SheetSpec = {
            id: 'S',
            records: rule ? { validation: { v: { ranges: [[2, 1, 2, 1]], order: 'a0', rule } } } : {},
        };
        const shown = grid(first, { id: 'T' });
        const input = document.createElement('div');
        input.innerText = text;
        input.tabIndex = -1;
        document.body.replaceChildren(input);
        Object.assign(shown.ctx.getRefs().cellInput, { current: input });
        shown.ctx.editingCellPosition = [2, 1];
        return shown;
    }

    test.each<[string, (ctx: Context, apply: Apply) => void]>([
        ['its tab', (ctx, apply) => selectSheet(ctx, apply, 'T')],
        ['a new tab', addSheet],
        ['the tab on screen', (ctx, apply) => selectSheet(ctx, apply, 'S')],
        ['a search match', (ctx, apply) => revealSearchMatch(ctx, apply, { sheetId: 'T', r: 0, c: 0 })],
    ])('through %s keeps the text being typed', (_, go) => {
        const { ctx, apply, sheet } = typing('42');
        go(ctx, apply);
        expect(sheet('S').value(2, 1)).toBe(42);
        expect(ctx.editingCellPosition).toEqual([]);
    });

    test('waits while a rule refuses the text, which stays open to fix', () => {
        const { ctx, apply, batches } = typing('maybe', { ...listRule(['yes', 'no']), reject: 1 });
        expect(selectSheet(ctx, apply, 'T')).toBe(false);
        addSheet(ctx, apply);
        expect([ctx.currentSheetId, ctx.editingCellPosition, batches]).toEqual(['S', [2, 1], []]);
        expect(ctx.warning).toBe('Input must be an item on the specified list.');
        expect(document.activeElement).toBe(ctx.getRefs().cellInput.current);
    });

    test('goes to no hidden tab', () => {
        const { ctx, apply } = grid({ id: 'S' }, { id: 'T', fields: { hide: 1 } });
        expect(selectSheet(ctx, apply, 'T')).toBe(false);
        expect(ctx.currentSheetId).toBe('S');
    });
});

describe('the sheet list', () => {
    test('a new tab lands after the last one, named past every Sheet number in any case', () => {
        const { ctx, apply, tabs, batches } = grid({ name: 'Data' }, { name: 'sheet7' }, { name: 'Sheet2' });
        addSheet(ctx, apply);
        expect(tabs()).toEqual(['Data', 'sheet7', 'Sheet2', 'Sheet8']);
        addSheet(ctx, apply);
        expect(tabs().at(-1)).toBe('Sheet9');
        expect(batches.map((ops) => ops.map((op) => op.kind))).toEqual([['sheet'], ['sheet']]);
        const [, , sheet2, sheet8, sheet9] = ctx.book.sheets();
        expect(sheet8.fields.order > sheet2.fields.order).toBe(true);
        expect(ctx.currentSheetId).toBe(sheet9.id);
    });

    test('a new tab in a workbook with no Sheet name counts the tabs', () => {
        const { ctx, apply, tabs } = grid({ name: 'A' }, { name: 'B' });
        addSheet(ctx, apply);
        expect(tabs()).toEqual(['A', 'B', 'Sheet3']);
    });

    test('a delete and a hide are refused on the last shown tab, with the reason', () => {
        const { ctx, apply, tabs, batches } = grid({ name: 'One' }, { name: 'Two', fields: { hide: 1 } });
        deleteSheet(ctx, apply, 's1');
        expect(ctx.warning).toContain('To delete this sheet');
        hideSheet(ctx, apply, 's1');
        expect(ctx.warning).toContain('To hide this sheet');
        expect(batches).toEqual([]);
        showSheet(ctx, apply, 's2');
        hideSheet(ctx, apply, 's1');
        expect(ctx.book.sheets().map(({ fields }) => fields.hide)).toEqual([1, undefined]);
        expect(ctx.currentSheetId).toBe('s2');
        deleteSheet(ctx, apply, 's1');
        expect(tabs()).toEqual(['Two']);
    });

    test('showing a shown tab and a reset of no color are no batch', () => {
        const { ctx, apply, sheet, batches } = grid({ name: 'One' });
        showSheet(ctx, apply, 's1');
        colorSheet(ctx, apply, 's1', '');
        expect(batches).toEqual([]);
        colorSheet(ctx, apply, 's1', '#ff0000');
        expect(sheet().fields.color).toBe('#ff0000');
        colorSheet(ctx, apply, 's1', '#ff0000');
        colorSheet(ctx, apply, 's1', '');
        expect(sheet().fields.color).toBeUndefined();
        expect(batches).toHaveLength(2);
    });

    test('a read-only grid adds, deletes, hides and renames nothing, and says nothing', () => {
        const { ctx, apply, batches } = grid({ name: 'One' }, { name: 'Two' });
        ctx.allowEdit = false;
        addSheet(ctx, apply);
        deleteSheet(ctx, apply, 's1');
        hideSheet(ctx, apply, 's1');
        expect(renameSheet(ctx, apply, 's1', '')).toBeUndefined();
        expect([batches, ctx.warning]).toEqual([[], undefined]);
    });
});

describe('a tab rename', () => {
    const renamed = (name: string) => {
        const { ctx, apply, sheet } = grid(
            { name: 'One', cells: { A1: 4 } },
            { name: 'Two', cells: { A1: '=One!A1*2' } },
        );
        const taken = renameSheet(ctx, apply, 's1', name) !== undefined;
        return { taken, name: sheet('s1').fields.name, warning: ctx.warning, formula: sheet('s2').formula(0, 0) };
    };

    test('takes a plain name, one of 31 characters, a ! and a fullwidth colon, and the formulas naming it follow', () => {
        expect(renamed('Q1 2026 "draft"')).toEqual({
            taken: true,
            name: 'Q1 2026 "draft"',
            warning: undefined,
            formula: '=\'Q1 2026 "draft"\'!A1*2',
        });
        for (const name of ['x'.repeat(31), 'Q1!', 'Plan：A', "Q1's"]) expect(renamed(name).name).toBe(name);
    });

    test('refuses each character Excel refuses, and says which', () => {
        for (const character of ['\\', '/', '?', '*', '[', ']', ':']) {
            const { taken, name, warning } = renamed(`a${character}b${character}`);
            expect([taken, name, warning]).toEqual([false, 'One', `A sheet name can't hold ${character}`]);
        }
        expect(renamed('a:b/c').warning).toBe("A sheet name can't hold : /");
    });

    test('refuses a quote at either end, a name past 31 characters, a blank one and one another tab has in any case', () => {
        expect(renamed("'Q1").warning).toBe("A sheet name can't start or end with '");
        expect(renamed("Q1'").name).toBe('One');
        expect(renamed('x'.repeat(32)).warning).toBe('A sheet name has at most 31 characters');
        for (const blank of ['', '\n', '   ']) expect(renamed(blank).warning).toBe('Sheet name cannot be empty');
        for (const taken of ['Two', 'two'])
            expect(renamed(taken)).toMatchObject({
                taken: false,
                name: 'One',
                warning: 'Another sheet already has this name',
            });
    });

    test('takes each line break a paste brings as one space, as Excel does: a tab name is one line', () => {
        expect(renamed('Line one\nLine two').name).toBe('Line one Line two');
        expect(renamed('Q1\r\n2026\r2027').name).toBe('Q1 2026 2027');
    });

    test('the name it holds is no batch, and the tab keeps it', () => {
        const { ctx, apply, batches } = grid({ name: 'One' });
        expect(renameSheet(ctx, apply, 's1', 'One')).toBe('One');
        expect(batches).toEqual([]);
    });

    test('a batch the session refuses leaves the tab no new name', () => {
        const { ctx } = grid({ name: 'One' });
        expect(renameSheet(ctx, () => false, 's1', 'Two')).toBeUndefined();
    });
});

describe("a tab's place", () => {
    const four = () => grid({ name: 'A' }, { name: 'B' }, { name: 'C', fields: { hide: 1 } }, { name: 'D' });

    test('Move right and Move left pass the next shown tab, and do nothing at an end', () => {
        const { ctx, apply, tabs, batches } = four();
        moveSheet(ctx, apply, 's2', true);
        expect(tabs()).toEqual(['A', 'C', 'D', 'B']);
        moveSheet(ctx, apply, 's2', true);
        moveSheet(ctx, apply, 's1', false);
        expect(batches).toHaveLength(1);
        moveSheet(ctx, apply, 's2', false);
        expect(tabs()).toEqual(['A', 'C', 'B', 'D']);
        moveSheet(ctx, apply, 's2', false);
        expect(tabs()).toEqual(['B', 'A', 'C', 'D']);
    });

    test('a drop puts the tab before the one dropped on, or last, and one in its own place or on itself is none', () => {
        const { ctx, apply, tabs, batches } = four();
        placeSheet(ctx, apply, 's4', 's1');
        expect(tabs()).toEqual(['D', 'A', 'B', 'C']);
        placeSheet(ctx, apply, 's4', 's1');
        placeSheet(ctx, apply, 's1', 's2');
        placeSheet(ctx, apply, 's1', 's1');
        placeSheet(ctx, apply, '', 's1');
        expect(batches).toHaveLength(1);
        placeSheet(ctx, apply, 's1', undefined);
        expect(tabs()).toEqual(['D', 'B', 'C', 'A']);
    });

    test('two tabs a peer left on one key: a tab placed after them sorts after both', () => {
        const { ctx, apply, tabs } = grid(
            { name: 'A', fields: { order: 'a1' } },
            { name: 'B', fields: { order: 'a1' } },
            { name: 'C', fields: { order: 'a3' } },
        );
        placeSheet(ctx, apply, 's3', 's2');
        expect(tabs()).toEqual(['A', 'B', 'C']);
        expect(ctx.book.sheet('s3')?.fields.order).toBe('a2');
    });
});
