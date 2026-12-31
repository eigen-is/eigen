// openCellEditor fills the editor inside the opener's recipe. Cell text is anyone's, so it must arrive escaped, while a
// formula and rich text arrive as the markup we built for them.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { parseCellInput } from '../../../engine/format';
import type { Cell } from '../../../engine/types';
import type { Context } from '../../../state/context';
import { cellTextHtml, openCellEditor } from '../../../state/modules/cell-editor';
import {
    committedRuns,
    formatEditorSelection,
    replaceEditorText,
    typeStyledText,
} from '../../../state/modules/inline-string';
import type { SheetSpec } from '../../book';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import type { SheetsContext } from '../factories/context';
import { contextFactory } from '../factories/context';

installHappyDom();

let input: HTMLDivElement;
beforeEach(() => {
    input = document.createElement('div');
    input.contentEditable = 'true';
    document.body.append(input);
});
afterEach(() => input.remove());

function contextWith(cell: Cell | null): Context {
    const ctx = contextFactory({
        sheets: [
            {
                name: 'sheet',
                id: 'id_1',
                order: 0,
                data: [
                    [cell, { v: 'other', m: 'other' }],
                    [null, null],
                ],
            },
        ],
        visibledatarow: [20, 40],
        visibledatacolumn: [74, 148],
    }) as SheetsContext;
    ctx.editingCellPosition = [];
    ctx.getRefs().cellInput.current = input;
    return ctx;
}

function textBeforeCaret() {
    const caret = document.getSelection()?.getRangeAt(0);
    if (!caret) throw new Error('no caret');
    const before = document.createRange();
    before.setStart(input, 0);
    before.setEnd(caret.startContainer, caret.startOffset);
    return before.toString();
}

test('cell text that reads as markup stays text', () => {
    const text = '<img src=q onerror=alert(1)>';
    openCellEditor(contextWith({ v: text, m: text }), 0, 0);
    expect(input.querySelector('img')).toBeNull();
    expect(input.textContent).toBe(text);
});

test('a formula opens as colored references and draws their highlights', () => {
    const ctx = contextWith({ f: '=B1', v: 'other', m: 'other' });
    openCellEditor(ctx, 0, 0);
    expect(input.querySelector('.sheet-formula-functionrange-cell')?.textContent).toBe('B1');
    expect(input.textContent).toBe('=B1');
    expect(ctx.formulaRangeHighlight).toHaveLength(1);
});

test('a text that ends in a line break opens as a browser ends it, so its empty last line is drawn', () => {
    const rich: Cell = { ct: { fa: 'General', t: 'inlineStr', s: [{ v: 'one\n', bl: 1 }] } };
    const ctx = contextWith({ v: 'one\n', m: 'one\n' });
    openCellEditor(ctx, 0, 0);
    expect(input.innerHTML).toBe('one\n<br>');
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    expect(sheet && cellTextHtml(sheet, 0, 0)).toBe('one\n<br>');
    openCellEditor(contextWith(rich), 0, 0);
    expect(input.innerHTML).toEndWith('one\n<br></span>');
    openCellEditor(contextWith({ v: 'one', m: 'one' }), 0, 0);
    expect(input.innerHTML).toBe('one');
});

test('rich text opens as its runs', () => {
    const cell: Cell = {
        ct: {
            fa: 'General',
            t: 'inlineStr',
            s: [{ v: 'bold', bl: 1 }, { v: ' plain' }],
        },
    };
    openCellEditor(contextWith(cell), 0, 0);
    expect(input.querySelectorAll('span')).toHaveLength(2);
    expect(input.textContent).toBe('bold plain');
});

test('it loads the cell it opens on, not the first selection', () => {
    const ctx = contextWith({ v: 'first', m: 'first' });
    openCellEditor(ctx, 0, 1);
    expect(input.textContent).toBe('other');
});

test('the caret is at the end as the recipe returns, so a fast key lands after the text', () => {
    openCellEditor(contextWith({ v: 'hello', m: 'hello' }), 0, 0, { caret: 'end' });
    expect(document.activeElement).toBe(input);
    expect(textBeforeCaret()).toBe('hello');
});

test.each([
    ['plain', {}],
    ['bold', { bl: 1 as const }],
])('italic typed at the end of a %s text that ends in a line break starts on its empty last line', (_, look) => {
    const cell: Cell = { ct: { fa: 'General', t: 'inlineStr', s: [{ v: 'one\n', ...look }] } };
    openCellEditor(contextWith(cell), 0, 0, { caret: 'end' });
    formatEditorSelection(input, {}, { it: 1 });
    typeStyledText(input, {}, 'x');
    expect(committedRuns(input, {})).toEqual([
        { v: 'one\r\n', ...look },
        { v: 'x', ...look, it: 1 },
    ]);
});

