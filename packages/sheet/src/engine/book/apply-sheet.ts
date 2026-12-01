// The applier of a `sheet` op: sheets added whole, such as an import or the undo of a delete, in list order and with
// their formulas named among the op's texts, or sheets deleted. The sheets of an add land together as a load of them
// does, each under the first free suffix of its name, so every reader derives the same names. A delete reads each sheet
// whole first, as its inverse adds them back with their ids; formulas that read a sheet keep its id, so the add
// restores their reads.

import type { EditResult } from '@workspace/formula';
import { sheetNameKey } from '@workspace/formula/text';
import type { CellRecord, InputOp, Placed, SheetContent, SheetOp } from '@workspace/lib/sheets/ops';
import { sheetAdd } from '@workspace/lib/sheets/ops';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { MAX_SHEET_NAME_LENGTH } from '@workspace/lib/sheets/sheet-name';
import { applyInput, lostInputs } from './apply-input';
import type { Workbook } from './workbook';

export function applySheet(book: Workbook, op: SheetOp, checked: boolean): (SheetOp | InputOp)[] {
    if ('delete' in op) {
        // A peer may have deleted a sheet first: every reader skips that sheet alone.
        const sheets = op.delete.flatMap((id) => {
            const part = book.sheets.get(id);
            return part ? [book.sheetContent(id, part)] : [];
        });
        if (sheets.length === 0) return [];
        const gone = new Set(sheets.map(({ id }) => id));
        if (!book.records.shownBeside(gone)) throw new Refusal('last-sheet');
        for (const id of gone) book.removeSheet(id);
        return [sheetAdd(sheets)];
    }
    const { texts = [] } = op;
    const sheets: SheetContent[] = [];
    const taken = new Set([...book.sheets.keys()].map((id) => sheetNameKey(book.records.fields(id).name)));
    for (const sheet of op.add) {
        // Two peers may add one sheet, as two undos of one delete do: the second is skipped alone.
        if (book.sheets.has(sheet.id)) continue;
        let { name } = sheet.fields;
        for (let n = 2; taken.has(sheetNameKey(name)); n += 1) {
            const suffix = ` (${n})`;
            name = `${sheet.fields.name.slice(0, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
        }
        taken.add(sheetNameKey(name));
        const cells = sheet.cells.map(
            ([row, column, { f, ...rest }]): Placed<CellRecord> => [
                row,
                column,
                f === undefined ? rest : { ...rest, f: texts[f] },
            ],
        );
        sheets.push({ ...sheet, cells, fields: { ...sheet.fields, name } });
    }
    if (sheets.length === 0) return [];
    const results: EditResult[] = [];
    // The texts each sheet's name bound, the last sheet's first: undo writes them back in that order.
    const lost = () => results.toReversed().flatMap((result) => lostInputs(book, result));
    try {
        book.addSheets(sheets, checked, results);
    } catch (error) {
        // A sheet the engine refused leaves the ones before it, taken back here, so the op lands whole or not at all.
        const back = lost();
        for (const { id } of sheets.slice(0, results.length).reverse()) book.removeSheet(id);
        for (const input of back) applyInput(book, input, false);
        throw error;
    }
    // The delete frees the names first, so the texts they bound stay as typed when they are written back.
    return [{ kind: 'sheet', delete: sheets.map(({ id }) => id) }, ...lost()];
}
