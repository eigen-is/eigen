// The header strips' labels: a column letter is placed on the sheet's pixels, not the canvas's, so when a scroll moves
// by half a pixel it moves with its column; and a row a person hid or the filter leaves out has no number.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { drawColumnHeader, drawRowHeader } from '../../../state/render/headers';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { workbookContextFactory } from '../factories/context';

const realGetComputedStyle = globalThis.getComputedStyle;
beforeEach(() => {
    // The painter reads the grid's colors off the canvas element; this test has no page to read them from.
    globalThis.getComputedStyle = (() => ({ getPropertyValue: () => '' })) as unknown as typeof getComputedStyle;
});
afterEach(() => {
    globalThis.getComputedStyle = realGetComputedStyle;
});

// A canvas that keeps each label painted, by its text, at the x and y it was painted at.
function labelCanvas() {
    const labels: Record<string, [x: number, y: number]> = {};
    const renderCtx = {
        canvas: {},
        save() {},
        restore() {},
        scale() {},
        clearRect() {},
        beginPath() {},
        rect() {},
        clip() {},
        fillRect() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        closePath() {},
        measureText: (text: string) => ({
            width: text.length * 7.3,
            actualBoundingBoxAscent: 8,
            actualBoundingBoxDescent: 2,
        }),
        fillText: (text: string, x: number, y: number) => {
            labels[text] = [x, y];
        },
    };
    return { labels, renderCtx: renderCtx as unknown as CanvasRenderingContext2D };
}

function letterPositions(scrollWidth: number, offsetLeft: number) {
    const { labels, renderCtx } = labelCanvas();
    const ctx = workbookContextFactory({ visibledatacolumn: [100, 200, 300, 400] });
    drawColumnHeader(ctx, renderCtx, scrollWidth, 400, offsetLeft);
    return Object.fromEntries(Object.entries(labels).map(([letter, [x]]) => [letter, x]));
}

test('a column letter keeps its place on the sheet when the scroll moves by half a pixel', () => {
    const whole = letterPositions(100, 46);
    const half = letterPositions(100.5, 46);
    for (const letter of ['B', 'C', 'D']) {
        expect(half[letter] + 100.5 - 46).toBe(whole[letter] + 100 - 46);
    }
});

test('a row a person hid or the filter leaves out draws no number', () => {
    const book = workbookOf({
        rows: [[[1, 1], { hidden: 1 }]],
        records: {
            filter: { f: { rect: [0, 0, 9, 0] } },
            filterColumn: { c: { filter: 'f', column: 0, rows: [[3, 4]] } },
        },
    });
    const { labels, renderCtx } = labelCanvas();
    drawRowHeader(bookContext(book), renderCtx, 0, 200, 20);
    expect(Object.keys(labels).slice(0, 5)).toEqual(['1', '3', '6', '7', '8']);
});
