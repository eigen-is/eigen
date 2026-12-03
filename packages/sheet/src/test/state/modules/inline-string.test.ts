// The cell editor keeps rich text as a list of runs: it reads the editor's DOM into runs, applies a
// format to the selected characters, writes the runs back as spans and commits the same runs to the
// cell's `ct.s`. Each test drives the toolbar handler the user reaches and reads what the commit wrote.

import { beforeEach, describe, expect, test } from 'bun:test';
import { getFontFamily } from '@workspace/lib/constants/fonts';
import { escapeHtml } from '@workspace/lib/html';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { CellFormatStyle } from '../../../engine/conditional-format';
import type { Cell } from '../../../engine/types';
import { getStyleByCell } from '../../../state/modules/cell';
import {
    committedRuns,
    editorSelectionStyle,
    runStyleOf,
    runsHtml,
    typeStyledText,
} from '../../../state/modules/inline-string';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { selectionFactory, workbookContextFactory } from '../factories/context';

// A cell's CSS, as the editor box and the copied HTML get it, of a cell holding x in a look, under a conditional
// format's style.
const styleOf = (look: CellAttrs, rule?: CellFormatStyle) =>
    getStyleByCell(
        bookContext(workbookOf({ cells: { A1: 'x' }, looks: [['A1', look]] })),
        0,
        0,
        rule && { '0_0': rule },
    );
const getFontStyleByCell = (look: CellAttrs, rule: CellFormatStyle = {}) => styleOf(look, rule);

installHappyDom();

function editing(html: string, cell: Cell | null = null) {
    const ctx = workbookContextFactory({
        editingCellPosition: [0, 0],
        selections: selectionFactory([0, 0], [0, 0], 0, 0),
    });
    ctx.sheets[0].data = [[cell, null]];
    const input = document.createElement('div');
    input.innerHTML = html;
    document.body.replaceChildren(input);
    return { ctx, input };
}

// The point `offset` characters into the text under `root`.
function textPoint(root: Node, offset: number): [Node, number] {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let left = offset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (left <= length) return [node, left];
        left -= length;
    }
    throw new Error(`offset ${offset} is past the text`);
}

function select(root: Node, start: number, end = start) {
    const range = document.createRange();
    range.setStart(...textPoint(root, start));
    range.setEnd(...textPoint(root, end));
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
}

beforeEach(() => {
    document.getSelection()?.removeAllRanges();
});

describe("a cell's style as CSS", () => {
    test('a cell style object holds only the keys the cell sets', () => {
        expect(getFontStyleByCell({ fc: '#ff0000' })).toEqual({ color: '#ff0000' });
        expect(getFontStyleByCell({ it: 1 })).toEqual({ fontStyle: 'italic' });
        expect(getFontStyleByCell({ ff: 'Source Serif 4' })).toEqual({ fontFamily: getFontFamily('Source Serif 4') });
    });

    // A conditional format colors the cell's text, and its underline is drawn in the same color.
    test("a rule's text color reaches the underline", () => {
        expect(getFontStyleByCell({ un: 1, fc: '#ff0000' }, { textColor: '#0000ff' })).toEqual({
            color: '#0000ff',
            borderBottom: '1px solid #0000ff',
        });
    });

    // A rule's fill shows in the editor box and the copied HTML on a cell without a fill of its own.
    test("a rule's fill reaches a cell without its own fill", () => {
        expect(styleOf({}, { cellColor: '#00ff00' })).toEqual({
            background: '#00ff00',
        });
    });

    // An older or imported cell may hold a flag as a string and a color as rgba().
    test("a legacy cell's string flags and rgba color read as the values they mean", () => {
        const legacy: CellAttrs = JSON.parse('{"bl":"0","it":"0","cl":"0","un":"0","fc":"rgba(255, 0, 0, 1)"}');
        expect(getFontStyleByCell(legacy)).toEqual({ color: '#ff0000' });
        const bold: CellAttrs = JSON.parse('{"bl":"1"}');
        expect(getFontStyleByCell(bold)).toEqual({ fontWeight: 'bold' });
    });
});

// Runs come from a collaborator or an xlsx, so a value that could leave the style attribute is dropped.
describe('a stored run is checked before the editor writes it as CSS', () => {
    const hostile = [
        { fc: 'red;background:url(//evil)' },
        { fc: 'rgb(1, 2, 3);background:url(//evil)' },
        { fs: '12pt;background:url(//evil)' },
        { ff: 'x;background:url(//evil)' },
        { ff: 'x\nbackground:url(//evil)' },
        { ff: 'expression(alert(1))' },
        { ff: "x';background:url(//evil);'" },
        { ff: 'x\\' },
    ];

    test('a color, size or font that is not a plain value falls back to the default', () => {
        for (const style of hostile) {
            const run: Cell = JSON.parse(JSON.stringify(style));
            expect(runStyleOf(run)).toEqual(runStyleOf(null));
        }
    });

    test('a cell of such runs opens with no CSS from them', () => {
        const runs = JSON.parse(JSON.stringify(hostile.map((style) => ({ ...style, v: 'x' }))));
        const html = runsHtml(runs, runStyleOf(null));
        expect(html).not.toMatch(/url|background|expression/);
        expect(html).toContain('x');
    });

    // The copied table's HTML writes a cell's own color and font as CSS, read the way the runs are read.
    test("a cell's own color and font that are not plain values give the copied HTML no CSS", () => {
        for (const style of hostile) {
            const css = Object.values(getFontStyleByCell(JSON.parse(JSON.stringify(style)))).join(';');
            expect(css).not.toMatch(/url|background|expression/);
        }
    });

    // A fill or a rule's color with a second declaration would make the editor box or a paste fetch a URL.
    test("a cell's fill and a rule's colors that are not plain values give the editor box no CSS", () => {
        const forged = ['#fff;background-image:url(//x)', 'url(//x)'];
        for (const color of forged) {
            const look: CellAttrs = JSON.parse(JSON.stringify({ bg: color }));
            const fill = Object.values(styleOf(look, {})).join(';');
            const rule = Object.values(styleOf(look, { cellColor: color, textColor: color })).join(';');
            expect(fill).not.toMatch(/url/);
            expect(rule).not.toMatch(/url/);
        }
        expect(styleOf({ bg: '#FFEE00' }, {})).toEqual({ background: '#ffee00' });
        expect(styleOf({ bg: '#FFEE00' }, { cellColor: 'rgb(1, 2, 3)', textColor: '#f00' })).toEqual({
            background: '#010203',
            color: '#f00',
        });
    });

    test('a valid color, size and font still style the run', () => {
        expect(runStyleOf({ fc: '#FF0000', fs: 14, ff: 'Source Serif 4' })).toMatchObject({
            fc: '#ff0000',
            fs: 14,
            ff: 'Source Serif 4',
        });
        expect(runStyleOf({ fc: '#f00' }).fc).toBe('#f00');
        expect(runStyleOf({ fs: 1e9 }).fs).toBe(409);
        expect(runStyleOf({ ff: 'Curlz MT' }).ff).toBe('Curlz MT');
    });
});

