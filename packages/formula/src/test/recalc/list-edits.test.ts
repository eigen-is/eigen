import { describe, expect, test } from 'bun:test';
import type { Engine, LineEdit } from '../../index';
import { EditRefusal } from '../../index';
import { GRID_COLUMNS, GRID_ROWS } from '../../text';
import { random } from '../edit/support';
import type { Cells } from './support';
import { engineOf } from './support';

const NO_CAP = Number.POSITIVE_INFINITY;
const ROWS = 40;
const COLUMNS = 8;
const SHEETS = ['s1', 's2'];
const LETTERS = 'ABCDEFGH';

function show(value: unknown): string {
    if (value === null) return '';
    if (typeof value === 'object' && 'text' in value) return String(value.text);
    return `${typeof value}:${String(value)}`;
}

// Every cell of both sheets: its stored text and its value.
function read(engine: Engine): string[] {
    const cells: string[] = [];
    for (const sheet of SHEETS) {
        for (let row = 0; row <= Math.min(engine.lastRow(sheet), ROWS + 60); row += 1) {
            for (let column = 0; column <= Math.min(engine.lastColumn(sheet), COLUMNS + 40); column += 1) {
                const text = engine.formulaOf(sheet, row, column);
                const value = show(engine.valueOf(sheet, row, column));
                if (text !== null || value !== '') cells.push(`${sheet} ${row},${column} ${text} ${value}`);
            }
        }
    }
    return cells;
}

// A book of values and of formulas rich in ranges, mixed absolute ends, whole rows and columns, references to the
// other sheet and functions that read the size of a range, some filled down a column.
function bookOf(pick: (below: number) => number): Record<string, Cells> {
    const label = (row: number, column: number) => `${LETTERS[column]}${row + 1}`;
    const dollar = () => (pick(3) === 0 ? '$' : '');
    const cell = () => `${dollar()}${LETTERS[pick(COLUMNS)]}${dollar()}${1 + pick(ROWS)}`;
    const prefix = () => (pick(4) === 0 ? ['Sheet1!', 'Sheet2!'][pick(2)] : '');
    const reference = () => {
        const kind = pick(10);
        if (kind < 4) return prefix() + cell();
        if (kind < 8) return `${prefix()}${cell()}:${cell()}`;
        if (kind === 8) return `${prefix()}${dollar()}${LETTERS[pick(COLUMNS)]}:${dollar()}${LETTERS[pick(COLUMNS)]}`;
        return `${prefix()}${dollar()}${1 + pick(ROWS)}:${dollar()}${1 + pick(ROWS)}`;
    };
    const formula = () =>
        [
            () => `=SUM(${reference()})`,
            () => `=SUM(${reference()},${reference()})+COUNT(${reference()})`,
            () => `=ROWS(${reference()})+COLUMNS(${reference()})+ROW()`,
            () => `=IFERROR(INDEX(${reference()},1,1),0)+1`,
        ][pick(4)]();
    const book: Record<string, Record<string, number | string>> = { s1: {}, s2: {} };
    for (const sheet of SHEETS) {
        for (let n = 30 + pick(40); n > 0; n -= 1) book[sheet][label(pick(ROWS), pick(COLUMNS))] = pick(100);
        for (let n = 8 + pick(12); n > 0; n -= 1) book[sheet][label(pick(ROWS), pick(COLUMNS))] = formula();
        // A fill: one formula typed at the first row of a stretch and copied down, as relative text.
        const column = pick(COLUMNS);
        const top = pick(ROWS - 12);
        const fixed = 1 + pick(3);
        for (let row = top; row < top + 6 + pick(6); row += 1) {
            const from = label(row, (column + 1) % COLUMNS);
            const to = label(row, (column + 3) % COLUMNS);
            book[sheet][label(row, column)] = `=SUM(${from}:${to})+$A$${fixed}`;
        }
    }
    return book;
}

// One to `most` spans that never touch: among the cells, at the grid's first lines or its last, every other line,
// or one that is huge.
function spansOf(pick: (below: number) => number, lines: number, most: number): [number, number][] {
    const shape = pick(8);
    if (shape === 0) return [[pick(ROWS), lines - 1 - pick(3)]];
    const spans: [number, number][] = [];
    let first = shape === 1 ? 0 : shape === 2 ? lines - 2 * most - pick(20) : pick(ROWS);
    for (let n = 1 + pick(most); n > 0 && first < lines; n -= 1) {
        const last = Math.min(lines - 1, first + (shape === 3 ? 0 : pick(3)));
        spans.push([first, last]);
        first = last + 2 + (shape === 3 ? 0 : pick(4));
    }
    return spans;
}

function refused(run: () => unknown): string {
    try {
        run();
        return 'landed';
    } catch (thrown) {
        if (thrown instanceof EditRefusal) return thrown.reason;
        throw thrown;
    }
}