test('text the formula bar types on the empty last line of a bold text is bold', () => {
    const cell: Cell = { ct: { fa: 'General', t: 'inlineStr', s: [{ v: 'one\n', bl: 1 }] } };
    openCellEditor(contextWith(cell), 0, 0);
    replaceEditorText(input, {}, 'one\nx', 5);
    expect(committedRuns(input, {})).toEqual([{ v: 'one\r\nx', bl: 1 }]);
});

test('without a caret the focus stays where it is, as in the formula bar', () => {
    const bar = document.createElement('div');
    bar.tabIndex = 0;
    document.body.append(bar);
    bar.focus();
    openCellEditor(contextWith({ v: 'hello', m: 'hello' }), 0, 0);
    expect(document.activeElement).toBe(bar);
    expect(input.textContent).toBe('hello');
    bar.remove();
});

test('an open editor keeps the typed text when an opener brings no text of its own', () => {
    const ctx = contextWith({ v: 'stored', m: 'stored' });
    openCellEditor(ctx, 0, 0);
    input.textContent = 'typed';
    openCellEditor(ctx, 0, 0, { caret: 'end' });
    expect(input.textContent).toBe('typed');
});

test('an opener that brings its text replaces an open edit', () => {
    const ctx = contextWith({ v: 'stored', m: 'stored' });
    openCellEditor(ctx, 0, 0);
    input.textContent = 'typed';
    openCellEditor(ctx, 0, 0, { html: '=SUM(', caret: 5 });
    expect(input.textContent).toBe('=SUM(');
    expect(textBeforeCaret()).toBe('=SUM(');
});

// A date-formatted cell shows its date, but the editor opens on what the person wrote.
const DATED: Cell = { f: '=DATE(2026,1,B1)', v: 46026, m: '04/01/2026', ct: { fa: 'dd/MM/yyyy', t: 'd' } };

test('a formula formatted as a date opens as its formula', () => {
    openCellEditor(contextWith(DATED), 0, 0, { caret: 'end' });
    expect(input.textContent).toBe('=DATE(2026,1,B1)');
});

test('a date with no formula still opens as the date it shows', () => {
    const date = { v: 46026, m: '4 Jan 2026', ct: { fa: 'd MMM yyyy', t: 'd' } };
    openCellEditor(contextWith(date), 0, 0, { caret: 'end' });
    expect(input.textContent).toBe('4 Jan 2026');
});

// A cell's text and its runs' styles come from the book, which any collaborator or an uploaded xlsx wrote, and the
// editor and the formula bar take them through innerHTML: a stored-XSS vector against every viewer were they not escaped.
function opened(spec: SheetSpec, r = 0, c = 0): HTMLDivElement {
    const ctx = bookContext(workbookOf(spec, { name: 'Two', cells: { A1: 3 } }));
    ctx.getRefs().cellInput.current = input;
    openCellEditor(ctx, r, c);
    return input;
}

test("a rich cell of the book opens as its runs, each run's text escaped", () => {
    const box = opened({ cells: { A1: { s: [{ v: '<img src=q onerror=alert(1)>' }, { v: 'bold', bl: 1 }] } } });
    expect(box.querySelector('img')).toBeNull();
    expect([...box.querySelectorAll('span')].map((span) => span.textContent)).toEqual([
        '<img src=q onerror=alert(1)>',
        'bold',
    ]);
    expect(box.querySelectorAll('span')[1].style.fontWeight).toBe('bold');
});

test("a run's style cannot close its own attribute", () => {
    const box = opened({ cells: { A1: { s: [{ v: 'x', fc: "red' onload='alert(1)" }] } } });
    expect(box.innerHTML).not.toContain('onload=');
    expect(/style="([^"]*)"/.exec(box.innerHTML)?.[1]).not.toMatch(/['"<>]/);
});

test('a formula of the book opens as it is typed at its cell, a reference to another sheet by its name', () => {
    const box = opened(
        {
            name: 'One',
            cells: { B3: '=IFERROR(A3/Two!A1,"No <input> yet")', A3: 6 },
        },
        2,
        1,
    );
    expect(box.querySelector('.sheet-formula-text-func')).not.toBeNull();
    expect(box.textContent).toBe('=IFERROR(A3/Two!A1,"No <input> yet")');
});

