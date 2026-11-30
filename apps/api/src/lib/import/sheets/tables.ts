// The tables of a workbook's sheets, as a finder of the table a formula's table reference names. The engine has no
// tables, so the xlsx reader stores each reference, such as Sales[[#Totals],[Qty]], as the plain range it names,
// through resolveTables with this finder. Every sheet's tables are read before any grid, since a formula may name a
// table on another sheet.

import type { Table, TableFinder } from '@workspace/formula/text';
import { parseA1Range } from '@workspace/formula/text';
import { xmlAttr, xmlChild, xmlChildren } from '../../core/xml';
import { SML_NS } from '../../ooxml/ooxml';
import type { OoxmlPackage, Relationship } from '../../ooxml/opc';
import { optional } from '../../ooxml/opc';
import { decodeEscapes } from '../../ooxml/spreadsheetml';

// Each sheet's id and the relationships of its part, which name its table parts. A damaged table part costs its
// references, which then stay as written.
export function tableFinder(
    pkg: OoxmlPackage,
    sheets: readonly { id: string; rels: ReadonlyMap<string, Relationship> }[],
): TableFinder {
    const tables: Table[] = [];
    // Excel names a table by its display name; a file may name one by its name too. Both compare without case.
    const byName = new Map<string, Table>();
    for (const { id, rels } of sheets) {
        for (const { type, target, external } of rels.values()) {
            if (external || !type.endsWith('/table')) continue;
            const root = optional(() => pkg.part(target));
            const range = root && parseA1Range(xmlAttr(root, '', 'ref') ?? '');
            if (!root || !range) continue;
            const list = xmlChild(root, SML_NS, 'tableColumns');
            const table: Table = {
                sheet: id,
                top: range.start.row,
                left: range.start.column,
                bottom: range.end.row,
                right: range.end.column,
                // A table has one header row unless it says none, and at most one totals row.
                headerRows: xmlAttr(root, '', 'headerRowCount') === '0' ? 0 : 1,
                totalsRows: Number(xmlAttr(root, '', 'totalsRowCount')) > 0 ? 1 : 0,
                columns: (list ? xmlChildren(list, SML_NS, 'tableColumn') : []).map((column) =>
                    decodeEscapes(xmlAttr(column, '', 'name') ?? ''),
                ),
            };
            tables.push(table);
            for (const key of ['displayName', 'name']) {
                const name = xmlAttr(root, '', key)?.toLowerCase();
                if (name !== undefined && !byName.has(name)) byName.set(name, table);
            }
        }
    }
    return (name, sheet, row, column) =>
        name === ''
            ? tables.find(
                  (table) =>
                      table.sheet === sheet &&
                      row >= table.top &&
                      row <= table.bottom &&
                      column >= table.left &&
                      column <= table.right,
              )
            : byName.get(name.toLowerCase());
}
