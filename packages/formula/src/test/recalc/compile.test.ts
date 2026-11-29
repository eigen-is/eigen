import { describe, expect, test } from 'bun:test';
import { FUNCTIONS } from '../../functions/library';
import type { Literal, SheetSource } from '../../index';
import { CALC, DIV0, Engine, ERROR, REF } from '../../index';
import { Recalc } from '../../recalc/recalc';
import { ChangeKind, Workbook } from '../../store/workbook';
import { MAX_STORED_LENGTH, sheetEdit } from '../../text';
import { random } from '../store/support';

// Engine.compile: a formula's stored text compiled once and asked at cells, each computed as if it sat there, against
// the values the cells hold, with nothing stored. The value law: on a settled book it is the value the cell gets when
// the text is written there and computed, wherever the cell is on no loop through it. The cell itself is not
// replaced, so whatever reads it sees it as it is.

const NO_CAP = Number.POSITIVE_INFINITY;
const SHEETS = ['s1', 's2'];
const ROWS = 10;
const COLUMNS = 5;

type Model = Map<string, Map<number, { readonly value: Literal | null; readonly formula: string | null }>>;

function sources(model: Model): SheetSource[] {
    return SHEETS.map((id) => ({
        id,
        name: `Name ${id}`,
        cells: (cell) => {
            for (const [key, { value, formula }] of model.get(id) ?? [])
                cell(Math.floor(key / 100), key % 100, value, formula);
        },
    }));
}

function generator(next: () => number) {
    const pick = (n: number) => Math.floor(next() * n);
    const end = (letter: string, size: number) => {
        if (pick(2) === 0) return `${letter}${1 + pick(size)}`;
        const offset = pick(9) - 4;
        return offset === 0 ? letter : `${letter}[${offset}]`;
    };
    const sheet = () => ['', '', '', '[s1]!', '[s2]!', "'Name s2'!", "'Nope'!"][pick(7)];
    const cell = () => `${sheet()}${end('R', ROWS)}${end('C', COLUMNS)}`;
    const range = () => `${cell()}:${end('R', ROWS)}${end('C', COLUMNS)}`;
    const columns = () => `${sheet()}${end('C', COLUMNS)}:${end('C', COLUMNS)}`;
    const formula = (): string => {
        switch (pick(24)) {
            case 0:
                return `=${cell()}+${cell()}`;
            case 1:
                return `=${cell()}*2-${cell()}`;
            case 2:
                return `=SUM(${range()})`;
            case 3:
                return `=SUM(${columns()})`;
            case 4:
                return `=IF(${cell()}>${pick(9)},${cell()},${cell()}*2)`;
            case 5:
                return `=IFERROR(${cell()}/${cell()},${cell()})`;
            case 6:
                return `=${cell()}&"x"`;
            case 7:
                return `=INDEX(${range()},${1 + pick(3)},1)`;
            case 8:
                return `=SUMPRODUCT(${range()},${range()})`;
            case 9:
                return `=COUNTIF(${range()},${cell()})>1`;
            case 10:
                return `=AND(${cell()}="a",${cell()}<TODAY())`;
            case 11:
                return `=RAND()+${cell()}`;
            case 12:
                return `=NOW()+ROW()*COLUMN()`;
            case 13:
                return `=${range()}*2`;
            case 14:
                return `={1,2;3,4}*${cell()}`;
            case 15:
                return `=${cell()}/0`;
            case 16:
                return `=SUM(OFFSET(${cell()},0,0,${1 + pick(3)},2))`;
            case 17:
                return `=SUM(${cell()}:INDEX(${range()},1,1))`;
            case 18:
                return `='[1]Book'!R1C1+${cell()}`;
            case 19:
                return `=SUM(${cell()}`;
            case 20:
                return `=MAX(IF(${columns()}="",${pick(5)},${columns()}))`;
            case 21:
                return `=ISFORMULA(R${1 + pick(ROWS)}C${1 + pick(COLUMNS)})`;
            case 22:
                return `=SUBTOTAL(9,${range()})`;
            default:
                return `=${cell()}`;
        }
    };
    const literal = (): Literal => [pick(10), pick(10), pick(100) / 4, 'a', '7', true, DIV0][pick(7)];
    return { pick, formula, literal };
}

