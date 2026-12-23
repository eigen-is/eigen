// The writer of typing: what a person typed into a cell becomes one batch, so one undo takes all of it back: what the
// cell then holds, the number format a number such as €5 or a formula such as =TODAY() gives it, and the height its row
// is fitted to. `commitEdit` types the open editor, and the writers that type many cells, such as a paste of text, type
// them through `typedCells`. `rowFit` is the row's fit, which the looks writers add too.

import { formatKind, numberDisplay } from '@workspace/formula/format';
import { ERROR_LITERALS, GRID_COLUMNS, sheetFinder, storedText } from '@workspace/formula/text';
import { cellFontSize, fittedRowHeight } from '@workspace/lib/sheets';
import { MAX_TEXT_LENGTH } from '@workspace/lib/sheets/limits';
import type {
    CellContent,
    FormatOp,
    InputContent,
    InputOp,
    Op,
    Placed,
    Rect,
    Run,
    Span,
} from '@workspace/lib/sheets/ops';
import { textIndex } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import { textOf } from '../../engine/book/extras';
import type { Book, Sheet } from '../../engine/book/handle';
import { sheetNames } from '../../engine/book/handle';
import { formatAfter, parseCellInput, wrapsText } from '../../engine/format';
import { formulaFormat } from '../../engine/formula-format';
import type { Context } from '../context';
import { cancelNormalSelected } from '../modules/cell';
import { cellEditText } from '../modules/cell-editor';
import { cellPassesRule, describeValidationRule } from '../modules/data-validation';
import { committedRuns, runStyleOf, sameRunStyle } from '../modules/inline-string';
import type { CellTextParts } from '../modules/text';
import { getCellTextInfo } from '../modules/text';
import { textPartsAt } from '../render/cell-text';
import type { Apply } from '../session';

// Why a text a writer reads as typed is refused, as the person is told.
export const TOO_LONG = { text: 'This text is too long.', formula: 'This formula is too long.' } as const;

// Types the open editor's text into its cell and ends the edit, text in another style than the cell's kept as runs. A
// refused text, or a grid that may not edit, keeps the edit open with its text to fix, as Excel does: false then.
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
    const held = sheet.content(row, column);
    const look = sheet.look(row, column);
    // The editor can open with less than the cell holds, such as 12% for 12.345%, so that text typed back is no edit.
    const less = held?.qp || (typeof held?.v === 'number' && look.fa !== '@');
    if (less && held.f === undefined && typed === cellEditText(sheet, row, column)) return true;
    const read = typedContent(ctx.book, sheetFinder(sheetNames(ctx.book)), sheet, row, column, typed);
    if (typeof read === 'string') {
        ctx.warning = read;
        return false;
    }
    const { content, fa, display } = read;
    if (fa === undefined && (content?.f !== undefined ? content.f === held?.f : isEqual(content, held))) return true;
    // Excel's Stop alert: a rule set to prohibit invalid input refuses it. A formula's value is known only once it
    // computes, so a typed formula is not checked, and an emptied cell is no input.
    const rule = sheet.validation(row, column)?.rule;
    if (
        rule?.reject &&
        content?.f === undefined &&
        content !== null &&
        !cellPassesRule(ctx, rule, content.s ? display : content.v, display)
    ) {
        ctx.warning = describeValidationRule(rule, 'invalid');
        return false;
    }
    const formats: FormatOp[] = [];
    if (fa !== undefined) formats.push(formatOp(sheet, [[row, column, row, column]], fa));
    const value = content?.v ?? display;
    const parts = { value, display: numberDisplay(value, fa ?? look.fa), look, runs: content?.s };
    const fit = content?.f === undefined && rowFit(ctx, sheet, row, [[column, parts]]);
    if (fit) formats.push(fit);
    const input: InputOp = { kind: 'input', sheet: sheet.id, cells: [[row, column, null]] };
    if (content) {
        const { f, ...rest } = content;
        input.cells = [[row, column, f === undefined ? rest : { ...rest, f: 0 }]];
        if (f !== undefined) input.texts = [f];
    }
    return apply([...formats, input]);
}

