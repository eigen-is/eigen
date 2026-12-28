// What a reader of spreadsheet files takes and makes, whatever the format, and the parts of a workbook every reader
// settles alike: the ids and the names its sheets get, the sheet a formula means by a name, the key a formula is stored
// under, and what the book may weigh.

import { FUNCTIONS, staysFixed } from '@workspace/formula';
import type { FormulaNode, SheetFinder } from '@workspace/formula/text';
import { intersect, MOST_TEXT, sheetNameKey, storedKey } from '@workspace/formula/text';
import { legalSheetNames } from '@workspace/lib/sheets';
import { MAX_SHEETS } from '@workspace/lib/sheets/limits';
import type { SheetContent } from '@workspace/lib/sheets/ops';
import { budget } from '../../core/budget';
import { ApiError } from '../../core/errors';
import type { TransformWarning } from '../../document/transform/protocol';
import type { ImportedMedia } from '../media';
import { TOO_MANY_CELLS, TOO_MUCH_TEXT } from '../messages';
import { MAX_CELLS, MAX_TEXT } from './limits';

export type ReadOptions = {
    maxMediaBytes: number;
    // The names of the workbook the sheets join, which none of them may take.
    reserved: readonly string[];
    // The id of the sheet read at `index`.
    sheetId(index: number): string;
};

export type ReadSheets = {
    sheets: SheetContent[];
    // The texts the sheets' formulas name by index.
    formulas: string[];
    media: ImportedMedia[];
    warnings: TransformWarning[];
};

// The ids and names of a file's sheets, by the names the file writes. Its formulas, charts and links name a sheet as
// written, the first of two alike, so a repaired sheet is found by its old name.
export function identifySheets(
    written: readonly string[],
    { reserved, sheetId }: ReadOptions,
    tooLarge: string,
): { ids: string[]; names: string[]; findSheet: SheetFinder } {
    // No workbook holds more, and their names are repaired against each other before a sheet is weighed.
    if (written.length > MAX_SHEETS) throw new ApiError(413, tooLarge);
    const ids = written.map((_, index) => sheetId(index));
    const byKey = new Map<string, { id: string }>();
    for (const [index, name] of written.entries())
        if (!byKey.has(sheetNameKey(name))) byKey.set(sheetNameKey(name), { id: ids[index] });
    return { ids, names: legalSheetNames(written, reserved), findSheet: (name) => byKey.get(sheetNameKey(name)) };
}

// The keys a file's formulas are stored under.
export function storedKeys() {
    const fixed = new Set<string>();
    return {
        // Whether the cells of a key keep the value they came with.
        fixed: (key: string) => fixed.has(key),
        // None for a formula too long to store. A plain cell's gets the @ where a program without dynamic arrays read
        // one cell of a range.
        keyOf: (formula: FormulaNode, plain: boolean): string | undefined => {
            const intersected = plain ? intersect(formula, FUNCTIONS) : formula;
            const tree = 'reason' in intersected ? formula : intersected;
            const key = storedKey(tree);
            if (typeof key !== 'string') return undefined;
            if (staysFixed(tree, FUNCTIONS)) fixed.add(key);
            return key;
        },
    };
}

export type OutputBudget = {
    // The places a sheet emits, and the characters its texts and formulas hold.
    charge(cells: number, text: number): void;
    // The characters of the cells' values, which the workbook bounds.
    chargeValue(text: number): void;
};

export function outputBudget(tooLarge: string): OutputBudget {
    const cells = budget(MAX_CELLS, TOO_MANY_CELLS);
    const texts = budget(MAX_TEXT, tooLarge);
    return {
        charge: (count, text) => {
            cells.charge(count);
            texts.charge(text);
        },
        chargeValue: budget(MOST_TEXT, TOO_MUCH_TEXT).charge,
    };
}

// An import replaces the document's sheets: none read is a file it can't read, never an empty spreadsheet. The editor
// opens on a sheet it shows, so when the file hides them all the first one shows.
export function requireSheets(sheets: SheetContent[], invalid: string): void {
    if (sheets.length === 0) throw new ApiError(400, invalid);
    if (sheets.every(({ fields }) => fields.hide === 1)) delete sheets[0].fields.hide;
}
