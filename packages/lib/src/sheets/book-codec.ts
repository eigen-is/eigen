// The stored form of a whole workbook, `eigensheets/4`: the JSON text a document's snapshot holds, which a fold writes
// and a load reads. Readers compare their state by this text, so the encoder fixes every key order itself. `formulas`
// keeps each formula text once and a cell names it by index, and a column's cells stand in runs of consecutive rows
// with no row written per cell: the shape a sheet has everywhere, so the decoder only holds the text to the guard a
// `sheet` op's content meets. A text of the format before is converted as it is read, so no reader sees two shapes.

import { sheetNameKey } from '@workspace/formula/text';
import { isRecord } from '../core/guards';
import { upgradeSheets3 } from './book-format-3';
import { MAX_SHEETS } from './limits';
import type { SheetContent } from './ops';
import { isGeneration, isNow, isSeed, isSheetList, isTexts } from './ops-validate';

const FORMAT = 'eigensheets/4';
const FORMAT_3 = 'eigensheets/3';

// `now` and `seed` are the clock of the last batch. `computed` says every value is what a finished pass computed, so
// a formula with no value is a blank result; false trusts no formula's value. The sheets' formulas name `formulas`.
export type BookContent = {
    g: number;
    now: number;
    seed: number;
    computed: boolean;
    formulas: string[];
    sheets: SheetContent[];
};

export function encodeBook({ g, now, seed, computed, formulas, sheets }: BookContent): string {
    const stored = sheets.map((sheet) => ({
        id: sheet.id,
        fields: sorted(sheet.fields),
        cells: sheet.cells.map((run) => run.map((cell) => (isRecord(cell) ? sorted(cell) : cell))),
        looks: sorted(sheet.looks),
        bands: sheet.bands,
        rows: sorted(sheet.rows),
        columns: sorted(sheet.columns),
        records: sorted(sheet.records),
    }));
    return JSON.stringify({ f: FORMAT, g, now, seed, computed, formulas, sheets: stored });
}

// The book a text holds, or null when the text is not a whole, valid book of this format or the one before. It never
// throws.
export function decodeBook(text: string): BookContent | null {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isRecord(value) || Object.keys(value).length !== 7) return null;
    const { f, g, now, seed, computed, formulas } = value;
    if (f !== FORMAT && f !== FORMAT_3) return null;
    if (!isGeneration(g) || !isNow(now) || !isSeed(seed) || typeof computed !== 'boolean') return null;
    const sheets = f === FORMAT_3 ? upgradeSheets3(value['sheets']) : value['sheets'];
    if (!Array.isArray(sheets) || sheets.length > MAX_SHEETS) return null;
    if (!isTexts(formulas) || !isSheetList(sheets, new Uint8Array(formulas.length))) return null;
    // The engine holds no two sheets a formula would read by one name.
    if (new Set(sheets.map(({ fields }) => sheetNameKey(fields.name))).size !== sheets.length) return null;
    // A type's name holds no space, so the first one ends it.
    const records = new Set<string>();
    for (const sheet of sheets) {
        for (const [type, of] of Object.entries(sheet.records)) {
            for (const id of Object.keys(of ?? {})) {
                if (records.has(`${type} ${id}`)) return null;
                records.add(`${type} ${id}`);
            }
        }
    }
    return { g, now, seed, computed, formulas, sheets };
}

// The same value with every object's keys sorted, so the text never depends on the order a writer set them in. A key
// set to `undefined` is left out by the JSON text, as an absent one is.
function sorted(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sorted);
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = sorted(value[key]);
    return out;
}
