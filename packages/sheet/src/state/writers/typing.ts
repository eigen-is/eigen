// The writer of typing: what a person typed into one cell becomes one batch. A text that starts with = is stored as
// a formula, any other is read as a number, a date, a boolean, an error or a text, and a number typed in a format,
// such as a percent, gives its cell that format where it has none. A cell in the text format holds any of them as
// text, and bold words in a sentence keep their runs. Typed text that wraps grows its row in the same batch, so undo
// takes both back. `commitEdit` types the open editor into its cell, and keeps it open on a text that is refused, as
// one a validation rule prohibits is.

import { sheetFinder, storedText } from '@workspace/formula/text';
import { MAX_TEXT_LENGTH } from '@workspace/lib/sheets/limits';
import type { CellContent, FormatOp, InputOp, Rect, Run } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import { textOf } from '../../engine/book/extras';
import type { Book, Sheet } from '../../engine/book/handle';
import { sheetNames } from '../../engine/book/handle';
import { parseCellInput, wrapsText } from '../../engine/format';
import type { Context } from '../context';
import { cancelNormalSelected } from '../modules/cell';
import { cellPassesRule, describeValidationRule } from '../modules/data-validation';
import { committedRuns, runStyleOf, sameRunStyle } from '../modules/inline-string';
import { getCellTextInfo } from '../modules/text';
import type { Apply } from '../session';

// Types the open editor's text into the cell it was opened on and ends the edit. Text in styles other than the cell's
// own look is kept as its runs, as the old grid did; a formula never is. A refused text keeps the edit open, its text
// there to fix, as Excel does, and so does a grid that may not edit, as during a reload: false then.
export function commitEdit(ctx: Context, apply: Apply): boolean {
    const [row, column] = ctx.editingCellPosition;
    const input = ctx.getRefs().cellInput.current;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!input || !sheet) return false;
    // The editor ends a line of a contenteditable with a break of its own.
    const typed = input.innerText.endsWith('\n') ? input.innerText.slice(0, -1) : input.innerText;
    const look = sheet.look(row, column);
    const runs = typed.startsWith('=') ? [] : committedRuns(input, look);
    const rich = runs.length > 1 || (runs.length === 1 && !sameRunStyle(runStyleOf(runs[0]), runStyleOf(look)));
    if (!typeCell(ctx, apply, row, column, rich ? runs : typed)) return false;
    cancelNormalSelected(ctx);
    return true;
}

// False when the text or its batch is refused or the grid may not edit; true when it is written or the cell holds it
// already. Runs are a rich text, stored as they are.
export function typeCell(ctx: Context, apply: Apply, row: number, column: number, typed: string | Run[]): boolean {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return false;
    const read = typedContent(ctx.book, sheet, row, column, typed);
    if (typeof read === 'string') {
        ctx.warning = read;
        return false;
    }
    const { content, fa, display } = read;
    const held = sheet.content(row, column);
    if (content?.f !== undefined ? content.f === held?.f : isEqual(content, held)) return true;
    // Excel's Stop alert: a rule set to prohibit invalid input refuses it. A formula's value is known only once it
    // computes, so a typed formula is not checked, and an emptied cell is no input.
    const rule = sheet.validation(row, column)?.rule;
    if (
        rule?.prohibitInput &&
        content?.f === undefined &&
        content !== null &&
        !cellPassesRule(ctx, rule, content.s ? display : content.v, display)
    ) {
        ctx.warning = describeValidationRule(rule, 'invalid');
        return false;
    }
    const formats: FormatOp[] = [];
    const ranges: Rect[] = [[row, column, row, column]];
    if (fa) formats.push({ kind: 'format', sheet: sheet.id, ranges, set: { fa } });
    const fit = rowFit(ctx, sheet, row, column, content);
    if (fit) formats.push(fit);
    const input: InputOp = { kind: 'input', sheet: sheet.id, cells: [[row, column, null]] };
    if (content) {
        const { f, ...rest } = content;
        input.cells = [[row, column, f === undefined ? rest : { ...rest, f: 0 }]];
        if (f !== undefined) input.texts = [f];
    }
    return apply([...formats, input]);
}

