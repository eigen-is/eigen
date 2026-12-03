import { describe, expect, test } from 'bun:test';
import type { Move } from '../../edit/move';
import { moveClasses } from '../../edit/move';
import type { FormulaNode } from '../../text';
import { hostClasses, printStored, sheetEdit } from '../../text';
import { ShapeTable } from '../../text/shapes';
import { NO_SHEET } from '../text/support';
import { deleteRows, insertRows } from './support';

const REFERENCES = 400;

function shapeOf(text: string) {
    const table = new ShapeTable();
    const shape = table.shape(table.intern(text, NO_SHEET));
    if (shape.tree === null) throw new Error(text);
    return { tree: shape.tree, refs: shape.refs };
}

// The tree with a root that throws when a walk asks for its children: its reference leaves are the tree's own.
function unwalked(tree: FormulaNode): FormulaNode {
    return Object.defineProperty({ ...tree }, 'children', {
        get: () => {
            throw new Error('the tree was walked');
        },
    });
}

const same = (next: FormulaNode) => next;

// 400 references two columns over, each to a row further up, so each is cut off at the grid's top at another host.
const upward = `=${Array.from({ length: REFERENCES }, (_, i) => `R[${-2 * (i + 1)}]C[2]`).join('+')}`;
const move = (column: number, toColumn: number, fromSheet = 's1', toSheet = 's1'): Move => ({
    fromSheet,
    row: 0,
    column,
    rows: 1,
    columns: 1,
    toSheet,
    toRow: 0,
    toColumn,
});

describe('a line edit costs the classes it changes', () => {
    test('references that leave the grid at its top cut no class where the edit is below them all', () => {
        const { tree, refs } = shapeOf(upward);
        for (const edit of [insertRows(3001), deleteRows(3001, 3003)]) {
            // One class, found in one transform: `shaped` is asked once per transform.
            let transforms = 0;
            const counted = (next: FormulaNode) => {
                transforms += 1;
                return next;
            };
            expect(hostClasses(unwalked(tree), refs, edit, 's1', [0, 2999], counted)).toHaveLength(1);
            expect(transforms).toBe(1);
            expect(hostClasses(unwalked(tree), refs, edit, 's1', [0, 2999], same)).toEqual([
                {
                    start: 0,
                    end: 2999,
                    shape: expect.anything(),
                    lossy: false,
                    recompute: false,
                    resized: false,
                    slid: false,
                },
            ]);
        }
    });

    test('they cut none either where an edit between them shifts the hosts below it', () => {
        const { tree, refs } = shapeOf('=R[-8]C+R[-5]C[1]');
        const classes = hostClasses(tree, refs, insertRows(21), 's1', [0, 99], printStored);
        expect(classes.map(({ start, end, shape }) => [start, end, shape])).toEqual([
            [0, 19, '=R[-8]C+R[-5]C[1]'],
            [20, 24, '=R[-9]C+R[-6]C[1]'],
            [25, 27, '=R[-9]C+R[-5]C[1]'],
            [28, 99, '=R[-8]C+R[-5]C[1]'],
        ]);
    });

    test('a range that comes onto the grid with an end at the edit starts a class there', () => {
        const { tree, refs } = shapeOf('=SUM(R[-5]C:R30C)');
        const classes = hostClasses(tree, refs, insertRows(30), 's1', [0, 20], printStored);
        expect(classes.map(({ start, end, shape }) => [start, end, shape])).toEqual([
            [0, 4, '=SUM(R[-5]C:R30C)'],
            [5, 20, '=SUM(R[-5]C:R31C)'],
        ]);
    });

    test('a formula with no reference is not walked, and one the edit reaches is', () => {
        const { tree, refs } = shapeOf(`=1${'+1'.repeat(50)}+R9C1`);
        expect(hostClasses(unwalked(tree), refs, insertRows(20), 's1', [0, 5], same)).toHaveLength(1);
        expect(() => hostClasses(unwalked(tree), refs, insertRows(5), 's1', [0, 5], same)).toThrow(
            'the tree was walked',
        );
        expect(hostClasses(tree, refs, insertRows(5), 's1', [0, 5], printStored)[0].shape).toBe(
            `=1${'+1'.repeat(50)}+R10C1`,
        );
    });
});