function randomModel(pick: (n: number) => number, formula: () => string, literal: () => Literal): Model {
    const model: Model = new Map(SHEETS.map((id) => [id, new Map()]));
    for (const id of SHEETS) {
        for (let row = 0; row < ROWS; row += 1) {
            for (let column = 0; column < COLUMNS; column += 1) {
                const kind = pick(3);
                if (kind === 0) model.get(id)?.set(row * 100 + column, { value: literal(), formula: null });
                else if (kind === 1) model.get(id)?.set(row * 100 + column, { value: null, formula: formula() });
            }
        }
    }
    return model;
}

// What a value reads as in a comparison: an error by its text.
function shown(value: unknown): unknown {
    return typeof value === 'object' && value !== null && 'text' in value ? value.text : value;
}

describe('the value law', () => {
    test('an ask gives what the cell computes once the text is written there, on random books', () => {
        let compared = 0;
        let looped = 0;
        for (let seed = 1; seed <= 60; seed += 1) {
            const { pick, formula, literal } = generator(random(seed));
            const model = randomModel(pick, formula, literal);
            const now = 40000 + pick(1000);
            const draw = pick(1000);
            const engine = new Engine(sources(model), now, draw, false);
            engine.recalc(NO_CAP);
            for (let round = 0; round < 30; round += 1) {
                const id = SHEETS[pick(2)];
                const row = pick(ROWS + 2);
                const column = pick(COLUMNS + 2);
                const text = formula();
                const value = engine.compile(id, text)(row, column);
                const copy = new Engine(sources(model), now, draw, false);
                copy.setFormula(id, row, column, text);
                const { loops } = copy.recalc(NO_CAP);
                // Written there, a text that reads its own cell, or one that reads it, is on a loop. Asked whether
                // its own cell holds a formula, it is asked of the cell it does not replace.
                const own = text === `=ISFORMULA(R${row + 1}C${column + 1})`;
                if (own || loops.some((cell) => cell.sheet === id && cell.row === row && cell.column === column)) {
                    looped += 1;
                    continue;
                }
                compared += 1;
                expect([seed, round, text, shown(value)]).toEqual([
                    seed,
                    round,
                    text,
                    shown(copy.valueOf(id, row, column)),
                ]);
            }
            expect(engine.settled()).toBe(true);
        }
        expect(compared).toBeGreaterThan(4 * looped);
    }, 60_000);

    test('a self-reference reads the cell, its value and its formula, as a rule over the cell does', () => {
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'Sheet1',
                    cells: (cell) => {
                        cell(0, 0, 12, null);
                        cell(1, 0, null, '=R[-1]C*2');
                    },
                },
            ],
            0,
            0,
            false,
        );
        engine.recalc(NO_CAP);
        expect(engine.compile('s1', '=RC>10')(0, 0)).toBe(true);
        expect(engine.compile('s1', '=RC>10')(1, 0)).toBe(true);
        expect(engine.compile('s1', '=RC+1')(1, 0)).toBe(25);
        expect(engine.compile('s1', '=ISFORMULA(RC)')(0, 0)).toBe(false);
        expect(engine.compile('s1', '=ISFORMULA(RC)')(1, 0)).toBe(true);
        expect(engine.compile('s1', '=FORMULATEXT(RC)')(1, 0)).toBe('=A1*2');
    });

    test('one stored text reads at each cell from that cell, so a rule is shifted by where it is asked', () => {
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'Sheet1',
                    cells: (cell) => {
                        for (let row = 0; row < 5; row += 1) cell(row, 0, row * 5, null);
                        cell(0, 1, 'x', null);
                    },
                },
            ],
            0,
            0,
            false,
        );
        engine.recalc(NO_CAP);
        const rule = engine.compile('s1', '=AND(RC1>7,R1C2="x")');
        expect([0, 1, 2, 3, 4].map((row) => rule(row, 3))).toEqual([false, false, true, true, true]);
        expect(engine.compile('s1', '=COUNTIF(R1C1:R5C1,RC1)>1')(2, 1)).toBe(false);
        expect(engine.compile('s1', '=ROW()*10+COLUMN()')(3, 2)).toBe(43);
    });

    test('a text that does not parse is #ERROR!, one this build cannot evaluate #REF!, an array its top-left', () => {
        const engine = new Engine([{ id: 's1', name: 'Sheet1', cells: (cell) => cell(0, 0, 3, null) }], 0, 0, false);
        engine.recalc(NO_CAP);
        expect(engine.compile('s1', '=SUM(')(0, 1)).toBe(ERROR);
        expect(engine.compile('s1', "='[1]Book'!R1C1")(0, 1)).toBe(REF);
        expect(engine.compile('s1', "=IFERROR('[1]Book'!R1C1,5)")(0, 1)).toBe(REF);
        expect(engine.compile('s1', '={1,2;3,4}*RC[-1]')(0, 1)).toBe(3);
        expect(engine.compile('s1', '=R5C5')(0, 1)).toBe(null);
        expect(engine.compile('s1', '=INDIRECT({"A1","A2"})')(0, 1)).toBe(CALC);
        expect(engine.compile('s1', "='Sheet1'!R1C1*2")(0, 1)).toBe(6);
        expect(engine.compile('s1', "='Gone'!R1C1")(0, 1)).toBe(REF);
    });

    test('a name bound to an id that makes the text too long to store reads #REF! there, as a cell does', () => {
        const id = 'x'.repeat(64);
        const engine = new Engine(
            [
                { id: 's1', name: 'Sheet1', cells: () => {} },
                { id, name: 'B', cells: (cell) => cell(0, 0, 5, null) },
            ],
            0,
            0,
            false,
        );
        const text = `=IFERROR('B'!R1C1,7)+0${'+1'.repeat((MAX_STORED_LENGTH - 30) / 2)}`;
        engine.setFormula('s1', 0, 0, text);
        engine.recalc(NO_CAP);
        expect(engine.formulaOf('s1', 0, 0)?.startsWith('=IFERROR(#REF!,7)')).toBe(true);
        expect(engine.compile('s1', text)(0, 0)).toBe(engine.valueOf('s1', 0, 0));
        expect(engine.compile('s1', "=IFERROR('B'!R1C1,7)")(0, 0)).toBe(5);
    });

    test('a running total reads the cells as they are after a write no pass followed', () => {
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'Sheet1',
                    cells: (cell) => {
                        for (let row = 0; row < 4; row += 1) cell(row, 0, row + 1, null);
                    },
                },
            ],
            0,
            0,
            false,
        );
        engine.recalc(NO_CAP);
        const total = engine.compile('s1', '=SUM(R1C1:RC1)');
        const totals = () => [0, 1, 2, 3].map((row) => total(row, 1));
        expect(totals()).toEqual([1, 3, 6, 10]);
        engine.setValue('s1', 1, 0, 20);
        expect(totals()).toEqual([1, 21, 24, 28]);
        // A call that went on from what one above it found would carry the sum of the rows as they were.
        expect(total(1, 1)).toBe(21);
        engine.setValue('s1', 0, 0, 100);
        expect(total(3, 1)).toBe(127);
    });

    test('a cell off the grid or a sheet that is not there throws', () => {
        const engine = new Engine([{ id: 's1', name: 'Sheet1', cells: () => {} }], 0, 0, false);
        const one = engine.compile('s1', '=1');
        expect(() => one(-1, 0)).toThrow(RangeError);
        expect(() => one(0, 16_384)).toThrow(RangeError);
        expect(() => engine.compile('s9', '=1')).toThrow('No sheet s9');
    });

    test('the work a formula may do is counted per call', () => {
        const engine = new Engine([{ id: 's1', name: 'Sheet1', cells: (cell) => cell(0, 0, null, '=1') }], 0, 0, false);
        engine.recalc(NO_CAP);
        // Eight million elements: sixteen calls of it would pass what one formula may make.
        const sum = engine.compile('s1', '=SUM(ROW(R1C1:R1048576C1)+COLUMN(R1C1:R1C8))');
        for (let i = 0; i < 20; i += 1) expect(sum(0, 9)).toBe(4_398_088_454_144);
    }, 60_000);

    test('a draw is the one the cell makes, the same on every call', () => {
        const engine = new Engine([{ id: 's1', name: 'Sheet1', cells: () => {} }], 0, 77, false);
        const draws = engine.compile('s1', '=RAND()+RAND()');
        const drawn = draws(4, 2);
        expect(draws(4, 2)).toBe(drawn);
        expect(engine.compile('s1', '=RAND()+RAND()')(4, 2)).toBe(drawn);
        engine.setFormula('s1', 4, 2, '=RAND()+RAND()');
        engine.recalc(NO_CAP);
        expect(engine.valueOf('s1', 4, 2)).toBe(drawn);
        expect(draws(5, 2)).not.toBe(drawn);
    });
});

