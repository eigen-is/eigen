// The ranges of a conditional format or a validation rule as the text a person reads and types, such as "B2:B6, D1",
// and back, and the grid's selection in the same words, which a range field fills in. A whole column is B:B and runs to
// the grid's last row, so the rule covers rows added later. onSheet lets a rule's editor stay on the rule's own sheet
// while the person looks at another.

import { columnLabel, GRID_COLUMNS, GRID_ROWS, quoteSheetName, rangeToA1 } from '@workspace/formula/text';
import { MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import { resolveCellRange } from '../../engine/formula-utils';
import type { Context } from '../context';
import { selectedRanges } from './selection';

// What a form that takes a range says when it names no cells, such as a link's or a rule's.
export const NO_RANGE_MESSAGE = 'Enter a cell range, such as A1:B10';

// The context as it reads `sheetId`. A writer takes the real one, as a notice set on the copy is lost.
export function onSheet(ctx: Context, sheetId: string): Context {
    return ctx.currentSheetId === sheetId ? ctx : { ...ctx, currentSheetId: sheetId };
}

// The ranges a comma-separated text names, or undefined when a part names no cells or another sheet, or there are more
// than a rule may hold.
export function ruleRanges(ctx: Context, text: string): Rect[] | undefined {
    const parts = text.split(',');
    if (parts.length > MAX_RULE_RANGES) return undefined;
    const ranges: Rect[] = [];
    for (const part of parts) {
        // No sheet name is found, so a part that names one is refused.
        const range = resolveCellRange(() => undefined, part.trim(), ctx.currentSheetId);
        if (!range) return undefined;
        ranges.push([range.row[0], range.column[0], range.row[1], range.column[1]]);
    }
    return ranges;
}

export function rangesText(ranges: readonly Rect[]): string {
    return ranges.map(rangeText).join(', ');
}

// The selected ranges as a field of a rule on `sheetId` holds them: every one, or the last alone.
export function selectionText(ctx: Context, sheetId: string, several: boolean): string {
    const ranges = selectedRanges(ctx);
    const picked = several ? ranges : ranges.slice(-1);
    const sheet = ctx.currentSheetId === sheetId ? undefined : ctx.book.sheet(ctx.currentSheetId);
    const prefix = sheet ? `${quoteSheetName(sheet.fields.name)}!` : '';
    return picked.map((range) => prefix + rangeText(range)).join(', ');
}

function rangeText([top, left, bottom, right]: Rect): string {
    if (top === 0 && bottom === GRID_ROWS - 1) return `${columnLabel(left)}:${columnLabel(right)}`;
    if (left === 0 && right === GRID_COLUMNS - 1) return `${top + 1}:${bottom + 1}`;
    return rangeToA1({ row: [top, bottom], column: [left, right] });
}
