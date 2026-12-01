// Picking a range into a formula with the pointer: while a formula is open, a press on the grid or a header
// (pickFormulaRange) writes its reference into the editor at the caret (rangeSetValue) and draws the colored boxes
// over the formula's ranges (createRangeHighlight). The drag handlers here move that pick as the pointer moves.

import { escapeHtml } from '@workspace/lib/html';
import type { Context } from '../context';
import type { PickedRange, RangeOrWholeAxis } from '../types';
import { cancelFunctionrangeSelected, getRangetxt, mergeMoveMain, referenceRange } from './cell';
import { rangeColor } from './color';
import { selectTextOffsets } from './cursor';
import { caretTakesRange, functionHTMLGenerate, updateFunctionHint } from './formula-editor';
import { colLocation, rowLocation, sheetPoint } from './location';
import { formulaUIState, setFunctionHTMLIndex } from './range-picker';
import { extendSelectionGeometry, rangeBox } from './selection-geometry';

// Whether a press on the grid puts its reference into the formula being composed, rather than committing the edit.
export function takesFormulaReference(ctx: Context): boolean {
    return (
        ctx.editingCellPosition.length > 0 &&
        Boolean(
            ctx.picker.rangestart ||
                ctx.picker.rangedrag_column_start ||
                ctx.picker.rangedrag_row_start ||
                caretTakesRange(ctx),
        )
    );
}

// What a press covers while a formula waits for a reference: the cell, row or column, grown over its merges, and
// the pressed line on each axis it picks along, as start and end pixels and index. A header press leaves one axis out.
type FormulaPress = { range: PickedRange; row?: number[]; column?: number[] };

// Puts the pressed range into the formula. Shift stretches the range being picked to the press, Ctrl closes the
// formula's last range with a comma and starts the next, and a plain press replaces the range being picked.
export function pickFormulaRange(
    ctx: Context,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    fxInput: HTMLDivElement | null | undefined,
    press: FormulaPress,
) {
    let picked = press.range;
    let { row: rows, column: columns, top_move: top, height_move: height, left_move: left, width_move: width } = picked;

    if (e.shiftKey) {
        const from = ctx.picker.func_selectedrange;
        if (!from) return;
        if (press.row) {
            const [start, end, index] = press.row;
            const to = extendSelectionGeometry(from.top, from.height, from.row, from.row_focus, start, end, index);
            [rows, top, height] = [to.selected, to.start, to.span];
        }
        if (press.column) {
            const [start, end, index] = press.column;
            const to = extendSelectionGeometry(
                from.left,
                from.width,
                from.column,
                from.column_focus,
                start,
                end,
                index,
            );
            [columns, left, width] = [to.selected, to.start, to.span];
        }
        const grown = mergeMoveMain(ctx, columns, rows, top, height, left, width);
        if (press.row) {
            if (grown) [, rows, top, height] = grown;
            from.row = rows;
            from.top_move = top;
            from.height_move = height;
        }
        if (press.column) {
            if (grown) [columns, , , , left, width] = grown;
            from.column = columns;
            from.left_move = left;
            from.width_move = width;
        }
        picked = from;
    } else if (e.ctrlKey && [...cellInput.querySelectorAll('span')].at(-1)?.innerText !== ',') {
        let text = cellInput.innerText;
        if (text.endsWith(')')) text = text.slice(0, -1);
        if (text.length > 0 && !',=('.includes(text.slice(-1))) text += ',';
        const html = functionHTMLGenerate(text);
        if (text.startsWith('=')) {
            cellInput.innerHTML = html;
            cancelFunctionrangeSelected(ctx);
            createRangeHighlight(ctx, html);
        }
        ctx.picker.rangestart = false;
        ctx.picker.rangedrag_column_start = false;
        ctx.picker.rangedrag_row_start = false;
        if (fxInput) fxInput.innerHTML = html;
        updateFunctionHint(ctx, cellInput);
        // Notes the span the next range goes after, which rangeSetValue reads.
        caretTakesRange(ctx);
    }
    ctx.picker.func_selectedrange = picked;

    const reference: RangeOrWholeAxis = !press.row
        ? { row: [null, null], column: picked.column }
        : !press.column
          ? { row: picked.row, column: [null, null] }
          : picked;
    rangeSetValue(ctx, cellInput, reference, fxInput);

    ctx.picker.rangestart = press.row !== undefined && press.column !== undefined;
    ctx.picker.rangedrag_row_start = press.column === undefined;
    ctx.picker.rangedrag_column_start = press.row === undefined;

    const rangeIndex = ctx.picker.rangechangeindex ?? 0;
    ctx.picker.selectingRangeIndex = rangeIndex;
    if (rangeIndex > ctx.formulaRangeHighlight.length) {
        createRangeHighlight(ctx, cellInput.innerHTML, rangeIndex);
    }
    ctx.formulaRangeSelect = { rangeIndex, left, top, width, height };
    e.preventDefault();
}

