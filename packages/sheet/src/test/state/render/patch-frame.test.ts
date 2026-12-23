// patchFrame, which paints an edit into the frame drawn before: the grid's canvas ends as a whole draw of the sheet of
// now would leave it, and the rules in view are asked again though only the changed row is painted.

import { expect, test } from 'bun:test';
import { SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Op } from '@workspace/lib/sheets/ops';
import { covers } from '@workspace/lib/sheets/rect';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { applyOps } from '../../../engine/book/apply-ops';
import type { RuleAsk } from '../../../engine/book/book-worker';
import { cellsOf } from '../../../engine/book/handle';
import type { Context } from '../../../state/context';
import { freezeOf } from '../../../state/modules/freeze';
import { drawFrame, patchFrame } from '../../../state/render/frame';
import { RuleAnswers } from '../../../state/rule-answers';
import { settleView } from '../../../state/view';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { pixelCanvas } from '../factories/pixel-canvas';

installHappyDom();

const WIDTH = 700;
const HEIGHT = 500;
const THEME = {
    '--sheet-grid-line': 'grid',
    '--sheet-header-background': 'header',
    '--sheet-header-text': 'label',
    '--sheet-cell-text': 'text',
    '--sheet-freeze-line': 'freeze',
};
const TOP_LEFT = { scrollLeft: 0, scrollTop: 0 };

// A formula rule over A21:A22, far from the edit in C6, and column A frozen beside it.
const rule: ConditionalFormatRecord = {
    type: 'default',
    order: 'a0',
    ranges: [[20, 0, 21, 0]],
    look: { bg: '#ff0000' },
    conditionName: 'formula',
    conditionValue: ['=R6C3>1'],
};

// The painters keep the theme's colors until the running task ends.
const taskEnd = () => Promise.resolve();

// A new text in C6, and a thick line above it, which reaches into row 5.
const edit: Op[] = [
    { kind: 'input', sheet: 's1', cells: [[5, 2, { v: 'new' }]] },
    { kind: 'format', sheet: 's1', ranges: [[5, 2, 5, 2]], set: { bdt: { style: 13, color: 'thick' } } },
];

// The grid ends after column D, so part of the canvas lies past it. The spare canvas holds pixels of an earlier patch.
async function editedFrame(to = TOP_LEFT) {
    const workbook = workbookOf({
        cells: { C5: 'above', C6: 'old words', C7: 'below' },
        looks: [['C6', { bdb: { style: 13, color: 'thick' } }]],
        columns: [[[4, 16_383], { hidden: 1 }]],
        fields: { frozenColumns: 1 },
        records: { conditionalFormat: { rule } },
    });
    const asks: RuleAsk[] = [];
    const ctx = bookContext(workbook, {
        devicePixelRatio: 1,
        tableContentSize: [WIDTH, HEIGHT],
        rules: new RuleAnswers((ask) => asks.push(ask)),
    });
    const grid = pixelCanvas(WIDTH, HEIGHT, THEME);
    drawFrame(grid.canvas, ctx, TOP_LEFT, freezeOf(ctx));
    await taskEnd();
    asks.length = 0;

    applyOps(workbook, edit);
    ctx.book = cellsOf(workbook, workbook.engine);
    settleView(ctx, [['s1', [5, 2, 5, 2]]], false);
    const spare = pixelCanvas(WIDTH, HEIGHT);
    spare.ink.fillStyle = 'left over';
    spare.ink.fillRect(0, 0, WIDTH, HEIGHT);
    const patched = patchFrame(grid.canvas, spare.canvas, ctx, freezeOf(ctx), TOP_LEFT, to, [['s1', [5, 2, 5, 2]]]);
    const asked = [...asks];
    await taskEnd();
    const whole = pixelCanvas(WIDTH, HEIGHT, THEME);
    drawFrame(whole.canvas, ctx, to, freezeOf(ctx));
    return { patched, grid: grid.ink, whole: whole.ink, asks: asked };
}

// The pixels, each with its place, where two canvases differ.
const differing = (a: (string | undefined)[], b: (string | undefined)[]) =>
    a.flatMap((ink, at) => (ink === b[at] ? [] : [[at % WIDTH, Math.floor(at / WIDTH), ink, b[at]]])).slice(0, 5);

test.each([
    ['an edit', TOP_LEFT],
    ['an edit and a scroll in one frame', { scrollLeft: 0, scrollTop: 40 }],
])('%s leaves on the grid what a whole draw paints', async (_, to) => {
    const { patched, grid, whole } = await editedFrame(to);
    expect(patched).toBe(true);
    expect(differing(grid.rows(0, HEIGHT), whole.rows(0, HEIGHT))).toEqual([]);
});

test('an edit shows its text in place of the old one, under the theme and the freeze line of the grid', async () => {
    const { grid } = await editedFrame();
    const row = grid.rows(120, 139);
    expect(row.some((ink) => ink?.endsWith(' new'))).toBe(true);
    expect(row.some((ink) => ink?.endsWith(' old words'))).toBe(false);
    expect(row).toContain('grid');
    expect(row.filter((ink) => ink === 'freeze').length).toBeGreaterThanOrEqual(19);
});

test('an edit asks again for a formula rule in view whose cells it does not paint', async () => {
    const { asks } = await editedFrame();
    expect(asks.some(({ rect }) => rect && covers(rect, 20, 0) && covers(rect, 21, 0))).toBe(true);
});

// The view starts at column CV and row 101. One merge starts above it and one lies in it, a text far to its left spills
// toward it, and a formula rule covers every cell, whose answers come in blocks of 64 by 64.
test('an edit asks for the answers a whole draw reads, those of cells outside the view too, and no others', () => {
    const workbook = workbookOf({
        cells: { A110: 'far left', DA117: 'x', NA120: 'behind the next', IA120: 'far right' },
        merges: ['CX20:CY104', 'CX110:CY111'],
        looks: [['IA120', { ht: 2 }]],
        records: { conditionalFormat: { rule: { ...rule, ranges: [[0, 0, 999, 999]] } } },
    });
    const view = { devicePixelRatio: 1, tableContentSize: [WIDTH, HEIGHT] as [number, number] };
    const scroll = { scrollLeft: 99 * SHEET_DEFAULT_COL_WIDTH, scrollTop: 100 * SHEET_DEFAULT_ROW_HEIGHT };
    const asked = (paint: (ctx: Context) => void) => {
        const asks: string[] = [];
        paint(bookContext(workbook, { ...view, rules: new RuleAnswers(({ rect }) => asks.push(String(rect))) }));
        return asks.sort();
    };
    const patched = asked((ctx) => {
        const [grid, spare] = [pixelCanvas(WIDTH, HEIGHT), pixelCanvas(WIDTH, HEIGHT)];
        patchFrame(grid.canvas, spare.canvas, ctx, undefined, scroll, scroll, [['s1', [116, 104, 116, 104]]]);
    });
    const drawn = asked((ctx) => drawFrame(pixelCanvas(WIDTH, HEIGHT).canvas, ctx, scroll, undefined));
    expect(patched).toEqual(drawn);
    expect(new Set(drawn).size).toBe(4);
});
