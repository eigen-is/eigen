// The grid's keyboard. The Workbook hands each keydown to handleGlobalKeyDown, which moves the selection, commits an
// open edit on Enter or Tab, runs the ⌘ shortcuts and opens a cell when a key types into it; a read-only grid opens
// none, and its Enter moves on. While a cell is open, the in-cell editor handles every other key, and a key during an
// IME composition is the IME's. SHEET_HOTKEYS defines every shortcut once: the key handlers match against it through
// TanStack's hotkey matcher, as the other apps' shortcuts do, and the menus show it.

import type { Hotkey } from '@tanstack/react-hotkeys';
import { matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import {
    COPY_HOTKEY,
    CUT_HOTKEY,
    PASTE_HOTKEY,
    REDO_ALT_HOTKEY,
    REDO_HOTKEY,
    SELECT_ALL_HOTKEY,
    UNDO_HOTKEY,
} from '@workspace/lib/constants/hotkeys';
import dayjs from 'dayjs';
import { isNil } from 'es-toolkit/compat';
import type { Sheet } from '../../engine/book/handle';
import { moveCountPastHiddenRowCol } from '..';
import type { Context } from '../context';
import { cancelNormalSelected, updateCell } from '../modules/cell';
import { openCellEditor } from '../modules/cell-editor';
import { cellFocus, checkboxChange, getCellDataValidation } from '../modules/data-validation';
import { fillFromEdge } from '../modules/drop-cell';
import { freezeOf } from '../modules/freeze';
import { rowLocation } from '../modules/location';
import { focusCell, moveHighlightCell, moveHighlightRange, normalizeSelection, selectAll } from '../modules/selection';
import { handleBold, handleClearFormat, handleItalic, handleUnderline } from '../modules/toolbar';
import { clearSelectedContents } from './clear';
import { handleCopy, handleCut } from './copy';

// Mod is ⌘ on a Mac and Ctrl elsewhere. A menu row shows its shortcut with formatForDisplay. The undo, redo and
// clipboard keys are every editor's, so the shared Edit menu shows the same ones.
export const SHEET_HOTKEYS = {
    undo: UNDO_HOTKEY,
    redo: REDO_HOTKEY,
    redoAlt: REDO_ALT_HOTKEY,
    cut: CUT_HOTKEY,
    copy: COPY_HOTKEY,
    paste: PASTE_HOTKEY,
    bold: 'Mod+B',
    italic: 'Mod+I',
    underline: 'Mod+U',
    clearFormatting: 'Mod+\\',
    selectAll: SELECT_ALL_HOTKEY,
    fillDown: 'Mod+D',
    fillRight: 'Mod+R',
    focusLock: 'Control+Shift+F',
} as const satisfies Record<string, Hotkey>;

// Enter and Tab commit the open edit and select the edited cell, then each moves on from it.
function commitEdit(ctx: Context, cellInput: HTMLDivElement) {
    const [r, c] = ctx.editingCellPosition;
    updateCell(ctx, r, c, cellInput);
    ctx.selections = normalizeSelection(ctx, [{ row: [r, r], column: [c, c], row_focus: r, column_focus: c }]);
}

// Whether a key changes an editor's text, or only moves or commands: Backspace, Space and Delete do, and so does a
// key past the system keys that is no function key, NumLock or numpad equals. Of the Ctrl keys only a paste does.
export function typesIntoEditor(e: KeyboardEvent) {
    const key = e.keyCode;
    if (key === 8 || key === 32 || key === 46) return true;
    if (e.ctrlKey) return key === 86;
    return !e.altKey && key > 46 && !(key >= 112 && key <= 123) && key !== 144 && key !== 108;
}

// A key the IME is taking: anything during a composition, or a 229 in an open cell, because Safari fires the Enter that
// confirms a composition just after compositionend. On a closed cell a 229 is the key that starts typing, and opens it.
export function imeOwnsKey(e: KeyboardEvent, editing: boolean) {
    return e.isComposing || (editing && e.keyCode === 229);
}

export function handleGlobalEnter(ctx: Context, cellInput: HTMLDivElement, e: KeyboardEvent) {
    if ((e.altKey || e.metaKey) && ctx.editingCellPosition.length > 0) {
        e.preventDefault();
    } else if (ctx.editingCellPosition.length > 0) {
        commitEdit(ctx, cellInput);
        moveHighlightCell(ctx, 'down', 1, 'rangeOfSelect');
        e.preventDefault();
    } else if ((ctx.selections?.length ?? 0) > 0) {
        const last = ctx.selections?.at(-1);
        if (last?.row_focus == null || last.column_focus == null) return;
        openCellEditor(ctx, last.row_focus, last.column_focus, { caret: 'end' });
        e.preventDefault();
    }
}

function moveToEdge(
    sheet: Sheet,
    key: string,
    curr: number,
    rowDelta: 0 | 1 | -1,
    colDelta: 0 | 1 | -1,
    startR: number,
    endR: number,
    startC: number,
    endC: number,
    maxRow: number,
    maxCol: number,
) {
    let selectedLimit = -1;
    if (key === 'ArrowUp') selectedLimit = startR - 1;
    else if (key === 'ArrowDown') selectedLimit = endR + 1;
    else if (key === 'ArrowLeft') selectedLimit = startC - 1;
    else if (key === 'ArrowRight') selectedLimit = endC + 1;

    const maxRowCol = colDelta === 0 ? maxRow : maxCol;
    let r = colDelta === 0 ? selectedLimit : curr;
    let c = colDelta === 0 ? curr : selectedLimit;

    while (r >= 0 && c >= 0 && (colDelta === 0 ? r : c) < maxRowCol - 1) {
        if (
            sheet.value(r, c) !== null &&
            (sheet.value(r - rowDelta, c - colDelta) === null || sheet.value(r + rowDelta, c + colDelta) === null)
        ) {
            break;
        }
        r += rowDelta;
        c += colDelta;
    }
    return colDelta === 0 ? r : c;
}

function handleControlPlusArrowKey(ctx: Context, e: KeyboardEvent, shiftPressed: boolean) {
    if (ctx.editingCellPosition.length > 0) return;

    // The grid's own size is the view's, as a sheet's `row` and `column` are set only once a row or column is inserted.
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const maxRow = ctx.visibledatarow.length;
    const maxCol = ctx.visibledatacolumn.length;
    if (!sheet || maxRow === 0) return;
    const last = ctx.selections?.at(-1);
    if (!last) return;

    const currR = last.row_focus;
    const currC = last.column_focus;
    if (isNil(currR) || isNil(currC)) return;

    const startR = last.row[0];
    const endR = last.row[1];
    const startC = last.column[0];
    const endC = last.column[1];

    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    const delta = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
    const direction = vertical ? 'down' : 'right';
    const curr = vertical ? currR : currC;
    const limit = vertical
        ? moveToEdge(sheet, e.key, currC, delta, 0, startR, endR, startC, endC, maxRow, maxCol)
        : moveToEdge(sheet, e.key, currR, 0, delta, startR, endR, startC, endC, maxRow, maxCol);
    if (shiftPressed) {
        extendTo(ctx, direction, limit);
    } else {
        moveHighlightCell(ctx, direction, limit - curr, 'rangeOfSelect');
    }
}

// Grows the last range from its focus to line `to` on one axis, over the merges it meets: the range first shrinks back
// to the focus, so a range that ran the other way does not turn inside out.
function extendTo(ctx: Context, direction: 'down' | 'right', to: number) {
    const last = ctx.selections?.at(-1);
    const focus = direction === 'down' ? last?.row_focus : last?.column_focus;
    if (!last || focus == null) return;
    const [start, end] = direction === 'down' ? last.row : last.column;
    moveHighlightRange(ctx, direction, focus - end || focus - start, 'rangeOfSelect');
    moveHighlightRange(ctx, direction, to - focus, 'rangeOfSelect');
}

// The first line from `from` on, walking `step`, that takes room on screen: a hidden line or one a filter leaves out
// has none, and a jump steps over it as the arrows do.
function shownLine(edges: number[], from: number, step: 1 | -1) {
    for (let line = from; line >= 0 && line < edges.length; line += step) {
        if (edges[line] > (line === 0 ? 0 : edges[line - 1])) return line;
    }
    return from;
}

// Home and End move along the row as in Google Sheets: Home to the first column past the frozen ones, End to the
// grid's last column, and with ⌘ or Ctrl to the first cell past the frozen panes or the grid's last cell. With Shift
// each grows the range there instead, as in Excel.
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
    if (whole) extendTo(ctx, 'down', toRow);
    extendTo(ctx, 'right', column);
}