export function createRangeHighlight(ctx: Context, inputInnerHtmlStr: string, ignoreRangeIndex = -1) {
    const $span = new DOMParser().parseFromString(inputInnerHtmlStr, 'text/html').body;
    const formulaRanges: {
        rangeIndex: number;
        left: number;
        top: number;
        width: number;
        height: number;
        backgroundColor: string;
    }[] = [];
    for (const ele of $span.querySelectorAll('span.sheet-formula-functionrange-cell')) {
        const rangeIndex = parseInt(ele.getAttribute('rangeindex') || '0', 10);
        if (rangeIndex === ignoreRangeIndex) continue;
        const cellrange = referenceRange(ctx, ele.textContent || '');
        if (rangeIndex === ctx.picker.selectingRangeIndex || cellrange == null) continue;
        if (
            cellrange.sheetId === ctx.currentSheetId ||
            (!cellrange.sheetId && ctx.picker.rangetosheet === ctx.currentSheetId)
        ) {
            const rect = rangeBox(ctx, cellrange.row[0], cellrange.row[1], cellrange.column[0], cellrange.column[1]);
            if (rect) {
                formulaRanges.push({
                    rangeIndex,
                    ...rect,
                    backgroundColor: rangeColor(rangeIndex),
                });
            }
        }
    }
    ctx.formulaRangeHighlight = formulaRanges;
}

export function rangeSetValue(
    ctx: Context,
    cellInput: HTMLDivElement,
    selected: RangeOrWholeAxis,
    fxInput?: HTMLDivElement | null,
) {
    let $editor = cellInput;
    let $copyTo = fxInput;
    if (document.activeElement?.id === 'sheet-functionbox-cell' && fxInput) {
        $editor = fxInput;
        $copyTo = cellInput;
    }
    let range = '';
    const rf = selected.row[0];
    const cf = selected.column[0];
    const merge = rf !== null && cf !== null ? ctx.book.sheet(ctx.currentSheetId)?.merge(rf, cf) : undefined;
    if (rf !== null && cf !== null && merge?.[0] === rf && merge[1] === cf) {
        range = getRangetxt(
            ctx,
            ctx.currentSheetId,
            {
                column: [cf, cf],
                row: [rf, rf],
            },
            ctx.picker.rangetosheet,
        );
    } else {
        range = getRangetxt(ctx, ctx.currentSheetId, selected, ctx.picker.rangetosheet);
    }

    if (
        !caretTakesRange(ctx) &&
        (ctx.picker.rangestart || ctx.picker.rangedrag_column_start || ctx.picker.rangedrag_row_start)
    ) {
        const span = $editor.querySelector(`span[rangeindex='${ctx.picker.rangechangeindex}']`);
        if (span instanceof HTMLElement) {
            // The reference holds a sheet's name, and markup is a legal one. The caret counts the text as rendered,
            // which the escaped markup is longer than.
            span.innerHTML = escapeHtml(range);
            selectTextOffsets(span, range.length, range.length);
        }
    } else {
        const function_str = `<span class="sheet-formula-functionrange-cell" rangeindex="${formulaUIState.functionHTMLIndex}" dir="auto" style="color:${rangeColor(formulaUIState.functionHTMLIndex)};">${escapeHtml(range)}</span>`;
        const newEle = new DOMParser().parseFromString(function_str, 'text/html').body.childNodes[0];
        const refEle = ctx.picker.rangeSetValueTo;
        if (refEle?.parentNode) {
            const leftPar = document.getElementsByClassName('sheet-formula-text-lpar')?.[0];

            // A function picked from the suggestions puts its bracket inside the span the caret was in, and the
            // range goes in after it.
            if (leftPar?.parentElement?.classList.contains('sheet-formula-text-color')) {
                leftPar.parentNode?.appendChild(newEle);
            } else {
                refEle.parentNode.insertBefore(newEle, refEle.nextSibling);
            }
        } else {
            $editor.appendChild(newEle);
        }
        ctx.picker.rangechangeindex = formulaUIState.functionHTMLIndex;
        const span = $editor.querySelector(`span[rangeindex='${ctx.picker.rangechangeindex}']`);
        if (span instanceof HTMLElement) selectTextOffsets(span, range.length, range.length);
        setFunctionHTMLIndex(formulaUIState.functionHTMLIndex + 1);
    }

    if ($copyTo) $copyTo.innerHTML = $editor.innerHTML;
}

export function onFormulaRangeDragEnd(ctx: Context) {
    if (ctx.picker.func_selectedrange) {
        const {
            left_move: left,
            top_move: top,
            width_move: width,
            height_move: height,
        } = ctx.picker.func_selectedrange;
        if (
            left != null &&
            top != null &&
            width != null &&
            height != null &&
            (ctx.picker.rangestart || ctx.picker.rangedrag_column_start || ctx.picker.rangedrag_row_start)
        )
            ctx.formulaRangeSelect = {
                rangeIndex: 0,
                left,
                top,
                width,
                height,
            };
    }
    ctx.picker.selectingRangeIndex = -1;
}

