// The grid's keyboard. The Workbook hands each keydown to handleGlobalKeyDown, which moves the selection, types an open
// edit into its cell on Enter or Tab, runs the ⌘ shortcuts and opens a cell when a key types into it; a read-only grid
// opens none, and says so while a writer's grid still loads. While a field picks a range the keys only move the
// selection. An open cell's editor and an IME composition own their other keys. SHEET_HOTKEYS defines every shortcut
// once, for the key handlers, through TanStack's hotkey matcher as the other apps' shortcuts do, and for the menus.

import type { HotkeyChord } from '@tanstack/react-hotkeys';
import { matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import {
    COPY_HOTKEY,
    CUT_HOTKEY,
    PASTE_HOTKEY,
    PASTE_VALUES_HOTKEY,
    REDO_ALT_HOTKEY,
    REDO_HOTKEY,
    SELECT_ALL_HOTKEY,
    UNDO_HOTKEY,
} from '@workspace/lib/constants/hotkeys';
import dayjs from 'dayjs';
import type { Context } from '../context';
import { cancelNormalSelected } from '../modules/cell';
import { openCellEditor } from '../modules/cell-editor';
import { cellFocus, getCellDataValidation } from '../modules/data-validation';
import { freezeOf } from '../modules/freeze';
import { rowLocation } from '../modules/location';
import { moveCountPastHiddenRowCol } from '../modules/rowcol';
import { normalizeSelection, selectAll } from '../modules/selection';
import { extendFocusTo, focusCell, moveHighlightCell, moveHighlightRange } from '../modules/selection-move';
import type { Apply } from '../session';
import { fill } from '../writers/blocks';
import { clearCells, toggleTickBox } from '../writers/cells';
import { clearFormat, toggleLook } from '../writers/looks';
import { commitEdit } from '../writers/typing';
import { handleCopy, handleCut } from './copy';

// Mod is ⌘ on a Mac and Ctrl elsewhere. A menu row shows its shortcut with hotkeyLabel. The undo, redo and
// clipboard keys are every editor's, so the shared Edit menu shows the same ones.
export const SHEET_HOTKEYS = {
    undo: UNDO_HOTKEY,
    redo: REDO_HOTKEY,
    redoAlt: REDO_ALT_HOTKEY,
    cut: CUT_HOTKEY,
    copy: COPY_HOTKEY,
    paste: PASTE_HOTKEY,
    pasteValues: PASTE_VALUES_HOTKEY,
    // Safari's key for the same plain paste.
    pasteValuesAlt: 'Mod+Alt+Shift+V',
    bold: 'Mod+B',
    italic: 'Mod+I',
    underline: 'Mod+U',
    clearFormatting: 'Mod+\\',
    selectAll: SELECT_ALL_HOTKEY,
    fillDown: 'Mod+D',
    fillRight: 'Mod+R',
    focusLock: 'Control+Shift+F',
} as const satisfies Record<string, HotkeyChord>;

// The keys on which the browser pastes the text alone, which the grid takes for the values of its own copy.
export function isValuesPaste(e: KeyboardEvent): boolean {
    return matchesKeyboardEvent(e, SHEET_HOTKEYS.pasteValues) || matchesKeyboardEvent(e, SHEET_HOTKEYS.pasteValuesAlt);
}

const ARROW_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

const PAGE_KEYS = new Set(['Home', 'End', 'PageUp', 'PageDown']);

// An arrow key as the axis it moves along and its step.
function arrowStep(key: string): ['down' | 'right', 1 | -1] {
    return [
        key === 'ArrowUp' || key === 'ArrowDown' ? 'down' : 'right',
        key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1,
    ];
}

// Enter and Tab type the open edit into its cell and select that cell, then each moves on from it. A refused edit
// stays open where it is, and nothing moves.
function commitAndSelect(ctx: Context, apply: Apply): boolean {
    const [r, c] = ctx.editingCellPosition;
    if (!commitEdit(ctx, apply)) return false;
    ctx.selections = normalizeSelection(ctx, [{ row: [r, r], column: [c, c], row_focus: r, column_focus: c }]);
    return true;
}

// Whether a key changes an editor's text: Backspace, Space, Delete, a paste, and a key past the system keys that is no
// function key, NumLock or numpad equals. Safari's plain paste holds Option, so a paste is asked before the modifiers.
export function typesIntoEditor(e: KeyboardEvent) {
    const key = e.keyCode;
    if (key === 8 || key === 32 || key === 46) return true;
    if (key === 86 && (e.ctrlKey || e.metaKey)) return true;
    if (e.ctrlKey) return false;
    return !e.altKey && key > 46 && !(key >= 112 && key <= 123) && key !== 144 && key !== 108;
}

// A key the IME is taking: anything during a composition, or a 229 in an open cell, because Safari fires the Enter that
// confirms a composition just after compositionend. On a closed cell a 229 is the key that starts typing, and opens it.
export function imeOwnsKey(e: KeyboardEvent, editing: boolean) {
    return e.isComposing || (editing && e.keyCode === 229);
}

export function handleGlobalEnter(ctx: Context, apply: Apply, e: KeyboardEvent) {
    if ((e.altKey || e.metaKey) && ctx.editingCellPosition.length > 0) {
        e.preventDefault();
    } else if (ctx.editingCellPosition.length > 0) {
        if (commitAndSelect(ctx, apply)) moveHighlightCell(ctx, 'down', 1);
        e.preventDefault();
    } else if ((ctx.selections?.length ?? 0) > 0) {
        const last = ctx.selections?.at(-1);
        if (last?.row_focus == null || last.column_focus == null) return;
        openCellEditor(ctx, last.row_focus, last.column_focus, { caret: 'end' });
        e.preventDefault();
    }
}

// ⌘ and an arrow jump from the selection's side to the next edge of a block of values, or to the grid's end, which is
// the view's, as Home and End take it. With Shift the range grows there.
function handleControlPlusArrowKey(ctx: Context, e: KeyboardEvent) {
    if (ctx.editingCellPosition.length > 0) return;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const last = ctx.selections?.at(-1);
    if (!sheet || ctx.visibledatarow.length === 0 || last?.row_focus == null || last.column_focus == null) return;
    const [direction, step] = arrowStep(e.key);
    const vertical = direction === 'down';
    const [first, end] = vertical ? last.row : last.column;
    const across = vertical ? last.column_focus : last.row_focus;
    const count = (vertical ? ctx.visibledatarow : ctx.visibledatacolumn).length;
    const value = (line: number) => (vertical ? sheet.value(line, across) : sheet.value(across, line));
    let line = step < 0 ? first - 1 : end + 1;
    while (line >= 0 && line < count - 1) {
        if (value(line) !== null && (value(line - step) === null || value(line + step) === null)) break;
        line += step;
    }
    if (e.shiftKey) extendFocusTo(ctx, vertical ? { row: line } : { column: line });
    else moveHighlightCell(ctx, direction, line - (vertical ? last.row_focus : last.column_focus));
}

// The first line from `from` on, walking `step`, that takes room on screen: a hidden line or one a filter leaves out
// has none, and a jump steps over it as the arrows do.
function shownLine(edges: number[], from: number, step: 1 | -1) {
    for (let line = from; line >= 0 && line < edges.length; line += step) {
        if (edges[line] > (line === 0 ? 0 : edges[line - 1])) return line;
    }
    return from;
}

// Home and End move as in Google Sheets. Google's Shift+Home and Shift+End do nothing, so with Shift each grows the
// range there as in Excel.
function handleHomeEnd(ctx: Context, e: KeyboardEvent) {
    const row = ctx.selections?.at(-1)?.row_focus;
    if (row == null) return;
    const rows = ctx.visibledatarow;
    const columns = ctx.visibledatacolumn;
    const freeze = freezeOf(ctx);
    const end = e.key === 'End';
    const column = end
        ? shownLine(columns, columns.length - 1, -1)
        : shownLine(columns, freeze?.columns?.boundary ?? 0, 1);
    const whole = e.ctrlKey || e.metaKey;
    const toRow = !whole
        ? row
        : end
          ? shownLine(rows, rows.length - 1, -1)
          : shownLine(rows, freeze?.rows?.boundary ?? 0, 1);
    if (!e.shiftKey) {
        focusCell(ctx, toRow, column);
        return;
    }
    extendFocusTo(ctx, whole ? { row: toRow, column } : { column });
}

// The focus moves by as many rows as passed the view's top, so down then up comes back to the same cell. Where the
// view cannot scroll further it goes to the grid's last row or its first past the frozen ones, as in Excel.
function handlePage(ctx: Context, e: KeyboardEvent) {
    const last = ctx.selections?.at(-1);
    if (last?.row_focus == null || last.column_focus == null) return;
    const rows = ctx.visibledatarow;
    const frozen = freezeOf(ctx)?.rows;
    const [start, end] = last.row;
    const from = e.shiftKey && last.row_focus === start ? end : e.shiftKey ? start : last.row_focus;
    const down = e.key === 'PageDown';
    const band = frozen?.pos ?? 0;
    const screen = ctx.cellmainHeight - band;
    const scroll = Math.min(
        Math.max(ctx.scrollTop + (down ? screen : -screen), 0),
        Math.max(ctx.rh_height - ctx.cellmainHeight, 0),
    );
    const first = shownLine(rows, frozen && from >= frozen.boundary ? frozen.boundary : 0, 1);
    const lastShown = shownLine(rows, rows.length - 1, -1);
    // The row at the top of the part that scrolls, at a scroll position.
    const topRow = (at: number) => rowLocation(at + band + 1, rows)[2];
    const passed = topRow(scroll) - topRow(ctx.scrollTop);
    const to =
        scroll === ctx.scrollTop
            ? down
                ? lastShown
                : first
            : Math.min(Math.max(shownLine(rows, from + passed, down ? 1 : -1), first), lastShown);
    if (e.shiftKey) extendFocusTo(ctx, { row: to });
    else focusCell(ctx, to, last.column_focus);
    ctx.scrollRequest = { ...ctx.scrollRequest, top: scroll };
}

const floatingObjectSelected = (ctx: Context) => ctx.activeObject != null;

function handleWithCtrlOrMetaKey(ctx: Context, apply: Apply, e: KeyboardEvent) {
    if (ARROW_KEYS.has(e.key)) {
        handleControlPlusArrowKey(ctx, e);
    } else if (e.key === ';' || e.key === ':') {
        // Excel's keys: the date, and with Shift, which some layouts report as ':', the time.
        const last = ctx.selections?.at(-1);
        if (last?.row_focus == null || last.column_focus == null) return;
        const html = dayjs().format(e.shiftKey || e.key === ':' ? 'HH:mm' : 'YYYY-MM-DD');
        openCellEditor(ctx, last.row_focus, last.column_focus, { html, caret: 'end' });
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.copy)) {
        // A selected chart or image copies itself in the Workbook's copy listener, and the cells behind it are not
        // marked copied.
        if (!floatingObjectSelected(ctx)) handleCopy(ctx);
        e.stopPropagation();
        return;
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.paste) || isValuesPaste(e)) {
        // The browser fires its paste next, which the Workbook takes.
        e.stopPropagation();
        return;
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.cut)) {
        if (!floatingObjectSelected(ctx)) handleCut(ctx);
        e.stopPropagation();
        return;
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.bold)) {
        toggleLook(ctx, apply, 'bl');
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.italic)) {
        toggleLook(ctx, apply, 'it');
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.underline)) {
        toggleLook(ctx, apply, 'un');
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.clearFormatting)) {
        clearFormat(ctx, apply);
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.selectAll)) {
        selectAll(ctx);
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.fillDown) || matchesKeyboardEvent(e, SHEET_HOTKEYS.fillRight)) {
        const last = ctx.selections?.at(-1);
        if (!last) return;

        e.preventDefault();
        e.stopPropagation();
        // A copy with no series, as in Excel. One line selected takes the line before it; more take their own first line.
        const [top, bottom] = last.row;
        const [left, right] = last.column;
        if (matchesKeyboardEvent(e, SHEET_HOTKEYS.fillDown)) {
            const from = top === bottom ? top - 1 : top;
            if (from >= 0) fill(ctx, apply, [from, left, from, right], [from, left, bottom, right], false);
        } else {
            const from = left === right ? left - 1 : left;
            if (from >= 0) fill(ctx, apply, [top, from, bottom, from], [top, from, bottom, right], false);
        }
    }

    e.preventDefault();
}

