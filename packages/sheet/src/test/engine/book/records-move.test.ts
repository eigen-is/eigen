// Records under a move of a block, on one sheet and to another: what goes along, what the block lands on, what
// refuses, and for every case that the reverse move and then the returned record ops give back the records.

import { describe, expect, test } from 'bun:test';
import { exceedsChartSpecBytes } from '@workspace/lib/charts';
import { MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { MoveOp, Rect, SheetContent } from '@workspace/lib/sheets/ops';
import type { CellRangeRef } from '@workspace/lib/types/chart';
import { listRule, sourceRule } from '../../state/factories/validations';
import {
    applyRecordOps,
    chartData,
    chartOf,
    contentOf,
    formulaRule,
    keyOf,
    keyOfRule,
    moveBlock,
    ref,
    reverseOf,
    storeOf,
    storeOfSheets,
    typedAt,
} from './records-fixtures';

type Records = SheetContent['records'];

const RULE = sourceRule('S', [0, 0, 2, 0]);

// B2:C3 moves to E5:F6, on S or to T.
const move = (toSheet = 'S', from: Rect = [1, 1, 2, 2], toRow = 4, toColumn = 4): MoveOp => ({
    kind: 'move',
    sheet: 'S',
    from,
    toSheet,
    toRow,
    toColumn,
});

const book = (onS: Records, onT: Records = {}) =>
    storeOfSheets([
        ['S', onS],
        ['T', onT],
    ]);

function moved(onS: Records, op: MoveOp, onT: Records = {}) {
    const store = book(onS, onT);
    const restore = moveBlock(store, op);
    return { s: contentOf(store).records, t: contentOf(store, 'T').records, restore };
}

function roundTrips(onS: Records, op: MoveOp, onT: Records = {}) {
    const store = book(onS, onT);
    const before = book(onS, onT);
    const restore = moveBlock(store, op);
    moveBlock(store, reverseOf(op));
    applyRecordOps(store, before, restore);
    for (const id of ['S', 'T']) expect(contentOf(store, id)).toEqual(contentOf(before, id));
}

function refused(onS: Records, op: MoveOp, onT: Records = {}) {
    const plan = book(onS, onT).planMove(op);
    return typeof plan === 'string' ? plan : null;
}

describe('comments', () => {
    const comments = (): Records => ({
        comment: { in: { row: 2, column: 1 }, out: { row: 0, column: 0 }, landed: { row: 5, column: 5 } },
    });

    test('a comment in the block moves with it, one outside it stays, and one where it lands goes', () => {
        const { s, restore } = moved(comments(), move());
        expect(s.comment).toEqual({ in: { row: 5, column: 4 }, out: { row: 0, column: 0 } });
        // The move back leaves the landed-on cell empty of comments, so undo makes the comment again after it.
        expect(restore).toEqual([
            { kind: 'record', type: 'comment', sheet: 'S', id: 'landed', set: { row: 5, column: 5 }, whole: 1 },
        ]);
        roundTrips(comments(), move());
    });

    test('to another sheet, a comment in the block goes to that sheet and one where it lands goes', () => {
        const onT = { comment: { there: { row: 4, column: 4 }, away: { row: 9, column: 9 } } };
        const { s, t, restore } = moved(comments(), move('T'), onT);
        expect(s.comment).toEqual({ out: { row: 0, column: 0 }, landed: { row: 5, column: 5 } });
        expect(t.comment).toEqual({ in: { row: 5, column: 4 }, away: { row: 9, column: 9 } });
        expect(restore).toEqual([
            { kind: 'record', type: 'comment', sheet: 'T', id: 'there', set: { row: 4, column: 4 }, whole: 1 },
        ]);
        roundTrips(comments(), move('T'), onT);
    });

    test('a comment the block carries over its own cells is not one it lands on, so only the landed-on one comes back', () => {
        const records = { comment: { in: { row: 2, column: 2 }, landed: { row: 4, column: 4 } } };
        const { s, restore } = moved(records, move('S', [1, 1, 3, 3], 2, 2));
        expect(s.comment).toEqual({ in: { row: 3, column: 3 } });
        expect(restore).toEqual([
            { kind: 'record', type: 'comment', sheet: 'S', id: 'landed', set: { row: 4, column: 4 }, whole: 1 },
        ]);
        roundTrips(records, move('S', [1, 1, 3, 3], 2, 2));
    });
});

describe('a block that lands on its own records', () => {
    const onS: Records = { merge: { m: { rect: [1, 1, 1, 2] } }, comment: { c: { row: 2, column: 2 } } };

    test('carries them, as they are not records it lands on', () => {
        expect(refused(onS, move('S', [1, 1, 2, 2], 2, 1))).toBeNull();
        roundTrips(onS, move('S', [1, 1, 2, 2], 2, 1));
    });
});

describe('merges', () => {
    test('a merge wholly in the block moves with it', () => {
        const records = { merge: { m: { rect: [1, 1, 2, 2] as const } } };
        expect(moved(records, move()).s.merge).toEqual({ m: { rect: [4, 4, 5, 5] } });
        expect(moved(records, move('T'))).toMatchObject({ s: {}, t: { merge: { m: { rect: [4, 4, 5, 5] } } } });
        roundTrips(records, move());
        roundTrips(records, move('T'));
    });

    test('a merge the block cuts refuses the move, where it leaves', () => {
        expect(refused({ merge: { m: { rect: [2, 2, 3, 3] } } }, move())).toBe('merge-cut');
        expect(refused({ merge: { m: { rect: [2, 2, 3, 3] } } }, move('T'))).toBe('merge-cut');
    });

    test('a merge where the block lands, partly covered, refuses the move', () => {
        expect(refused({ merge: { m: { rect: [5, 5, 7, 7] } } }, move())).toBe('merge-cut');
        expect(refused({}, move('T'), { merge: { m: { rect: [3, 3, 4, 4] } } })).toBe('merge-cut');
    });

    test('a merge the block lands on whole goes, and comes back whole in the restore ops', () => {
        const records = { merge: { m: { rect: [4, 4, 5, 4] as const } } };
        const { s, restore } = moved(records, move());
        expect(s.merge).toBeUndefined();
        expect(restore).toEqual([
            { kind: 'record', type: 'merge', sheet: 'S', id: 'm', set: { rect: [4, 4, 5, 4] }, whole: 1 },
        ]);
        roundTrips(records, move());
        roundTrips({}, move('T'), records);
    });

    test('a block that overlaps where it lands carries its merges over its own cells', () => {
        const records = { merge: { m: { rect: [1, 1, 2, 2] as const } } };
        expect(moved(records, move('S', [1, 1, 3, 3], 2, 2)).s.merge).toEqual({ m: { rect: [2, 2, 3, 3] } });
        roundTrips(records, move('S', [1, 1, 3, 3], 2, 2));
    });
});

describe('the ranges of rules', () => {
    const inside: Rect = [1, 1, 2, 1];
    const across: Rect = [0, 1, 2, 1];
    const landed: Rect = [4, 4, 4, 5];
    const validation = (ranges: Rect[], order = 'a0') => ({ ranges, order, rule: RULE });
    const rules = (ranges: Rect[]): Records => ({
        validation: { v: validation(ranges) },
        conditionalFormat: {
            r: {
                type: 'default',
                conditionName: 'equal',
                ranges,
                order: 'a0',
                conditionValue: [1],
                look: { fc: '#ff0000' },
            },
        },
    });

    test('on one sheet, the cells of a rule in the block move with it, the rest stay, and those it lands on leave it', () => {
        const { s, restore } = moved(rules([inside, across, landed]), move());
        const after: Rect[] = [
            [0, 1, 0, 1],
            [4, 4, 5, 4],
        ];
        expect(s.validation?.v.ranges).toEqual(after);
        expect(s.conditionalFormat?.r.ranges).toEqual(after);
        expect(s.validation?.v.rule).toEqual(RULE);
        // Each rule the move rewrote comes back whole after the move back.
        expect(restore.map(({ type, id, whole }) => [type, id, whole])).toEqual([
            ['conditionalFormat', 'r', 1],
            ['validation', 'v', 1],
        ]);
        roundTrips(rules([inside, across, landed]), move());
    });

    test('a rule the block lands on whole is deleted, and comes back whole', () => {
        const records = { validation: { v: validation([landed]) } };
        const { s, restore } = moved(records, move());
        expect(s.validation).toBeUndefined();
        expect(restore).toEqual([
            { kind: 'record', type: 'validation', sheet: 'S', id: 'v', set: validation([landed]), whole: 1 },
        ]);
        roundTrips(records, move());
    });

    test('a rule the block neither cuts nor lands on stays the same record', () => {
        const store = book(rules([[9, 9, 9, 9]]));
        const before = store.records('S', 'validation').get('v');
        expect(moveBlock(store, move())).toEqual([]);
        expect(store.records('S', 'validation').get('v')).toBe(before);
    });

    test('to another sheet, a rule wholly in the block goes under its id, and one it cuts leaves a new rule there', () => {
        const onS: Records = { validation: { whole: validation([inside]), cut: validation([across], 'a1') } };
        const onT: Records = {
            validation: {
                t: validation([
                    [4, 4, 4, 4],
                    [9, 9, 9, 9],
                ]),
                gone: validation([[4, 5, 5, 5]]),
            },
        };
        const { s, t, restore } = moved(onS, move('T'), onT);
        expect(s.validation).toEqual({ cut: validation([[0, 1, 0, 1]], 'a1') });
        expect(t.validation).toEqual({
            whole: validation([[4, 4, 5, 4]]),
            'cut.1': validation([[4, 4, 5, 4]], 'a1'),
            t: validation([[9, 9, 9, 9]]),
        });
        // After the move back the new rule is on the sheet the block came from, where undo deletes it, and the rule
        // that went whole is home as it was.
        expect(restore.map(({ sheet, id, whole }) => [sheet, id, whole])).toEqual([
            ['S', 'cut', 1],
            ['S', 'cut.1', undefined],
            ['T', 'gone', 1],
            ['T', 't', 1],
        ]);
        roundTrips(onS, move('T'), onT);
    });

    test('a rule the block lands on whole on another sheet comes back, though it lies where the block was', () => {
        const onT: Records = { validation: { t: validation([inside]) } };
        const op = move('T', [1, 1, 2, 2], 1, 1);
        expect(moved({}, op, onT).restore.map(({ sheet, id }) => [sheet, id])).toEqual([['T', 't']]);
        roundTrips({}, op, onT);
    });

    test('the id a cut rule takes on another sheet is the first one no rule of its type holds', () => {
        const onS: Records = { validation: { cut: validation([across]) } };
        const onT: Records = { validation: { 'cut.1': validation([[20, 20, 20, 20]]) } };
        expect(Object.keys(moved(onS, move('T'), onT).t.validation ?? {}).sort()).toEqual(['cut.1', 'cut.2']);
        const long = 'x'.repeat(64);
        const minted = Object.keys(
            moved({ validation: { [long]: validation([across]) } }, move('T')).t.validation ?? {},
        );
        expect(minted).toEqual([`${'x'.repeat(55)}.1`]);
        roundTrips(onS, move('T'), onT);
    });

    test('rules whose minted ids meet take them in order of id, whatever order the store met them in', () => {
        const [a, b] = [`${'x'.repeat(55)}${'a'.repeat(9)}`, `${'x'.repeat(55)}${'b'.repeat(9)}`];
        const onS: Records = { validation: { [b]: validation([across]), [a]: validation([[0, 2, 2, 2]]) } };
        const { t } = moved(onS, move('T'));
        expect(t.validation?.[`${'x'.repeat(55)}.1`].ranges).toEqual([[4, 5, 5, 5]]);
        expect(t.validation?.[`${'x'.repeat(55)}.2`].ranges).toEqual([[4, 4, 5, 4]]);
    });

    test(`a cut that would leave a rule more than ${MAX_RULE_RANGES} ranges refuses the move`, () => {
        // Single cells two rows apart, which join into no fewer ranges, and one range the block cuts in two.
        const spread = (count: number): Rect[] =>
            Array.from({ length: count }, (_, i): Rect => [100 + 2 * i, 0, 100 + 2 * i, 0]);
        const cutOne: Rect = [1, 1, 1, 3];
        expect(refused({ validation: { v: validation([...spread(MAX_RULE_RANGES - 1), cutOne]) } }, move())).toBe(
            'too-many-records',
        );
        expect(refused({ validation: { v: validation([...spread(MAX_RULE_RANGES - 2), cutOne]) } }, move())).toBeNull();
        // To another sheet the cells that go are a rule of their own, so the same cut fits.
        expect(
            refused({ validation: { v: validation([...spread(MAX_RULE_RANGES - 1), cutOne]) } }, move('T')),
        ).toBeNull();
    });
});

describe('the formula of a conditional format', () => {
    const rule = (ranges: Rect[], typed: string): Records => ({
        conditionalFormat: { r: formulaRule(ranges, keyOf(typed, ranges[0][0], ranges[0][1])) },
    });
    const keyAt = (records: Records, row: number, column: number) =>
        typedAt(String(keyOfRule(records.conditionalFormat?.r)), row, column);

    test('a rule outside the block that reads a moved cell follows it', () => {
        const records = rule([[8, 0, 9, 0]], '=$C$3+B2');
        const { s, restore } = moved(records, move());
        expect(keyAt(s, 8, 0)).toBe('=$F$6+E5');
        expect(restore).toEqual([]);
        roundTrips(records, move());
    });

    test('a rule follows the block though a validation rule of its id is one the block cuts', () => {
        const records = {
            ...rule([[8, 0, 9, 0]], '=$C$3+B2'),
            validation: { r: { ranges: [[1, 1, 5, 1]], order: 'a0', rule: RULE } },
        } satisfies Records;
        for (const op of [move(), move('T')]) {
            expect(keyAt(moved(records, op).s, 8, 0)).toBe(op.toSheet === 'S' ? '=$F$6+E5' : '=T!$F$6+T!E5');
            roundTrips(records, op);
        }
    });

    test('a rule whose first range moves keeps reading the cells outside the block', () => {
        const records = rule([[1, 1, 2, 1]], '=A1+B2');
        const { s } = moved(records, move());
        expect(s.conditionalFormat?.r.ranges).toEqual([[4, 4, 5, 4]]);
        expect(keyAt(s, 4, 4)).toBe('=A1+E5');
        roundTrips(records, move());
    });

    test('a rule the block cuts is read at the first cell of its new ranges, here one that stays', () => {
        const records = rule([[1, 1, 9, 1]], '=$C$3+$A$1');
        const { s, restore } = moved(records, move());
        expect(s.conditionalFormat?.r.ranges).toEqual([
            [3, 1, 9, 1],
            [4, 4, 5, 4],
        ]);
        expect(keyAt(s, 3, 1)).toBe('=$F$6+$A$1');
        expect(restore.map((op) => [op.type, op.whole])).toEqual([['conditionalFormat', 1]]);
        roundTrips(records, move());
    });

    test('the cells a cut leaves under a rule read what they read, whichever way the piece moves', () => {
        // A5:A10 each reads its right neighbour; A8 goes up to A1, down to A20, and A6 up to A4 beside A5.
        for (const [from, toRow] of [
            [7, 0],
            [7, 19],
            [5, 3],
        ]) {
            const records = rule([[4, 0, 9, 0]], '=B5>0');
            const op = move('S', [from, 0, from, 0], toRow, 0);
            const { s } = moved(records, op);
            for (const row of [4, 6, 8, 9]) {
                if (row !== from) expect(keyAt(s, row, 0)).toBe(`=B${row + 1}>0`);
            }
            roundTrips(records, op);
        }
        // B2:B3 reads its neighbour; B3 goes to B1, so B1:B2 is one range whose first cell moved.
        const joined = rule([[1, 1, 2, 1]], '=C2>0');
        const { s } = moved(joined, move('S', [2, 1, 2, 1], 0, 1));
        expect(s.conditionalFormat?.r.ranges).toEqual([[0, 1, 1, 1]]);
        expect(keyAt(s, 1, 1)).toBe('=C2>0');
        roundTrips(joined, move('S', [2, 1, 2, 1], 0, 1));
    });

    test('a relative reference the block takes along follows it from the cell the rule is read at', () => {
        const right = rule([[1, 1, 1, 5]], '=A2');
        const { s } = moved(right, move());
        expect(s.conditionalFormat?.r.ranges).toEqual([
            [1, 3, 1, 5],
            [4, 4, 4, 5],
        ]);
        expect(keyAt(s, 1, 3)).toBe('=F5');
        roundTrips(right, move());
        const below = rule([[1, 1, 5, 1]], '=C1');
        expect(keyAt(moved(below, move()).s, 3, 1)).toBe('=F6');
        roundTrips(below, move());
    });

    test('the part a cut leaves on its sheet is read where it lies, though another sheet’s target covers that place', () => {
        // E5:E10 and B2 read three up and three left; B2 leaves for T's E5, so E5 on S reads it there.
        const records = rule(
            [
                [4, 4, 9, 4],
                [1, 1, 1, 1],
            ],
            '=B2',
        );
        const { s } = moved(records, move('T'));
        expect(s.conditionalFormat?.r.ranges).toEqual([[4, 4, 9, 4]]);
        expect(keyAt(s, 4, 4)).toBe('=T!E5');
        roundTrips(records, move('T'));
    });

    test('a rule on another sheet that reads the block follows it to where it lands', () => {
        const onT = rule([[0, 0, 0, 0]], '=S!B2');
        const { t } = moved({}, move('T'), onT);
        expect(keyAt(t, 0, 0)).toBe('=T!E5');
        roundTrips({}, move('T'), onT);
    });

    test('a rule on a third sheet follows the block it reads, and reads #REF! for what the block lands on', () => {
        const onU: Records = {
            conditionalFormat: {
                follows: formulaRule([[0, 0, 0, 0]], keyOf('=S!B2+C3', 0, 0)),
                landedOn: formulaRule([[1, 0, 1, 0]], keyOf('=T!$E$5+C3', 1, 0)),
            },
        };
        const build = () =>
            storeOfSheets([
                ['S', {}],
                ['T', {}],
                ['U', onU],
            ]);
        const store = build();
        const restore = moveBlock(store, move('T'));
        const rules = store.records('U', 'conditionalFormat');
        expect(typedAt(String(keyOfRule(rules.get('follows'))), 0, 0)).toBe('=T!E5+C3');
        expect(typedAt(String(keyOfRule(rules.get('landedOn'))), 1, 0)).toBe('=T!#REF!+C3');
        expect(restore.map((op) => [op.sheet, op.id, op.whole])).toEqual([['U', 'landedOn', 1]]);
        moveBlock(store, reverseOf(move('T')));
        applyRecordOps(store, build(), restore);
        expect(contentOf(store, 'U')).toEqual(contentOf(build(), 'U'));
    });

    test('a rule whose cells all leave for another sheet goes with them, read where its first cell lands', () => {
        const records = rule([[1, 1, 2, 2]], '=B2>0');
        const { s, t, restore } = moved(records, move('T'));
        expect(s.conditionalFormat).toBeUndefined();
        expect(t.conditionalFormat?.r.ranges).toEqual([[4, 4, 5, 5]]);
        expect(keyAt(t, 4, 4)).toBe('=E5>0');
        expect(restore).toEqual([]);
        roundTrips(records, move('T'));
    });

    test('a rule the block cuts to another sheet is read where each part starts: the new one in the block', () => {
        const records = rule([[1, 1, 5, 1]], '=A2');
        const { s, t } = moved(records, move('T'));
        expect(s.conditionalFormat?.r.ranges).toEqual([[3, 1, 5, 1]]);
        expect(keyAt(s, 3, 1)).toBe('=A4');
        expect(t.conditionalFormat?.['r.1'].ranges).toEqual([[4, 4, 5, 4]]);
        // A2 stays on S, so the cells that left read it there by the sheet's id.
        expect(typedAt(String(keyOfRule(t.conditionalFormat?.['r.1'])), 4, 4)).toBe('=S!A2');
        roundTrips(records, move('T'));
    });

    test('a rule on a third sheet that reads the block’s sheet outside the block stays the same record', () => {
        const store = storeOfSheets([
            ['S', {}],
            ['T', {}],
            ['U', rule([[0, 0, 0, 0]], '=S!A1+T!A1+"[S]!"')],
        ]);
        const before = store.records('U', 'conditionalFormat').get('r');
        expect(moveBlock(store, move('T'))).toEqual([]);
        expect(store.records('U', 'conditionalFormat').get('r')).toBe(before);
    });

    test('a rule the block takes along whole that reads where it lands comes back whole, as the move back cannot mend it', () => {
        const records = rule([[1, 1, 2, 1]], '=$E$5');
        const { s, restore } = moved(records, move());
        expect(keyAt(s, 4, 4)).toBe('=#REF!');
        expect(restore.map((op) => [op.id, op.whole])).toEqual([['r', 1]]);
        roundTrips(records, move());
    });

    test('a rule that reads where the block lands reads #REF!, and the old rule comes back whole in the restore ops', () => {
        const records = rule([[8, 0, 8, 0]], '=$E$5');
        const { s, restore } = moved(records, move());
        expect(keyAt(s, 8, 0)).toBe('=#REF!');
        expect(restore.map((op) => [op.type, op.whole])).toEqual([['conditionalFormat', 1]]);
        roundTrips(records, move());
    });
});

describe('chart refs', () => {
    const reading = (values: CellRangeRef): Records => ({
        chart: { g: chartOf({ categories: null, series: [{ id: 's', name: 'n', values }] }) },
    });
    const refOf = (records: Records) => chartData(records.chart?.g)?.series[0].values;

    test('a ref wholly in the block follows it, on one sheet and to another, and the move back brings it home', () => {
        const records = reading(ref('S', [1, 2], [1, 1]));
        expect(refOf(moved(records, move()).s)).toEqual(ref('S', [4, 5], [4, 4]));
        expect(refOf(moved(records, move('T')).s)).toEqual(ref('T', [4, 5], [4, 4]));
        expect(moved(records, move('T')).restore).toEqual([]);
        roundTrips(records, move());
        roundTrips(records, move('T'));
    });

    test('a chart on another sheet follows the block it reads', () => {
        const onT = reading(ref('S', [1, 2], [1, 1]));
        expect(refOf(moved({}, move(), onT).t)).toEqual(ref('S', [4, 5], [4, 4]));
        roundTrips({}, move(), onT);
    });

    test('a ref partly in the block stays, the chart itself', () => {
        const records = reading(ref('S', [1, 3], [1, 1]));
        const store = book(records);
        const before = store.records('S', 'chart').get('g');
        moveBlock(store, move());
        expect(store.records('S', 'chart').get('g')).toBe(before);
        roundTrips(records, move());
    });

    test('a ref that follows the block past the chart size bound refuses the move', () => {
        const [chart] = Object.values(reading(ref('S', [1, 2], [1, 1])).chart ?? {});
        // The title padded with spaces as far as the bound allows: a ref on rows with more digits passes it.
        const padded = (n: number) => ({ ...chart, specTitle: `${chart.specTitle.slice(0, -1)}${' '.repeat(n)}}` });
        let n = 0;
        for (let step = 2 ** 16; step >= 1; step /= 2) if (!exceedsChartSpecBytes(padded(n + step))) n += step;
        const records: Records = { chart: { g: padded(n) } };
        expect(refused(records, move('S', [1, 1, 2, 2], 100_000, 1))).toBe('key-too-long');
        expect(refused(records, move('S', [1, 1, 2, 2], 4, 1))).toBeNull();
    });

    test('a ref the block lands on stays, and the restore puts it back after the move back took it', () => {
        for (const [records, op] of [
            [reading(ref('S', [4, 5], [4, 4])), move()],
            [reading(ref('T', [4, 5], [4, 4])), move('T')],
            [reading(ref('S', [2, 3], [2, 2])), move('S', [1, 1, 2, 2], 2, 2)],
        ] as const) {
            const { s, restore } = moved(records, op);
            expect(refOf(s)).toEqual(refOf(records));
            expect(restore.map(({ type, id }) => [type, id])).toEqual([['chart', 'g']]);
            roundTrips(records, op);
        }
    });
});

describe('the source of a drop-down', () => {
    const listOf = (sheet: string, source: Rect | null, ranges: Rect[] = [[9, 9, 9, 9]]): Records => ({
        validation: { v: { ranges, order: 'a0', rule: sourceRule(sheet, source) } },
    });
    const sourceIn = (records: Records) => records.validation?.v.rule;

    test('a source wholly in the block goes along, to another sheet too, and the move back brings it home', () => {
        const records = listOf('S', [1, 1, 2, 1]);
        expect(sourceIn(moved(records, move()).s)).toEqual(sourceRule('S', [4, 4, 5, 4]));
        const { s, restore } = moved(records, move('T'));
        expect(sourceIn(s)).toEqual(sourceRule('T', [4, 4, 5, 4]));
        expect(restore).toEqual([]);
        roundTrips(records, move());
        roundTrips(records, move('T'));
    });

    test('a rule on another sheet follows the block its source names', () => {
        const onT = listOf('S', [1, 1, 2, 2]);
        expect(sourceIn(moved({}, move(), onT).t)).toEqual(sourceRule('S', [4, 4, 5, 5]));
        roundTrips({}, move(), onT);
    });

    test('a source partly in the block stays, the rule itself', () => {
        const records = listOf('S', [1, 1, 3, 1]);
        const store = book(records);
        const before = store.records('S', 'validation').get('v');
        expect(moveBlock(store, move())).toEqual([]);
        expect(store.records('S', 'validation').get('v')).toBe(before);
    });

    test('a source the block lands on stays, and the restore puts it back after the move back took it', () => {
        for (const [records, op, onT] of [
            [listOf('S', [4, 4, 5, 4]), move(), {}],
            [{}, move('T'), listOf('T', [4, 4, 5, 4])],
        ] as const) {
            const { s, t, restore } = moved(records, op, onT);
            expect(sourceIn(s) ?? sourceIn(t)).toEqual(sourceIn(records) ?? sourceIn(onT));
            expect(restore.map(({ type, id }) => [type, id])).toEqual([['validation', 'v']]);
            roundTrips(records, op, onT);
        }
    });

    test('a rule whose cells move to another sheet keeps its source, and takes one in the block along', () => {
        for (const [source, after] of [
            [[7, 0, 8, 0], sourceRule('S', [7, 0, 8, 0])],
            [[2, 2, 2, 2], sourceRule('T', [5, 5, 5, 5])],
        ] as const) {
            const records = listOf('S', source, [[1, 1, 2, 1]]);
            const { s, t } = moved(records, move('T'));
            expect(s.validation).toBeUndefined();
            expect(t.validation?.v).toEqual({ ranges: [[4, 4, 5, 4]], order: 'a0', rule: after });
            roundTrips(records, move('T'));
        }
    });

    test('a rule the block cuts takes its source along in both its parts', () => {
        const records = listOf('S', [1, 2, 2, 2], [[0, 1, 2, 1]]);
        const { s, t } = moved(records, move('T'));
        expect(s.validation?.v.rule).toEqual(sourceRule('T', [4, 5, 5, 5]));
        expect(t.validation?.['v.1'].rule).toEqual(sourceRule('T', [4, 5, 5, 5]));
        roundTrips(records, move('T'));
    });

    test('a rule whose source is gone, or is a list of options, stays as it was', () => {
        for (const rule of [sourceRule('S', null), listRule(['a'])]) {
            const records: Records = { validation: { v: { ranges: [[9, 9, 9, 9]], order: 'a0', rule } } };
            const store = book(records);
            const before = store.records('S', 'validation').get('v');
            moveBlock(store, move('T'));
            expect(store.records('S', 'validation').get('v')).toBe(before);
        }
    });
});

test('a move leaves the filter, the frozen panes and images as they were', () => {
    const records: Records = {
        filter: { f: { rect: [0, 0, 9, 9] } },
        filterColumn: { k: { filter: 'f', column: 1, rows: [[2, 2]] } },
        image: { i: { index: 'a', x: 1, y: 1, width: 5, height: 5, mediaName: 'm.png' } },
    };
    const { s } = moved(records, move());
    expect(s).toEqual(contentOf(storeOf(records)).records);
});
