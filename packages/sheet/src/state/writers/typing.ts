// The writer of typing: what a person typed into one cell becomes one batch. A text that starts with = is stored as
// a formula, any other is read as a number, a date, a boolean, an error or a text, as the old grid read it, and a
// number typed in a format, such as a percent, gives its cell that format where it has none. Typed text that wraps
// grows its row to show it whole, measured here and written in the same batch, so undo takes both back. Typing what
// the cell holds already writes nothing. `commitEdit` types the open editor's text into its cell.

import { sheetFinder, storedText } from '@workspace/formula/text';
import type { FormatOp, InputContent, InputOp } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import type { Sheet } from '../../engine/book/handle';
import { parseCellInput, wrapsText } from '../../engine/format';
import type { Context } from '../context';
import { cancelNormalSelected } from '../modules/cell';
import { getCellTextInfo } from '../modules/text';
import type { Apply } from '../session';

// Ends the open edit and types its text into the cell it was opened on.
export function commitEdit(ctx: Context, apply: Apply): void {
    const [row, column] = ctx.editingCellPosition;
    const typed = ctx.getRefs().cellInput.current?.innerText ?? '';
    cancelNormalSelected(ctx);
    // The editor ends a line of a contenteditable with a break of its own.
    typeCell(ctx, apply, row, column, typed.endsWith('\n') ? typed.slice(0, -1) : typed);
}

export function typeCell(ctx: Context, apply: Apply, row: number, column: number, typed: string): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const look = sheet.look(row, column);
    const formats: FormatOp[] = [];
    const input: InputOp = { kind: 'input', sheet: sheet.id, cells: [[row, column, null]] };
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
            return;
        }
        if (stored === sheet.content(row, column)?.f) return;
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
    if (content?.f === undefined && isEqual(content, held)) return;
    const fit = typeof content?.v === 'string' && !content.e ? fitRow(ctx, sheet, row, column, content.v) : undefined;
    if (fit) formats.push(fit);
    input.cells = [[row, column, content]];
    apply([...formats, input]);
}

// The format that grows a row to show a cell's wrapped text whole, laid out as the painter does, 2 px in from a box 2
// px smaller each way, or none: a row sized by hand or tall enough stays, and a merge, which one column does not
// measure, grows none.
function fitRow(ctx: Context, sheet: Sheet, row: number, column: number, text: string): FormatOp | undefined {
    const look = sheet.look(row, column);
    const { size, custom, hidden } = sheet.row(row);
    if (!wrapsText(look.tb, text) || custom || hidden || sheet.merge(row, column)) return undefined;
    // The grid's own canvas measures, and gets back the state the painter left it in.
    const measure = ctx.getRefs().canvas.current?.getContext('2d');
    if (!measure) return undefined;
    const left = column === 0 ? 0 : ctx.visibledatacolumn[column - 1];
    measure.save();
    const info = getCellTextInfo({ value: text, display: text, look }, measure, {
        cellWidth: ctx.visibledatacolumn[column] - left - 2,
    });
    measure.restore();
    if (info?.textHeightAll === undefined) return undefined;
    const height = Math.ceil(info.textHeightAll) + 4;
    if (height <= (size ?? ctx.defaultrowlen)) return undefined;
    return { kind: 'format', sheet: sheet.id, lines: 'rows', spans: [[row, row]], set: { size: height } };
}
