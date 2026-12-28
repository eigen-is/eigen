// Home, End, Page Up and Page Down move the selection as in Google Sheets: Home to the row's first column past the
// frozen ones, End to the grid's last column, ⌘ or Ctrl with them to the sheet's first or last cell, and the page keys
// one screen down or up with the view. Shift grows the range instead, as in Excel. Hidden lines are stepped over and a
// merge is taken whole, on a read-only grid as on one that edits, and none of them opens an editor.

import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { columnIndexToLabel } = await import('@workspace/lib/sheets');
const { handleGlobalKeyDown } = await import('../../../state/events/keyboard');
const { cellSelection } = await import('../../../state/modules/selection');
const { workbookOf } = await import('../../book');
const { bookContext } = await import('../factories/book-context');
type Context = import('../../../state/context').Context;
type SheetSpec = import('../../book').SheetSpec;

// The grid is 100 rows of 20 px and 26 columns; the screen holds ten rows under the column header.
function grid(spec: SheetSpec, at: [number, number], allowEdit = false) {
    const input = document.createElement('div');
    document.body.append(input);
    const ctx = bookContext(workbookOf({ cells: { C3: 'x', E3: 'y', H10: 'z' }, ...spec }), {
        allowEdit,
        sheetFocused: true,
        cellmainHeight: 200,
        cellmainWidth: 800,
        selections: [{ row: [at[0], at[0]], column: [at[1], at[1]], row_focus: at[0], column_focus: at[1] }],
    });
    ctx.getRefs().cellInput.current = input;
    return { ctx, input };
}

function press(ctx: Context, input: HTMLDivElement, key: string, init: KeyboardEventInit = {}) {
    const e = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...init });
    Object.defineProperty(e, 'target', { value: input });
    handleGlobalKeyDown(ctx, () => true, input, e, ctx.allowEdit);
    return e.defaultPrevented;
}

// The last range in A1 terms with its focus cell after it, such as `C3:Z3 C3`, or the one cell it is.
function selected(ctx: Context) {
    const last = ctx.selections?.at(-1);
    if (last?.row_focus == null || last.column_focus == null) return '';
    const a1 = (row: number, column: number) => `${columnIndexToLabel(column)}${row + 1}`;
    const from = a1(last.row[0], last.column[0]);
    const to = a1(last.row[1], last.column[1]);
    return from === to ? from : `${from}:${to} ${a1(last.row_focus, last.column_focus)}`;
}

// F1:F3 and B6:D6 are merged, with a value further on: a jump lands on it, not past it by the size of the merge.
test.each<[string, [number, number], string]>([
    ['ArrowDown', [0, 5], 'F8'],
    ['ArrowRight', [5, 1], 'H6'],
])('⌘ and %s out of a merge stop at the next value', (key, at, to) => {
    const { ctx, input } = grid({ cells: { F8: 'x', H6: 'y' }, merges: ['F1:F3', 'B6:D6'] }, at);
    ctx.selections = [cellSelection(ctx, ...at)];
    press(ctx, input, key, { metaKey: true });
    expect(selected(ctx)).toBe(to);
});

// B2:C3 is merged and was dragged from C3. The values beside its first cell stop the jump, those in row 3 and column C
// don't.
test.each<[string, KeyboardEventInit, string]>([
    ['ArrowDown', { metaKey: true }, 'B7'],
    ['ArrowRight', { metaKey: true }, 'F2'],
    ['End', {}, 'Z2'],
    ['PageDown', {}, 'B12'],
    ['ArrowDown', { metaKey: true, shiftKey: true }, 'B2:C7 C3'],
])('%s starts from the first cell of a merge that covers the focus', (key, init, to) => {
    const { ctx, input } = grid({ cells: { B7: 'x', C9: 'y', F2: 'x', E3: 'y' }, merges: ['B2:C3'] }, [2, 2]);
    ctx.selections = [{ row: [1, 2], column: [1, 2], row_focus: 2, column_focus: 2 }];
    press(ctx, input, key, init);
    expect(selected(ctx)).toBe(to);
});

