// What a workbook's sheets wear beside their cells' values: one table of looks, one store of every sheet's records,
// and per sheet the bands that say which look a cell wears, the keys of its rows and columns and what its cells hold
// beyond a value. The workbook that holds the formula engine is one, and an editor's painting thread keeps a second
// with no engine: the thread that holds the workbook posts each part it changed, whole, and the copy takes it as it
// is, so a reader of either reads the same sheets.

import { compareRules } from '@workspace/lib/sheets';
import type { BookContent } from '@workspace/lib/sheets/book-codec';
import type { WorkbookWeight } from '@workspace/lib/sheets/limits';
import type { CellAttrs, Placed, SheetContent, SheetFields } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import { generateKeyBetween } from '@workspace/lib/vector';
import { Bands } from './bands';
import type { Extra } from './extras';
import { Extras } from './extras';
import { LineRuns } from './line-runs';
import { LookTable } from './look-table';
import { BookRecords, repeats } from './records';
import type { ChangedCells } from './value-view';

// The parts of one sheet; its fields and records are the record store's. Each part takes a line op as the op's one
// map and a move itself, called on the part a block lands on.
export type BookSheet = {
    readonly bands: Bands;
    readonly rows: LineRuns;
    readonly columns: LineRuns;
    readonly extras: Extras;
};

// The parts of a sheet as one thread posts them to another, each whole, and a part left out stays as it was. The
// bands are flat, as a snapshot lists them, with the looks they name by index.
type SheetDress = {
    id: string;
    records?: { fields: SheetFields; records: SheetContent['records'] };
    bands?: { looks: CellAttrs[]; flat: Int32Array };
    rows?: SheetContent['rows'];
    columns?: SheetContent['columns'];
    extras?: Placed<Extra>[];
};

export type DressPart = Exclude<keyof SheetDress, 'id'>;
export const DRESS_PARTS: readonly DressPart[] = ['records', 'bands', 'rows', 'columns', 'extras'];

// `order` names every sheet in tab order: a sheet it leaves out is gone, and a new one comes with all its parts.
export type DressPost = { order: string[]; sheets: SheetDress[] };

// What a post changed: the cells that look different, and whether a line did.
type DressChange = { cells: ChangedCells; lines: boolean };

// A look table that holds fewer looks is not swept: the looks no cell wears then cost next to nothing.
const LOOK_SWEEP_FLOOR = 64;

// The id of the blank book's one sheet, which a document's first edits name.
export const BLANK_SHEET_ID = 'sheet-1';

// The one empty sheet of a document with no snapshot yet, which an editor also shows until its document has loaded.
export function blankSheet(): BookContent['sheets'][number] {
    const fields = { name: 'Sheet1', order: generateKeyBetween(null, null) };
    return { id: BLANK_SHEET_ID, fields, cells: [], looks: [], bands: [], rows: [], columns: [], records: {} };
}

export class Dress {
    // A look id is this table's, so it means the same look on every sheet, until the next sweep.
    public readonly looks = new LookTable();
    public readonly records = new BookRecords();
    // In tab order, so every reader walks the sheets in one order whatever their history.
    protected parts = new Map<string, BookSheet>();
    // What the limit on formats counts over every sheet: the bands and the extras add to it wherever they write.
    protected readonly held = { runs: 0, bands: 0, extras: 0 };
    // How many looks the table held after its last sweep.
    private swept = 0;

    // The sheets of a snapshot in tab order. A cell's `spill` mark is dropped, as a band said twice is. It ends with
    // a sweep, so the table counts the looks in use.
    public constructor(sheets: readonly SheetContent[]) {
        for (const sheet of sheets) this.parts.set(sheet.id, this.partsOf(sheet));
        this.sweep();
    }

    public get sheets(): ReadonlyMap<string, BookSheet> {
        return this.parts;
    }

    // What the limits count of the dress: its formats, the most records of one type on a sheet, and the sheets.
    public weight(): Omit<WorkbookWeight, 'slots' | 'text'> {
        return { ...this.held, records: this.records.weight(), sheets: this.parts.size };
    }

    // The named parts of a sheet as they are now, for a post.
    public worn(id: string, parts: readonly DressPart[]): SheetDress {
        const sheet = this.parts.get(id);
        if (!sheet) throw new Error(`No sheet ${id}`);
        const dress: SheetDress = { id };
        for (const part of parts) {
            if (part === 'records')
                dress.records = { fields: this.records.fields(id), records: this.records.content(id) };
            else if (part === 'bands') {
                const { looks, bands } = sheet.bands.content();
                dress.bands = { looks: looks.map((at) => this.looks.look(at)), flat: Int32Array.from(bands) };
            } else if (part === 'extras') dress.extras = sheet.extras.cells(WHOLE_GRID);
            else dress[part] = sheet[part].content();
        }
        return dress;
    }

