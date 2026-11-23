import { describe, expect, test } from 'bun:test';
import { FUNCTIONS } from '../../functions/library';
import type { LineEdit } from '../../index';
import { Engine } from '../../index';
import { Recalc } from '../../recalc/recalc';
import { SETTLED } from '../../store/column';
import type { Literal, SheetSource } from '../../store/workbook';
import { ChangeKind, Workbook } from '../../store/workbook';
import { sheetEdit } from '../../text';
import { oneSpan } from '../edit/support';
import { random } from '../store/support';

// The law of a capped pass: a pass goes on below the row each column says no row above is pending, so whatever
// makes a row pending must keep that row at or below it. After every write, fill, clear, line edit, move, sheet
// edit, clock, change of the rows left out, ask and capped pass of random size, no pending row lies above its
// column's bound; and the workbook settled in such passes holds what one settled in uncapped passes holds.

const NO_CAP = Number.POSITIVE_INFINITY;
const CAPS = [1, 3, 17, 200];
const ROWS = 24;
const COLUMNS = 5;
const FORMULAS = [
    '=R[-1]C+1',
    '=SUM(R1C:R[-1]C)+1',
    '=RC[-1]*2',
    '=R[1]C+1',
    '=[s2]!RC+1',
    '=OFFSET(R1C1,2,1)+R[-1]C',
    '=RAND()',
    '=NOW()+R[-1]C',
    '=SUBTOTAL(109,R1C1:R20C3)',
    '=SUM(C[1])',
    '=COUNT(R[-3]C:R[3]C[1])',
];

