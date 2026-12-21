// Makes every reference of a formula read at A1 absolute, for a formula that belongs to no cell, such as the limit of a
// color scale: one value for all the cells the scale colors. At A1 a relative reference's offset is the index of the
// line it names, so only its flags change. The rules panel pins what a person types, and the xlsx import what a file
// holds.

import type { FormulaNode } from '../text/tree';
import { NodeKind, RefFlag, RefKind, referenceNode } from '../text/tree';
import { mapLeaves } from './leaves';

const { RowAbsolute, ColumnAbsolute, Row2Absolute, Column2Absolute } = RefFlag;

export function pinReferences(tree: FormulaNode): FormulaNode {
    return mapLeaves(tree, (node) => {
        const pinned = flagsOf(node.op);
        if (node.kind !== NodeKind.Ref || node.flags === pinned) return node;
        const { op, space, sheetKind, sheet, row, column, row2, column2 } = node;
        return referenceNode(op, space, sheetKind, sheet, row, column, row2, column2, pinned);
    });
}

// The flags of an absolute reference of a RefKind, as the parser sets them: none for an end the kind doesn't have.
function flagsOf(op: number): number {
    if (op === RefKind.Cell) return RowAbsolute | ColumnAbsolute;
    if (op === RefKind.Columns) return ColumnAbsolute | Column2Absolute;
    if (op === RefKind.Rows) return RowAbsolute | Row2Absolute;
    return RowAbsolute | ColumnAbsolute | Row2Absolute | Column2Absolute;
}
