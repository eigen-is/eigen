// The writers of the sheet's layout and of the sheet list. A line's size, set by a drag, the dialog or a fit to its
// text, and lines hidden or shown are one line `format` over the selection's spans. A freeze and a tab's name, color,
// place and hide are fields of the sheet's record. A tab added or deleted is one `sheet` op, and so is a copy, which
// names the tab it copies for every reader to build from its own book.

import { sheetNameKey } from '@workspace/formula/text';
import { MAX_SHEET_NAME_LENGTH, SHEET_NAME_END_QUOTES, SHEET_NAME_FORBIDDEN } from '@workspace/lib/sheets';
import { MAX_LINE_SIZE, MAX_SHEETS } from '@workspace/lib/sheets/limits';
import type { FieldsOf, SheetFields, Span } from '@workspace/lib/sheets/ops';
import { generateKeyBetween } from '@workspace/lib/vector';
import type { Context } from '../context';
import { deselectFloatingObject } from '../modules/floating';
import { getFontSet, getMeasureText } from '../modules/fonts';
import { normalizeSelection, reshaped, selectAll } from '../modules/selection';
import { lastShownSheetRefusal } from '../modules/sheet';
import type { Apply, Recipe } from '../session';
import { REFUSED } from '../session';
import { changeSheet } from '../view';
import { spansOf } from './lines';
import { commitEdit } from './typing';

// The least a drag leaves a line, in pixels, and the room a fitted column keeps around its widest text.
const LEAST_DRAGGED = 10;
const FIT_PADDING = 14;

// The Row height and Column width dialog: every selected row or column takes `size` pixels, sized by hand.
export function resizeLines(ctx: Context, apply: Apply, rows: boolean, size: number): void {
    const spans = spansOf(ctx.selections ?? [], rows);
    if (spans.length === 0) return;
    const lines = rows ? 'rows' : 'columns';
    apply([{ kind: 'format', sheet: ctx.currentSheetId, lines, spans, set: { size, custom: 1 } }]);
}

// A drag of the far edge of `line` by `delta` pixels, leaving it at least `LEAST_DRAGGED`. It sizes every line of the
// header selections when the line is one of them, as Excel does, and else the line alone.
export function dragLine(ctx: Context, apply: Apply, rows: boolean, line: number, delta: number): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const held = (rows ? sheet.row(line) : sheet.column(line)).size ?? (rows ? ctx.defaultrowlen : ctx.defaultcollen);
    const size = Math.ceil(Math.min(Math.max(held + delta, LEAST_DRAGGED), MAX_LINE_SIZE[rows ? 'row' : 'column']));
    const headers = (ctx.selections ?? []).filter((selection) =>
        rows ? selection.row_select : selection.column_select,
    );
    const selected = spansOf(headers, rows);
    const spans = selected.some(([first, last]) => first <= line && line <= last) ? selected : [[line, line] as const];
    apply([{ kind: 'format', sheet: sheet.id, lines: rows ? 'rows' : 'columns', spans, set: { size, custom: 1 } }]);
}

// A double click on a column's edge: it takes its widest shown text's width on the grid's canvas, or the default with
// none, as in Excel. A merge across columns lays its text over all of them, so it widens none.
export function fitColumn(ctx: Context, apply: Apply, column: number): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const measure = ctx.getRefs().canvas.current?.getContext('2d');
    if (!sheet || !measure) return;
    let widest = 0;
    for (const { r } of sheet.values([0, column, ctx.visibledatarow.length - 1, column])) {
        const merge = sheet.merge(r, column);
        const text = sheet.display(r, column);
        if ((merge && merge[3] > merge[1]) || !text) continue;
        widest = Math.max(widest, getMeasureText(text, measure, getFontSet(sheet.look(r, column))).width + FIT_PADDING);
    }
    const spans: Span[] = [[column, column]];
    apply([
        widest === 0
            ? { kind: 'format', sheet: sheet.id, lines: 'columns', spans, clear: ['size', 'custom'] }
            : { kind: 'format', sheet: sheet.id, lines: 'columns', spans, set: { size: Math.ceil(widest), custom: 1 } },
    ]);
}

// Hides the lines of every selection on one axis, and moves the selection onto the first shown line after its own, or
// before it where none follows, so the cell editors never open on a hidden cell.
export function hideLines(ctx: Context, apply: Apply, rows: boolean): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const last = ctx.selections?.at(-1);
    const spans = spansOf(ctx.selections ?? [], rows);
    if (!sheet || !last || spans.length === 0) return;
    const count = (rows ? ctx.visibledatarow : ctx.visibledatacolumn).length;
    const out = (line: number) =>
        spans.some(([first, end]) => first <= line && line <= end) ||
        (rows ? sheet.isRowOut(line) : sheet.column(line).hidden === 1);
    const [from] = rows ? last.row : last.column;
    let to = from;
    while (to < count && out(to)) to += 1;
    if (to === count) for (to = from; to >= 0 && out(to); to -= 1);
    const lines = rows ? 'rows' : 'columns';
    if (!apply([{ kind: 'format', sheet: sheet.id, lines, spans, set: { hidden: 1 } }]) || to < 0) return;
    const moved = rows
        ? { ...reshaped(last, [to, to], last.column), row_focus: to }
        : { ...reshaped(last, last.row, [to, to]), column_focus: to };
    ctx.selections = normalizeSelection(ctx, [moved]);
}