describe('compiled once, asked per cell', () => {
    test('one compile asked at every cell gives what a compile per cell gives, on random books', () => {
        let asked = 0;
        for (let seed = 1; seed <= 30; seed += 1) {
            const { pick, formula, literal } = generator(random(seed));
            const engine = new Engine(sources(randomModel(pick, formula, literal)), 40000, pick(1000), false);
            engine.recalc(NO_CAP);
            for (let round = 0; round < 10; round += 1) {
                const id = SHEETS[pick(2)];
                const text = formula();
                const rule = engine.compile(id, text);
                for (let row = 0; row < ROWS; row += 1) {
                    for (let column = 0; column < COLUMNS; column += 1) {
                        asked += 1;
                        expect([seed, text, row, column, shown(rule(row, column))]).toEqual([
                            seed,
                            text,
                            row,
                            column,
                            shown(engine.compile(id, text)(row, column)),
                        ]);
                    }
                }
            }
        }
        expect(asked).toBe(30 * 10 * ROWS * COLUMNS);
    }, 60_000);

    test('a compiled text reads the value a write gives a cell it reads, and what a pass then computes', () => {
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'Sheet1',
                    cells: (cell) => {
                        cell(0, 0, 4, null);
                        cell(1, 0, null, '=R[-1]C*10');
                    },
                },
            ],
            0,
            0,
            false,
        );
        engine.recalc(NO_CAP);
        const rule = engine.compile('s1', '=R1C1+R2C1');
        expect(rule(5, 5)).toBe(44);
        engine.setValue('s1', 0, 0, 6);
        expect(rule(5, 5)).toBe(46);
        engine.recalc(NO_CAP);
        expect(rule(5, 5)).toBe(66);
        engine.clear('s1', 0, 0);
        engine.recalc(NO_CAP);
        expect(rule(5, 5)).toBe(0);
    });

    test('a compiled text stays true through a rename, a line edit, a move and a removed sheet it reads', () => {
        const sheet = (id: string, value: number) => ({
            id,
            name: `Name ${id}`,
            cells: (cell: Parameters<SheetSource['cells']>[0]) => cell(0, 0, value, null),
        });
        const engine = new Engine([sheet('s1', 1), sheet('s2', 2)], 0, 0, false);
        engine.recalc(NO_CAP);
        const text = "=RC[-1]+'Name s2'!R1C1*10";
        const rule = engine.compile('s1', text);
        const fresh = (row: number, column: number) => engine.compile('s1', text)(row, column);
        expect(rule(0, 1)).toBe(21);
        engine.renameSheet('s2', 'Other');
        engine.recalc(NO_CAP);
        expect(rule(0, 1)).toBe(21);
        // Typed with the name it had, the text now names no sheet, as a cell typed with it would.
        expect(fresh(0, 1)).toBe(REF);
        engine.editLines({ sheet: 's1', rows: true, insert: true, spans: [[0, 0]] });
        engine.moveCells({
            fromSheet: 's1',
            toSheet: 's1',
            row: 1,
            column: 0,
            rows: 1,
            columns: 1,
            toRow: 3,
            toColumn: 0,
        });
        engine.recalc(NO_CAP);
        expect([rule(1, 1), rule(3, 1), rule(4, 1)]).toEqual([20, 21, 20]);
        engine.removeSheet('s2');
        engine.recalc(NO_CAP);
        expect(rule(3, 1)).toBe(REF);
        engine.addSheet(sheet('s2', 5), 1);
        engine.recalc(NO_CAP);
        expect(rule(3, 1)).toBe(51);
    });

    test('an ask on a sheet that was removed throws, and reads the sheet that comes back under its id', () => {
        const engine = new Engine(
            [
                { id: 's1', name: 'Sheet1', cells: () => {} },
                { id: 's2', name: 'Sheet2', cells: (cell) => cell(0, 0, 3, null) },
            ],
            0,
            0,
            false,
        );
        engine.recalc(NO_CAP);
        const rule = engine.compile('s2', '=R1C1*2');
        expect(rule(4, 4)).toBe(6);
        engine.removeSheet('s2');
        expect(() => rule(4, 4)).toThrow('No sheet s2');
        engine.addSheet({ id: 's2', name: 'Sheet2', cells: (cell) => cell(0, 0, 8, null) }, 1);
        engine.recalc(NO_CAP);
        expect(rule(4, 4)).toBe(16);
    });

    test('a text typed with a name no sheet has reads the sheet that takes the name, added or renamed', () => {
        const engine = new Engine([{ id: 's1', name: 'Sheet1', cells: () => {} }], 0, 0, false);
        const later = engine.compile('s1', "='Later'!R1C1+1");
        const renamed = engine.compile('s1', '=SUM(Renamed!R1C1:R2C1)');
        expect([later(0, 0), renamed(0, 0)]).toEqual([REF, REF]);
        engine.addSheet({ id: 's2', name: 'later', cells: (cell) => cell(0, 0, 41, null) }, 1);
        engine.addSheet({ id: 's3', name: 'Other', cells: (cell) => cell(1, 0, 6, null) }, 2);
        engine.recalc(NO_CAP);
        expect([later(0, 0), renamed(0, 0)]).toEqual([42, REF]);
        engine.renameSheet('s3', 'Renamed');
        engine.recalc(NO_CAP);
        expect([later(0, 0), renamed(0, 0)]).toEqual([42, 6]);
        // Looked up at each ask, the name follows the sheet that has it, where a cell keeps the sheet it was bound to.
        engine.renameSheet('s3', 'Moved');
        engine.addSheet({ id: 's4', name: 'Renamed', cells: (cell) => cell(0, 0, 2, null) }, 3);
        engine.recalc(NO_CAP);
        expect(renamed(0, 0)).toBe(2);
        engine.removeSheet('s2');
        expect(later(0, 0)).toBe(REF);
    });
});