// What a cell holds once a text is typed into it, the text a rule on the cell reads, and its new number format where that
// changes. A list's 5 is the 5 typed, also in a cell that shows it as 5.00.
type Typed = { content: CellContent | null; display: string; fa?: string };

// What a typed text makes of a cell, or why it is refused. A cell in the text format holds a formula as text, as Excel
// does, and a cell typed over keeps its link.
function typedContent(
    book: Book,
    find: (name: string) => { readonly id: string } | undefined,
    sheet: Sheet,
    row: number,
    column: number,
    typed: string | Run[],
): Typed | string {
    const text = typeof typed === 'string' ? typed : textOf(typed);
    if (text.length > MAX_TEXT_LENGTH) return TOO_LONG.text;
    let read: Typed = { content: null, display: text };
    const plainText = sheet.look(row, column).fa === '@';
    if (typeof typed !== 'string') {
        const runs = plainText ? typed : unquoted(typed);
        read = { content: runs.length > 0 ? { s: runs } : null, display: textOf(runs) };
    } else if (plainText && typed !== '') read.content = { v: typed };
    else if (typed.startsWith('=') && typed.length > 1) {
        const stored = storedText(typed, row, column, find);
        if (typeof stored !== 'string') return TOO_LONG.formula;
        read = { content: { f: stored }, display: text, fa: typedFormulaFormat(book, sheet, row, column, stored) };
    } else if (typed !== '') read = typedValue(book, sheet, row, column, typed);
    const link = read.content && sheet.content(row, column)?.link;
    if (read.content && link) read.content.link = link;
    return read;
}

// Rich text without the quote it was typed behind, which it needs no mark for, as runs are never read as a number.
function unquoted(runs: Run[]): Run[] {
    if (!runs[0].v.startsWith("'")) return runs;
    return [{ ...runs[0], v: runs[0].v.slice(1) }, ...runs.slice(1)].filter(({ v }) => v !== '');
}

// The number format a formula gives the cell it is typed in, where that changes. A cell keeps a format of its own, but
// a date or a time its old formula gave goes with that formula, or =1+1 typed over =TODAY() would show a date.
function typedFormulaFormat(book: Book, sheet: Sheet, row: number, column: number, stored: string): string | undefined {
    const host = { book, sheet, row, column };
    const held = sheet.look(row, column).fa ?? 'General';
    if (held !== 'General') {
        const old = sheet.content(row, column)?.f;
        const kind = formatKind(held);
        const given = old !== undefined && (kind === 'date' || kind === 'time') && formulaFormat(host, old) === held;
        if (!given) return undefined;
    }
    const fa = formulaFormat(host, stored);
    return fa === held ? undefined : fa;
}

// A typed value in the cell's format or the one it brings. A rule that names the text itself, such as a list with the
// option €5, keeps it as that text; a rule on its length does not name it.
function typedValue(book: Book, sheet: Sheet, row: number, column: number, typed: string): Typed {
    const { content, fa: brought } = valueContent(typed);
    const { v: value } = content;
    const held = sheet.look(row, column).fa ?? 'General';
    const fa = typeof value === 'number' ? formatAfter(held, brought) : held;
    const display = numberDisplay(value, brought);
    const rule = typeof value === 'string' ? undefined : sheet.validation(row, column)?.rule;
    if (
        rule &&
        rule.type !== 'length' &&
        !cellPassesRule({ book }, rule, value, display) &&
        cellPassesRule({ book }, rule, typed, typed)
    ) {
        return { content: { v: typed }, display: typed };
    }
    return { content, display, fa: fa === held ? undefined : fa };
}

function formatOp(sheet: Sheet, ranges: Rect[], fa: string): FormatOp {
    const op = { kind: 'format', sheet: sheet.id, ranges } as const;
    return fa === 'General' ? { ...op, clear: ['fa'] } : { ...op, set: { fa } };
}