// Page Down and Page Up move the focus, or with Shift the range's moving end, by the height of the part of the screen
// that scrolls, and scroll the view as far, so the cell stays where it was on screen. They stop at the grid's last row
// and at its first row past the frozen ones, or at its first row when they start among those.
function handlePage(ctx: Context, e: KeyboardEvent) {
    const last = ctx.selections?.at(-1);
    if (last?.row_focus == null || last.column_focus == null) return;
    const rows = ctx.visibledatarow;
    const frozen = freezeOf(ctx)?.rows;
    const [start, end] = last.row;
    const from = e.shiftKey && last.row_focus === start ? end : e.shiftKey ? start : last.row_focus;
    const top = (line: number) => (line === 0 ? 0 : rows[line - 1]);
    const screen = ctx.cellmainHeight - (frozen?.pos ?? 0);
    const first = shownLine(rows, frozen && from >= frozen.boundary ? frozen.boundary : 0, 1);
    const lastShown = shownLine(rows, rows.length - 1, -1);
    // The row that holds the pixel a screen away: its far edge lies past that pixel.
    const pixel = top(from) + (e.key === 'PageDown' ? screen : -screen);
    const to = Math.min(Math.max(rowLocation(pixel + 1, rows)[2], first), lastShown);
    if (e.shiftKey) extendTo(ctx, 'down', to);
    else focusCell(ctx, to, last.column_focus);
    ctx.scrollRequest = { ...ctx.scrollRequest, top: Math.max(0, ctx.scrollTop + top(to) - top(from)) };
}

