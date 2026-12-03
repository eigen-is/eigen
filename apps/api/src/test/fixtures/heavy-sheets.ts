import { toA1 } from '@workspace/formula/text';
import type { CellContent, Op, Scalar } from '@workspace/lib/sheets/ops';
import type * as Y from 'yjs';
import type { SheetSpec } from './sheets-book';
import { sheetsDocOf } from './sheets-book';

// Deterministic workbook fixtures for the document-transform work (preview golden tests and the responsiveness
// benchmark), built with the one factory. Everything is derived from cell coordinates, no randomness and no clock,
// so rendered output is byte-stable across runs and the golden hash in sheets-preview.test.ts stays valid.
//
// Two sizes:
//   - buildGoldenSheets(): small, within any preview budget; exercises formulas, conditional formatting (default,
//     data bar and a cross-sheet formula rule), merges, borders, hyperlinks (allowed and blocked scheme), rotation,
//     and hostile strings the sanitizer must defang.
//   - buildHeavySheets(rows, cols): first sheet far beyond the preview budget, dense formulas and rules over the
//     whole grid, a cross-sheet formula tail, and a marker in the far corner so tests can detect whether the deep end
//     was rendered.

function num(r: number, c: number): number {
    return (r * 31 + c * 17) % 997;
}

export const GOLDEN_HEADERS = ['Region', 'Q1', 'Q2', 'Q3', 'Q4', 'Total', 'Status', 'Notes'] as const;
export const GOLDEN_ROWS = 24;
export const GOLDEN_COLS = 8;
// num(1,1..4) = 48, 65, 82, 99, asserted as the computed `=SUM(B2:E2)` result.
export const GOLDEN_ROW1_TOTAL = 48 + 65 + 82 + 99;
export const GOLDEN_XSS = '<script>alert("xss")</script>';
export const GOLDEN_SHEET2_MARKER = 'SHEET2-ONLY-CONTENT';
export const GOLDEN_OPS_EDIT = 'OPS-EDIT-APPLIED';

// The rule ids name one record of their type in the whole book, so each sheet's go under its own prefix.
const ORDERS = ['a0', 'a1', 'a2'];

export function buildGoldenSheets(): SheetSpec[] {
    const cells: Record<string, Scalar | CellContent> = {};
    for (let r = 0; r < GOLDEN_ROWS; r++) {
        for (let c = 0; c < GOLDEN_COLS; c++) {
            const at = toA1(r, c);
            if (r === 0) cells[at] = GOLDEN_HEADERS[c];
            else if (c === 0) cells[at] = `Region ${r}`;
            else if (c === 5) cells[at] = `=SUM(B${r + 1}:E${r + 1})`;
            else if (c === 6) cells[at] = `=IF(F${r + 1}>1500,"high","low")`;
            else if (c === 7) {
                if (r === 21) cells[at] = GOLDEN_XSS;
            } else cells[at] = num(r, c);
        }
    }
    cells['H3'] = 'styled';
    cells['H4'] = 'tilted';
    // One link the export keeps and one it blocks.
    cells['A2'] = { v: 'Region 1', link: { type: 'webpage', address: 'https://example.com/report' } };
    cells['A3'] = { v: 'Region 2', link: { type: 'webpage', address: 'javascript:alert(1)' } };
    const ranges = (column: number): [number, number, number, number][] => [[1, column, GOLDEN_ROWS - 1, column]];
    const dashboard: SheetSpec = {
        id: 'sheet-1',
        name: 'Dashboard',
        cells,
        looks: [
            ['H3', { bl: 1, it: 1, fc: '#7a1f1f', bg: '#fff4cc' }],
            ['H4', { rt: 45 }],
            ['B2', { bdl: { style: 8, color: '#1a5fb4' }, bdb: { style: 1, color: '#1a5fb4' } }],
        ],
        columns: [[[0, 0], { size: 120 }]],
        rows: [[[0, 0], { size: 28 }]],
        merges: ['A1:B1'],
        records: {
            conditionalFormat: {
                f1: {
                    type: 'default',
                    ranges: [[1, 1, GOLDEN_ROWS - 1, 4]],
                    order: ORDERS[0],
                    format: { cellColor: '#ffe08a', textColor: '#7a1f1f' },
                    conditionName: 'greaterThan',
                    conditionValue: [500],
                },
                f2: { type: 'dataBar', ranges: ranges(1), order: ORDERS[1], format: ['#638ec6'] },
                // A cross-sheet formula rule pins the rules reading every sheet, not only the rendered first one.
                f3: {
                    type: 'default',
                    ranges: ranges(2),
                    order: ORDERS[2],
                    format: { cellColor: '#d1f0d1' },
                    conditionName: 'formula',
                    conditionValue: ['=[sheet-2]!R[-1]C[-2]>10'],
                },
            },
        },
    };
    const data: SheetSpec = {
        id: 'sheet-2',
        name: 'Data',
        cells: { A1: num(1, 1), B1: GOLDEN_SHEET2_MARKER, A2: '=Dashboard!B2*2', B2: 'second sheet' },
    };
    return [dashboard, data, { id: 'sheet-3', name: 'Empty' }];
}

