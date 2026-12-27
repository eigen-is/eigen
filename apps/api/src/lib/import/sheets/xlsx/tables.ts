// The tables of a workbook's sheets, as a finder of the table a formula's table reference names. The engine has no
// tables, so the xlsx reader stores each reference, such as Sales[[#Totals],[Qty]], as the plain range it names,
// through resolveTables with this finder. Every sheet's tables are read before any grid, since a formula may name a
// table on another sheet. A reference with no table name, which Excel never writes, stays as written.

import type { Table, TableFinder } from '@workspace/formula/text';
import { parseA1Range } from '@workspace/formula/text';
import { xmlAttr, xmlChild, xmlChildren } from '../../../core/xml';
import { optional } from '../../../core/xml-package';
import { SML_NS } from '../../../ooxml/ooxml';
import type { OoxmlPackage, Relationship } from '../../../ooxml/opc';
import { decodeEscapes } from '../../../ooxml/spreadsheetml';

// Each sheet's id and the relationships of its part, which name its table parts. A damaged table part costs its
// references, which then stay as written.
export function tableFinder(
    pkg: OoxmlPackage,
    sheets: readonly { id: string; rels: ReadonlyMap<string, Relationship> }[],
): TableFinder {
    // Excel names a table by its display name; a file may name one by its name too. Both compare without case.
    const byName = new Map<string, Table>();
    for (const { id, rels } of sheets) {
        for (const { type, target, external } of rels.values()) {
            if (external || !type.endsWith('/table')) continue;
            const root = optional(() => pkg.part(target));
            const range = root && parseA1Range(xmlAttr(root, '', 'ref') ?? '');
            if (!root || !range) continue;
            const list = xmlChild(root, SML_NS, 'tableColumns');
            const listed = list ? xmlChildren(list, SML_NS, 'tableColumn') : [];
            const columns = new Map<string, number>();
            const width = Math.min(listed.length, range.end.column - range.start.column + 1);
            for (let i = 0; i < width; i += 1) {
                const name = decodeEscapes(xmlAttr(listed[i], '', 'name') ?? '').toLowerCase();
                if (!columns.has(name)) columns.set(name, i);
            }
            const table: Table = {
                sheet: id,
                top: range.start.row,
                left: range.start.column,
                bottom: range.end.row,
                right: range.end.column,
                // A table has one header row unless it says none, and at most one totals row.
                headerRows: xmlAttr(root, '', 'headerRowCount') === '0' ? 0 : 1,
                totalsRows: Number(xmlAttr(root, '', 'totalsRowCount')) > 0 ? 1 : 0,
                columns,
            };
            for (const key of ['displayName', 'name']) {
                const name = xmlAttr(root, '', key)?.toLowerCase();
                if (name && !byName.has(name)) byName.set(name, table);
            }
        }
    }
    return (name) => byName.get(name.toLowerCase());
}