// Space and Enter toggle the focused tick box, as in Google Sheets. Returns false for every other cell, so Enter and
// typing work as usual.
function toggleFocusedCheckbox(ctx: Context, apply: Apply, key: string) {
    if (key !== ' ' && key !== 'Enter') return false;
    if (ctx.editingCellPosition.length > 0) return false;
    const selection = ctx.selections?.at(-1);
    if (selection?.row_focus == null || selection.column_focus == null) return false;
    return toggleTickBox(ctx, apply, selection.row_focus, selection.column_focus);
}

// Alt+Down opens the focused cell's list, as in Excel and Google Sheets. cellFocus positions the hidden Radix anchor,
// so it runs first, as on a mousedown. Returns false for every other cell and key.
function openFocusedDropdown(ctx: Context, e: KeyboardEvent) {
    if (!e.altKey || e.key !== 'ArrowDown') return false;
    if (ctx.editingCellPosition.length > 0 || !ctx.allowEdit) return false;
    const selection = ctx.selections?.at(-1);
    if (selection?.row_focus == null || selection.column_focus == null) return false;
    const { row_focus: r, column_focus: c } = selection;
    if (getCellDataValidation(ctx, r, c)?.type !== 'list') return false;
    cellFocus(ctx, r, c);
    ctx.validationListOpen = true;
    return true;
}