// What a text typed into a cell holds, a formula as its stored text, with the number format a typed number brings
// where the cell has none and what the cell would show, which a list rule checks; or why it is refused. A cell in the
// text format holds a typed formula as its text too, as Excel does, and a cell typed over keeps its link.
export function typedContent(
    book: Book,
    sheet: Sheet,
    row: number,
    column: number,
    typed: string | Run[],
): { content: CellContent | null; fa?: string; display: string } | string {
    const text = typeof typed === 'string' ? typed : textOf(typed);
    if (text.length > MAX_TEXT_LENGTH) return 'This text is too long.';
    let read: { content: CellContent | null; fa?: string; display: string } = { content: null, display: text };
    if (typeof typed !== 'string') read.content = { s: typed };
    else if (sheet.look(row, column).fa === '@' && typed !== '') read.content = { v: typed };
    else if (typed.startsWith('=') && typed.length > 1) {
        const stored = storedText(typed, row, column, sheetFinder(sheetNames(book)));
        if (typeof stored !== 'string') return 'This formula is too long.';
        read.content = { f: stored };
    } else if (typed !== '') {
        const { content, fa, display } = valueContent(typed);
        read = { content, display, fa: (sheet.look(row, column).fa ?? 'General') === 'General' ? fa : undefined };
    }
    const link = read.content && sheet.content(row, column)?.link;
    if (read.content && link) read.content.link = link;
    return read;
}

// A typed text that is no formula read as a number, a date, a boolean, an error or a text, with the format a typed
// number brings, such as a percent: a plain number such as 3.5 brings none, as in Excel.
export function valueContent(typed: string): {
    content: Pick<CellContent, 'v' | 'e' | 'qp'>;
    fa?: string;
    display: string;
} {
    const [display, { fa, t }, value] = parseCellInput(typed);
    if (t === 'e') return { content: { v: typed, e: 1 }, display };
    if (fa === '@' && typed.startsWith("'")) return { content: { v: display, qp: 1 }, display };
    // A number that is not finite has no place on the wire, which writes it as null.
    if (t === 's' || (typeof value !== 'boolean' && !Number.isFinite(value))) return { content: { v: typed }, display };
    const brought = fa && !/^(General|0(\.0+)?)$/.test(fa) ? fa : undefined;
    return { content: { v: value }, fa: brought, display };
}

// The row height that shows a cell's wrapped text whole, as a format of its row a writer puts in the same batch, laid
// out as the painter does, 2 px in from a box 2 px smaller each way. None for a row sized by hand, hidden or tall
// enough, and for a merge, which one column does not measure.
export function rowFit(
    ctx: Context,
    sheet: Sheet,
    row: number,
    column: number,
    content: Readonly<Pick<CellContent, 's' | 'e' | 'v'>> | null,
): FormatOp | undefined {
    const look = sheet.look(row, column);
    const { size, custom, hidden } = sheet.row(row);
    const text = content?.s ? textOf(content.s) : content?.e ? undefined : content?.v;
    // The grid's own canvas measures, and gets back the state the painter left it in.
    const measure = ctx.getRefs().canvas.current?.getContext('2d');
    if (
        typeof text !== 'string' ||
        !wrapsText(look.tb, text) ||
        custom ||
        hidden ||
        sheet.merge(row, column) ||
        !measure
    ) {
        return undefined;
    }
    const left = column === 0 ? 0 : ctx.visibledatacolumn[column - 1];
    measure.save();
    const info = getCellTextInfo({ value: text, display: text, look, runs: content?.s }, measure, {
        cellWidth: ctx.visibledatacolumn[column] - left - 2,
    });
    measure.restore();
    const height = Math.ceil(info?.textHeightAll ?? 0) + 4;
    if (height <= (size ?? ctx.defaultrowlen)) return undefined;
    return { kind: 'format', sheet: sheet.id, lines: 'rows', spans: [[row, row]], set: { size: height } };
}
