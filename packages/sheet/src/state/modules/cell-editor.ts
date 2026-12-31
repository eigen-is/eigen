// The in-cell editor's opening and end. Every opener comes here, such as a typed key, a double click or Insert function,
// so a read-only grid refuses them all in one place. The editor loads the cell only as it opens and remembers what it
// loaded: from then on the text is the person's, whatever a peer does to the cell, and one left as it was is not typed.
// This file also says how a value is written to be typed back, such as a text behind a quote, as Replace does too.

import { formatKind, numberDisplay } from '@workspace/formula/format';
import { escapeHtml } from '@workspace/lib/html';
import { textOf } from '../../engine/book/extras';
import type { Sheet } from '../../engine/book/handle';
import { parseCellInput } from '../../engine/format';
import type { Context } from '../context';
import { CELL_GONE } from '../notices';
import { isCovered } from './cell';
import { clearFormulaAids, functionHTMLGenerate } from './formula-editor';
import { createRangeHighlight } from './formula-range';
import { placeEditorCaret, runStyleOf, runsHtml } from './inline-string';

const MINUTE = 1 / (24 * 60);

// Past this a time is a time stamp. The hours of a typed duration are at most four digits, which is 416 days.
const MOST_ELAPSED_DAYS = 400;

// `html`, markup we built or escaped, replaces the text, in the bar too. Without `caret` the caret stays put, as moving
// it would break a composition the typed key starts. False when it opened no cell and replaced nothing.
export function openCellEditor(
    ctx: Context,
    r: number,
    c: number,
    { html, caret }: { html?: string; caret?: number | 'end' } = {},
): boolean {
    if (!ctx.allowEdit || (html === undefined && ctx.editingCellPosition.length > 0)) return false;
    if (openCellGone(ctx)) {
        ctx.warning = CELL_GONE;
        return false;
    }
    // A function inserted over an open formula replaces it.
    clearFormulaAids(ctx);
    ctx.editingCellPosition = [r, c];
    const input = ctx.getRefs().cellInput.current;
    if (!input) return true;
    const markup = html ?? loadCellHtml(ctx, r, c);
    if (html === undefined) ctx.editingCellLoaded = markup;
    input.innerHTML = markup;
    const fxInput = ctx.getRefs().fxInput.current;
    if (html !== undefined && fxInput) fxInput.innerHTML = html;
    if (caret !== undefined) placeEditorCaret(input, caret);
    return true;
}

// Whether the text being typed has no cell to go to: its cell was deleted, pasted over or cut to another sheet, or a
// merge covers it as the grid stands now.
export function openCellGone(ctx: Context): boolean {
    const [row, column] = ctx.editingCellPosition;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || row === undefined) return false;
    return ctx.editingCellGone === true || isCovered(sheet, row, column);
}

// Ends the open edit, committed or not.
export function closeCellEditor(ctx: Context) {
    ctx.editingCellPosition = [];
    ctx.editingCellGone = undefined;
    ctx.editingCellLoaded = undefined;
    clearFormulaAids(ctx);
}

// A rich cell opens as its runs. The text and the CSS are escaped: both come from the cell, which any collaborator or
// an uploaded xlsx wrote.
function loadCellHtml(ctx: Context, r: number, c: number): string {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return '';
    const runs = sheet.content(r, c)?.s;
    if (runs) {
        // The last line's break is in the last run, so what is typed there takes its look.
        const spans = runsHtml(runs, runStyleOf(sheet.look(r, c)));
        return spans.replace(/<\/span>$/, `${lastLineHtml(textOf(runs))}</span>`);
    }
    const html = cellTextHtml(sheet, r, c);
    if (sheet.hasFormula(r, c)) createRangeHighlight(ctx, html);
    return html;
}

// A cell as the formula bar shows it and a plain cell's editor opens with it, as markup we built or escaped: a
// formula as colored references, any other cell as its text.
export function cellTextHtml(sheet: Sheet, r: number, c: number): string {
    const formula = sheet.formula(r, c);
    if (formula !== null) return functionHTMLGenerate(formula);
    const text = cellEditText(sheet, r, c);
    return escapeHtml(text) + lastLineHtml(text);
}

// A browser draws no empty line behind a text's last line break, so the markup ends as the browser ends it when a
// person types that break: with a break of its own, which the editor's reader leaves out.
function lastLineHtml(text: string): string {
    return text.endsWith('\n') ? '<br>' : '';
}

// The text a value is edited as. A date or a time is in full where the grid shows less, and a text typed behind a quote
// or starting with an apostrophe gets the quote. A rich text reads none.
function cellEditText(sheet: Sheet, r: number, c: number): string {
    const value = sheet.value(r, c);
    if (typeof value === 'string') {
        const content = sheet.content(r, c);
        return content?.s ? value : quotedText(sheet, r, c, value, content?.qp === 1);
    }
    if (value === null) return '';
    const shown = sheet.display(r, c);
    if (typeof value !== 'number' || shown.includes('%')) return shown;
    const kind = formatKind(sheet.look(r, c).fa ?? 'General');
    if (kind !== 'date' && kind !== 'time') return String(value);
    const { value: read } = parseCellInput(shown, new Date().getFullYear());
    if (typeof read === 'number' && Math.abs(read - value) < MINUTE) return shown;
    if (kind === 'time' && value >= 0 && value < MOST_ELAPSED_DAYS) return numberDisplay(value, '[h]:mm:ss');
    return numberDisplay(value, Number.isInteger(value) ? 'yyyy-MM-dd' : 'yyyy-MM-dd h:mm:ss');
}

// A text as it is typed for the cell to hold it: behind a quote when it is `quoted` or starts with an apostrophe, which
// typing would take for one. The text format reads no quote.
export function quotedText(sheet: Sheet, r: number, c: number, text: string, quoted = false): string {
    return sheet.look(r, c).fa !== '@' && (quoted || text.startsWith("'")) ? `'${text}` : text;
}

// Whether a text typed as it is would be read as something else than itself, such as 007, a date or a formula.
export function readsAsOther(text: string): boolean {
    return text.startsWith('=') || parseCellInput(text, new Date().getFullYear()).value !== text;
}
