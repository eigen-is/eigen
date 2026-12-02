// The state of one spreadsheet document on one host, such as an editor's worker or the server: the formula engine,
// which keeps the cells' values and formulas, and the dress, which is everything else its sheets hold. It is built
// from a decoded snapshot and walks back to one, so equal documents give equal snapshots once computed, whatever
// their history. It weighs what the limits count, and tells the engine which rows a sheet hides and filters.

import type { EditResult, Literal, SheetSource } from '@workspace/formula';
import { Engine } from '@workspace/formula';
import { GRID_COLUMNS } from '@workspace/formula/text';
import { compareRules } from '@workspace/lib/sheets';
import type { BookContent } from '@workspace/lib/sheets/book-codec';
import type { WorkbookWeight } from '@workspace/lib/sheets/limits';
import { fits, MIDWAY } from '@workspace/lib/sheets/limits';
import type { CellContent, CellRun, RunCell, SheetContent } from '@workspace/lib/sheets/ops';
import { pushCell, runCell } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import type { BookSheet } from './dress';
import { Dress } from './dress';
import type { Extra, Extras } from './extras';
import { contentOf, literalOf } from './extras';
import { joinedSpans } from './line-runs';
import { ColumnSweep } from './rect-index';

export class Workbook extends Dress {
    public readonly engine: Engine;
    // The generation: it rises only when the document is replaced whole, never with an edit.
    public readonly g: number;
    // The clock of the last batch that landed, or of the snapshot: its author's time and the seed of its draws.
    private now: number;
    private seed: number;

    // Loads a snapshot, weighing the bands as rebuilt, the extras as held and the cells as listed before the engine
    // allocates, and the host's text once it holds them: a document over a limit throws its refusal.
    public constructor({ g, now, seed, computed, formulas, sheets }: Readonly<BookContent>) {
        const ordered = sheets.toSorted((a, b) => compareRules(a.fields.order, a.id, b.fields.order, b.id));
        super(ordered);
        let slots = 0;
        for (const sheet of ordered) slots += slotsOf(sheet);
        const refusal = fits({ slots, text: 0, ...this.held, records: this.records.weight(), sheets: ordered.length });
        if (refusal) throw new Refusal(refusal);

        // The rows a sheet hides and filters come with its cells, as the values of a computed load were computed
        // with them.
        const sources = ordered.map((sheet) => ({ ...sourceOf(sheet, formulas), ...this.rowsOut(sheet.id) }));
        this.engine = new Engine(sources, now, seed, computed);
        // The host's text is weighed here, as only the engine knows which formulas keep their value.
        const text = fits(this.weight());
        if (text) throw new Refusal(text);
        this.g = g;
        this.now = now;
        this.seed = seed;
    }

    // The document as a snapshot holds it. It says it is computed exactly when the engine's values are those of a
    // finished pass, so a host writes what this gives and a snapshot cannot say more than is true.
    public content(): BookContent {
        const texts = new Map<string, number>();
        const sheets = [...this.parts].map(([id, sheet]) => this.sheetContent(id, sheet, texts));
        const { g, now, seed } = this;
        return { g, now, seed, computed: this.engine.settled(), formulas: [...texts.keys()], sheets };
    }

    // One sheet whole, as the snapshot lists it and a `sheet` op adds it, each formula's text listed among `texts`. Its
    // runs are the longest, so equal sheets give equal runs whatever runs they were given.
    public sheetContent(
        id: string,
        { bands, rows, columns, extras }: BookSheet,
        texts: Map<string, number>,
    ): SheetContent {
        const cells: CellRun[] = [];
        this.cellsIn(id, extras, new ColumnSweep([WHOLE_GRID]), (row, column, value, formula, extra) => {
            const cell = contentOf(value, formula, true, extra);
            if (cell) pushCell(cells, row, column, runCell(cell, texts));
        });
        const look = bands.content();
        return {
            id,
            fields: this.records.fields(id),
            cells,
            looks: look.looks.map((at) => this.looks.look(at)),
            bands: look.bands,
            rows: rows.content(),
            columns: columns.content(),
            records: this.records.content(id),
        };
    }