// Shows the hidden lines inside every selection on one axis.
export function showLines(ctx: Context, apply: Apply, rows: boolean): void {
    const spans = spansOf(ctx.selections ?? [], rows);
    if (spans.length === 0) return;
    const lines = rows ? 'rows' : 'columns';
    apply([{ kind: 'format', sheet: ctx.currentSheetId, lines, spans, clear: ['hidden'] }]);
}

// The rows and columns the sheet on screen freezes, each a count of lines from its start, 0 for none. An axis left out
// keeps what it holds, and a freeze that changes nothing is no batch.
export function freeze(ctx: Context, apply: Apply, counts: { rows?: number; columns?: number }): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const { frozenRows = 0, frozenColumns = 0 } = sheet.fields;
    const set: FieldsOf<SheetFields> = {};
    if (counts.rows !== undefined && counts.rows !== frozenRows) set.frozenRows = counts.rows || null;
    if (counts.columns !== undefined && counts.columns !== frozenColumns) set.frozenColumns = counts.columns || null;
    if (Object.keys(set).length > 0) apply([{ kind: 'record', sheet: sheet.id, type: 'sheet', id: sheet.id, set }]);
}

// The View menu's freeze: up to and with the focus cell's row, its column or both, or neither to cancel it, taking the
// far end of a merge the focus is in. An axis the pick leaves out is unfrozen.
export function freezeAtFocus(ctx: Context, apply: Apply, rows: boolean, columns: boolean): void {
    const { row_focus: row, column_focus: column } = ctx.selections?.at(-1) ?? {};
    if (row == null || column == null) return;
    const [, , bottom, right] = ctx.book.sheet(ctx.currentSheetId)?.merge(row, column) ?? [row, column, row, column];
    freeze(ctx, apply, { rows: rows ? bottom + 1 : 0, columns: columns ? right + 1 : 0 });
}

// Types the open edit, if any, before a change that would leave its cell, such as another tab on screen. False when the
// text is refused: the edit stays open with the focus, to be fixed.
function saveEdit(ctx: Context, apply: Apply): boolean {
    if (ctx.editingCellPosition.length === 0 || commitEdit(ctx, apply)) return true;
    ctx.getRefs().cellInput.current?.focus({ preventScroll: true });
    return false;
}

// Puts a tab on screen for the person, such as by a click on it. The text being typed is saved first, and a refused
// one keeps its sheet with the edit open, so no switch loses it. False when the tab is not the one on screen after it.
export function selectSheet(ctx: Context, apply: Apply, id: string): boolean {
    if (!saveEdit(ctx, apply)) return false;
    changeSheet(ctx, id);
    deselectFloatingObject(ctx);
    return ctx.currentSheetId === id;
}

// Selects the whole sheet, as the grid's corner and the Edit menu do.
export function selectWholeSheet(ctx: Context, apply: Apply): void {
    if (saveEdit(ctx, apply)) selectAll(ctx);
}

// Runs an edit that moves the open cell or leaves it, such as New sheet or a row inserted from a menu. The open edit is
// saved first, in a step of its own, as a step applies once, and a refused one stays open with nothing else done.
export function saveEditThen(setContext: (recipe: Recipe) => void, edit: Recipe): void {
    setContext(saveEdit);
    setContext((ctx, apply, derive) => {
        if (ctx.editingCellPosition.length === 0) edit(ctx, apply, derive);
    });
}

// A new blank tab after the last one, on screen at once, as in Excel, named past the count of tabs and every SheetN in
// any case.
export function addSheet(ctx: Context, apply: Apply): void {
    if (!ctx.allowEdit) return;
    const sheets = ctx.book.sheets();
    if (sheets.length >= MAX_SHEETS) {
        ctx.warning = REFUSED['too-many-sheets'];
        return;
    }
    let number = sheets.length;
    for (const { fields } of sheets) number = Math.max(number, Number(/^sheet(\d+)$/i.exec(fields.name)?.[1] ?? 0));
    const fields = { name: `Sheet${number + 1}`, order: generateKeyBetween(sheets.at(-1)?.fields.order ?? null, null) };
    const id = crypto.randomUUID();
    const sheet = { id, fields, cells: [], looks: [], bands: [], rows: [], columns: [], records: {} };
    if (apply([{ kind: 'sheet', add: [sheet] }])) {
        changeSheet(ctx, id);
    }
}

// A copy right after its tab in tab order, under the tab's name with the first free count, as Excel names one.
export function duplicateSheet(ctx: Context, apply: Apply, id: string): void {
    const sheet = ctx.book.sheet(id);
    if (!sheet) return;
    const { order } = sheet.fields;
    // Two tabs may share an order, which their ids then sort: the copy goes after them all.
    const next = ctx.book
        .sheets()
        .map(({ fields }) => fields.order)
        .filter((other) => other > order)
        .sort()[0];
    apply([{ kind: 'sheet', copy: id, id: crypto.randomUUID(), order: generateKeyBetween(order, next) }]);
}

