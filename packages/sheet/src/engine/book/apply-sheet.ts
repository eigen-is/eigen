// The applier of a `sheet` op, which the frame calls for each op of a batch: sheets added whole, such as a copy, an
// import or the undo of a delete, or sheets deleted. The sheets of one op go in list order, as so many ops would. An
// add lands as a load of that sheet does, under the first free suffix of its name when another sheet has it, so every
// reader derives the same name; its records bring ids of their own. A delete reads each sheet whole first, as its
// inverse adds them back with their ids; formulas that read a sheet keep its id, so the add restores their reads.

import { sheetNameKey } from '@workspace/formula/text';
import type { InputOp, SheetOp } from '@workspace/lib/sheets/ops';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { MAX_SHEET_NAME_LENGTH } from '@workspace/lib/sheets/sheet-name';
import { applyInput, lostInputs } from './apply-input';
import type { Workbook } from './workbook';

export function applySheet(book: Workbook, op: SheetOp, checked: boolean): (SheetOp | InputOp)[] {
    if ('delete' in op) {
        // A peer may have deleted a sheet first: every reader skips that sheet alone.
        const add = op.delete.flatMap((id) => {
            const part = book.sheets.get(id);
            return part ? [book.sheetContent(id, part)] : [];
        });
        if (add.length === 0) return [];
        const gone = new Set(add.map(({ id }) => id));
        const shown = [...book.sheets.keys()].some((id) => !gone.has(id) && !book.records.fields(id).hide);
        if (!shown) throw new Refusal('last-sheet');
        for (const id of gone) book.removeSheet(id);
        return [{ kind: 'sheet', add }];
    }
    const added: string[] = [];
    // The texts each sheet's name bound, the last sheet's first: undo writes them back in that order.
    const lost: InputOp[][] = [];
    try {
        for (const sheet of op.add) {
            // Two peers may add one sheet, as two undos of one delete do: the second is skipped alone.
            if (book.sheets.has(sheet.id)) continue;
            // An id names one record of its type in the whole book.
            if (book.records.inUse(sheet.records)) throw new Refusal('id-in-use');
            const taken = new Set([...book.sheets.keys()].map((id) => sheetNameKey(book.records.fields(id).name)));
            let { name } = sheet.fields;
            for (let n = 2; taken.has(sheetNameKey(name)); n += 1) {
                const suffix = ` (${n})`;
                name = `${sheet.fields.name.slice(0, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
            }
            const result = book.addSheet({ ...sheet, fields: { ...sheet.fields, name } }, checked);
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
