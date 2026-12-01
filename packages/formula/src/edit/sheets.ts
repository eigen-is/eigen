// The rewrites of the sheet a reference names. A reference holds a sheet id, so a rename or a deleted sheet
// rewrites nothing; text changes only where a sheet gets a new id, as an imported or a copied tab does, and where
// a formula typed with a name meets a sheet of that name: as it enters a workbook, which the shape table asks for,
// or when a sheet appears under the name later, which the plan of that edit asks for.

import { REF_ERROR } from '../text/lexer';
import { printStored, storedKey } from '../text/printer';
import { sheetNameKey } from '../text/sheet-name';
import type { FormulaNode } from '../text/tree';
import { leaf, NodeKind, referenceNode, SheetKind } from '../text/tree';
import { mapLeaves } from './leaves';

// The id of the sheet a name typed in a formula reads, or undefined where no sheet has the name.
export type SheetNamed = (name: string) => string | undefined;

// Binds what was typed with the name of a sheet that did not exist to the sheet that now has that name.
export function bindSheet(tree: FormulaNode, name: string, id: string): FormulaNode {
    const key = sheetNameKey(name);
    return bindTo(tree, (typed) => (sheetNameKey(typed) === key ? id : undefined));
}

// Binds what was typed with the name of a sheet `named` finds to that sheet, as a formula entering a workbook is
// bound, with its stored text; null where nothing was. #REF! takes a name's place where an id makes it too long.
export function bindSheets(tree: FormulaNode, named: SheetNamed): { tree: FormulaNode; key: string } | null {
    const bound = bindTo(tree, named);
    if (bound === tree) return null;
    const key = storedKey(bound);
    if (typeof key === 'string') return { tree: bound, key };
    const broken = mapLeaves(tree, (node) => {
        const held = node.sheetKind === SheetKind.Name && named(node.sheet) !== undefined;
        return held ? leaf(NodeKind.Error, REF_ERROR, '', node.space, SheetKind.Host, '') : node;
    });
    return { tree: broken, key: printStored(broken) };
}

// Points what reads sheet `from` at sheet `to`, as a copy of a tab reads itself where its source read the source.
export function repointSheet(tree: FormulaNode, from: string, to: string): FormulaNode {
    return mapLeaves(tree, (node) =>
        node.sheetKind === SheetKind.Id && node.sheet === from ? onSheet(node, to) : node,
    );
}

function bindTo(tree: FormulaNode, named: SheetNamed): FormulaNode {
    return mapLeaves(tree, (node) => {
        const id = node.sheetKind === SheetKind.Name ? named(node.sheet) : undefined;
        return id === undefined ? node : onSheet(node, id);
    });
}

function onSheet(node: FormulaNode, id: string): FormulaNode {
    if (node.kind !== NodeKind.Ref) return leaf(node.kind, node.value, node.text, node.space, SheetKind.Id, id);
    const { row, column, row2, column2 } = node;
    return referenceNode(node.op, node.space, SheetKind.Id, id, row, column, row2, column2, node.flags);
}