    // Tells `visit` what each cell the sweep's rectangles cover holds, in column order, with its rectangle's place in
    // the list: the engine's cells joined with the extras, a cell with only a link or a mark among them.
    public cellsIn(
        sheet: string,
        extras: Extras,
        sweep: ColumnSweep,
        visit: (
            row: number,
            column: number,
            value: Literal | null,
            formula: string | null,
            extra: Extra | undefined,
            at: number,
        ) => void,
    ): void {
        const { rects, live } = sweep;
        if (rects.length === 0) return;
        const { engine } = this;
        const marks: [row: number, column: number, extra: Extra, at: number][] = [];
        extras.within(sweep, (...mark) => marks.push(mark));
        let mark = 0;
        // The rectangle the engine reads now.
        let block = 0;
        const before = (row: number, column: number) => {
            for (; mark < marks.length; mark += 1) {
                const [r, c, extra, at] = marks[mark];
                if (c > column || (c === column && r >= row)) break;
                visit(r, c, null, null, extra, at);
            }
        };
        const cell = (row: number, column: number, value: Literal | null, formula: string | null) => {
            before(row, column);
            const here = marks[mark]?.[0] === row && marks[mark][1] === column;
            visit(row, column, value, formula, here ? marks[mark][2] : undefined, block);
            if (here) mark += 1;
        };
        const lastColumn = engine.lastColumn(sheet);
        sweep.pass((left, right) => {
            for (let column = left; column <= Math.min(right, lastColumn); column += 1) {
                // The rectangles that start past the column's last cell hold nothing of the engine's.
                const end = sweep.after(engine.columnLength(sheet, column) - 1);
                for (let at = 0; at < end; at += 1) {
                    block = live[at];
                    const [top, , bottom] = rects[block];
                    engine.cells(sheet, cell, top, column, bottom, column);
                }
            }
        });
        before(0, GRID_COLUMNS);
    }

    // A formula rule's stored key at `sheet`, compiled once. An ask is its value as if it sat in the asked cell, its
    // relative references reading from there.
    public ask(sheet: string, key: string): (row: number, column: number) => Literal | null {
        return this.sheets.has(sheet) ? this.engine.compile(sheet, key) : () => null;
    }

    // Adds sheets as the load builds them, after the last tab until orderSheets places them, each one's result, the
    // formulas its name bound, pushed to `results` as the engine takes it. `checked`, their parts and cells are weighed
    // before the engine takes any. A refusal leaves no part, and the sheets the engine took before it, which the
    // caller takes back with their results.
    public addSheets(sheets: readonly SheetContent[], texts: string[], checked: boolean, results: EditResult[]): void {
        const parts: BookSheet[] = [];
        try {
            let slots = 0;
            for (const sheet of sheets) {
                // An id names one record of its type in the whole book.
                if (this.records.inUse(sheet.records)) throw new Refusal('id-in-use');
                parts.push(this.partsOf(sheet));
                slots += slotsOf(sheet);
            }
            const over = checked ? this.over({ slots }) : null;
            if (over) throw new Refusal(over);
            this.engine.addSheets(
                sheets.map((sheet) => sourceOf(sheet, texts)),
                this.parts.size,
                results,
            );
            for (const [at, sheet] of sheets.entries()) this.parts.set(sheet.id, parts[at]);
        } catch (error) {
            for (const [at, part] of parts.entries()) this.forget(sheets[at].id, part);
            throw error;
        }
    }

    // The engine reads a sheet by its place, so it moves each sheet the dress moves, in turn.
    public override orderSheets(moved: ReadonlySet<string>): [id: string, place: number][] {
        const moves = super.orderSheets(moved);
        for (const [id, place] of moves) this.engine.moveSheet(id, place);
        return moves;
    }

    // Its looks stay in the table until the next sweep.
    public removeSheet(id: string): void {
        this.engine.removeSheet(id);
        const part = this.parts.get(id);
        if (part) this.forget(id, part);
        this.parts.delete(id);
    }

    // Takes the sheet's records and what its parts weigh out of the book: it leaves the workbook, or never entered it.
    private forget(id: string, { bands, extras }: BookSheet): void {
        this.records.remove(id);
        const looks = bands.weight();
        this.held.runs -= looks.runs;
        this.held.bands -= looks.bands;
        this.held.extras -= extras.weight();
    }

    // The clock the book has now, which a host that takes batches back sets again.
    public clock(): { now: number; seed: number } {
        return { now: this.now, seed: this.seed };
    }