describe('a line edit makes a tree once per outcome, not per host', () => {
    // Five references up and across, filled down 3,000 rows.
    const filled = `=${Array.from({ length: 5 }, (_, k) => `R[-${k + 1}]C[${9 + k}]`).join('+')}`;
    const spans: [number, number][] = [];
    for (let row = 1; row < 3000; row += 2) spans.push([row, row]);

    test('a filtered delete under a fill asks for a few trees, though every kept host is a class edge', () => {
        const { tree, refs } = shapeOf(filled);
        let made = 0;
        const counted = (next: FormulaNode) => {
            made += 1;
            return printStored(next);
        };
        const edit = sheetEdit({ insert: false, spans, sheet: 's1', rows: true });
        const classes = hostClasses(tree, refs, edit, 's1', [0, 2999], counted);
        expect(classes.at(-1)?.end).toBe(2998);
        expect(made).toBeLessThan(12);
    });

    test('a formula of fixed rows is one class over many stretches, asked once', () => {
        const { tree, refs } = shapeOf('=R1C9+SUM(R2C10:R40C10)');
        const hosts = spans.flatMap(([row]) => [row - 1, row - 1]);
        let made = 0;
        const counted = (next: FormulaNode) => {
            made += 1;
            return next;
        };
        expect(hostClasses(unwalked(tree), refs, insertRows(5000), 's1', hosts, counted)).toHaveLength(1);
        expect(made).toBe(1);
    });
});

describe('a move costs the classes it changes', () => {
    test('references to a column the block neither leaves nor lands on cut no class', () => {
        const { tree, refs } = shapeOf(upward);
        // The hosts are in column 0 and read column 2: the block is beside it, and lands beside it.
        expect(moveClasses(unwalked(tree), refs, move(1, 3), 's1', 0, 2999, 0, 0)).toHaveLength(1);
        expect(moveClasses(unwalked(tree), refs, move(3, 1), 's1', 0, 2999, 0, 0)).toEqual([
            {
                top: 0,
                bottom: 2999,
                left: 0,
                right: 0,
                tree: expect.anything(),
                lossy: false,
                recompute: false,
                carried: false,
            },
        ]);
    });

    test('nor do references to a sheet the block neither leaves nor lands on', () => {
        const { tree, refs } = shapeOf(upward.replaceAll('R[', '[s3]!R['));
        expect(moveClasses(unwalked(tree), refs, move(2, 5, 's1', 's2'), 's1', 0, 2999, 0, 0)).toHaveLength(1);
    });

    test('a block that leaves the column they read cuts a class per host that read it', () => {
        const { tree, refs } = shapeOf('=R[-2]C[2]+R[-4]C[2]');
        const classes = moveClasses(tree, refs, move(2, 7), 's1', 0, 9, 0, 0);
        expect(classes.map(({ top, bottom, tree: next }) => [top, bottom, printStored(next)])).toEqual([
            [0, 1, '=R[-2]C[2]+R[-4]C[2]'],
            [2, 2, '=R[-2]C[7]+R[-4]C[2]'],
            [3, 3, '=R[-2]C[2]+R[-4]C[2]'],
            [4, 4, '=R[-2]C[2]+R[-4]C[7]'],
            [5, 9, '=R[-2]C[2]+R[-4]C[2]'],
        ]);
    });

    test('a block that lands on the column they read cuts them too, as what it lands on is gone', () => {
        const { tree, refs } = shapeOf('=R[-2]C[2]');
        const classes = moveClasses(tree, refs, move(7, 2), 's1', 0, 9, 0, 0);
        expect(classes.map(({ top, bottom, tree: next }) => [top, bottom, printStored(next)])).toEqual([
            [0, 1, '=R[-2]C[2]'],
            [2, 2, '=#REF!'],
            [3, 9, '=R[-2]C[2]'],
        ]);
    });
});
