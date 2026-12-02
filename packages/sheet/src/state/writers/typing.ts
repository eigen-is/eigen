// The writer of typing: what a person typed into a cell becomes one batch. A text that starts with = is a formula, any
// other a number, a date, a boolean, an error or a text, and a number typed in a format such as a percent gives its
// cell that format. The row is fitted to what was typed in the same batch, so undo takes both back; `rowFit` is that
// fit, which the looks writers add too. `commitEdit` types the open editor, and the writers that type many cells, such
// as a paste of text, type them through `typedCells`.

import { GRID_COLUMNS, sheetFinder, storedText } from '@workspace/formula/text';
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
import { parseCellInput, wrapsText } from '../../engine/format';
import type { Context } from '../context';
import { cancelNormalSelected } from '../modules/cell';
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
    const read = typedContent(sheetFinder(sheetNames(ctx.book)), sheet, row, column, typed);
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
    // A formula's value is known only once it computes.
    const fit =
        content?.f === undefined &&
        rowFit(ctx, sheet, row, [
            [column, { value: content?.v ?? display, display, look: sheet.look(row, column), runs: content?.s }],
        ]);
    if (fit) formats.push(fit);
    const input: InputOp = { kind: 'input', sheet: sheet.id, cells: [[row, column, null]] };
    if (content) {
        const { f, ...rest } = content;
        input.cells = [[row, column, f === undefined ? rest : { ...rest, f: 0 }]];
        if (f !== undefined) input.texts = [f];
    }
    return apply([...formats, input]);
}

// What a typed text makes of a cell, with the format a typed number brings and what the cell shows, or why it is
// refused. A cell in the text format holds a formula as text, as Excel does, and a cell typed over keeps its link.
function typedContent(
    find: (name: string) => { readonly id: string } | undefined,
    sheet: Sheet,
    row: number,
    column: number,
    typed: string | Run[],
): { content: CellContent | null; fa?: string; display: string } | string {
    const text = typeof typed === 'string' ? typed : textOf(typed);
    if (text.length > MAX_TEXT_LENGTH) return TOO_LONG.text;
    let read: { content: CellContent | null; fa?: string; display: string } = { content: null, display: text };
    if (typeof typed !== 'string') read.content = { s: typed };
    else if (sheet.look(row, column).fa === '@' && typed !== '') read.content = { v: typed };
    else if (typed.startsWith('=') && typed.length > 1) {
        const stored = storedText(typed, row, column, find);
        if (typeof stored !== 'string') return TOO_LONG.formula;
        read.content = { f: stored };
    } else if (typed !== '') {
        const { content, fa, display } = valueContent(typed);
        read = { content, display, fa: (sheet.look(row, column).fa ?? 'General') === 'General' ? fa : undefined };
    }
    const link = read.content && sheet.content(row, column)?.link;
    if (read.content && link) read.content.link = link;
    return read;
}

// The cells a writer types, each text read as a person typing it into its cell would have it read: one input, and a
// format for each number format a typed number brings. A text past its bound refuses them all, with the reason.
export function typedCells(book: Book, sheet: Sheet, typed: readonly Placed<string>[]): Op[] | string {
    const find = sheetFinder(sheetNames(book));
    const texts = new Map<string, number>();
    const cells: Placed<InputContent | null>[] = [];
    const brought = new Map<string, Rect[]>();
    for (const [row, column, text] of typed) {
        const read = typedContent(find, sheet, row, column, text);
        if (typeof read === 'string') return read;
        const { content, fa } = read;
        if (fa) {
            const ranges = brought.get(fa) ?? [];
            brought.set(fa, ranges);
            ranges.push([row, column, row, column]);
        }
        cells.push([row, column, content && indexed(texts, content)]);
    }
    const input: InputOp = { kind: 'input', sheet: sheet.id, cells: cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]) };
    if (texts.size > 0) input.texts = [...texts.keys()];
    const formats = [...brought].map(
        ([fa, ranges]): FormatOp => ({ kind: 'format', sheet: sheet.id, ranges, set: { fa } }),
    );
    return [...formats, input];
}

// A content as an input op lists it: its formula by the index of its text.
export function indexed(texts: Map<string, number>, { f, ...rest }: CellContent): InputContent {
    return f === undefined ? rest : { ...rest, f: textIndex(texts, f) };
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

// The format of a row's height a writer puts in the same batch, once the batch leaves the cells given as `written`
// (column, then its text in its new look), as Excel fits a row no one sized by hand: grown to its tallest cell, and
// back down to it, never below the default. A cell's lines are laid out as the painter breaks them, 2 px in from each
// side, and fit as the import fits them; rotated or stacked text is as tall as the painter lays it out. None for a row
// sized by hand or hidden. A merge one row tall is measured across its columns, as Google Sheets and the import fit
// it; one over several rows, and a cell a merge covers, count for nothing, as no one row holds their text.
export function rowFit(
    ctx: Context,
    sheet: Sheet,
    row: number,
    written: readonly (readonly [column: number, parts: CellTextParts])[],
): Extract<FormatOp, { lines: 'rows' | 'columns' }> | undefined {
    const { size, custom, hidden } = sheet.row(row);
    // The grid's own canvas measures, and gets back the state the painter left it in.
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
    measure.save();
    let height = Math.max(0, ...written.map(([column, parts]) => heightOf(column, parts)));
    // Only a row that shrinks asks its other cells how tall they are.
    if (height < now && size !== undefined) {
        const columns = new Set(written.map(([column]) => column));
        for (const { c } of sheet.values([row, 0, row, GRID_COLUMNS - 1])) {
            if (!columns.has(c)) height = Math.max(height, heightOf(c, textPartsAt(sheet, row, c, sheet.look(row, c))));
        }
        height = Math.max(height, ctx.defaultrowlen);
    }
    measure.restore();
    if (height === now || (height < now && size === undefined)) return undefined;
    const spans: Span[] = [[row, row]];
    if (height === ctx.defaultrowlen) return { kind: 'format', sheet: sheet.id, lines: 'rows', spans, clear: ['size'] };
    return { kind: 'format', sheet: sheet.id, lines: 'rows', spans, set: { size: height } };
}
