// Opening the in-cell editor, in one step inside the opener's recipe: the position, the editor's text with the formula
// bar's copy of it, and the caret, so nothing is left for a render to finish. Every opener comes here, such as a typed
// key, a double click, the formula bar or Insert function, so a read-only grid refuses them all here. It loads the cell
// only as it opens: from then on the text is the person's, whatever a peer does to the cell or its row.

import { formatKind, numberDisplay } from '@workspace/formula/format';
import { escapeHtml } from '@workspace/lib/html';
import type { Sheet } from '../../engine/book/handle';
import { parseCellInput } from '../../engine/format';
import type { Context } from '../context';
import { functionHTMLGenerate } from './formula-editor';
import { createRangeHighlight } from './formula-range';
import { placeEditorCaret, runStyleOf, runsHtml } from './inline-string';

// `html` replaces the cell's text and must be markup we built or escaped. The bar gets it too; without it the bar already
// shows the cell and may hold the caret. Without `caret` the caret stays put, because moving it would break a composition
// the typed key starts.
export function openCellEditor(
    ctx: Context,
    r: number,
    c: number,
    { html, caret }: { html?: string; caret?: number | 'end' } = {},
) {
    if (!ctx.allowEdit || (html === undefined && ctx.editingCellPosition.length > 0)) return;
    ctx.editingCellPosition = [r, c];
    const input = ctx.getRefs().cellInput.current;
    if (!input) return;
    input.innerHTML = html ?? loadCellHtml(ctx, r, c);
    const fxInput = ctx.getRefs().fxInput.current;
    if (html !== undefined && fxInput) fxInput.innerHTML = html;
    if (caret !== undefined) placeEditorCaret(input, caret);
}

// A rich cell opens as its runs. The text and the CSS are escaped: both come from the cell, which any collaborator or
// an uploaded xlsx wrote.
function loadCellHtml(ctx: Context, r: number, c: number): string {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return '';
    const runs = sheet.content(r, c)?.s;
    if (runs) return runsHtml(runs, runStyleOf(sheet.look(r, c)));
    const html = cellTextHtml(sheet, r, c);
    if (sheet.hasFormula(r, c)) createRangeHighlight(ctx, html);
    return html;
}

// A cell as the formula bar shows it and a plain cell's editor opens with it, as markup we built or escaped: a
// formula as colored references, any other cell as its text.
export function cellTextHtml(sheet: Sheet, r: number, c: number): string {
    const formula = sheet.formula(r, c);
    return formula === null ? escapeHtml(cellEditText(sheet, r, c)) : functionHTMLGenerate(formula);
}

// The text a value is edited as: a boolean or a percent as the grid shows it, a date or a time as the grid shows it
// where that reads back as the same day, else in full from its year on, and any other value as it is held. A text typed
// behind a quote opens with it, or '007 would be read as 7, but the text format reads no quote.
export function cellEditText(sheet: Sheet, r: number, c: number): string {
    const value = sheet.value(r, c);
    const fa = sheet.look(r, c).fa ?? 'General';
    if (typeof value === 'string') return sheet.content(r, c)?.qp && fa !== '@' ? `'${value}` : value;
    if (value === null) return '';
    const shown = sheet.display(r, c);
    if (typeof value !== 'number' || shown.includes('%')) return shown;
    const kind = formatKind(fa);
    if (kind !== 'date' && kind !== 'time') return String(value);
    const { value: read } = parseCellInput(shown, new Date().getFullYear());
    if (typeof read === 'number' && (kind === 'time' || Math.floor(read) === Math.floor(value))) return shown;
    return numberDisplay(value, Number.isInteger(value) ? 'yyyy-MM-dd' : 'yyyy-MM-dd h:mm:ss');
}