// The picked range's box is drawn once in every pane of a frozen grid, each pane clipping its own part.
function setRangeSelect(container: HTMLDivElement, left: number, top: number, height: number, width: number) {
    for (const rangeElement of container.querySelectorAll('.sheet-formula-functionrange-select')) {
        if (!(rangeElement instanceof HTMLElement)) continue;
        rangeElement.style.left = `${left}px`;
        rangeElement.style.top = `${top}px`;
        rangeElement.style.height = `${height}px`;
        rangeElement.style.width = `${width}px`;
    }
}

// Where the picked range spans on one axis as the pointer reaches the line from `start` to `end`, the line `index`:
// from the line to the far edge of what was picked, keeping the picked line the drag began on.
function dragSpan(
    picked: number[],
    pickedStart: number,
    pickedSize: number,
    start: number,
    end: number,
    index: number,
) {
    if (pickedStart > start) return { start, size: pickedStart + pickedSize - start, span: [index, picked[1]] };
    if (pickedStart === start) return { start, size: pickedStart + pickedSize - start, span: [index, picked[0]] };
    return { start: pickedStart, size: end - pickedStart - 1, span: [picked[0], index] };
}

// The range being picked, with the pixel rect it was picked at.
function pickedRange(ctx: Context) {
    const picked = ctx.picker.func_selectedrange;
    if (picked?.left == null || picked.top == null || picked.width == null || picked.height == null) return undefined;
    return { picked, left: picked.left, top: picked.top, width: picked.width, height: picked.height };
}

export function rangeDrag(
    ctx: Context,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
    fxInput?: HTMLDivElement | null,
) {
    const from = pickedRange(ctx);
    if (!from) return;
    const { picked } = from;
    const { x, y } = sheetPoint(ctx, e, cellArea);
    const [rowStart, rowEnd, row] = rowLocation(y, ctx.visibledatarow);
    const [colStart, colEnd, col] = colLocation(x, ctx.visibledatacolumn);
    const rows = dragSpan(picked.row, from.top, from.height, rowStart, rowEnd, row);
    const columns = dragSpan(picked.column, from.left, from.width, colStart, colEnd, col);

    let rowSpan = rows.span;
    let columnSpan = columns.span;
    let top = rows.start;
    let height = rows.size;
    let left = columns.start;
    let width = columns.size;
    const merged = mergeMoveMain(ctx, columnSpan, rowSpan, top, height, left, width);
    if (merged != null) [columnSpan, rowSpan, top, height, left, width] = merged;

    picked.row = rowSpan;
    picked.column = columnSpan;
    picked.left_move = left;
    picked.width_move = width;
    picked.top_move = top;
    picked.height_move = height;

    rangeSetValue(ctx, cellInput, { row: rowSpan, column: columnSpan }, fxInput);
    setRangeSelect(container, left, top, height, width);
    e.preventDefault();
}

export function rangeDragColumn(
    ctx: Context,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
    fxInput?: HTMLDivElement | null,
) {
    const from = pickedRange(ctx);
    if (!from) return;
    const { picked } = from;
    const { x } = sheetPoint(ctx, e, cellArea);
    const lastRow = ctx.visibledatarow.length - 1;
    const bottom = ctx.visibledatarow[lastRow];
    const [colStart, colEnd, col] = colLocation(x, ctx.visibledatacolumn);
    const columns = dragSpan(picked.column, from.left, from.width, colStart, colEnd, col);

    let columnSpan = columns.span;
    let left = columns.start;
    let width = columns.size;
    const merged = mergeMoveMain(ctx, columnSpan, [0, lastRow], 0, bottom - 1, left, width);
    if (merged != null) [columnSpan, , , , left, width] = merged;

    picked.column = columnSpan;
    picked.left_move = left;
    picked.width_move = width;

    rangeSetValue(ctx, cellInput, { row: [null, null], column: columnSpan }, fxInput);
    setRangeSelect(container, left, 0, bottom - 1, width);
}

export function rangeDragRow(
    ctx: Context,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
    fxInput?: HTMLDivElement | null,
) {
    const from = pickedRange(ctx);
    if (!from) return;
    const { picked } = from;
    const { y } = sheetPoint(ctx, e, cellArea);
    const [rowStart, rowEnd, row] = rowLocation(y, ctx.visibledatarow);
    const lastColumn = ctx.visibledatacolumn.length - 1;
    const right = ctx.visibledatacolumn[lastColumn];
    const rows = dragSpan(picked.row, from.top, from.height, rowStart, rowEnd, row);

    let rowSpan = rows.span;
    let top = rows.start;
    let height = rows.size;
    const merged = mergeMoveMain(ctx, [0, lastColumn], rowSpan, top, height, 0, right - 1);
    if (merged != null) [, rowSpan, top, height] = merged;

    picked.row = rowSpan;
    picked.top_move = top;
    picked.height_move = height;

    rangeSetValue(ctx, cellInput, { row: rowSpan, column: [null, null] }, fxInput);
    setRangeSelect(container, 0, top, height, right - 1);
}