// Both sides take the same writes and edits: one the recalc itself, whose columns the law reads, settled in
// capped passes, and an engine settled in uncapped ones.
function runLaw(seed: number, steps: number) {
    const next = random(seed);
    const pick = (n: number) => Math.floor(next() * n);
    const literal = (): Literal => [1, 2, 3, 2.5, 'x', true][pick(6)];
    const content = (id: string): SheetSource => ({
        id,
        name: id,
        cells: (cell) => {
            for (let i = 0; i < 30; i += 1) {
                const formula = pick(3) === 0 ? null : FORMULAS[pick(FORMULAS.length)];
                cell(pick(ROWS), pick(COLUMNS), formula === null ? literal() : null, formula);
            }
        },
    });
    // A source reports each cell once: the generator is run once and replayed for both sides.
    const once = (source: SheetSource): SheetSource => {
        const cells: [number, number, Literal | null, string | null][] = [];
        const seen = new Set<number>();
        source.cells((row, column, value, formula) => {
            if (seen.has(row * 100 + column)) return;
            seen.add(row * 100 + column);
            cells.push([row, column, value, formula]);
        });
        return {
            ...source,
            cells: (cell) => {
                for (const args of cells) cell(...args);
            },
        };
    };
    const initial = ['s1', 's2', 's3'].map((id) => once(content(id)));
    const workbook = new Workbook(initial, false);
    const recalc = new Recalc(workbook, FUNCTIONS, 45000, 1, false);
    const engine = new Engine(initial, 45000, 1, false);
    const ids = ['s1', 's2', 's3'];
    let made = 3;
    let now = 45000;
    const counts = { checked: 0, stopped: 0, compared: 0 };

    const bounded = (what: string) => {
        for (const sheet of workbook.sheets) {
            sheet.columns.forEach((column, c) => {
                let first = 0;
                while (first < column.length && column.kind[first] <= SETTLED) first += 1;
                if (first === column.length) return;
                const where = `seed ${seed}, after ${what}: ${sheet.id} column ${c} is pending from row ${first}`;
                expect({ where, above: first >= column.settledAbove }).toEqual({ where, above: true });
            });
        }
        counts.checked += 1;
    };
    const shown = (value: unknown) =>
        typeof value === 'object' && value !== null && 'text' in value ? value.text : value;
    const settle = () => {
        const cap = CAPS[pick(CAPS.length)];
        while (recalc.pass(cap).stopped) {
            counts.stopped += 1;
            bounded(`a pass of ${cap}`);
        }
        bounded('the last pass');
        engine.recalc(NO_CAP);
        for (const id of ids) {
            const sheet = workbook.known(id);
            for (let row = 0; row < ROWS + 4; row += 1) {
                for (let c = 0; c < COLUMNS + 3; c += 1) {
                    const column = sheet.columns[c];
                    const capped = column === undefined ? null : workbook.value(column, row);
                    expect(`${id} ${row},${c} ${shown(capped)}`).toBe(
                        `${id} ${row},${c} ${shown(engine.valueOf(id, row, c))}`,
                    );
                }
            }
        }
        counts.compared += 1;
    };

    for (let step = 0; step < steps; step += 1) {
        const id = ids[pick(ids.length)];
        const sheet = workbook.known(id);
        const row = pick(ROWS);
        const c = pick(COLUMNS);
        const drawn = pick(14);
        let what = '';
        if (drawn === 0) {
            const value = literal();
            recalc.setValue(sheet, row, c, value);
            engine.setValue(id, row, c, value);
            what = 'a value';
        } else if (drawn === 1) {
            const text = FORMULAS[pick(FORMULAS.length)];
            const bottom = Math.min(ROWS, row + pick(6));
            const right = Math.min(COLUMNS, c + pick(2));
            recalc.fillFormula(sheet, row, c, bottom, right, text, null);
            engine.fillFormula(id, row, c, bottom, right, text);
            what = `a fill of ${text}`;
        } else if (drawn === 2) {
            recalc.clear(sheet, row, c);
            engine.clear(id, row, c);
            what = 'a clear';
        } else if (drawn === 3) {
            const edit: LineEdit = {
                insert: pick(2) === 0,
                spans: oneSpan(pick(ROWS), 1 + pick(3)),
                sheet: id,
                rows: pick(4) > 0,
            };
            recalc.edit({ kind: ChangeKind.Lines, edit: sheetEdit(edit) });
            engine.editLines(edit);
            what = `a line edit ${JSON.stringify(edit)}`;
        } else if (drawn === 4) {
            const move = {
                fromSheet: id,
                row,
                column: c,
                rows: 1 + pick(8),
                columns: 1 + pick(2),
                toSheet: ids[pick(ids.length)],
                toRow: pick(ROWS),
                toColumn: pick(COLUMNS),
            };
            recalc.edit({ kind: ChangeKind.Move, move });
            engine.moveCells(move);
            what = `a move ${JSON.stringify(move)}`;
        } else if (drawn === 5) {
            made += 1;
            const added = once(content(`s${made}`));
            const place = pick(ids.length + 1);
            recalc.addSheet(workbook.read(added, false), place);
            engine.addSheet(added, place);
            ids.push(added.id);
            what = 'an added sheet';
        } else if (drawn === 6 && ids.length > 1) {
            recalc.edit({ kind: ChangeKind.RemoveSheet, sheet: id });
            engine.removeSheet(id);
            ids.splice(ids.indexOf(id), 1);
            what = 'a removed sheet';
        } else if (drawn === 7) {
            made += 1;
            recalc.edit({ kind: ChangeKind.RenameSheet, sheet: id, name: `n${made}` });
            engine.renameSheet(id, `n${made}`);
            const place = pick(ids.length);
            recalc.edit({ kind: ChangeKind.MoveSheet, sheet: id, place });
            engine.moveSheet(id, place);
            what = 'a renamed and moved sheet';
        } else if (drawn === 8) {
            now += 1;
            recalc.setClock(now, step);
            engine.setClock(now, step);
            what = 'a clock';
        } else if (drawn === 9) {
            const first = pick(ROWS);
            const filtered = pick(2) === 0 ? [] : [first, first + pick(4)];
            recalc.setRowsOut(sheet, [], filtered);
            engine.setRowsOut(id, [], filtered);
            what = 'rows left out';
        } else if (drawn === 10) {
            recalc.compile(FORMULAS[pick(FORMULAS.length)])(sheet, row, c);
            what = 'an ask';
        } else if (drawn < 13) {
            const cap = CAPS[pick(CAPS.length)];
            if (recalc.pass(cap).stopped) counts.stopped += 1;
            what = `a pass of ${cap}`;
        } else {
            settle();
            what = 'a settle';
        }
        bounded(what);
    }
    settle();
    return counts;
}

describe('a capped pass goes on below what is settled', () => {
    test('no pending row lies above its column bound, and capped passes settle to what uncapped ones do', () => {
        const totals = { checked: 0, stopped: 0, compared: 0 };
        for (let seed = 1; seed <= 60; seed += 1) {
            const counts = runLaw(seed, 120);
            totals.checked += counts.checked;
            totals.stopped += counts.stopped;
            totals.compared += counts.compared;
        }
        console.log(JSON.stringify(totals));
        expect(totals.stopped).toBeGreaterThan(4000);
        expect(totals.compared).toBeGreaterThan(400);
    }, 120_000);

    test('a capped pass leaves each bound at the first formula it left, so the next starts there', () => {
        const total = (cell: (row: number, column: number, value: Literal | null, formula: string | null) => void) => {
            cell(0, 0, 1, null);
            for (let row = 1; row < 1000; row += 1) cell(row, 0, null, '=R[-1]C+1');
        };
        const workbook = new Workbook([{ id: 's1', name: 's1', cells: total }], false);
        const recalc = new Recalc(workbook, FUNCTIONS, 0, 0, false);
        const [column] = workbook.sheets[0].columns;
        const left = () => column.kind.findIndex((kind) => kind > SETTLED);
        const bounds: number[] = [];
        while (recalc.pass(300).stopped) bounds.push(left(), column.settledAbove);
        expect(bounds).toEqual([301, 301, 601, 601, 901, 901]);
        expect(left()).toBe(-1);
    });
});
