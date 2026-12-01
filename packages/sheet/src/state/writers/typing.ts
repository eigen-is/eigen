// The writer of typing: what a person typed into one cell becomes one batch. A text that starts with = is stored as
// a formula, any other is read as a number, a date, a boolean, an error or a text, as the old grid read it, and a
// number typed in a format, such as a percent, gives its cell that format where it has none. Typed text that wraps
// grows its row to show it whole, measured here and written in the same batch, so undo takes both back. Typing what
// the cell holds already writes nothing. `commitEdit` types the open editor's text into its cell, and keeps the editor
// open on a text that is refused.

import { sheetFinder, storedText } from '@workspace/formula/text';
import type { FormatOp, InputContent, InputOp } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import { textOf } from '../../engine/book/extras';
import { parseCellInput, wrapsText } from '../../engine/format';
import type { Context } from '../context';
import { cancelNormalSelected } from '../modules/cell';
import { getCellTextInfo } from '../modules/text';
import type { Apply } from '../session';

// Types the open editor's text into the cell it was opened on and ends the edit. A refused text keeps the edit open,
// its text there to fix, as Excel does, and so does a grid that may not edit, as during a reload: false then.
export function commitEdit(ctx: Context, apply: Apply): boolean {
    const [row, column] = ctx.editingCellPosition;
    const typed = ctx.getRefs().cellInput.current?.innerText ?? '';
    // The editor ends a line of a contenteditable with a break of its own.
    if (!typeCell(ctx, apply, row, column, typed.endsWith('\n') ? typed.slice(0, -1) : typed)) return false;
    cancelNormalSelected(ctx);
    return true;
}

// False when the text is refused or the grid may not edit; true when it is written or the cell holds it already.
export function typeCell(ctx: Context, apply: Apply, row: number, column: number, typed: string): boolean {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return false;
    const look = sheet.look(row, column);
    const formats: FormatOp[] = [];
    const input: InputOp = { kind: 'input', sheet: sheet.id };
    let content: InputContent | null = null;
    if (typed.startsWith('=') && typed.length > 1) {
        const stored = storedText(
            typed,
            row,
            column,
            sheetFinder(ctx.book.sheets().map(({ id, fields }) => ({ id, name: fields.name }))),
        );
        if (typeof stored !== 'string') {
            ctx.warning = 'This formula is too long.';
            return false;
        }
        if (stored === sheet.content(row, column)?.f) return true;
        input.texts = [stored];
        content = { f: 0 };
    } else if (look.fa === '@') content = { v: typed };
    else if (typed !== '') {
        const [shown, { fa, t }, value] = parseCellInput(typed);
        if (t === 'e') content = { v: typed, e: 1 };
        else if (fa === '@' && typed.startsWith("'")) content = { v: shown, qp: 1 };
        else if (t === 's' || typeof value === 'string') content = { v: typed };
        else {
            content = { v: value };
            // A plain number stays in the general format, as in Excel: the old grid gave 3.5 the format 0.0.
            if (fa && !/^(General|0(\.0+)?)$/.test(fa) && (look.fa ?? 'General') === 'General') {
                formats.push({ kind: 'format', sheet: sheet.id, ranges: [[row, column, row, column]], set: { fa } });
            }
        }
    }
    const held = sheet.content(row, column);
    // A rich cell opened and closed with its text as it was keeps its runs, and a cell typed over keeps its link.
    if (held?.s && textOf(held.s) === typed) return true;
    if (content && held?.link) content.link = held.link;
    if (content?.f === undefined && isEqual(content, held)) return true;
    // Text that wraps grows its row to show it whole, laid out as the painter does, 2 px in from a box 2 px smaller
    // each way. A row sized by hand or tall enough stays, and a merge, which one column does not measure, grows none.
    const { size, custom, hidden } = sheet.row(row);
    const text = content?.e ? undefined : content?.v;
    // The grid's own canvas measures, and gets back the state the painter left it in.
    const measure = ctx.getRefs().canvas.current?.getContext('2d');
    if (
        typeof text === 'string' &&
        wrapsText(look.tb, text) &&
        !custom &&
        !hidden &&
        !sheet.merge(row, column) &&
        measure
    ) {
        const left = column === 0 ? 0 : ctx.visibledatacolumn[column - 1];
        measure.save();
        const info = getCellTextInfo({ value: text, display: text, look }, measure, {
            cellWidth: ctx.visibledatacolumn[column] - left - 2,
        });
        measure.restore();
        const height = Math.ceil(info?.textHeightAll ?? 0) + 4;
        if (height > (size ?? ctx.defaultrowlen)) {
            formats.push({
                kind: 'format',
                sheet: sheet.id,
                lines: 'rows',
                spans: [[row, row]],
                set: { size: height },
            });
        }
    }
    input.cells = [[row, column, content]];
    apply([...formats, input]);
    return true;
}