// The cells a writer types, each text read as a person typing it into its cell would have it read: one input, and
// an op for each number format the typed numbers give their cells. A text past its bound refuses them all, with the
// reason.
export function typedCells(book: Book, sheet: Sheet, typed: readonly Placed<string>[]): Op[] | string {
    const find = sheetFinder(sheetNames(book));
    const texts = new Map<string, number>();
    const cells: Placed<InputContent | null>[] = [];
    const brought = new Map<string, Rect[]>();
    for (const [row, column, text] of typed) {
        const read = typedContent(book, find, sheet, row, column, text);
        if (typeof read === 'string') return read;
        const { content, fa } = read;
        if (fa !== undefined) {
            const ranges = brought.get(fa) ?? [];
            brought.set(fa, ranges);
            ranges.push([row, column, row, column]);
        }
        cells.push([row, column, content && indexed(texts, content)]);
    }
    const input: InputOp = { kind: 'input', sheet: sheet.id, cells: cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]) };
    if (texts.size > 0) input.texts = [...texts.keys()];
    return [...[...brought].map(([fa, ranges]) => formatOp(sheet, ranges, fa)), input];
}

// A content as an input op lists it: its formula by the index of its text.
export function indexed(texts: Map<string, number>, { f, ...rest }: CellContent): InputContent {
    return f === undefined ? rest : { ...rest, f: textIndex(texts, f) };
}

// A typed text that is no formula read as a number, a date, a boolean, an error or a text, with the format a typed
// number brings.
export function valueContent(typed: string): { content: Pick<CellContent, 'v' | 'e' | 'qp'>; fa?: string } {
    if (ERROR_LITERALS.includes(typed)) return { content: { v: typed, e: 1 } };
    if (typed.startsWith("'")) return { content: { v: typed.slice(1), qp: 1 } };
    const { value, fa } = parseCellInput(typed, new Date().getFullYear());
    return { content: { v: value }, fa };
}

// The row height a writer puts in the same batch once the cells in `written` hold their new text, as Excel fits a row
// no one sized by hand or hid: its tallest cell laid out as the painter lays it out, never below the default.
export function rowFit(
    ctx: Context,
    sheet: Sheet,
    row: number,
    written: readonly (readonly [column: number, parts: CellTextParts])[],
): Extract<FormatOp, { lines: 'rows' | 'columns' }> | undefined {
    const { size, custom, hidden } = sheet.row(row);
    const measure = ctx.getRefs().canvas.current?.getContext('2d');
    if (custom || hidden || !measure) return undefined;
    const now = size ?? ctx.defaultrowlen;
    const heightOf = (column: number, parts: CellTextParts) => {
        const merge = sheet.merge(row, column);
        if (merge && (merge[0] !== merge[2] || merge[1] !== column)) return 0;
        const left = column === 0 ? 0 : ctx.visibledatacolumn[column - 1];
        const cellWidth = ctx.visibledatacolumn[merge?.[3] ?? column] - left - 2;
        if (parts.look.rt) {
            const info = getCellTextInfo(parts, measure, { cellWidth });
            return info ? Math.ceil(info.textHeightAll ?? 0) + 4 : 0;
        }
        // A line is as tall as the cell's largest run, and text that does not wrap is one line, as in Google Sheets.
        const points = Math.max(
            ...[parts.look, ...(parts.runs ?? [])].map(({ fs }) => cellFontSize(fs ?? parts.look.fs)),
        );
        const lines = wrapsText(parts.look.tb, parts.value)
            ? (getCellTextInfo(parts, measure, { cellWidth })?.values.at(-1)?.splitIndex ?? 0) + 1
            : 1;
        return fittedRowHeight(lines, points);
    };
    let height = Math.max(0, ...written.map(([column, parts]) => heightOf(column, parts)));
    // Only a row that shrinks asks its other cells how tall they are.
    if (height < now && size !== undefined) {
        const columns = new Set(written.map(([column]) => column));
        for (const { c } of sheet.values([row, 0, row, GRID_COLUMNS - 1])) {
            if (!columns.has(c)) height = Math.max(height, heightOf(c, textPartsAt(sheet, row, c, sheet.look(row, c))));
        }
        height = Math.max(height, ctx.defaultrowlen);
    }
    if (height === now || (height < now && size === undefined)) return undefined;
    const spans: Span[] = [[row, row]];
    if (height === ctx.defaultrowlen) return { kind: 'format', sheet: sheet.id, lines: 'rows', spans, clear: ['size'] };
    return { kind: 'format', sheet: sheet.id, lines: 'rows', spans, set: { size: height } };
}