// A delete or a hide that would leave no tab shown is refused here with the reason the book's refusal has no words for,
// also when a peer's delete made this the last one while the confirm was open.
export function deleteSheet(ctx: Context, apply: Apply, id: string): void {
    if (!ctx.allowEdit || !ctx.book.sheet(id)) return;
    const refusal = lastShownSheetRefusal(ctx, id, 'delete');
    if (refusal) ctx.warning = refusal;
    else apply([{ kind: 'sheet', delete: [id] }]);
}

export function hideSheet(ctx: Context, apply: Apply, id: string): void {
    if (!ctx.allowEdit || !ctx.book.sheet(id)) return;
    const refusal = lastShownSheetRefusal(ctx, id, 'hide');
    if (refusal) ctx.warning = refusal;
    else apply([{ kind: 'record', sheet: id, type: 'sheet', id, set: { hide: 1 } }]);
}

export function showSheet(ctx: Context, apply: Apply, id: string): void {
    if (ctx.book.sheet(id)?.fields.hide !== 1) return;
    apply([{ kind: 'record', sheet: id, type: 'sheet', id, set: { hide: null } }]);
}

// A color picked for a tab, or the empty one of Reset color.
export function colorSheet(ctx: Context, apply: Apply, id: string, color: string): void {
    if ((ctx.book.sheet(id)?.fields.color ?? '') === color) return;
    apply([{ kind: 'record', sheet: id, type: 'sheet', id, set: { color: color || null } }]);
}

// Why a tab can't take a name, if it can't, by Excel's rule. A name is taken in any case, as Excel compares names. The
// book skips a rename to a name in use without a word, as a peer may have taken it first, so the tab says it here.
function nameRefusal(ctx: Context, id: string, name: string): string | undefined {
    if (name.trim() === '') return 'Sheet name cannot be empty';
    if (name.length > MAX_SHEET_NAME_LENGTH) return `A sheet name has at most ${MAX_SHEET_NAME_LENGTH} characters`;
    const forbidden = new Set(name.match(SHEET_NAME_FORBIDDEN));
    if (forbidden.size > 0) return `A sheet name can't hold ${[...forbidden].join(' ')}`;
    if (name.search(SHEET_NAME_END_QUOTES) !== -1) return "A sheet name can't start or end with '";
    const key = sheetNameKey(name);
    const taken = ctx.book.sheets().some((sheet) => sheet.id !== id && sheetNameKey(sheet.fields.name) === key);
    return taken ? 'Another sheet already has this name' : undefined;
}

// A tab's new name on one line, a pasted line break a space as in Excel; formulas follow it by the sheet's id. It
// returns the name the tab holds then, or undefined when refused, the reason in `ctx.warning`.
export function renameSheet(ctx: Context, apply: Apply, id: string, typed: string): string | undefined {
    const name = typed.replace(/\r\n|[\r\n]/g, ' ');
    const sheet = ctx.book.sheet(id);
    if (!sheet || !ctx.allowEdit) return undefined;
    if (name === sheet.fields.name) return name;
    const refusal = nameRefusal(ctx, id, name);
    if (refusal) {
        ctx.warning = refusal;
        return undefined;
    }
    return apply([{ kind: 'record', sheet: id, type: 'sheet', id, set: { name } }]) ? name : undefined;
}

// Puts tab `id` before tab `next`, or after every tab with none, as a drop on a tab does, under a key between its new
// neighbors'. Where a peer left two tabs on one key, which their ids then sort, the key goes past both.
export function placeSheet(ctx: Context, apply: Apply, id: string, next: string | undefined): void {
    const sheets = ctx.book.sheets();
    const others = sheets.filter((sheet) => sheet.id !== id);
    const at = next === undefined ? others.length : others.findIndex((sheet) => sheet.id === next);
    if (others.length === sheets.length || at < 0 || sheets.findIndex((sheet) => sheet.id === id) === at) return;
    const before = others[at - 1]?.fields.order ?? null;
    const after = others.slice(at).find(({ fields }) => before === null || fields.order > before)?.fields.order;
    const order = generateKeyBetween(before, after ?? null);
    apply([{ kind: 'record', sheet: id, type: 'sheet', id, set: { order } }]);
}

// Move left and Move right: past the next shown tab that way, as a hidden one has no place on the strip.
export function moveSheet(ctx: Context, apply: Apply, id: string, right: boolean): void {
    const sheets = ctx.book.sheets();
    const shown = sheets.filter((sheet) => sheet.id === id || sheet.fields.hide !== 1);
    const neighbor = shown[shown.findIndex((sheet) => sheet.id === id) + (right ? 1 : -1)];
    if (!neighbor) return;
    const others = sheets.filter((sheet) => sheet.id !== id);
    placeSheet(ctx, apply, id, right ? others[others.indexOf(neighbor) + 1]?.id : neighbor.id);
}
