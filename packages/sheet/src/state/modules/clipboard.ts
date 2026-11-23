// The grid's side of the system clipboard. A copy or a cut of cells builds what the clipboard carries, an HTML table of
// the cells' values and styles and the same cells as TSV, and keeps it here as the pending copy. The Workbook's copy
// listener takes it and puts it on the clipboard. A menu row has no copy event of its own, so it fires one, for cells
// and for a selected image or chart alike.

import { cellsToTsv } from '@workspace/lib/clipboard';
import { escapeHtml } from '@workspace/lib/html';
import type { CellBorderSides } from '@workspace/lib/sheets';
import {
    borderSidesToCss,
    lookBorderSides,
    mergeEdgeSides,
    sheetDefaultColWidth,
    sheetDefaultRowHeight,
} from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';
import { numberText } from '../../engine/format';
import type { Context } from '../context';
import { styleObjectToCss } from '../utils';
import { carriedLines } from './carry';
import { getStyleByCell, scalarText } from './cell';
import type { RuleFrame } from './condition-format';
import { conditionalStyles, READ_BUDGET_MS } from './condition-format';
import { hexColor } from './inline-string';

// Marks clipboard HTML as copied from a sheet.
export const COPY_ACTION_TABLE_MARKER = 'sheet-copy-action-table';

export const SLOW_RULE_COPY = 'Some conditional format colors were left out of the copy, because a rule is too slow.';

type PendingCopy = { html: string; plainText: string; cellText: string };

let pending: PendingCopy | null = null;

export function consumePendingCopy(): PendingCopy | null {
    const result = pending;
    pending = null;
    return result;
}

// A copy from a menu runs outside a copy event, so the browser would not write the clipboard. execCommand('copy')
// fires one, whose listener writes every MIME type, the Eigen ones included, which navigator.clipboard.write cannot.
export function flushPendingCopy() {
    if (pending == null) return;
    document.execCommand('copy');
}

// A selected image or chart writes itself in the Workbook's copy and cut listener, which a menu row reaches through
// the event execCommand fires, so a menu copies and cuts the way ⌘C and ⌘X do.
export function copyActiveObject(cut: boolean) {
    document.execCommand(cut ? 'cut' : 'copy');
}

// A copy or cut of the selection, hidden cells too, as a paste in this tab would land them. The Eigen text item holds
// the text unquoted, since a consumer reads it as text rather than as TSV. A formula rule too slow to answer every
// cell in READ_BUDGET_MS leaves the colors of the cells it did not reach out, and the copy says so.
export function copy(ctx: Context, { cut = false }: { cut?: boolean } = {}) {
    const ranges = ctx.selections ?? [];
    const sheetId = ctx.currentSheetId;
    const sheet = ctx.book.sheet(sheetId);
    if (!sheet) return;
    const lines = carriedLines(ctx, sheetId, ranges);
    if (!lines) return;
    const { rows, columns } = lines;

    const rect: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const range of ranges) {
        rect[0] = Math.min(rect[0], range.row[0]);
        rect[2] = Math.max(rect[2], range.row[1]);
        rect[1] = Math.min(rect[1], range.column[0]);
        rect[3] = Math.max(rect[3], range.column[1]);
    }
    const frame: RuleFrame = { until: performance.now() + READ_BUDGET_MS, late: false };
    const cfCompute = conditionalStyles(ctx, [rect], frame);

    let colgroup = '';
    let body = '';
    const text: string[][] = [];

    for (const [i, r] of rows.entries()) {
        body += '<tr>';
        const textRow: string[] = [];
        text.push(textRow);

        for (const [j, c] of columns.entries()) {
            if (i === 0)
                colgroup += `<colgroup width="${sheet.column(c).size ?? sheetDefaultColWidth(sheet.fields)}px"></colgroup>`;

            const merge = sheet.merge(r, c);
            // A merge writes one td, on its first cell, so the other cells it covers have none.
            if (merge && (merge[0] !== r || merge[1] !== c)) {
                textRow.push('');
                continue;
            }

            let style = j === 0 ? `height:${sheet.row(r).size ?? sheetDefaultRowHeight(sheet.fields)}px;` : '';
            style += styleObjectToCss(getStyleByCell(ctx, r, c, cfCompute));
            const border = merge ? mergeBorders(sheet, merge, rect) : (lookBorderSides(sheet.look(r, c)) ?? {});
            // A border's color comes from a collaborator or an xlsx, so only a plain color reaches the copied HTML.
            for (const decl of borderSidesToCss(border, (color) => hexColor(color) ?? 'transparent')) {
                style += `${decl};`;
            }
            const span = merge ? `rowspan="${merge[2] - merge[0] + 1}" colspan="${merge[3] - merge[1] + 1}"` : '';

            const cellText = copiedCellText(sheet, r, c);
            textRow.push(cellText);
            // The style lands inside an attribute, which the HTML parser decodes before CSS sees it.
            body += `<td ${span} style="${escapeHtml(style)}">${escapeHtml(cellText)}</td>`;
        }

        body += '</tr>';
    }

    const id = crypto.randomUUID();
    const copyRange = ranges.map(({ row, column }) => ({ row, column }));
    ctx.formulaRangeSelections = copyRange;
    // The engine's own clipboard: the copied ranges, which a paste in this tab reads back from the live cells.
    ctx.copyState = { id, cut, dataSheetId: sheetId, copyRange };
    pending = {
        html: `<table data-type="${COPY_ACTION_TABLE_MARKER}" data-copy-id="${id}">${colgroup}${body}</table>`,
        plainText: cellsToTsv(text),
        cellText: text.map((row) => row.join('\t')).join('\n'),
    };
    if (frame.late) ctx.warnDialog = SLOW_RULE_COPY;
}

// A merge's td carries the sides of its cells on its outer edge, the cells inside the copied rectangle read row by row,
// the diagonal its first cell's alone.
function mergeBorders(sheet: Sheet, merge: Rect, [top, left, bottom, right]: Rect): CellBorderSides {
    const sides: CellBorderSides = {};
    for (let r = Math.max(merge[0], top); r <= Math.min(merge[2], bottom); r += 1) {
        for (let c = Math.max(merge[1], left); c <= Math.min(merge[3], right); c += 1) {
            const own = lookBorderSides(sheet.look(r, c));
            if (own) Object.assign(sides, mergeEdgeSides(own, merge, r, c));
        }
    }
    return sides;
}

// The text a copy writes for a cell, in its td and in the TSV. A width format such as w0 shows the raw value, and
// every other cell its display text.
function copiedCellText(sheet: Sheet, r: number, c: number): string {
    const value = sheet.value(r, c);
    if (value === null) return '';
    const fa = sheet.look(r, c).fa ?? 'General';
    if (/^(w|W)((0?)|(0\.0+))$/.test(fa)) return scalarText(sheet, r, c);
    // General cuts a number to 11 characters; the clipboard carries Excel's 15 significant digits instead.
    if (typeof value === 'number' && fa === 'General') return numberText(value);
    return sheet.display(r, c);
}
