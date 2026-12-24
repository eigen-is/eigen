// Picking a range into a formula with the pointer: while a formula is open, a press on the grid or a header
// (pickFormulaRange) writes its reference into the editor at the caret and draws the colored boxes over the formula's
// ranges (createRangeHighlight), and dragPick moves that pick with the pointer. A pick stretches as a selection does.

import type { Context } from '../context';
import type { RangeOrWholeAxis, Selection } from '../types';
import { endPick, namedRange, rangeLabel, referenceRange } from './cell';
import { rangeColor } from './color';
import { selectTextOffsets } from './cursor';
import { caretTakesRange, functionHTMLGenerate, updateFunctionHint } from './formula-editor';
import { colLocation, rowLocation, sheetPoint } from './location';
import type { Picking } from './range-picker';
import { formulaHints, setFunctionHTMLIndex } from './range-picker';
import { stretched } from './selection';
import { rangeBox } from './selection-geometry';

// Whether a press on the grid puts its reference into the formula being composed, rather than committing the edit. A
// field that picks a range has the press first.
export function takesFormulaReference(ctx: Context): boolean {
    return (
        !ctx.pickingRange &&
        ctx.editingCellPosition.length > 0 &&
        (ctx.picker.picking !== undefined || caretTakesRange(ctx))
    );
}

// Puts the pressed cell, or the row or column of the pressed header, into the formula. Shift stretches the range being
// picked to the press, Ctrl or ⌘ closes the formula's last range with a comma and starts the next, and a plain press
// replaces the range being picked.
export function pickFormulaRange(
    ctx: Context,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    fxInput: HTMLDivElement | null | undefined,
    picking: Picking,
    row: number,
    column: number,
) {
    // The focus stays in the editor the formula is typed in.
    e.preventDefault();
    let from: Selection | undefined = {
        row: [row, row],
        column: [column, column],
        row_focus: row,
        column_focus: column,
    };

    if (e.shiftKey) {
        from = ctx.picker.picked;
        if (!from) return;
    } else if ((e.ctrlKey || e.metaKey) && [...cellInput.querySelectorAll('span')].at(-1)?.innerText !== ',') {
        let text = cellInput.innerText;
        if (text.endsWith(')')) text = text.slice(0, -1);
        if (text.length > 0 && !',=('.includes(text.slice(-1))) text += ',';
        const html = functionHTMLGenerate(text);
        endPick(ctx);
        if (text.startsWith('=')) {
            cellInput.innerHTML = html;
            createRangeHighlight(ctx, html);
        }
        if (fxInput) fxInput.innerHTML = html;
        updateFunctionHint(ctx, cellInput);
        // Notes the span the next range goes after, which rangeSetValue reads.
        caretTakesRange(ctx);
    }
    writePick(ctx, cellInput, fxInput, from, picking, row, column);

    const rangeIndex = ctx.picker.changeIndex ?? 0;
    if (rangeIndex > ctx.formulaRangeHighlight.length) createRangeHighlight(ctx, cellInput.innerHTML, rangeIndex);
}

// Moves the pick to the cell under the pointer.
export function dragPick(
    ctx: Context,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    cellArea: HTMLDivElement,
    fxInput?: HTMLDivElement | null,
) {
    const { picked, picking } = ctx.picker;
    if (!picked || !picking) return;
    const { x, y } = sheetPoint(ctx, e, cellArea);
    const row = rowLocation(y, ctx.visibledatarow)[2];
    const column = colLocation(x, ctx.visibledatacolumn)[2];
    writePick(ctx, cellInput, fxInput, picked, picking, row, column);
    e.preventDefault();
}

// Stretches a range to a cell as Shift stretches a selection, or to the cell's whole row or column, and writes its
// reference into the formula with its box on the grid.
function writePick(
    ctx: Context,
    cellInput: HTMLDivElement,
    fxInput: HTMLDivElement | null | undefined,
    from: Selection,
    picking: Picking,
    row: number,
    column: number,
) {
    let picked: Selection;
    let reference: RangeOrWholeAxis;
    if (picking === 'rows') {
        const rows = { ...from, column: [0, ctx.visibledatacolumn.length - 1] };
        picked = { ...rows, ...stretched(ctx, rows, { row }) };
        reference = { row: picked.row, column: [null, null] };
    } else if (picking === 'columns') {
        const columns = { ...from, row: [0, ctx.visibledatarow.length - 1] };
        picked = { ...columns, ...stretched(ctx, columns, { column }) };
        reference = { row: [null, null], column: picked.column };
    } else {
        picked = { ...from, ...stretched(ctx, from, { row, column }) };
        reference = namedRange(ctx, picked);
    }
    rangeSetValue(ctx, cellInput, reference, fxInput);
    ctx.picker.picked = picked;
    ctx.picker.picking = picking;
    ctx.formulaRangeSelect =
        rangeBox(ctx, picked.row[0], picked.row[1], picked.column[0], picked.column[1]) ?? undefined;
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
        if (cellrange == null) continue;
        if (cellrange.sheetId === ctx.currentSheetId) {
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

// Writes a reference over the one being picked, or behind the caret when that takes a new one, in the editor that has the
// focus, and copies it into the other.
function rangeSetValue(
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
    const range = rangeLabel(ctx, ctx.currentSheetId, selected);

    if (!caretTakesRange(ctx) && ctx.picker.picking) {
        const span = $editor.querySelector(`span[rangeindex='${ctx.picker.changeIndex}']`);
        if (span instanceof HTMLElement) {
            span.textContent = range;
            selectTextOffsets(span, range.length, range.length);
        }
    } else {
        const index = formulaHints.functionHTMLIndex;
        const span = document.createElement('span');
        span.className = 'sheet-formula-functionrange-cell';
        span.setAttribute('rangeindex', String(index));
        span.dir = 'auto';
        span.style.color = rangeColor(index);
        span.textContent = range;
        const refEle = ctx.picker.valueTo;
        if (refEle?.parentNode) {
            // A function picked from the suggestions puts its bracket inside the span the caret was in, and the
            // range goes in after it.
            const leftPar = $editor.querySelector('.sheet-formula-text-color > .sheet-formula-text-lpar');
            if (leftPar) {
                leftPar.after(span);
            } else {
                refEle.parentNode.insertBefore(span, refEle.nextSibling);
            }
        } else {
            $editor.appendChild(span);
        }
        ctx.picker.changeIndex = index;
        selectTextOffsets(span, range.length, range.length);
        setFunctionHTMLIndex(index + 1);
    }

    if ($copyTo) $copyTo.innerHTML = $editor.innerHTML;
}