const floatingObjectSelected = (ctx: Context) => ctx.activeObject != null;

function handleWithCtrlOrMetaKey(ctx: Context, e: KeyboardEvent, cellInput: HTMLDivElement) {
    if (e.shiftKey) {
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
            handleControlPlusArrowKey(ctx, e, true);
        } else if ([';', '"', ':', "'"].includes(e.key)) {
            const last = ctx.selections?.at(-1);
            if (last?.row_focus == null || last.column_focus == null) return;

            const html = dayjs().format('YYYY-MM-DD HH:mm:ss');
            openCellEditor(ctx, last.row_focus, last.column_focus, { html, caret: 'end' });
        }
    } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        handleControlPlusArrowKey(ctx, e, false);
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.copy)) {
        // A selected chart or image copies itself in the Workbook's copy listener, and the cells behind it are not
        // marked copied.
        if (!floatingObjectSelected(ctx)) handleCopy(ctx);
        e.stopPropagation();
        return;
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.paste)) {
        // The browser fires its paste next, which the Workbook takes.
        e.stopPropagation();
        return;
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.cut)) {
        if (!floatingObjectSelected(ctx)) handleCut(ctx);
        e.stopPropagation();
        return;
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.bold)) {
        // Bold comes after cut, and italic after copy. The matcher falls back to the physical key, and Dvorak types
        // x on the B key and c on the I key.
        handleBold(ctx, cellInput);
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.italic)) {
        handleItalic(ctx, cellInput);
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.underline)) {
        handleUnderline(ctx, cellInput);
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.clearFormatting)) {
        handleClearFormat(ctx);
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.selectAll)) {
        selectAll(ctx);
    } else if (matchesKeyboardEvent(e, SHEET_HOTKEYS.fillDown) || matchesKeyboardEvent(e, SHEET_HOTKEYS.fillRight)) {
        const range = ctx.selections?.[0];
        if (!range) return;

        e.preventDefault();
        e.stopPropagation();
        fillFromEdge(ctx, range, matchesKeyboardEvent(e, SHEET_HOTKEYS.fillDown) ? 'down' : 'right');
    }

    e.preventDefault();
}

