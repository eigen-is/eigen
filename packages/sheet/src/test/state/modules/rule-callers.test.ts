// A copy and a filter by color read every cell's rule colors at once, so under a slow formula rule they ask for about a
// second and no more. A copy past it goes ahead without the colors of the cells still to ask, with a notice; a filter
// by color offers no colors, so it hides nothing. Under a fast rule both are whole and say nothing.

import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import type { Workbook } from '../../../engine/book/workbook';
import { handleCopy } from '../../../state/events/copy';
import { consumePendingCopy, SLOW_RULE_COPY } from '../../../state/modules/clipboard';
import type { RuleFrame } from '../../../state/modules/condition-format';
import { conditionalStyles, FRAME_WORK_MS, READ_BUDGET_MS } from '../../../state/modules/condition-format';
import { getFilterColumnColors } from '../../../state/modules/filter';
import type { Selection } from '../../../state/types';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

const RED = '#ff0000';
const ROWS = 5000;
const COLUMNS = 20;
// A1:T5000, 100,000 cells, each its own value: every second cell along a row or a column is over 5, so an answer one
// cell off is wrong.
const alternate = (r: number, c: number) => ((r + c) % 2 === 0 ? 1 : 9);
const rule = (): ConditionalFormatRecord => ({
    type: 'default',
    order: 'a0',
    format: { textColor: null, cellColor: RED },
    conditionName: 'formula',
    conditionValue: ['=A1>5'],
    ranges: [[0, 0, ROWS - 1, COLUMNS - 1]],
});
function grid(rows = ROWS, at = alternate): Workbook {
    const cells: Record<string, number> = {};
    for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < COLUMNS; c += 1) cells[`${String.fromCharCode(65 + c)}${r + 1}`] = at(r, c);
    }
    return workbookOf({ cells, records: { conditionalFormat: { r: rule() } } });
}

// A clock a test moves: each ask takes `cost` milliseconds and nothing else takes time. `asked` lists the cell of every
// ask the engine answered.
let now = 0;
function slowAsks(workbook: Workbook, cost: number) {
    const asked: string[] = [];
    const compile = workbook.engine.compile.bind(workbook.engine);
    spyOn(workbook.engine, 'compile').mockImplementation((sheet, stored) => {
        const ask = compile(sheet, stored);
        return (row, column) => {
            asked.push(`${row}_${column}`);
            now += cost;
            return ask(row, column);
        };
    });
    return asked;
}
const reads = spyOn(performance, 'now').mockImplementation(() => now);
afterAll(() => reads.mockRestore());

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

describe('a copy under a slow rule', () => {
    test('stops asking at its second, carries the colors it asked and none other, and says so', () => {
        const workbook = grid();
        const asked = slowAsks(workbook, 0.5);
        const ctx = bookContext(workbook, { selections: [selection([0, 0, ROWS - 1, COLUMNS - 1])] });
        const start = now;
        handleCopy(ctx);
        // The clock is read before every 8th ask.
        expect(now - start).toBeLessThanOrEqual(READ_BUDGET_MS + 8 * 0.5);
        expect(asked.length).toBeGreaterThan(1000);
        expect(asked.length).toBeLessThan(ROWS * COLUMNS);
        const copy = consumePendingCopy();
        if (!copy) throw new Error('nothing copied');
        const fills = copiedFills(copy.html);
        expect(fills.size).toBe(ROWS * COLUMNS);
        const answered = new Set(asked);
        for (const [key, filled] of fills) {
            const [r, c] = key.split('_').map(Number);
            expect(filled).toBe(answered.has(key) && alternate(r, c) > 5);
        }
        expect(copy.cellText.split('\n')).toHaveLength(ROWS);
        expect(ctx.warning).toBe(SLOW_RULE_COPY);
    });

    test('keeps what it asked: a second copy and the grid ask none of those cells again', () => {
        const workbook = grid();
        const asked = slowAsks(workbook, 0.5);
        const ctx = bookContext(workbook, { selections: [selection([0, 0, ROWS - 1, COLUMNS - 1])] });
        handleCopy(ctx);
        const first = asked.length;
        const frame: RuleFrame = { until: now + FRAME_WORK_MS, late: false };
        // The rows the copy reached first are the grid's first screen.
        conditionalStyles(ctx, [[0, 0, 39, COLUMNS - 1]], frame);
        expect(asked.length).toBe(first);
        expect(frame.late).toBe(false);
        handleCopy(ctx);
        expect(asked.length).toBeGreaterThan(first);
        expect(new Set(asked).size).toBe(asked.length);
        consumePendingCopy();
    });

    test('of several ranges is refused once it cannot tell in its second whether a range is colored', () => {
        // Only the rows the second does not reach are colored.
        const workbook = grid(ROWS, (r) => (r < ROWS / 2 ? 1 : 9));
        const asked = slowAsks(workbook, 0.5);
        // Two blocks of the same rows side by side: the refusal needs every cell of both.
        const ranges = [selection([0, 0, ROWS - 1, 9]), selection([0, 10, ROWS - 1, COLUMNS - 1])];
        const ctx = bookContext(workbook, { selections: ranges });
        const start = now;
        handleCopy(ctx);
        expect(now - start).toBeLessThanOrEqual(READ_BUDGET_MS + 8 * 0.5);
        expect(asked.length).toBeLessThan(ROWS * COLUMNS);
        expect(consumePendingCopy()).toBeNull();
    });
});

describe('a copy under a fast rule', () => {
    test('carries every color and says nothing', () => {
        const rows = 400;
        const workbook = grid(rows);
        slowAsks(workbook, 0.001);
        const ctx = bookContext(workbook, { selections: [selection([0, 0, rows - 1, COLUMNS - 1])] });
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
        const workbook = grid(40);
        slowAsks(workbook, 0.001);
        // Columns past the rule's range.
        const ranges = [selection([0, 20, 9, 21]), selection([0, 23, 9, 24])];
        handleCopy(bookContext(workbook, { selections: ranges }));
        expect(consumePendingCopy()).not.toBeNull();
    });
});

describe('a filter by color', () => {
    test('under a slow rule offers no colors past its second, so it hides nothing, and says why', () => {
        const rows = 100_000;
        const cells: Record<string, number> = {};
        for (let r = 0; r < rows; r += 1) cells[`A${r + 1}`] = alternate(r, 0);
        const workbook = workbookOf({
            cells,
            records: { conditionalFormat: { r: { ...rule(), ranges: [[0, 0, rows - 1, 0]] } } },
        });
        const asked = slowAsks(workbook, 0.5);
        const start = now;
        const colors = getFilterColumnColors(bookContext(workbook), 0, 0, rows - 1);
        expect(now - start).toBeLessThanOrEqual(READ_BUDGET_MS + 8 * 0.5);
        expect(asked.length).toBeLessThan(rows);
        expect(colors).toEqual({ bgColors: [], fcColors: [], late: true });
    });

    test('under a fast rule lists each row under the color its rule gives it', () => {
        const rows = 2000;
        const workbook = grid(rows);
        slowAsks(workbook, 0.001);
        const { bgColors, late } = getFilterColumnColors(bookContext(workbook), 1, 0, rows - 1);
        expect(late).toBe(false);
        const truth = (filled: boolean) =>
            Array.from({ length: rows - 1 }, (_, i) => i + 1).filter((r) => alternate(r, 1) > 5 === filled);
        expect(bgColors.map(({ color, rows: shown }) => [color, shown])).toEqual([
            ['#ffffff', truth(false)],
            [RED, truth(true)],
        ]);
    });
});
