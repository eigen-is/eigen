// A conditional format's text style on the grid: the painter draws a cell's text in the bold or italic a rule gives it,
// and strokes its underline, as it does the cell's own. Each case paints the grid's own draw on a 2D context that records
// the font of every text it fills and the lines it strokes.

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

type Painted = { fonts: Map<string, string>; strokes: number };

function painted(ctx: Context): Painted {
    const fonts = new Map<string, string>();
    let strokes = 0;
    const state: Record<string | symbol, unknown> = {
        fillText: (text: string) => fonts.set(text, String(state.font)),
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
    return { fonts, strokes };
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
