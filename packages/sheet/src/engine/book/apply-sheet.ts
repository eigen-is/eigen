// The applier of a `sheet` op: sheets added whole, such as an import or the undo of a delete, in list order and with
// their formulas named among the op's texts, a sheet copied from this book, or sheets deleted. The sheets of an add
// land together as a load of them does, each under the first free suffix of its name, so every reader derives the same
// names. A delete reads each sheet whole first, as its inverse adds them back with their ids; formulas that read a
// sheet keep its id, so the add restores their reads.

import type { EditResult } from '@workspace/formula';
import { repointSheet, sheetNameKey } from '@workspace/formula/text';
import { exceedsChartSpecBytes } from '@workspace/lib/charts';
import type { CellRecord, InputOp, Placed, SheetContent, SheetOp } from '@workspace/lib/sheets/ops';
import { sheetAdd } from '@workspace/lib/sheets/ops';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { MAX_SHEET_NAME_LENGTH } from '@workspace/lib/sheets/sheet-name';
import { mapChartRefs } from '../chart-data';
import { applyInput, lostInputs } from './apply-input';
import { keyThrough, namesSheet } from './record-lines';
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
    const sheets: SheetContent[] = [];
    const taken = new Set([...book.sheets.keys()].map((id) => sheetNameKey(book.records.fields(id).name)));
    const copy = 'copy' in op;
    for (const sheet of copy ? copied(book, op) : added(op)) {
        // Two peers may add one sheet, as two undos of one delete do: the second is skipped alone.
        if (book.sheets.has(sheet.id)) continue;
        // A copy takes a count as Excel's does, in place of the one its source's name ends in.
        const base = copy ? sheet.fields.name.replace(/ \(\d+\)$/, '') : sheet.fields.name;
        let name = base;
        for (let n = 2; (copy && n === 2) || taken.has(sheetNameKey(name)); n += 1) {
            const suffix = ` (${n})`;
            name = `${base.slice(0, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
        }
        taken.add(sheetNameKey(name));
        sheets.push({ ...sheet, fields: { ...sheet.fields, name } });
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

// The sheets of an add, each formula as its text.
function added({ texts = [], add }: Extract<SheetOp, { add: unknown }>): SheetContent[] {
    return add.map((sheet) => ({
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

// The copy as this book builds it, none when the sheet it copies is gone. Its records take ids from the copy's, counted
// in the order the snapshot lists them, so every reader mints the same; a filter's columns name the new filter, a
// formula, a formula rule or a range chart reads the copy where it read the sheet copied, and comments stay with the
// cells they were put on.
function copied(book: Workbook, { copy, id, order }: Extract<SheetOp, { copy: unknown }>): SheetContent[] {
    const part = book.sheets.get(copy);
    if (!part) return [];
    const sheet = book.sheetContent(copy, part);
    // Each distinct text is parsed once: a fill names one text on a whole column.
    const keys = new Map<string, string>();
    const repointed = (text: string): string => {
        let key = keys.get(text);
        if (key === undefined) {
            const next = keyThrough(text, (tree) => repointSheet(tree, copy, id));
            if (next === null) throw new Refusal('key-too-long');
            key = next;
            keys.set(text, key);
        }
        return key;
    };
    const cells = sheet.cells.map((placed): Placed<CellRecord> => {
        const [row, column, cell] = placed;
        return cell.f?.includes(`[${copy}]!`) ? [row, column, { ...cell, f: repointed(cell.f) }] : placed;
    });
    let made = 0;
    const filters = new Map<string, string>();
    const minted = <R>(records: { [id: string]: R }, change = (record: R) => record) =>
        Object.fromEntries(Object.values(records).map((record) => [`${id}.${made++}`, change(record)]));
    const { merge, filter, filterColumn, conditionalFormat, validation, image, chart } = sheet.records;
    const records: SheetContent['records'] = {};
    if (merge) records.merge = minted(merge);
    if (filter) {
        records.filter = minted(filter);
        const ids = Object.keys(records.filter);
        for (const [at, old] of Object.keys(filter).entries()) filters.set(old, ids[at]);
    }
    if (filterColumn) {
        records.filterColumn = minted(filterColumn, (column) => ({
            ...column,
            filter: filters.get(column.filter) ?? column.filter,
        }));
    }
    if (conditionalFormat) {
        records.conditionalFormat = minted(conditionalFormat, (rule) =>
            rule.type === 'default' && namesSheet(rule, copy)
                ? { ...rule, conditionValue: rule.conditionValue.with(0, repointed(String(rule.conditionValue[0]))) }
                : rule,
        );
    }
    if (validation) records.validation = minted(validation);
    if (image) records.image = minted(image);
    if (chart) {
        records.chart = minted(chart, (record) =>
            mapChartRefs(record, (ref) => (ref.sheetId === copy ? { ...ref, sheetId: id } : ref)),
        );
        // A longer id can make a spec past the bound any reader takes.
        if (Object.values(records.chart).some(exceedsChartSpecBytes)) throw new Refusal('key-too-long');
    }
    return [{ ...sheet, id, fields: { ...sheet.fields, order }, cells, records }];
}