describe('Home and End', () => {
    test('Home moves to the first column of the row and End to the last, on a read-only grid, opening nothing', () => {
        const { ctx, input } = grid({}, [2, 3]);
        expect(press(ctx, input, 'Home')).toBe(true);
        expect(selected(ctx)).toBe('A3');
        expect(press(ctx, input, 'End')).toBe(true);
        expect(selected(ctx)).toBe('Z3');
        expect(ctx.editingCellPosition).toEqual([]);
    });

    test('⌘ or Ctrl with Home goes to A1 and with End to the grid’s last cell', () => {
        const { ctx, input } = grid({}, [5, 5], true);
        press(ctx, input, 'End', { ctrlKey: true });
        expect(selected(ctx)).toBe('Z100');
        press(ctx, input, 'Home', { metaKey: true });
        expect(selected(ctx)).toBe('A1');
        expect(ctx.editingCellPosition).toEqual([]);
    });

    test('Home stops past the frozen columns, and ⌘+Home at the first cell past the frozen panes', () => {
        const { ctx, input } = grid({ fields: { frozenRows: 2, frozenColumns: 1 } }, [13, 0]);
        press(ctx, input, 'Home');
        expect(selected(ctx)).toBe('B14');
        press(ctx, input, 'Home', { metaKey: true });
        expect(selected(ctx)).toBe('B3');
    });

    test('⌘ and an arrow are left to the caret in an open text', () => {
        const { ctx, input } = grid({}, [2, 2], true);
        ctx.editingCellPosition = [2, 2];
        expect(press(ctx, input, 'ArrowLeft', { metaKey: true })).toBe(false);
        expect(selected(ctx)).toBe('C3');
    });

    test('a hidden first or last column, and hidden last rows, are stepped over', () => {
        const { ctx, input } = grid(
            {
                columns: [
                    [[0, 0], { hidden: 1 }],
                    [[24, 25], { hidden: 1 }],
                ],
                rows: [[[98, 99], { hidden: 1 }]],
            },
            [4, 4],
        );
        press(ctx, input, 'Home');
        expect(selected(ctx)).toBe('B5');
        press(ctx, input, 'End', { ctrlKey: true });
        expect(selected(ctx)).toBe('X98');
    });

    test('a merge at the end is selected whole, its first cell the focus', () => {
        const { ctx, input } = grid({ merges: ['A5:B6', 'Y5:Z6'] }, [5, 4]);
        press(ctx, input, 'Home');
        expect(selected(ctx)).toBe('A5:B6 A5');
        press(ctx, input, 'End');
        expect(selected(ctx)).toBe('Y5:Z6 Y5');
    });

    test('Shift grows the range from the focus to the row’s first or last column', () => {
        const { ctx, input } = grid({}, [2, 2]);
        press(ctx, input, 'End', { shiftKey: true });
        expect(selected(ctx)).toBe('C3:Z3 C3');
        press(ctx, input, 'Home', { shiftKey: true });
        expect(selected(ctx)).toBe('A3:C3 C3');
    });

    test('⌘ or Ctrl with Shift grows the range to the sheet’s first or last cell', () => {
        const { ctx, input } = grid({}, [1, 1]);
        press(ctx, input, 'End', { shiftKey: true, ctrlKey: true });
        expect(selected(ctx)).toBe('B2:Z100 B2');
        press(ctx, input, 'Home', { shiftKey: true, metaKey: true });
        expect(selected(ctx)).toBe('A1:B2 B2');
    });

    test('⌘+Shift+Home from a merged focus grows to the first cell past the panes, never into them', () => {
        const { ctx, input } = grid({ fields: { frozenRows: 2, frozenColumns: 5 }, merges: ['F3:F4'] }, [2, 5]);
        ctx.selections = [{ row: [2, 3], column: [5, 25], row_focus: 2, column_focus: 5 }];
        press(ctx, input, 'Home', { shiftKey: true, metaKey: true });
        expect(selected(ctx)).toBe('F3:F4 F3');
    });

    test('⌘+Shift+Down from a merged focus grows from the merge, not from the row above it', () => {
        const { ctx, input } = grid({ merges: ['B2:B3'] }, [1, 1]);
        ctx.selections = [{ row: [1, 2], column: [1, 1], row_focus: 1, column_focus: 1 }];
        press(ctx, input, 'ArrowDown', { shiftKey: true, metaKey: true });
        expect(selected(ctx)).toBe('B2:B100 B2');
    });

    test('in an open cell the keys are the editor’s', () => {
        const { ctx, input } = grid({}, [2, 3], true);
        ctx.editingCellPosition = [2, 3];
        expect(press(ctx, input, 'Home')).toBe(false);
        expect(press(ctx, input, 'PageDown')).toBe(false);
        expect(selected(ctx)).toBe('D3');
    });
});

// A page key, then the scroll it asked for, as the cell area makes it.
function page(ctx: Context, input: HTMLDivElement, key: string, init: KeyboardEventInit = {}) {
    const handled = press(ctx, input, key, init);
    ctx.scrollTop = ctx.scrollRequest?.top ?? ctx.scrollTop;
    return handled;
}

