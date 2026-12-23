// Where the painter puts text that spills: a centred text stays centred on its own cell, whether it spills or fits,
// so an edit that narrows it under its cell's width moves nothing. Each case paints the grid's own draw on a 2D
// context that records the text it is asked to fill.

import { describe, expect, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { applyOps } from '../../../engine/book/apply-ops';
import { cellsOf } from '../../../engine/book/handle';
import type { Workbook } from '../../../engine/book/workbook';
import { Canvas } from '../../../state/canvas';
import type { Context } from '../../../state/context';
import { clearMeasureTextCache } from '../../../state/modules/fonts';
import { settleView } from '../../../state/view';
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

// A 0 is wider than any other character, as a digit of a proportional font can be.
const widthOf = (text: string) => [...text].reduce((sum, char) => sum + (char === '0' ? 20 : 7), 0);

// The left edge of every text the painter fills, by its text.
function paintedTexts(ctx: Context): Map<string, number> {
    const texts = new Map<string, number>();
    const state: Record<string | symbol, unknown> = {
        fillText: (text: string, x: number) => texts.set(text, x),
        measureText: (text: string) => ({
            width: widthOf(text),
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
        drawWidth: 350,
        drawHeight: 100,
        offsetLeft: 0,
        offsetTop: 0,
    });
    return texts;
}

// A heading beside a centred count of the ticks below it, a narrow empty column and an empty formula result after:
// "0/2 scheduled" is 104 px and spills from its 100 px column, "1/2 scheduled" is 91 and fits.
function checklist(): Workbook {
    return workbookOf({
        columns: [
            [[0, 1], { size: 100 }],
            [[2, 2], { size: 50 }],
            [[3, 3], { size: 100 }],
        ],
        cells: {
            A1: 'Project Meetings',
            B1: '=CONCATENATE(COUNTIF(B3:B4,TRUE),"/",COUNTA(B3:B4)," scheduled")',
            D1: '=""',
            B3: false,
            B4: false,
        },
        looks: [['B1', { ht: 0 }]],
    });
}

const tick: Op = { kind: 'input', sheet: 's1', cells: [[2, 1, { v: true }]] };

describe('a centred text', () => {
    // Column B's text box runs from 100 to 198, so its centre is at 149.
    test('stays centred on its own cell when an edit stops it spilling', () => {
        const workbook = checklist();
        const ctx = bookContext(workbook);
        const spilling = paintedTexts(ctx).get('0/2 scheduled');
        if (spilling === undefined) throw new Error('no spilling text');
        expect(spilling + widthOf('0/2 scheduled') / 2).toBe(149);

        applyOps(workbook, [tick]);
        workbook.engine.recalc();
        ctx.book = cellsOf(workbook, workbook.engine);
        settleView(ctx, [['s1', [2, 1, 2, 1]]], false);
        const fitting = paintedTexts(ctx).get('1/2 scheduled');
        if (fitting === undefined) throw new Error('no fitting text');
        expect(fitting + widthOf('1/2 scheduled') / 2).toBe(149);
    });
});