// A grid the host lets edit once its document has loaded says why a key opened no cell; a viewer's says nothing.
function refuseWhileLoading(ctx: Context, editsOnceLoaded: boolean) {
    if (editsOnceLoaded && ctx.loading) ctx.warning = 'The sheet is still loading.';
}

// `editsOnceLoaded` is the host's word that this tab may edit, which the grid takes only once the document loaded.
export function handleGlobalKeyDown(
    ctx: Context,
    apply: Apply,
    cellInput: HTMLDivElement,
    e: KeyboardEvent,
    editsOnceLoaded: boolean,
) {
    if (imeOwnsKey(e, ctx.editingCellPosition.length > 0)) return;

    ctx.selectionActive = false;
    const { key } = e;
    if (ctx.filterContextMenu) {
        return;
    }

    const selects = ARROW_KEYS.has(key) || PAGE_KEYS.has(key) || matchesKeyboardEvent(e, SHEET_HOTKEYS.selectAll);
    if (ctx.pickingRange && ctx.editingCellPosition.length === 0 && !selects) {
        // A letter must not land in the hidden editor.
        if (e.target === cellInput && typesIntoEditor(e)) e.preventDefault();
        return;
    }

    if (key === 'Escape' && ctx.formulaRangeSelections) {
        ctx.formulaRangeSelections = [];
    }

    if (ctx.editingCellPosition.length > 0 && key !== 'Enter' && key !== 'Tab' && !ARROW_KEYS.has(key)) return;

    // A released focus lock lets keys fall through to the host app, so a keyboard user can tab out of the grid. This
    // runs whatever sheetFocused says, so the lock can be re-taken from anywhere inside the workbook.
    if (matchesKeyboardEvent(e, SHEET_HOTKEYS.focusLock)) {
        ctx.sheetFocused = !ctx.sheetFocused;
        e.preventDefault();

        if (ctx.sheetFocused) {
            cellInput.setAttribute('tabindex', '-1');
            cellInput.focus();
        }

        return;
    }
    if (!ctx.sheetFocused) {
        return;
    }
    if (toggleFocusedCheckbox(ctx, apply, key)) {
        e.preventDefault();
    } else if (openFocusedDropdown(ctx, e)) {
        e.preventDefault();
    } else if (key === 'Enter' && !ctx.allowEdit && ctx.editingCellPosition.length === 0) {
        // A read-only grid opens no editor, so Enter and Shift+Enter move on as Tab does.
        moveHighlightCell(ctx, 'down', e.shiftKey ? -1 : 1);
        refuseWhileLoading(ctx, editsOnceLoaded);
        e.preventDefault();
    } else if (key === 'Enter') {
        handleGlobalEnter(ctx, apply, e);
    } else if (key === 'Tab') {
        if (ctx.editingCellPosition.length === 0 || commitAndSelect(ctx, apply)) {
            moveHighlightCell(ctx, 'right', e.shiftKey ? -1 : 1);
        }
        e.preventDefault();
    } else if (key === 'F2') {
        if (ctx.editingCellPosition.length > 0) {
            return;
        }

        const last = ctx.selections?.at(-1);
        if (last?.row_focus == null || last.column_focus == null) return;

        openCellEditor(ctx, last.row_focus, last.column_focus, { caret: 'end' });
        e.preventDefault();
    } else if (key === 'Escape' && ctx.editingCellPosition.length > 0) {
        cancelNormalSelected(ctx);
        moveHighlightCell(ctx, 'down', 0);
        e.preventDefault();
    } else if (key === 'Escape') {
        // Not editing: the key bubbles to the document, where the find bar's Escape hotkey dismisses it.
        return;
    } else if (key === 'Home' || key === 'End') {
        handleHomeEnd(ctx, e);
        e.preventDefault();
    } else if (key === 'PageDown' || key === 'PageUp') {
        handlePage(ctx, e);
        e.preventDefault();
    } else if (e.ctrlKey || e.metaKey) {
        handleWithCtrlOrMetaKey(ctx, apply, e);
        return;
    } else if (e.shiftKey && ARROW_KEYS.has(key)) {
        if (ctx.editingCellPosition.length === 0) {
            const [direction, step] = arrowStep(key);
            moveHighlightRange(ctx, direction, step);
            e.preventDefault();
        }
    } else if (key === 'Delete' || key === 'Backspace') {
        clearCells(ctx, apply);
        e.preventDefault();
    } else if (ARROW_KEYS.has(key)) {
        if (ctx.editingCellPosition.length === 0 && !ctx.cellSelectMoving && !ctx.cellSelectExtending) {
            const [direction, step] = arrowStep(key);
            moveHighlightCell(ctx, direction, step * moveCountPastHiddenRowCol(ctx, key));
        }
    } else if (typesIntoEditor(e) || e.keyCode === 0) {
        const last = ctx.selections?.at(-1);
        if (last?.row_focus != null && last.column_focus != null) {
            openCellEditor(ctx, last.row_focus, last.column_focus, { html: '' });
        }
        // A key that opened no cell, with no selection or on a read-only grid, must not land in the hidden editor. A
        // key typed into another field of the workbook, such as a toolbar input, still reaches that field.
        if (ctx.editingCellPosition.length === 0 && e.target === cellInput) {
            refuseWhileLoading(ctx, editsOnceLoaded);
            e.preventDefault();
        }
    }

    if (cellInput !== document.activeElement) cellInput.focus();

    e.stopPropagation();
}
