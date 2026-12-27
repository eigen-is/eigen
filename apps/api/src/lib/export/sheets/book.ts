// What every writer of a spreadsheet file settles alike, whatever the format: the names its sheets are written under, the
// sheet it opens on, the order it meets a sheet's cells in, and how much text it holds before it hands a piece on.

import { REFERENCE_COLUMN_COUNT } from '@workspace/lib/sheets';
import type { Sheet } from '@workspace/sheet/engine';
import type { Lost } from '../../document/transform/protocol';
import { legalSheetNames } from '../../ooxml/spreadsheetml';

// The characters of a part handed over at once.
export const BATCH_CHARS = 1024 * 1024;

// Excel keeps History for itself, and each name a sheet changes for it is counted.
export function sheetNames(sheets: readonly { name: string }[], lost: Lost): string[] {
    const written = legalSheetNames(
        sheets.map(({ name }) => name),
        ['History'],
    );
    for (const [index, { name }] of sheets.entries()) if (written[index] !== name) lost('sheet-names-changed');
    return written;
}

// The first sheet a program shows, which it opens on. No program takes a book that hides every sheet: then the first is
// shown, as the import shows it.
export function activeTabOf(sheets: readonly Sheet[]): number {
    return Math.max(
        sheets.findIndex(({ fields }) => fields.hide !== 1),
        0,
    );
}

// The cells that hold a value or a formula, each once as row * REFERENCE_COLUMN_COUNT + column, ascending.
export function valueKeys(sheet: Sheet): Float64Array {
    const keys: number[] = [];
    for (const { r, c } of sheet.values()) keys.push(r * REFERENCE_COLUMN_COUNT + c);
    return Float64Array.from(keys).sort();
}
