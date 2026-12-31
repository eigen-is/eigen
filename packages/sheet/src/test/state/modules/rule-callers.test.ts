// A copy and a filter by color read every cell's rule colors at once, and take what the worker has answered so far. A
// copy over cells whose answers are still on their way goes ahead without their colors, with a notice; a filter by
// color offers no colors, so it hides nothing. Once the answers are there, as they land a moment later from the
// worker, both are whole and say nothing.

import { describe, expect, test } from 'bun:test';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import type { RuleAsk } from '../../../engine/book/book-worker';
import type { Workbook } from '../../../engine/book/workbook';
import { handleCopy } from '../../../state/events/copy';
import { consumePendingCopy, SLOW_RULE_COPY } from '../../../state/modules/clipboard';
import { getFilterColumnColors } from '../../../state/modules/filter-menu';
import { RuleAnswers } from '../../../state/rule-answers';
import type { Selection } from '../../../state/types';
import { workbookOf } from '../../book';
import { answeredLater, bookContext } from '../factories/book-context';

const RED = '#ff0000';
const ROWS = 400;
const COLUMNS = 20;
// A1:T400, each cell its own value: every second cell along a row or a column is over 5, so an answer one
// cell off is wrong.
const alternate = (r: number, c: number) => ((r + c) % 2 === 0 ? 1 : 9);
const rule = (): ConditionalFormatRecord => ({
    type: 'default',
    order: 'a0',
    look: { bg: RED },
    conditionName: 'formula',
    conditionValue: ['=RC>5'],
    ranges: [[0, 0, ROWS - 1, COLUMNS - 1]],
});
function grid(rows = ROWS, at = alternate): Workbook {
    const cells: Record<string, number> = {};
    for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < COLUMNS; c += 1) cells[`${String.fromCharCode(65 + c)}${r + 1}`] = at(r, c);
    }
    return workbookOf({ cells, records: { conditionalFormat: { r: rule() } } });
}

const selection = ([top, left, bottom, right]: Rect): Selection => ({
    row: [top, bottom],
    column: [left, right],
    row_focus: top,
    column_focus: left,
});

// The copied table's cells by "r_c" from its top-left corner, each with whether its CSS holds the rule's fill.
function copiedFills(html: string): Map<string, boolean> {
    const fills = new Map<string, boolean>();
    for (const [r, row] of html.split('<tr>').slice(1).entries()) {
        for (const [c, td] of row.split('<td').slice(1).entries()) fills.set(`${r}_${c}`, td.includes(RED));
    }
    return fills;
}

// The answers of a worker that has not answered yet, with the asks it was sent.
function unanswered() {
    const asks: RuleAsk[] = [];
    return { asks, rules: new RuleAnswers((ask) => asks.push(ask)) };
}

describe('a copy while a rule still answers', () => {
    test('carries no color of the cells still to answer, asks for them, and says so', () => {
        const { asks, rules } = unanswered();
        const ctx = bookContext(grid(), { rules, selections: [selection([0, 0, ROWS - 1, COLUMNS - 1])] });
        handleCopy(ctx);
        const copy = consumePendingCopy();
        if (!copy) throw new Error('nothing copied');
        const fills = copiedFills(copy.html);
        expect(fills.size).toBe(ROWS * COLUMNS);
        expect([...fills.values()].some(Boolean)).toBe(false);
        expect(copy.cellText.split('\n')).toHaveLength(ROWS);
        expect(ctx.warning).toBe(SLOW_RULE_COPY);
        // The whole range in blocks of 64 rows, asked once.
        expect(asks.map(({ rect }) => rect?.[0])).toEqual([0, 64, 128, 192, 256, 320, 384]);
        handleCopy(ctx);
        expect(asks).toHaveLength(7);
        consumePendingCopy();
    });

    test('carries the colors that were answered and leaves out the rest', () => {
        const { asks, rules } = unanswered();
        const ctx = bookContext(grid(), { rules, selections: [selection([0, 0, ROWS - 1, COLUMNS - 1])] });
        handleCopy(ctx);
        consumePendingCopy();
        // The worker answers the first block alone.
        const bytes = new Uint8Array(64 * COLUMNS);
        for (let r = 0; r < 64; r += 1) {
            for (let c = 0; c < COLUMNS; c += 1) bytes[r * COLUMNS + c] = alternate(r, c) > 5 ? 1 : 0;
        }
        rules.land(asks[0].id, bytes);
        handleCopy(ctx);
        const copy = consumePendingCopy();
        if (!copy) throw new Error('nothing copied');
        for (const [key, filled] of copiedFills(copy.html)) {
            const [r, c] = key.split('_').map(Number);
            expect(filled).toBe(r < 64 && alternate(r, c) > 5);
        }
        expect(ctx.warning).toBe(SLOW_RULE_COPY);
    });

    test('of several ranges is refused while it cannot tell whether a range is colored', () => {
        const { rules } = unanswered();
        // Two blocks of the same rows side by side: the refusal needs every cell of both.
        const ranges = [selection([0, 0, ROWS - 1, 9]), selection([0, 10, ROWS - 1, COLUMNS - 1])];
        handleCopy(
            bookContext(
                grid(ROWS, () => 1),
                { rules, selections: ranges },
            ),
        );
        expect(consumePendingCopy()).toBeNull();
    });
});