describe('Page Down and Page Up', () => {
    test('move the selection by the rows the view scrolls, a screen, and scroll the view with it', () => {
        const { ctx, input } = grid({}, [3, 2]);
        expect(page(ctx, input, 'PageDown')).toBe(true);
        expect(selected(ctx)).toBe('C14');
        expect(ctx.scrollTop).toBe(200);
        expect(page(ctx, input, 'PageUp')).toBe(true);
        expect(selected(ctx)).toBe('C4');
        expect(ctx.scrollTop).toBe(0);
    });

    test('down then up comes back to the same cell under frozen rows and uneven row heights', () => {
        const rows: SheetSpec['rows'] = [
            [[4, 4], { size: 33, custom: 1 }],
            [[9, 11], { size: 47, custom: 1 }],
            [[30, 30], { size: 61, custom: 1 }],
        ];
        const { ctx, input } = grid({ rows, fields: { frozenRows: 2, frozenColumns: 5 }, merges: ['F3:F4'] }, [6, 5]);
        ctx.scrollTop = 7;
        page(ctx, input, 'PageDown');
        const down = selected(ctx);
        expect(down).not.toBe('F7');
        page(ctx, input, 'PageDown');
        page(ctx, input, 'PageUp');
        expect(selected(ctx)).toBe(down);
        page(ctx, input, 'PageUp');
        expect(selected(ctx)).toBe('F7');
        expect(ctx.scrollTop).toBe(7);
    });

    test('the rows passed are counted under the frozen ones, not from the sheet’s top', () => {
        const { ctx, input } = grid({ rows: [[[2, 4], { size: 100, custom: 1 }]], fields: { frozenRows: 2 } }, [6, 1]);
        page(ctx, input, 'PageDown');
        expect(selected(ctx)).toBe('B8');
    });

    test('where the view cannot scroll, they move to the grid’s first or last row', () => {
        const { ctx, input } = grid({}, [5, 2]);
        expect(page(ctx, input, 'PageUp')).toBe(true);
        expect(selected(ctx)).toBe('C1');
        ctx.scrollTop = ctx.rh_height - ctx.cellmainHeight;
        ctx.selections = [{ row: [90, 90], column: [2, 2], row_focus: 90, column_focus: 2 }];
        page(ctx, input, 'PageDown');
        expect(selected(ctx)).toBe('C100');
        page(ctx, input, 'PageDown');
        expect(selected(ctx)).toBe('C100');
    });

    test('a short scroll at the top moves the cell by the rows it passed', () => {
        const { ctx, input } = grid({}, [8, 2]);
        ctx.scrollTop = 45;
        page(ctx, input, 'PageUp');
        expect(ctx.scrollTop).toBe(0);
        expect(selected(ctx)).toBe('C7');
    });

    test('Page Up stops below the frozen rows, and from among them at the first row', () => {
        const { ctx, input } = grid({ fields: { frozenRows: 2 } }, [5, 1]);
        page(ctx, input, 'PageDown');
        expect(selected(ctx)).toBe('B14');
        page(ctx, input, 'PageUp');
        page(ctx, input, 'PageUp');
        expect(selected(ctx)).toBe('B3');
        ctx.selections = [{ row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 }];
        page(ctx, input, 'PageUp');
        expect(selected(ctx)).toBe('B1');
    });

    test('hidden rows take no room on the screen, a hidden landing row is stepped over, and a merge is taken whole', () => {
        const hiddenAbove = grid({ rows: [[[5, 9], { hidden: 1 }]], merges: ['C18:C20'] }, [3, 2]);
        page(hiddenAbove.ctx, hiddenAbove.input, 'PageDown');
        expect(selected(hiddenAbove.ctx)).toBe('C18:C20 C18');
        const hiddenLanding = grid({ rows: [[[13, 13], { hidden: 1 }]] }, [3, 2]);
        page(hiddenLanding.ctx, hiddenLanding.input, 'PageDown');
        expect(selected(hiddenLanding.ctx)).toBe('C15');
    });

    test('Shift grows the range by a screen from its moving end', () => {
        const { ctx, input } = grid({}, [3, 2]);
        page(ctx, input, 'PageDown', { shiftKey: true });
        expect(selected(ctx)).toBe('C4:C14 C4');
        page(ctx, input, 'PageDown', { shiftKey: true });
        expect(selected(ctx)).toBe('C4:C24 C4');
        page(ctx, input, 'PageUp', { shiftKey: true });
        expect(selected(ctx)).toBe('C4:C14 C4');
    });
});