describe('one edit of many spans is its spans one by one', () => {
    test.each([1, 2, 3, 4, 5, 6])('books, formulas and span lists drawn from seed %d', (seed) => {
        const pick = random(seed);
        const counts = { landed: 0, refused: 0, many: 0, rewrites: 0 };
        for (let run = 0; run < 60; run += 1) {
            const book = bookOf(pick);
            const once = engineOf(book);
            const stepped = engineOf(book);
            once.recalc(NO_CAP);
            stepped.recalc(NO_CAP);
            for (let step = 0; step < 3; step += 1) {
                const rows = pick(3) > 0;
                const insert = pick(2) === 0;
                const spans = spansOf(pick, rows ? GRID_ROWS : GRID_COLUMNS, pick(4) === 0 ? 200 : 5);
                const edit: LineEdit = { insert, spans, sheet: SHEETS[pick(2)], rows };
                const where = `seed ${seed} run ${run} step ${step} ${JSON.stringify(edit).slice(0, 200)}`;
                const before = read(once);
                // The spans as so many edits: deleted from the last, inserted from the first.
                const each = (insert ? spans : spans.toReversed()).map(
                    (span): LineEdit => ({ ...edit, spans: [span] }),
                );
                const whole = refused(() => {
                    counts.rewrites += once.editLines(edit).rewrites.length;
                });
                const parts = refused(() => {
                    for (const one of each) stepped.editLines(one);
                });
                expect(`${where}: ${parts}`).toBe(`${where}: ${whole}`);
                if (whole !== 'landed') {
                    // The whole edit is refused before a cell moved; one by one the first spans landed.
                    expect(read(once)).toEqual(before);
                    counts.refused += 1;
                    break;
                }
                counts.landed += 1;
                if (spans.length > 20) counts.many += 1;
                once.recalc(NO_CAP);
                stepped.recalc(NO_CAP);
                expect([where, read(once)]).toEqual([where, read(stepped)]);
                // The same spans the other way, on both, give one book again.
                if (!insert) continue;
                once.editLines({ ...edit, insert: false });
                once.recalc(NO_CAP);
                for (const one of each.toReversed()) stepped.editLines({ ...one, insert: false });
                stepped.recalc(NO_CAP);
                expect([where, read(once)]).toEqual([where, read(stepped)]);
            }
        }
        expect(counts.landed).toBeGreaterThan(80);
        expect(counts.refused).toBeGreaterThan(1);
        expect(counts.many).toBeGreaterThan(5);
        expect(counts.rewrites).toBeGreaterThan(200);
    });
});

describe('hosts side by side that get one text are one block, however many spans lie between them', () => {
    const FILLED = 1000;
    const filled = () => {
        const cells: Record<string, string> = {};
        for (let row = 1; row <= FILLED; row += 1) cells[`A${row}`] = `=B${row + 1}+B${row + 2}`;
        const made = engineOf({ s1: cells, s2: { A1: '=SUM(Sheet1!B2:B3)' } });
        made.recalc(NO_CAP);
        return made;
    };
    const spans = Array.from({ length: FILLED / 2 }, (_, at): [number, number] => [2 * at + 1, 2 * at + 1]);

    test('every other row deleted under a fill is one rewrite, with the one text it loses', () => {
        const made = filled();
        const { rewrites } = made.editLines({ insert: false, spans, sheet: 's1', rows: true });
        expect(rewrites).toEqual([
            {
                sheet: 's1',
                top: 0,
                left: 0,
                bottom: FILLED / 2 - 1,
                right: 0,
                formula: '=#REF!+R[1]C[1]',
                lost: '=R[1]C[1]+R[2]C[1]',
            },
            {
                sheet: 's2',
                top: 0,
                left: 0,
                bottom: 0,
                right: 0,
                formula: '=SUM([s1]!R[1]C[1]:R[1]C[1])',
                lost: '=SUM([s1]!R[1]C[1]:R[2]C[1])',
            },
        ]);
        for (const row of [0, 1, FILLED / 2 - 1]) expect(made.formulaOf('s1', row, 0)).toBe('=#REF!+R[1]C[1]');
        expect(made.formulaOf('s1', FILLED / 2, 0)).toBeNull();
    });

    test('the rows inserted back part the fill around them, one block a row, and change no text', () => {
        const made = filled();
        made.editLines({ insert: false, spans, sheet: 's1', rows: true });
        const { rewrites } = made.editLines({ insert: true, spans, sheet: 's1', rows: true });
        expect(rewrites.filter(({ sheet }) => sheet === 's1')).toEqual(
            Array.from({ length: FILLED / 2 }, (_, at) => ({
                sheet: 's1',
                top: 2 * at,
                left: 0,
                bottom: 2 * at,
                right: 0,
                formula: '=#REF!+R[2]C[1]',
                lost: null,
            })),
        );
    });
});

describe('the spans of a line edit stand in one form, or the edit is no edit', () => {
    const engine = () => {
        const made = engineOf({ s1: { A1: 1, A5: '=A1+A9', A9: 3 }, s2: {} });
        made.recalc(NO_CAP);
        return made;
    };
    test.each<[string, [number, number][]]>([
        ['no span', []],
        ['a span whose last line is before its first', [[5, 3]]],
        [
            'spans out of order',
            [
                [9, 9],
                [3, 5],
            ],
        ],
        [
            'spans that share a line',
            [
                [3, 5],
                [5, 9],
            ],
        ],
        [
            'spans that touch',
            [
                [3, 5],
                [6, 9],
            ],
        ],
        [
            'a span past the last row',
            [
                [3, 5],
                [GRID_ROWS - 1, GRID_ROWS],
            ],
        ],
        ['a span before the first row', [[-1, 0]]],
        ['a span on a fraction of a row', [[1.5, 2]]],
    ])('%s', (_, spans) => {
        for (const insert of [true, false]) {
            const made = engine();
            const before = read(made);
            expect(() => made.editLines({ insert, spans, sheet: 's1', rows: true })).toThrow(RangeError);
            expect(read(made)).toEqual(before);
        }
    });

    test('every other row of the whole sheet is one edit', () => {
        const made = engine();
        const spans = Array.from({ length: GRID_ROWS / 2 }, (_, at): [number, number] => [2 * at + 1, 2 * at + 1]);
        made.editLines({ insert: false, spans, sheet: 's1', rows: true });
        made.recalc(NO_CAP);
        // Rows 1, 5 and 9 stay and close up to rows 1, 3 and 5.
        expect(read(made)).toEqual(['s1 0,0 null number:1', 's1 2,0 =R[-2]C+R[2]C number:4', 's1 4,0 null number:3']);
    });
});