describe('nothing is computed or stored', () => {
    test('a cell still to be computed reads the value it holds and stays to be computed', () => {
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'Sheet1',
                    cells: (cell) => {
                        cell(0, 0, 4, null);
                        cell(0, 1, 9, '=RC[-1]*2');
                        cell(0, 2, null, '=SUM(RC[-2]:RC[-1])');
                    },
                },
            ],
            0,
            0,
            false,
        );
        expect(engine.compile('s1', '=R1C2+1')(5, 5)).toBe(10);
        expect(engine.compile('s1', '=SUM(R1C1:R1C3)')(5, 5)).toBe(13);
        expect([engine.isPending('s1', 0, 1), engine.isPending('s1', 0, 2), engine.settled()]).toEqual([
            true,
            true,
            false,
        ]);
        engine.recalc(NO_CAP);
        expect(engine.compile('s1', '=SUM(R1C1:R1C3)')(5, 5)).toBe(24);
    });

    test('a hundred thousand texts leave the tables, the cells and the next pass as they were', () => {
        const cells = (cell: Parameters<SheetSource['cells']>[0]) => {
            for (let row = 0; row < 50; row += 1) {
                cell(row, 0, row, null);
                cell(row, 1, `t${row % 7}`, null);
                cell(row, 2, null, '=RC[-2]*2');
                cell(row, 3, null, '=SUM(OFFSET(R1C1,0,0,RC1+1,1))');
            }
        };
        const build = () => {
            const workbook = new Workbook([{ id: 's1', name: 'Sheet1', cells }], false);
            const recalc = new Recalc(workbook, FUNCTIONS, 45000, 3, false);
            recalc.pass(NO_CAP, null);
            return { workbook, recalc, sheet: workbook.sheets[0] };
        };
        const planes = (workbook: Workbook) =>
            workbook.sheets[0].columns.map((column) => [
                Array.from(column.kind.subarray(0, column.length)),
                Array.from(column.shape.subarray(0, column.length)),
                Array.from({ length: column.length }, (_, row) => shown(workbook.value(column, row))),
            ]);
        const tables = (workbook: Workbook) => [
            workbook.shapes.size,
            workbook.shapes.facts.length,
            workbook.strings.size,
            workbook.strings.weight,
            workbook.sheets[0].pending,
        ];
        const used = build();
        const twin = build();
        const before = { planes: planes(used.workbook), tables: tables(used.workbook) };
        for (let i = 0; i < 100_000; i += 1) {
            const text = `=IF(RC1>${i},"long text ${i}"&RC2,SUM(OFFSET(R1C1,0,0,${1 + (i % 9)},1))+RAND()+NOW()+${i})`;
            used.recalc.compile(text)(used.sheet, i % 50, 4);
        }
        expect({ planes: planes(used.workbook), tables: tables(used.workbook) }).toEqual(before);
        expect(used.recalc.settled()).toBe(true);
        expect(used.recalc.pass(NO_CAP, null)).toEqual({ loops: [], stopped: false, changed: [] });
        // The same writes and edit meet both alike: no record or mark of the texts is left to follow.
        for (const { recalc, sheet } of [used, twin]) {
            recalc.setValue(sheet, 3, 0, 40);
            recalc.edit({
                kind: ChangeKind.Lines,
                edit: sheetEdit({ insert: true, spans: [[1, 2]], sheet: 's1', rows: true }),
            });
            recalc.setValue(sheet, 0, 0, 7);
        }
        expect(used.recalc.pass(NO_CAP, null)).toEqual(twin.recalc.pass(NO_CAP, null));
        expect(planes(used.workbook)).toEqual(planes(twin.workbook));
    }, 120_000);
});