function handleShiftWithArrowKey(ctx: Context, e: KeyboardEvent) {
    if (ctx.editingCellPosition.length > 0) return;

    switch (e.key) {
        case 'ArrowUp':
            moveHighlightRange(ctx, 'down', -1, 'rangeOfSelect');
            break;
        case 'ArrowDown':
            moveHighlightRange(ctx, 'down', 1, 'rangeOfSelect');
            break;
        case 'ArrowLeft':
            moveHighlightRange(ctx, 'right', -1, 'rangeOfSelect');
            break;
        case 'ArrowRight':
            moveHighlightRange(ctx, 'right', 1, 'rangeOfSelect');
            break;
        default:
            break;
    }

    e.preventDefault();
}

export function handleArrowKey(ctx: Context, e: KeyboardEvent) {
    if (ctx.editingCellPosition.length > 0 || ctx.cellSelectMoving || ctx.cellSelectExtending) {
        return;
    }

    const moveCount = moveCountPastHiddenRowCol(ctx, e.key);
    switch (e.key) {
        case 'ArrowUp':
            moveHighlightCell(ctx, 'down', -moveCount, 'rangeOfSelect');
            break;
        case 'ArrowDown':
            moveHighlightCell(ctx, 'down', moveCount, 'rangeOfSelect');
            break;
        case 'ArrowLeft':
            moveHighlightCell(ctx, 'right', -moveCount, 'rangeOfSelect');
            break;
        case 'ArrowRight':
            moveHighlightCell(ctx, 'right', moveCount, 'rangeOfSelect');
            break;
        default:
            break;
    }
}

// Space and Enter toggle the focused tick box, as in Google Sheets. Returns false for every other cell, so Enter and
// typing work as usual.
function toggleFocusedCheckbox(ctx: Context, kstr: string) {
    if (kstr !== ' ' && kstr !== 'Enter') return false;
    if (ctx.editingCellPosition.length > 0) return false;
    const selection = ctx.selections?.at(-1);
    if (selection?.row_focus == null || selection.column_focus == null) return false;
    return checkboxChange(ctx, selection.row_focus, selection.column_focus);
}

// Alt+Down opens the focused cell's list, as in Excel and Google Sheets. cellFocus positions the hidden Radix anchor,
// so it runs first, as on a mousedown. Returns false for every other cell and key.
function openFocusedDropdown(ctx: Context, e: KeyboardEvent) {
    if (!e.altKey || e.key !== 'ArrowDown') return false;
    if (ctx.editingCellPosition.length > 0 || ctx.allowEdit === false) return false;
    const selection = ctx.selections?.at(-1);
    if (selection?.row_focus == null || selection.column_focus == null) return false;
    const { row_focus: r, column_focus: c } = selection;
    if (getCellDataValidation(ctx, r, c)?.type !== 'dropdown') return false;
    cellFocus(ctx, r, c);
    ctx.validationListOpen = true;
    return true;
}

