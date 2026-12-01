// The applier of a `sheet` op: sheets added whole, such as an import or the undo of a delete, in list order and with
// their formulas named among the op's texts, or sheets deleted. An add lands as a load of that sheet does, under the
// first free suffix of its name, so every reader derives the same name. A delete reads each sheet whole first, as its
// inverse adds them back with their ids; formulas that read a sheet keep its id, so the add restores their reads.

import { sheetNameKey } from '@workspace/formula/text';
import type { CellRecord, InputOp, Placed, SheetOp } from '@workspace/lib/sheets/ops';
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
    const added: string[] = [];
    // The texts each sheet's name bound, the last sheet's first: undo writes them back in that order.
    const lost: InputOp[][] = [];
    const taken = new Set([...book.sheets.keys()].map((id) => sheetNameKey(book.records.fields(id).name)));
    try {
        for (const sheet of op.add) {
            // Two peers may add one sheet, as two undos of one delete do: the second is skipped alone.
            if (book.sheets.has(sheet.id)) continue;
            // An id names one record of its type in the whole book.
            if (book.records.inUse(sheet.records)) throw new Refusal('id-in-use');
            let { name } = sheet.fields;
            for (let n = 2; taken.has(sheetNameKey(name)); n += 1) {
                const suffix = ` (${n})`;
                name = `${sheet.fields.name.slice(0, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
            }
            const cells = sheet.cells.map(
                ([row, column, { f, ...rest }]): Placed<CellRecord> => [
                    row,
                    column,
                    f === undefined ? rest : { ...rest, f: texts[f] },
                ],
            );
            const result = book.addSheet({ ...sheet, cells, fields: { ...sheet.fields, name } }, checked);
            taken.add(sheetNameKey(name));
            added.push(sheet.id);
            lost.unshift(lostInputs(book, result));
        }
    } catch (error) {
        // A sheet of the list that is refused takes the ones before it back, so the op lands whole or not at all.
        for (const id of added.reverse()) book.removeSheet(id);
        for (const input of lost.flat()) applyInput(book, input, false);
        throw error;
    }
    if (added.length === 0) return [];
    // The delete frees the names first, so the texts they bound stay as typed when they are written back.
    return [{ kind: 'sheet', delete: added }, ...lost.flat()];
}