    // The clock of a batch, which the host hands over once the batch's ops are applied: a refused batch throws
    // before that, so it leaves the clock of the batch before it.
    public setClock(now: number, seed: number): void {
        this.engine.setClock(now, seed);
        this.now = now;
        this.seed = seed;
    }

    // Says to the engine the rows every sheet hides and filters now. It moves none with an edit and takes an added
    // sheet with none, so the frame calls this at the end of a batch that can have changed them.
    public setRowsOut(): void {
        for (const id of this.parts.keys()) {
            const { hidden, filtered } = this.rowsOut(id);
            this.engine.setRowsOut(id, hidden, filtered);
        }
    }

    // What the limits count: the engine's slots and the host's text, the runs, bands and extras of every sheet, its
    // records, the sheets. The text a pass computed is left out: it depends on when a reader computed, and whether a
    // batch lands may not.
    public weight(): WorkbookWeight {
        const { engine, held, records, parts } = this;
        return {
            slots: engine.slots(),
            text: engine.hostText(),
            ...held,
            records: records.weight(),
            sheets: parts.size,
        };
    }

    // The limit the workbook would be over inside a batch, where each holds `MIDWAY` times, with this much more, or
    // null. Records are weighed at the end of a batch only, and the frame counts the sheets before its first op.
    public over({
        slots = 0,
        runs = 0,
        bands = 0,
        extras = 0,
        text = 0,
    }: Partial<WorkbookWeight> = {}): RefusalKey | null {
        const { held, engine } = this;
        const more = { runs: held.runs + runs, bands: held.bands + bands, extras: held.extras + extras };
        const cells = { slots: engine.slots() + slots, text: engine.hostText() + text, records: 0, sheets: 0 };
        return fits({ ...cells, ...more }, MIDWAY);
    }

    // The rows SUBTOTAL and AGGREGATE leave out, as the engine takes them: those hidden and those the filter leaves
    // out. While the filter leaves one out, Excel counts every hidden row as filtered too; no hidden column matters.
    private rowsOut(sheet: string): { hidden: number[]; filtered: number[] } {
        const hidden = (this.parts.get(sheet)?.rows.content() ?? []).flatMap(([span, attrs]) =>
            attrs.hidden ? [span] : [],
        );
        const filtered = [...this.records.records(sheet, 'filterColumn').values()].flatMap((column) => column.rows);
        if (filtered.length > 0) filtered.push(...hidden);
        return { hidden: joinedSpans(hidden).flat(), filtered: joinedSpans(filtered).flat() };
    }
}

// A cell with a value, a formula or a rich text is the engine's; one with only a link or a mark is not.
export function reachesEngine(cell: RunCell | CellContent<string | number>): boolean {
    if (typeof cell !== 'object' || Array.isArray(cell)) return true;
    return cell.v !== undefined || cell.f !== undefined || cell.s !== undefined;
}

// The slots the engine gives a sheet's cells: runs come in column order, and a column is as long as the last of its
// cells that reaches the engine.
function slotsOf({ cells }: SheetContent): number {
    let slots = 0;
    let column = -1;
    let length = 0;
    for (const run of cells) {
        if (run[0] !== column) {
            slots += length;
            length = 0;
            column = run[0];
        }
        let at = run.length - 1;
        while (at >= 2 && !reachesEngine(run[at])) at -= 1;
        if (at >= 2) length = run[1] + at - 1;
    }
    return slots + length;
}

// A sheet's cells as the engine reads them, straight off its runs: only a value, a formula or a rich text reaches it.
function sourceOf({ id, fields, cells }: SheetContent, texts: readonly string[]): SheetSource {
    return {
        id,
        name: fields.name,
        cells: (cell) => {
            for (const run of cells) {
                const column = run[0];
                for (let at = 2; at < run.length; at += 1) {
                    const held = run[at];
                    const row = run[1] + at - 2;
                    if (typeof held !== 'object') cell(row, column, held, null);
                    else if (Array.isArray(held))
                        cell(row, column, literalOf({ v: held[1], e: held[2] }), texts[held[0]]);
                    else if (reachesEngine(held))
                        cell(row, column, literalOf(held), held.f === undefined ? null : texts[held.f]);
                }
            }
        },
    };
}
