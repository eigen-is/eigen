// The workbooks a test of a reader reads through: each sheet from a short description, built as the book's own content,
// never through an importer. A cell is keyed by its A1 address, and a text that starts with = is typed, stored as the
// engine stores what a person types. Looks are ranges in order, each setting its keys over the ones before. Every
// formula is computed by the engine before the workbook is handed out.

import { parseA1Range, sheetFinder, storedText } from '@workspace/formula/text';
import type {
    CellAttrs,
    CellContent,
    CellRecord,
    InputOp,
    Placed,
    Rect,
    Scalar,
    SheetContent,
    SheetFields,
    SheetOp,
} from '@workspace/lib/sheets/ops';
import { textIndex } from '@workspace/lib/sheets/ops';
import { generateKeyBetween } from '@workspace/lib/vector';
import type { Book } from '../engine/book/handle';
import { cellsOf } from '../engine/book/handle';
import { Workbook } from '../engine/book/workbook';
import { LooksGrid } from './engine/book/looks-grid';

export type SheetSpec = {
    // `s1`, `s2`, … and `Sheet1`, `Sheet2`, … by place, the tabs in the order given.
    id?: string;
    name?: string;
    fields?: Partial<SheetFields>;
    cells?: Readonly<Record<string, Scalar | CellContent>>;
    looks?: readonly (readonly [range: string, look: CellAttrs])[];
    rows?: SheetContent['rows'];
    columns?: SheetContent['columns'];
    merges?: readonly string[];
    records?: SheetContent['records'];
};

// The runs and cells of an input op, each formula said by its text.
export type InputParts = {
    runs?: readonly (readonly [Rect, CellContent | null])[];
    cells?: readonly Placed<CellContent | null>[];
};

// An input op from contents that say each formula by its text, as the op lists it: each text once, named by index.
export function inputOp(sheet: string, { runs = [], cells = [] }: InputParts): InputOp {
    const texts = new Map<string, number>();
    const named = (content: CellContent | null) => {
        if (content === null) return null;
        const { f, ...rest } = content;
        return f === undefined ? rest : { ...rest, f: textIndex(texts, f) };
    };
    const written = runs.map(([rect, content]) => [rect, named(content)] as const);
    const listed = cells.map(([row, column, content]) => [row, column, named(content)] as const);
    return {
        kind: 'input',
        sheet,
        ...(texts.size > 0 && { texts: [...texts.keys()] }),
        ...(written.length > 0 && { runs: written }),
        ...(listed.length > 0 && { cells: listed }),
    };
}

// The sheets a `sheet` op adds, each formula said by its text again.
export function addedSheets(op: Extract<SheetOp, { add: unknown }>): SheetContent[] {
    const { texts = [] } = op;
    return op.add.map((sheet) => ({
        ...sheet,
        cells: sheet.cells.map(
            ([row, column, { f, ...rest }]): Placed<CellRecord> => [
                row,
                column,
                f === undefined ? rest : { ...rest, f: texts[f] },
            ],
        ),
    }));
}

// A workbook as a reader holds it, its values read from its engine.
export function reader(book: Workbook): Book {
    return cellsOf(book, book.engine);
}

export function workbookOf(...specs: SheetSpec[]): Workbook {
    const named = specs.map((spec, at) => ({ id: spec.id ?? `s${at + 1}`, name: spec.name ?? `Sheet${at + 1}` }));
    const findSheet = sheetFinder(named);
    let order: string | null = null;
    const sheets = specs.map((spec, at): SheetContent => {
        const { id, name } = named[at];
        order = generateKeyBetween(order, null);
        const cells = Object.entries(spec.cells ?? {}).map(([address, held]): Placed<CellRecord> => {
            const [row, column] = rectOf(address);
            const typed = typeof held === 'string' && held.startsWith('=');
            const cell: CellContent = typeof held === 'object' ? held : typed ? { f: held } : { v: held };
            const f = typed ? storedText(cell.f ?? '', row, column, findSheet) : cell.f;
            if (typeof f === 'object') throw new Error(`${address} is ${f.reason}`);
            return [row, column, f === undefined ? cell : { ...cell, f }];
        });
        cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
        const looks: CellAttrs[] = [];
        const ids = new Map<string, number>();
        const idOf = (look: CellAttrs) => {
            const id = ids.get(JSON.stringify(look)) ?? looks.push(look);
            ids.set(JSON.stringify(look), id);
            return id;
        };
        const grid = new LooksGrid();
        for (const [range, look] of spec.looks ?? []) {
            grid.format(rectOf(range), (was) => idOf({ ...looks[was - 1], ...look }));
        }
        grid.tidy();
        const merge = Object.fromEntries(
            (spec.merges ?? []).map((range) => [`${id}/${range}`, { rect: rectOf(range) }]),
        );
        return {
            id,
            fields: { name, order, ...spec.fields },
            cells,
            looks,
            bands: grid.flat(true),
            rows: spec.rows ?? [],
            columns: spec.columns ?? [],
            records: { merge, ...spec.records },
        };
    });
    const workbook = new Workbook({ g: 0, now: 45_000, seed: 1, computed: false, sheets });
    workbook.engine.recalc();
    return workbook;
}

// The rectangle an A1 cell or range names, on any sheet.
function rectOf(range: string): Rect {
    const parsed = parseA1Range(range);
    if (!parsed) throw new Error(`No range ${range}`);
    const { start, end } = parsed;
    return [start.row, start.column, end.row, end.column];
}