    // Puts these sheets where their order says among the tabs, once a batch has set orders and added sheets, and
    // answers each move in turn. The other sheets kept their order, so each goes right after the one before it.
    public orderSheets(moved: ReadonlySet<string>): [id: string, place: number][] {
        const order = (id: string) => this.records.fields(id).order;
        const sorted = [...this.parts.keys()].sort((a, b) => compareRules(order(a), a, order(b), b));
        const moves: [id: string, place: number][] = [];
        for (const [at, id] of sorted.entries()) {
            const part = this.parts.get(id);
            if (!part || !moved.has(id)) continue;
            const others = [...this.parts].filter(([other]) => other !== id);
            const place = at === 0 ? 0 : others.findIndex(([other]) => other === sorted[at - 1]) + 1;
            if ([...this.parts.keys()].indexOf(id) === place) continue;
            moves.push([id, place]);
            this.parts = new Map([...others.slice(0, place), [id, part], ...others.slice(place)]);
        }
        return moves;
    }

    // Forgets the looks no cell wears once the table holds twice the looks its last sweep left, renumbering the rest in
    // every sheet's bands: an applier calls it once a batch is done, with no look id in hand.
    public sweepLooks(): void {
        if (this.looks.size > Math.max(LOOK_SWEEP_FLOOR, 2 * this.swept)) this.sweep();
    }

    // A sheet's parts, its looks interned into the table and its bands rebuilt in the one form whatever it said.
    protected partsOf({ id, fields, cells, looks, bands, rows, columns, records }: SheetContent): BookSheet {
        const extras = new Extras(this.held);
        for (const run of cells) {
            for (let at = 2; at < run.length; at += 1) {
                const cell = run[at];
                if (typeof cell !== 'object' || Array.isArray(cell)) continue;
                const { s, link, qp } = cell;
                if (s || link || qp) extras.write(run[1] + at - 2, run[0], { s, link, qp });
            }
        }
        this.records.add(id, fields, records);
        return {
            bands: new Bands(
                bands,
                looks.map((look) => this.looks.intern(look)),
                this.held,
            ),
            rows: new LineRuns(rows),
            columns: new LineRuns(columns),
            extras,
        };
    }

    // Takes the sheet's records and what its parts weigh out of the dress: it leaves, or never entered.
    protected forget(id: string, { bands, extras }: BookSheet): void {
        this.records.remove(id);
        this.drop(bands, extras);
    }

    // Takes what parts weigh out of the count, as they leave the dress.
    protected drop(bands: Bands | undefined, extras: Extras | undefined): void {
        const looks = bands?.weight();
        this.held.runs -= looks?.runs ?? 0;
        this.held.bands -= looks?.bands ?? 0;
        this.held.extras -= extras?.weight() ?? 0;
    }

    private sweep(): void {
        const worn = new Set<number>();
        for (const { bands } of this.parts.values()) {
            for (const id of bands.content().looks) worn.add(id);
        }
        const moved = this.looks.sweep(worn);
        for (const { bands } of this.parts.values()) {
            bands.write([WHOLE_GRID], (id) => moved[id]);
        }
        this.swept = this.looks.size;
    }
}

// The dress of an editor's painting thread, which takes what the thread holding the workbook posts. A workbook has
// no `wear`: a part it took whole would bypass its engine.
export class DressCopy extends Dress {
    // A tab's own new sheet, after the last tab until orderSheets places it.
    public addSheet(sheet: SheetContent): void {
        this.parts.set(sheet.id, this.partsOf(sheet));
    }

    // Takes a post: each part it names replaces the one held, and the sheets stand in its order. Returns what looks
    // different then, which is nothing when the post repeats what the tab wrote ahead of it.
    public wear({ order, sheets }: DressPost): DressChange {
        const { held } = this;
        const cells: ChangedCells[number][] = [];
        let lines = false;
        for (const { id, records, bands, rows, columns, extras } of sheets) {
            const old = this.parts.get(id);
            const recordsChanged = records !== undefined && this.records.wear(id, records.fields, records.records);
            if (old) this.drop(bands && old.bands, extras && old.extras);
            let marks = old?.extras;
            if (extras || !marks) {
                marks = new Extras(held);
                for (const [row, column, extra] of extras ?? []) marks.write(row, column, extra);
            }
            const looks = bands?.looks.map((look) => this.looks.intern(look)) ?? [];
            const part = {
                bands: bands || !old ? new Bands(bands?.flat ?? [], looks, held) : old.bands,
                rows: rows || !old ? new LineRuns(rows ?? []) : old.rows,
                columns: columns || !old ? new LineRuns(columns ?? []) : old.columns,
                extras: marks,
            };
            this.parts.set(id, part);
            lines ||= differ(old?.rows, rows) || differ(old?.columns, columns);
            if (!old || recordsChanged || (extras && !repeats(old.extras.cells(WHOLE_GRID), extras))) {
                cells.push([id, WHOLE_GRID]);
            } else if (bands) {
                for (const rect of part.bands.unlike(old.bands)) cells.push([id, rect]);
            }
        }
        const kept = new Map<string, BookSheet>();
        for (const id of order) {
            const part = this.parts.get(id);
            if (part) kept.set(id, part);
        }
        for (const [id, part] of this.parts) if (!kept.has(id)) this.forget(id, part);
        this.parts = kept;
        this.sweepLooks();
        return { cells, lines };
    }
}

function differ(held: LineRuns | undefined, posted: SheetContent['rows'] | undefined): boolean {
    return posted !== undefined && !repeats(held?.content(), posted);
}
