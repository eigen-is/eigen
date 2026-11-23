import { describe, expect, test } from 'bun:test';
import { SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import type { Context } from '../../../state/context';

import { applyOpBatch } from '../../../state/modules/apply-ops';
import { deleteSheet } from '../../../state/modules/sheet';
import { changeSheet } from '../../../state/view';
import { contextFactory } from '../factories/context';

function twoSheetContext() {
    const ctx = contextFactory({ defaultrowlen: SHEET_DEFAULT_ROW_HEIGHT, defaultcollen: SHEET_DEFAULT_COL_WIDTH });
    const second = ctx.sheets![1];
    second.defaultRowHeight = 30;
    second.defaultColWidth = 100;
    second.config = { rowlen: { 1: 50 }, columnlen: { 2: 40 } };
    second.showGridLines = 0;
    return ctx as Context;
}

describe('changeSheet', () => {
    test('a sheet opened for the first time gets a cursor on A1', () => {
        const ctx = twoSheetContext();
        changeSheet(ctx, 'id_2');
        expect(ctx.selections).toHaveLength(1);
        expect(ctx.selections?.[0]).toMatchObject({ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 });
    });

    test('restores the scroll and selection recorded when the target sheet was left', () => {
        const ctx = twoSheetContext();
        ctx.scrollLeft = 120;
        ctx.scrollTop = 340;
        changeSheet(ctx, 'id_2');
        expect(ctx.scrollRequest).toEqual({ left: 0, top: 0 });
        changeSheet(ctx, 'id_1');
        expect(ctx.scrollRequest).toEqual({ left: 120, top: 340 });
        expect(ctx.selections?.[0]).toMatchObject({ row: [0, 0], column: [1, 1] });
    });

    test('closes the cell editor and any formula range selection', () => {
        const ctx = twoSheetContext();
        ctx.editingCellPosition = [1, 1];
        ctx.formulaCache.rangestart = true;
        ctx.formulaRangeSelect = { rangeIndex: 0, left: 0, top: 0, width: 10, height: 10 };
        changeSheet(ctx, 'id_2');
        expect(ctx.editingCellPosition).toEqual([]);
        expect(ctx.formulaCache.rangestart).toBe(false);
        expect(ctx.formulaRangeSelect).toBeUndefined();
    });
});

// Tab order is `order`, not array position; C is hidden.
function tabOrderContext() {
    const ctx = twoSheetContext();
    const data = () => [
        [null, null],
        [null, null],
    ];
    ctx.sheets = [
        { name: 'A', id: 'a', order: 2, data: data(), config: {} },
        { name: 'B', id: 'b', order: 0, data: data(), config: {} },
        { name: 'C', id: 'c', order: 1, hide: 1, data: data(), config: {} },
        { name: 'D', id: 'd', order: 3, data: data(), config: {}, defaultRowHeight: 30 },
    ];
    ctx.currentSheetId = 'a';
    return ctx;
}

describe('firstVisibleSheetId', () => {});

describe('leaving a sheet that goes away', () => {
    test('a peer deleting a sheet applies for a viewer', () => {
        const ctx = tabOrderContext();
        ctx.allowEdit = false;
        deleteSheet(ctx, 'a');
        expect(ctx.sheets.map((sheet) => sheet.id)).toContain('a');
        const applied = applyOpBatch(ctx, [{ op: 'deleteSheet', id: 'a', path: [], value: { id: 'a' } }]);
        expect(applied?.ctx.sheets.map((sheet) => sheet.id)).not.toContain('a');
    });
});