// A task later, when the worker's answers have landed.
const later = () => new Promise((resolve) => setTimeout(resolve));

describe('a copy as the worker answers', () => {
    test('leaves the colors out before the answers land, and carries them all once they did', async () => {
        const workbook = grid();
        const ctx = bookContext(workbook, {
            rules: answeredLater(workbook),
            selections: [selection([0, 0, ROWS - 1, COLUMNS - 1])],
        });
        handleCopy(ctx);
        consumePendingCopy();
        expect(ctx.warning).toBe(SLOW_RULE_COPY);
        await later();
        const again = { ...ctx, warning: undefined };
        handleCopy(again);
        const copy = consumePendingCopy();
        if (!copy) throw new Error('nothing copied');
        for (const [key, filled] of copiedFills(copy.html)) {
            const [r, c] = key.split('_').map(Number);
            expect(filled).toBe(alternate(r, c) > 5);
        }
        expect(again.warning).toBeUndefined();
    });
});

describe('a copy once the rule has answered', () => {
    test('carries every color and says nothing', () => {
        const ctx = bookContext(grid(), { selections: [selection([0, 0, ROWS - 1, COLUMNS - 1])] });
        handleCopy(ctx);
        const copy = consumePendingCopy();
        if (!copy) throw new Error('nothing copied');
        for (const [key, filled] of copiedFills(copy.html)) {
            const [r, c] = key.split('_').map(Number);
            expect(filled).toBe(alternate(r, c) > 5);
        }
        expect(ctx.warning).toBeUndefined();
    });

    test('of several ranges none colors is copied', () => {
        // Columns past the rule's range.
        const ranges = [selection([0, 20, 9, 21]), selection([0, 23, 9, 24])];
        handleCopy(bookContext(grid(40), { selections: ranges }));
        expect(consumePendingCopy()).not.toBeNull();
    });
});

// A1:A4 between the numbers in C1 and C2.
const scaled = () =>
    workbookOf({
        cells: { A1: 1, A2: 2, A3: 3, A4: 4, C1: 1, C2: 4 },
        records: {
            conditionalFormat: {
                r: {
                    type: 'colorGradation',
                    ranges: [[0, 0, 3, 0]],
                    order: 'a0',
                    stops: [
                        { color: '#ffffff', at: { number: '=R1C3' } },
                        { color: RED, at: { number: '=R2C3' } },
                    ],
                },
            },
        },
    });

describe("a copy and a filter by color while a scale's limits are asked", () => {
    test('go without its colors and say so, and have them once the limits landed', async () => {
        const workbook = scaled();
        const ctx = bookContext(workbook, { rules: answeredLater(workbook), selections: [selection([0, 0, 3, 0])] });
        handleCopy(ctx);
        expect(consumePendingCopy()?.html).not.toContain(RED);
        expect(ctx.warning).toBe(SLOW_RULE_COPY);
        expect(getFilterColumnColors(ctx, 0, 0, 3)).toEqual({ bgColors: [], fcColors: [], hidden: [], late: true });
        await later();
        const again = { ...ctx, warning: undefined };
        handleCopy(again);
        expect(consumePendingCopy()?.html).toContain(RED);
        expect(again.warning).toBeUndefined();
        expect(getFilterColumnColors(ctx, 0, 0, 3).late).toBe(false);
    });
});

describe('a filter by color', () => {
    test('while a rule still answers offers no colors, so it hides nothing, and says why', () => {
        const { rules } = unanswered();
        const colors = getFilterColumnColors(bookContext(grid(), { rules }), 0, 0, ROWS - 1);
        expect(colors).toEqual({ bgColors: [], fcColors: [], hidden: [], late: true });
    });

    test('as the worker answers offers no colors before the answers land, and every color once they did', async () => {
        const workbook = grid();
        const ctx = bookContext(workbook, { rules: answeredLater(workbook) });
        expect(getFilterColumnColors(ctx, 1, 0, ROWS - 1).late).toBe(true);
        await later();
        const { bgColors, late } = getFilterColumnColors(ctx, 1, 0, ROWS - 1);
        expect(late).toBe(false);
        expect(bgColors.map(({ color }) => color)).toEqual(['#ffffff', RED]);
    });

    test('once the rule has answered lists each row under the color its rule gives it', () => {
        const { bgColors, late } = getFilterColumnColors(bookContext(grid()), 1, 0, ROWS - 1);
        expect(late).toBe(false);
        const truth = (filled: boolean) =>
            Array.from({ length: ROWS - 1 }, (_, i) => i + 1).filter((r) => alternate(r, 1) > 5 === filled);
        expect(bgColors.map(({ color, rows: shown }) => [color, shown])).toEqual([
            ['#ffffff', truth(false)],
            [RED, truth(true)],
        ]);
    });
});