export function handleGlobalKeyDown(ctx: Context, cellInput: HTMLDivElement, e: KeyboardEvent) {
    if (imeOwnsKey(e, ctx.editingCellPosition.length > 0)) return;

    ctx.selectionActive = false;
    const kstr = e.key;
    if (ctx.filterContextMenu) {
        return;
    }

    if (kstr === 'Escape' && ctx.formulaRangeSelections) {
        ctx.formulaRangeSelections = [];
    }

    if (
        ctx.editingCellPosition.length > 0 &&
        kstr !== 'Enter' &&
        kstr !== 'Tab' &&
        kstr !== 'ArrowUp' &&
        kstr !== 'ArrowDown' &&
        kstr !== 'ArrowLeft' &&
        kstr !== 'ArrowRight'
    ) {
        return;
    }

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
    if (toggleFocusedCheckbox(ctx, kstr)) {
        e.preventDefault();
    } else if (openFocusedDropdown(ctx, e)) {
        e.preventDefault();
    } else if (kstr === 'Enter' && !ctx.allowEdit) {
        // A read-only grid opens no editor, so Enter and Shift+Enter move on as Tab does.
        moveHighlightCell(ctx, 'down', e.shiftKey ? -1 : 1, 'rangeOfSelect');
        e.preventDefault();
    } else if (kstr === 'Enter') {
        handleGlobalEnter(ctx, cellInput, e);
    } else if (kstr === 'Tab') {
        if (ctx.editingCellPosition.length > 0) commitEdit(ctx, cellInput);
        moveHighlightCell(ctx, 'right', e.shiftKey ? -1 : 1, 'rangeOfSelect');
        e.preventDefault();
    } else if (kstr === 'F2') {
        if (ctx.editingCellPosition.length > 0) {
            return;
        }

        const last = ctx.selections?.at(-1);
        if (last?.row_focus == null || last.column_focus == null) return;

        openCellEditor(ctx, last.row_focus, last.column_focus, { caret: 'end' });
        e.preventDefault();
    } else if (kstr === 'Escape' && ctx.editingCellPosition.length > 0) {
        cancelNormalSelected(ctx);
        moveHighlightCell(ctx, 'down', 0, 'rangeOfSelect');
        e.preventDefault();
    } else if (kstr === 'Escape') {
        // Not editing: the key bubbles to the document, where the find bar's Escape hotkey dismisses it.
        return;
    } else if (kstr === 'Home' || kstr === 'End') {
        handleHomeEnd(ctx, e);
        e.preventDefault();
    } else if (kstr === 'PageDown' || kstr === 'PageUp') {
        handlePage(ctx, e);
        e.preventDefault();
    } else if (e.ctrlKey || e.metaKey) {
        handleWithCtrlOrMetaKey(ctx, e, cellInput);
        return;
    } else if (
        e.shiftKey &&
        (kstr === 'ArrowUp' || kstr === 'ArrowDown' || kstr === 'ArrowLeft' || kstr === 'ArrowRight')
    ) {
        handleShiftWithArrowKey(ctx, e);
    } else if (kstr === 'Delete' || kstr === 'Backspace') {
        clearSelectedContents(ctx);
        e.preventDefault();
    } else if (kstr === 'ArrowUp' || kstr === 'ArrowDown' || kstr === 'ArrowLeft' || kstr === 'ArrowRight') {
        handleArrowKey(ctx, e);
    } else if (typesIntoEditor(e) || e.keyCode === 0) {
        const last = ctx.selections?.at(-1);
        if (last?.row_focus != null && last.column_focus != null) {
            openCellEditor(ctx, last.row_focus, last.column_focus, { html: '' });
        }
        // A key that opened no cell, with no selection or on a read-only grid, must not land in the hidden editor. A
        // key typed into another field of the workbook, such as a toolbar input, still reaches that field.
        if (ctx.editingCellPosition.length === 0 && e.target === cellInput) e.preventDefault();
    }

    if (cellInput !== document.activeElement) cellInput.focus();

    e.stopPropagation();
}
