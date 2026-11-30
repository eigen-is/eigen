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
import { random, spanFault } from '../store/support';

// The law of a capped pass: a pass and the read of an area walk only the spans of rows each column says may hold a
// pending cell, so whatever makes a row pending must put it in one. After every write, fill, clear, line edit, move,
// sheet edit, clock, change of the rows left out, ask and capped pass of random size, every pending row lies in a
// span of its column and the spans are well formed; and the workbook settled in such passes holds what one settled
// in uncapped passes holds.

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
                const fault = spanFault(column);
                if (fault !== null) throw new Error(`seed ${seed}, after ${what}: ${sheet.id} column ${c}: ${fault}`);
                // A walk from the second row of the first span answers the first pending row from there, so a walk
                // that met a row above where it starts fails here rather than hanging the next pass.
                const [first = 0, after = 0] = column['flagged'];
                let row = Math.min(first + 1, after);
                while (row < after && column.kind[row] <= SETTLED) row += 1;
                const found = column.pendingFrom(first + 1, after);
                if (found !== row)
                    throw new Error(`seed ${seed}, after ${what}: column ${c} walks to ${found}, not ${row}`);
            });
        }
        counts.checked += 1;
    };
    const shown = (value: unknown) =>
        typeof value === 'object' && value !== null && 'text' in value ? value.text : value;
    const settle = () => {
        const cap = CAPS[pick(CAPS.length)];
        while (recalc.pass(cap, null).stopped) {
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
            // One span, or two with one to three lines between them.
            const spans: [number, number][] = oneSpan(pick(ROWS), 1 + pick(3));
            if (pick(2) === 0) spans.push(...oneSpan(spans[0][1] + 2 + pick(3), 1 + pick(3)));
            const edit: LineEdit = {
                insert: pick(2) === 0,
                spans,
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
            if (recalc.pass(cap, null).stopped) counts.stopped += 1;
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

describe('a capped pass goes on in the spans that are left', () => {
    test('every pending row lies in a span of its column, and capped passes settle to what uncapped ones do', () => {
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

    test('the read of an area that starts inside a span reads no pending row above it', () => {
        // A1 reads B1, which reads A2:A3: a read from the span's first row would meet A1 and call it a loop.
        const cells = (cell: (row: number, column: number, value: Literal | null, formula: string | null) => void) => {
            cell(0, 0, null, '=RC[1]+1');
            cell(1, 0, 1, null);
            cell(2, 0, null, '=R[-1]C*2');
            cell(0, 1, null, '=SUM(R[1]C[-1]:R[2]C[-1])');
        };
        for (const cap of [...CAPS, NO_CAP]) {
            const engine = new Engine([{ id: 's1', name: 's1', cells }], 0, 0, false);
            while (engine.recalc(cap).stopped);
            expect([cap, engine.valueOf('s1', 0, 0), engine.valueOf('s1', 0, 1)]).toEqual([cap, 4, 3]);
        }
    });

    test('capped passes down a block read few more flags than one pass does, as each goes on where the last stopped', () => {
        const total = (cell: (row: number, column: number, value: Literal | null, formula: string | null) => void) => {
            cell(0, 0, 1, null);
            for (let row = 1; row < 2000; row += 1) cell(row, 0, null, '=R[-1]C+1');
        };
        // The flags the passes read until none stops, counted by a stand-in for the column's `kind` plane.
        const reads = (cap: number) => {
            const workbook = new Workbook([{ id: 's1', name: 's1', cells: total }], false);
            const recalc = new Recalc(workbook, FUNCTIONS, 0, 0, false);
            const [column] = workbook.sheets[0].columns;
            const real = column.kind;
            let count = 0;
            column.kind = new Proxy(real, {
                get(target, key) {
                    if (typeof key === 'string' && key.charCodeAt(0) < 58) count += 1;
                    const value = Reflect.get(target, key, target);
                    return typeof value === 'function' ? value.bind(target) : value;
                },
                set: (target, key, value) => Reflect.set(target, key, value, target),
            });
            let passes = 1;
            while (recalc.pass(cap, null).stopped) passes += 1;
            column.kind = real;
            expect(workbook.value(column, 1999)).toBe(2000);
            expect(column.pendingFrom(0, column.length)).toBe(column.length);
            return { count, passes };
        };
        const one = reads(NO_CAP);
        const capped = reads(16);
        console.log(JSON.stringify({ one, capped }));
        expect(capped.passes).toBe(125);
        expect(capped.count).toBeLessThan(one.count + 2 * 2000 + 16 * capped.passes);
    });
});
