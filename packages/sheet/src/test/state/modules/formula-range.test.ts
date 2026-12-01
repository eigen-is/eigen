// Clicking a cell on another sheet while composing a formula writes that sheet's
// reference into the editor through innerHTML. The reference embeds the sheet's
// NAME, and updateSheetName screens only the six characters a reference may not
// contain (`: \ / ? * [ ]`) plus a 31-character limit — markup is a legal sheet
// name, and any collaborator or an uploaded xlsx can set one.
//
// The caret is then placed at the reference's length. Escaping makes the markup
// longer than what the browser renders, so the offset has to stay the RAW length
// — the regression commit ac3ff70df had to fix at the sibling formula-editor
// seam. rangeSetValue needs a real DOM, so this file installs happy-dom at module
// scope the way events/mouse-cell.test.ts does.

import { beforeEach, describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pickFormulaRange, rangeSetValue } from '../../../state/modules/formula-range';
import { resetFunctionHTMLIndex } from '../../../state/modules/range-picker';
import type { SheetsContext } from '../factories/context';
import { contextFactory, loaded } from '../factories/context';

const win = installHappyDom();

// The span index and the caret are module/window state: each case starts clean.
beforeEach(() => {
    resetFunctionHTMLIndex();
    win.getSelection()?.removeAllRanges();
});

const MARKUP_NAME = 'a<img src=q onerror=alert(1)>b';
// getRangetxt doubles the quotes in a name and wraps it, so B2 on that sheet reads:
const MARKUP_REF = `'${MARKUP_NAME}'!B2`;

function editorContext(name: string) {
    const ctx = contextFactory() as SheetsContext;
    ctx.sheets[0].name = name;
    // The formula is being composed on another sheet, so the reference carries the
    // clicked sheet's name — getRangetxt only emits it when the two differ.
    ctx.picker.rangetosheet = 'id_2';
    return loaded(ctx);
}

function editor(html = '') {
    const el = win.document.createElement('div') as unknown as HTMLDivElement;
    el.innerHTML = html;
    return el;
}

// The reference is a fresh token: a new colored span is parsed and inserted.
describe('rangeSetValue — inserting a new reference', () => {
    test('writes markup in a sheet name as text, not as an element', () => {
        const $editor = editor();
        rangeSetValue(editorContext(MARKUP_NAME), $editor, { row: [1, 1], column: [1, 1] });

        expect($editor.querySelector('img')).toBeNull();
        expect($editor.innerHTML).toContain('&lt;img');
        expect($editor.querySelector('span.sheet-formula-functionrange-cell')?.textContent).toBe(MARKUP_REF);
    });

    test('the caret lands at the end of the rendered reference, not past it', () => {
        const $editor = editor();
        rangeSetValue(editorContext(MARKUP_NAME), $editor, { row: [1, 1], column: [1, 1] });

        // Past the rendered length the caret would throw IndexSizeError.
        expect(win.getSelection()?.anchorOffset).toBe(MARKUP_REF.length);
    });

    test('a plain sheet name is unchanged', () => {
        const $editor = editor();
        rangeSetValue(editorContext('MASTER DATA'), $editor, { row: [1, 1], column: [1, 1] });

        expect($editor.querySelector('span.sheet-formula-functionrange-cell')?.textContent).toBe("'MASTER DATA'!B2");
    });
});

// Dragging the range handles rewrites the span already carrying the reference.
describe('rangeSetValue — rewriting the span being dragged', () => {
    function dragContext(name: string) {
        const ctx = editorContext(name);
        ctx.picker.rangestart = true;
        ctx.picker.rangechangeindex = 0;
        return ctx;
    }

    test('writes markup in a sheet name as text, not as an element', () => {
        const $editor = editor(`<span class="sheet-formula-functionrange-cell" rangeindex="0">A1</span>`);
        rangeSetValue(dragContext(MARKUP_NAME), $editor, { row: [1, 1], column: [1, 1] });

        expect($editor.querySelector('img')).toBeNull();
        expect($editor.querySelector('span')?.textContent).toBe(MARKUP_REF);
    });

    test('the caret lands at the end of the rendered reference, not past it', () => {
        const $editor = editor(`<span class="sheet-formula-functionrange-cell" rangeindex="0">A1</span>`);
        rangeSetValue(dragContext(MARKUP_NAME), $editor, { row: [1, 1], column: [1, 1] });

        expect(win.getSelection()?.anchorOffset).toBe(MARKUP_REF.length);
    });
});

// A Ctrl press copies the editor's text into the bar before the reference goes in. Every write is recorded, because
// rangeSetValue then overwrites the bar, while an image an earlier write made has already fired its onerror.
describe('pickFormulaRange — Ctrl adds a range', () => {
    test("the editor's text reaches the bar as text", () => {
        const writes: string[] = [];
        const bar = editor();
        Object.defineProperty(bar, 'innerHTML', {
            set: (html: string) => writes.push(html),
            get: () => writes.at(-1) ?? '',
        });
        const cell = editor();
        cell.textContent = 'x<img src=q onerror=alert(1)>';
        const ctx = editorContext('Sheet');
        ctx.formulaRangeHighlight = [];
        const box = { left: 0, width: 74, top: 20, height: 20 };
        const moved = { left_move: 0, width_move: 74, top_move: 20, height_move: 20 };
        const range = { ...box, ...moved, row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 };
        pickFormulaRange(ctx, new MouseEvent('mousedown', { ctrlKey: true }), cell, bar, { range });
        expect(writes.length).toBeGreaterThan(0);
        expect(writes.filter((html) => html.includes('<img'))).toEqual([]);
    });
});