test('a formula a peer stored that does not parse opens as text, its markup escaped', () => {
    const box = opened({ cells: { A1: { f: '=x<img src=q onerror=alert(1)>' } } });
    expect(box.querySelector('img')).toBeNull();
    expect(box.textContent).toBe('x<img src=q onerror=alert(1)>');
});

test('a reference to a sheet whose name holds markup opens with the name as text', () => {
    const name = '<img src=q onerror=alert(1)>';
    const ctx = bookContext(workbookOf({ cells: { A1: `='${name}'!A1&"<b>"` } }, { name, cells: { A1: 3 } }));
    ctx.getRefs().cellInput.current = input;
    openCellEditor(ctx, 0, 0);
    expect(input.querySelector('img, b')).toBeNull();
    expect(input.textContent).toBe(`='${name}'!A1&"<b>"`);
});

test('a cell shows in the bar as a person edits it: a formula, a date and a percent as shown, a number as held', () => {
    const sheet = cellsOfFirst({
        cells: { A1: 0.5, A2: 1234.5678, A3: 46026, A4: true, A5: '<b>text</b>', A6: '=A1*2', A8: 0.1 + 0.2 },
        looks: [
            ['A1', { fa: '0%' }],
            ['A2', { fa: '#,##0.00' }],
            ['A3', { fa: 'yyyy-mm-dd' }],
        ],
    });
    const shown = [0, 1, 2, 3, 4, 6, 7].map((row) => cellTextHtml(sheet, row, 0));
    expect(shown).toEqual([
        '50%',
        '1234.5678',
        '2026-01-04',
        'TRUE',
        '&lt;b&gt;text&lt;/b&gt;',
        '',
        '0.30000000000000004',
    ]);
    const formula = document.createElement('div');
    formula.innerHTML = cellTextHtml(sheet, 5, 0);
    expect(formula.textContent).toBe('=A1*2');
});

test('a text typed behind a quote opens and shows in the bar with it, but in the text format, which reads none', () => {
    const quoted = { v: '007', qp: 1 } as const;
    const spec: SheetSpec = {
        cells: {
            A1: quoted,
            A2: quoted,
            A3: '007',
            A4: "'t Hart",
            A5: "'t Hart",
            A6: { s: [{ v: "'t " }, { v: 'Hart', bl: 1 }] },
        },
        looks: [
            ['A2', { fa: '@' }],
            ['A5', { fa: '@' }],
        ],
    };
    expect(opened(spec).textContent).toBe("'007");
    expect(opened(spec, 5).textContent).toBe("''t Hart");
    const sheet = cellsOfFirst(spec);
    expect([0, 1, 2, 3, 4, 5].map((row) => cellTextHtml(sheet, row, 0))).toEqual([
        '&#39;007',
        '007',
        '007',
        '&#39;&#39;t Hart',
        '&#39;t Hart',
        '&#39;&#39;t Hart',
    ]);
});

// The text a cell opens with is what a person edits, so read as typed it must be the cell's own day or time.
test.each([
    ['d MMM yyyy', 45458, '15 Jun 2024'],
    ['yyyy-MM-dd', 45458.5, '2024-06-15 12:00:00'],
    ['d MMM yyyy', 45458 + 13.75 / 24, '2024-06-15 13:45:00'],
    ['dd/MM/yyyy', 45458, '2024-06-15'],
    ['dd/MM/yyyy HH:mm:ss', 45458.5, '2024-06-15 12:00:00'],
    ['d MMM', 45458, '2024-06-15'],
    ['MMMM yyyy', 45458, '2024-06-15'],
    ['HH:mm:ss', 0.5, '12:00:00'],
    ['HH:mm:ss', 45458 + 13.75 / 24, '2024-06-15 13:45:00'],
    ['h:mm', 9 / 24 + 50 / 86_400, '9:00'],
    ['h:mm', 40 / 24, '40:00:00'],
    ['mm:ss', 330 / 86_400, '0:05:30'],
    ['[h]:mm', 40 / 24, '40:00'],
    ['[h]:mm', -0.25, '1899-12-29 18:00:00'],
])('a date or time in %p opens as text that reads back: %p as %p', (fa, value, text) => {
    const sheet = cellsOfFirst({ cells: { A1: value }, looks: [['A1', { fa }]] });
    expect(cellTextHtml(sheet, 0, 0)).toBe(text);
    const read = Number(parseCellInput(text).value);
    if (value > 0) expect(Math.abs(read - value)).toBeLessThan(1 / 1440);
});

function cellsOfFirst(spec: SheetSpec) {
    const [sheet] = bookContext(workbookOf(spec, { name: 'Two' })).book.sheets();
    return sheet;
}