// A run's color, a cell's fill and a rule's colors read through one check.
describe('a stored color', () => {
    const fill = (bg: string) => styleOf({ bg }, {}).background;
    const rule = (cellColor: string) => styleOf({}, { cellColor, textColor: cellColor });

    test.each([
        ['#ABC', '#abc'],
        ['#abcd', '#abcd'],
        ['#AABBCC', '#aabbcc'],
        ['#aabbccdd', '#aabbccdd'],
        ['rgb(1, 2, 3)', '#010203'],
        ['rgb(1,2,3)', '#010203'],
        ['rgba(1, 2, 3, 0.5)', '#010203'],
        ['rgba(1, 2, 3, 0)', '#010203'],
        ['rgb(1 2 3)', '#010203'],
        ['rgb(1.6, 2, 3)', '#020203'],
    ])('%p reads as %p in a run, a fill and a rule', (color, hex) => {
        expect(runStyleOf({ fc: color }).fc).toBe(hex);
        expect(fill(color)).toBe(hex);
        expect(rule(color)).toEqual({ background: hex, color: hex });
    });

    test.each(['red', '#ab', '#abcde', '#aabbccd', ' #abc', 'RGB(1, 2, 3)', 'rgb(300, 0, 0)', 'rgb(foo)', 'url(#x)'])(
        '%p is no color: a run takes the default, a fill and a rule draw none',
        (color) => {
            expect(runStyleOf({ fc: color }).fc).toBe(runStyleOf(null).fc);
            expect(fill(color)).toBeUndefined();
            expect(rule(color)).toEqual({});
        },
    );
});

describe('the editor DOM read into runs', () => {
    test('CSS reads as model values: a hex color, a font name, no decoration as no strike', () => {
        const edit = editing(
            '<span style="color: rgb(255, 0, 0); font-family: &quot;source serif 4&quot;, serif; text-decoration: none">a</span>b',
            { v: 'ab', m: 'ab', cl: 1 },
        );
        const [run] = committedRuns(edit.input, { cl: 1 });
        expect(run).toEqual({ v: 'a', fc: '#ff0000', ff: 'Source Serif 4' });
    });

    test('a rich cell opens as spans that read back as the same runs', () => {
        const stored = [
            { v: 'plain ', bl: 0, it: 0, un: 0, cl: 0, fc: '#000000', fs: 10, ff: 'Inter' },
            { v: "it's", bl: 1, it: 1, un: 1, cl: 1, fc: '#ff0000', fs: 14, ff: 'Source Serif 4' },
        ];
        const data = [[{ ct: { fa: 'General', t: 'inlineStr', s: stored } }]];
        const html = runsHtml(stored, runStyleOf(null));
        // A family name with a digit in it is no CSS identifier, so it is a quoted string.
        expect(html).toContain(`font-family:${escapeHtml(getFontFamily('Source Serif 4'))}`);
        const edit = editing(html, data[0][0]);
        expect(committedRuns(edit.input, {})).toEqual([
            { v: 'plain ' },
            { v: "it's", bl: 1, it: 1, un: 1, cl: 1, fc: '#ff0000', fs: 14, ff: 'Source Serif 4' },
        ]);
    });
});

describe('the style at the caret', () => {
    test('the toolbar reads the run left of the caret, and a selection is bold only when all of it is', () => {
        const edit = editing('hello <b>big</b> world');
        const cell = edit.ctx.sheets[0].data?.[0][0];
        select(edit.input, 9);
        expect(editorSelectionStyle(edit.input, cell)?.bl).toBe(1);
        select(edit.input, 6);
        expect(editorSelectionStyle(edit.input, cell)?.bl).toBe(0);
        select(edit.input, 7, 11);
        expect(editorSelectionStyle(edit.input, cell)?.bl).toBe(0);
        select(edit.input, 7, 9);
        expect(editorSelectionStyle(edit.input, cell)?.bl).toBe(1);
    });

    test('text typed over a selection that starts in the plain text is left to the browser', () => {
        const edit = editing('hello <b>big</b> world');
        select(edit.input, 4, 8);
        expect(typeStyledText(edit.input, null, 'Z')).toBe(false);
    });
});
