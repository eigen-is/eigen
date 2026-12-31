// The writer of typing: what a person typed into a cell becomes one batch, so one undo takes all of it back: what the
// cell then holds, the number format a number such as €5 or a formula such as =TODAY() gives it, and the height its row
// is fitted to. `commitEdit` types what a person changed in the open editor, `saveEdit` and `saveEditThen` do before a
// change that leaves its cell, and the writers that type many cells, such as a paste of text, type them through
// `typedCells`. `rowFit` is the row's fit, which the looks writers add too.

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
import type { CellStyle } from '../../engine/types';
import type { Context } from '../context';
import { closeCellEditor, openCellGone, quotedText, readsAsOther } from '../modules/cell-editor';
import { cellPassesRule, describeValidationRule } from '../modules/data-validation';
import { committedRuns, editorText, restoreEditorSelection, runStyleOf, sameRunStyle } from '../modules/inline-string';
import { lineEdges } from '../modules/location';
import type { CellTextParts } from '../modules/text';
import { getCellTextInfo } from '../modules/text';
import { CELL_GONE } from '../notices';
import { textPartsAt } from '../render/cell-text';
import type { Apply, Recipe } from '../session';

// Why a text a writer reads as typed is refused, as the person is told.
export const TOO_LONG = { text: 'This text is too long.', formula: 'This formula is too long.' } as const;

// Types the open editor's text into its cell and ends the edit. A text that is refused or whose cell is gone keeps the
// edit open, to be fixed or copied, as Excel does: false then. Cleared, a gone cell closes, as a phone has no Escape.
export function commitEdit(ctx: Context, apply: Apply): boolean {
    const [row, column] = ctx.editingCellPosition;
    const input = ctx.getRefs().cellInput.current;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!input || !sheet) return false;
    const look = sheet.look(row, column);
    const typed = editorContent(input, look);
    if (openCellGone(ctx)) {
        if (typed === '') closeCellEditor(ctx);
        else ctx.warning = CELL_GONE;
        return typed === '';
    }
    const loaded = loadedEditor(ctx);
    if (!loaded || !isEqual(typed, editorContent(loaded, look))) {
        let text = typed;
        // Runs open as spans with no quote, so with their looks taken off they stay the text they were, and a text
        // keeps an apostrophe of its own.
        if (typeof typed === 'string' && loaded?.querySelector('span')) {
            const before = editorText(loaded);
            const kept = typed === before && readsAsOther(typed);
            if (kept || before.startsWith("'")) text = quotedText(sheet, row, column, typed, kept);
        }
        if (!typeCell(ctx, apply, row, column, text)) return false;
    }
    closeCellEditor(ctx);
    return true;
}

// The editor as it opened, or nothing where a typed key opened it. It is read in the cell's look of now, as a peer can
// change that.
function loadedEditor(ctx: Context): HTMLElement | undefined {
    if (ctx.editingCellLoaded === undefined) return undefined;
    const loaded = document.createElement('div');
    loaded.innerHTML = ctx.editingCellLoaded;
    return loaded;
}

// What an editor holds: runs where some of its text has a look of its own, else the text.
function editorContent(input: HTMLElement, look: CellStyle): string | Run[] {
    const text = editorText(input);
    const runs = text.startsWith('=') ? [] : committedRuns(input, look);
    const rich = runs.length > 1 || (runs.length === 1 && !sameRunStyle(runStyleOf(runs[0]), runStyleOf(look)));
    return rich ? runs : text;
}

// Types the open edit, if any, before a change that would leave its cell, such as another tab on screen. False when the
// text is refused: the edit stays open with the focus, to be fixed.
export function saveEdit(ctx: Context, apply: Apply): boolean {
    if (ctx.editingCellPosition.length === 0 || commitEdit(ctx, apply)) return true;
    restoreEditor(ctx);
    return false;
}

// Gives the open edit its caret back, in the formula bar when it is typed there.
export function restoreEditor(ctx: Context): void {
    const { cellInput, fxInput } = ctx.getRefs();
    const bar = fxInput.current;
    const input = bar && document.activeElement === bar ? bar : cellInput.current;
    if (input) restoreEditorSelection(input);
}

