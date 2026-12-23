// A conditional format's look on the grid: the painter draws a cell's text in the bold or italic a rule gives it, strokes
// its underline and fills it in its color, as it does the cell's own. Each case paints the grid's own draw on a 2D
// context that records the font of every text it fills, the lines it strokes and the color of every rectangle.

import { expect, test } from 'bun:test';
import type { RuleLook } from '@workspace/lib/sheets';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { Canvas } from '../../../state/canvas';
import type { Context } from '../../../state/context';
import { clearMeasureTextCache } from '../../../state/modules/fonts';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

installHappyDom();

Object.assign(globalThis, {
    Path2D: class {
        public moveTo() {}
        public lineTo() {}
        public rect() {}
    },
});

type Painted = { fonts: Map<string, string>; strokes: number; fills: unknown[] };

function painted(ctx: Context): Painted {
    const fonts = new Map<string, string>();
    const fills: unknown[] = [];
    let strokes = 0;
    const state: Record<string | symbol, unknown> = {
        fillText: (text: string) => fonts.set(text, String(state.font)),
        fillRect: () => fills.push(state.fillStyle),
        stroke: () => {
            strokes += 1;
        },
        measureText: (text: string) => ({
            width: text.length * 7,
            actualBoundingBoxAscent: 8,
            actualBoundingBoxDescent: 2,
        }),
    };
    const context = new Proxy(state, {
        get: (target, key) => (key in target ? target[key] : () => undefined),
        set: (target, key, value) => {
            target[key] = value;
            return true;
        },
    });
    clearMeasureTextCache();
    const element = Object.assign(document.createElement('canvas'), { getContext: () => context });
    new Canvas(element, ctx).drawMain({
        scrollWidth: 0,
        scrollHeight: 0,
        drawWidth: 300,
        drawHeight: 60,
        offsetLeft: 0,
        offsetTop: 0,
    });
    return { fonts, strokes, fills };
}

// 50 in A1 is over 10 and 5 in B1 is not, so only A1 wears the rule's look.
const paintedWith = (look: RuleLook) =>
    painted(
        bookContext(
            workbookOf({
                cells: { A1: 50, B1: 5 },
                records: {
                    conditionalFormat: {
                        f: {
                            type: 'default',
                            ranges: [[0, 0, 0, 1]],
                            order: 'a0',
                            look,
                            conditionName: 'greaterThan',
                            conditionValue: [10],
                        },
                    },
                },
            }),
        ),
    );

test("a rule's bold and italic draw the text of the cells it formats in that font", () => {
    const { fonts } = paintedWith({ bl: 1, it: 1 });
    expect(fonts.get('50')).toMatch(/^italic normal bold /);
    expect(fonts.get('5')).not.toMatch(/bold|italic/);
});

test("a rule's underline and strikethrough are stroked under and through the text", () => {
    expect(paintedWith({}).strokes).toBe(paintedWith({ un: 1, cl: 1 }).strokes - 2);
});

// The number format ;;; shows no text for any number.
test.each<[string, string, RuleLook, string]>([
    ["the rule's fill over its own", ';;;', { bg: 'rgb(255, 0, 0)' }, '#ff0000'],
    ["the rule's fill over its own, as a cell that shows its text", '0', { bg: 'rgb(255, 0, 0)' }, '#ff0000'],
    ['its own fill, the alpha dropped, under a rule that sets none', ';;;', { bl: 1 }, '#0000ff'],
])('a cell is painted in %s', (_, fa, look, fill) => {
    const { fills } = painted(
        bookContext(
            workbookOf({
                cells: { A1: 50 },
                looks: [['A1', { fa, bg: 'rgba(0, 0, 255, 0.5)' }]],
                records: {
                    conditionalFormat: {
                        f: {
                            type: 'default',
                            ranges: [[0, 0, 0, 0]],
                            order: 'a0',
                            look,
                            conditionName: 'greaterThan',
                            conditionValue: [10],
                        },
                    },
                },
            }),
        ),
    );
    // The sheet's white ground comes first, then the cells from A1.
    expect(fills[1]).toBe(fill);
});