export const GOLDEN_OPS_PARTIAL_EDIT = 'ops-partial-v';

export function buildGoldenOps(): Op[][] {
    return [
        [{ kind: 'input', sheet: 'sheet-1', cells: [[5, 7, { v: GOLDEN_OPS_EDIT }]] }],
        [{ kind: 'input', sheet: 'sheet-1', cells: [[6, 0, { v: GOLDEN_OPS_PARTIAL_EDIT }]] }],
    ];
}

export const HEAVY_FAR_CORNER = 'FAR-CORNER';

export function buildHeavySheets(rows = 600, cols = 45): SheetSpec[] {
    const cells: Record<string, Scalar | CellContent> = {};
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const at = toA1(r, c);
            if (r === 0) cells[at] = `H${toA1(0, c).slice(0, -1)}`;
            else if (c > 0 && c % 5 === 0) cells[at] = `=SUM(${toA1(r, c - 4)}:${toA1(r, c - 1)})`;
            else cells[at] = num(r, c);
        }
    }
    cells[toA1(rows - 1, cols - 1)] = HEAVY_FAR_CORNER;
    const big: SheetSpec = {
        id: 'sheet-big',
        name: 'Big',
        cells,
        records: {
            conditionalFormat: {
                f1: {
                    type: 'default',
                    ranges: [[1, 0, rows - 1, cols - 1]],
                    order: ORDERS[0],
                    format: { cellColor: '#fde3e3' },
                    conditionName: 'greaterThan',
                    conditionValue: [900],
                },
                f2: { type: 'dataBar', ranges: [[1, 1, rows - 1, 1]], order: ORDERS[1], format: ['#638ec6'] },
            },
        },
    };
    const refCells: Record<string, Scalar | CellContent> = {};
    for (let r = 0; r < Math.min(rows, 200); r++) {
        refCells[toA1(r, 0)] = `=Big!A${r + 1}*2`;
        refCells[toA1(r, 1)] = num(r, 1);
    }
    return [big, { id: 'sheet-refs', name: 'Refs', cells: refCells }];
}

export function buildHeavyOps(batches = 40, opsPerBatch = 25, rows = 600, cols = 45): Op[][] {
    const result: Op[][] = [];
    for (let b = 0; b < batches; b++) {
        const batch: Op[] = [];
        for (let i = 0; i < opsPerBatch; i++) {
            const r = 1 + ((b * opsPerBatch + i) % (rows - 2));
            const c = (b + i) % Math.min(cols, 4);
            batch.push({ kind: 'input', sheet: 'sheet-big', cells: [[r, c, { v: num(r + b, c + 1) }]] });
        }
        result.push(batch);
    }
    return result;
}

// Seeds a collab doc the way a tab leaves one: one snapshot write, then each batch in its own transaction, so data.db
// accumulates a real update-row history (the capture path must carry the snapshot and the updates, not one blob). The
// snapshot is stored uncomputed, so a reader computes its formulas.
export function seedSheetsDoc(doc: Y.Doc, sheets: SheetSpec[], batches: Op[][]): void {
    sheetsDocOf(sheets, { batches, uncomputed: true }, doc);
}