// Runs a menu's edit that moves the open cell, leaves it or writes over it. The open edit is saved first, in a step of
// its own, as a step applies once, and a refused one stays open with nothing else done.
export function saveEditThen(setContext: (recipe: Recipe) => void, edit: Recipe): void {
    setContext(saveEdit);
    setContext((ctx, apply, derive) => {
        if (ctx.editingCellPosition.length === 0) edit(ctx, apply, derive);
    });
}

// False when the text or its batch is refused or the grid may not edit; true when it is written or the cell holds it
// already. Runs are a rich text, stored as they are.
export function typeCell(ctx: Context, apply: Apply, row: number, column: number, typed: string | Run[]): boolean {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return false;
    const held = sheet.content(row, column);
    const look = sheet.look(row, column);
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
// changes. A list's 5 is read as typed, also in a cell that shows it as 5.00.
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
    const held = sheet.content(row, column);
    const plainText = sheet.look(row, column).fa === '@';
    if (typeof typed !== 'string') {
        // A rich cell opens as its runs, with no quote before a text that starts with an apostrophe.
        const runs = plainText || held?.s ? typed : unquoted(typed);
        read = { content: runs.length > 0 ? { s: runs } : null, display: textOf(runs) };
    } else if (plainText && typed !== '') read.content = { v: typed };
    else if (typed.startsWith('=') && typed.length > 1) {
        const stored = storedText(typed, row, column, find);
        if (typeof stored !== 'string') return TOO_LONG.formula;
        read = { content: { f: stored }, display: text, fa: typedFormulaFormat(book, sheet, row, column, stored) };
    } else if (typed !== '') read = typedValue(book, sheet, row, column, typed);
    if (read.content && held?.link) read.content.link = held.link;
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

// A typed value in the cell's format or the one it brings. A text the cell's rule takes, such as the option €5, stays
// that text, unless it is a plain number or the cell would show the number as that same text.
function typedValue(book: Book, sheet: Sheet, row: number, column: number, typed: string): Typed {
    if (typed.startsWith("'")) return { content: { v: typed.slice(1), qp: 1 }, display: typed.slice(1) };
    const { content, fa: brought } = valueContent(typed, new Date().getFullYear());
    const { v: value } = content;
    if (typeof value === 'string') return { content, display: value };
    const held = sheet.look(row, column).fa ?? 'General';
    const fa = typeof value === 'number' ? formatAfter(held, brought) : held;
    const display = numberDisplay(value, fa);
    const rule = sheet.validation(row, column)?.rule;
    const takes = rule && rule.type !== 'length' && cellPassesRule({ book }, rule, typed, typed);
    const same = rule?.type === 'list' ? display === typed : rule && cellPassesRule({ book }, rule, value, display);
    if (takes && !same && typed !== numberDisplay(value)) return { content: { v: typed }, display: typed };
    return { content, display: takes ? typed : display, fa: fa === held ? undefined : fa };
}

function formatOp(sheet: Sheet, ranges: Rect[], fa: string): FormatOp {
    const op = { kind: 'format', sheet: sheet.id, ranges } as const;
    return fa === 'General' ? { ...op, clear: ['fa'] } : { ...op, set: { fa } };
}

// The cells a writer types, each text read as typed into its cell and runs stored as they are: one input, and an op for
// each number format it gives. A text past its bound refuses them all, with the reason.
export function typedCells(book: Book, sheet: Sheet, typed: readonly Placed<string | Run[]>[]): Op[] | string {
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

// A text that is no formula read as a number, a date, a boolean, an error or a text, with the format a number brings. A
// date without a year is of `year`, or text when none is given.
export function valueContent(
    text: string,
    year?: number,
): { content: { v: string | number | boolean; e?: 1 }; fa?: string } {
    if (ERROR_LITERALS.includes(text)) return { content: { v: text, e: 1 } };
    const { value, fa } = parseCellInput(text, year);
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
        const [left] = lineEdges(column, ctx.visibledatacolumn);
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
