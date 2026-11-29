// What every transform of formula text shares. The walk: a tree goes in, each node without children is offered to
// the caller, and a tree comes out that is the same object where nothing changed and shares every untouched branch;
// a transform, such as the one for inserted rows, is one function over a leaf on top of it. A transform of a shape
// asks its listed references instead, so a tree it changes nothing of costs no walk. And the questions they ask of a
// reference leaf, such as which sheet it reads.

import { REF_ERROR } from '../text/lexer';
import type { FormulaNode } from '../text/tree';
import { branch, leaf, NodeKind, SheetKind } from '../text/tree';

export function mapLeaves(node: FormulaNode, map: (leaf: FormulaNode) => FormulaNode): FormulaNode {
    const { children } = node;
    if (children.length === 0) return map(node);
    if (node.kind === NodeKind.Binary) {
        // A long sum is a chain too deep to recurse down its left operands, so it is rebuilt from its far end up.
        const chain: FormulaNode[] = [];
        let first = node;
        for (; first.kind === NodeKind.Binary; first = first.children[0]) chain.push(first);
        let left = mapLeaves(first, map);
        for (let i = chain.length - 1; i >= 0; i -= 1) {
            const link = chain[i];
            const right = mapLeaves(link.children[1], map);
            const same = left === link.children[0] && right === link.children[1];
            left = same
                ? link
                : branch(link.kind, link.op, link.text, [left, right], link.space, link.spaceOpen, link.spaceEnd);
        }
        return left;
    }
    let mapped: FormulaNode[] | null = null;
    for (let i = 0; i < children.length; i += 1) {
        const child = mapLeaves(children[i], map);
        if (child === children[i]) continue;
        mapped ??= children.slice();
        mapped[i] = child;
    }
    return mapped ? branch(node.kind, node.op, node.text, mapped, node.space, node.spaceOpen, node.spaceEnd) : node;
}

// mapLeaves for a map that changes only references, given the tree's reference leaves as its shape lists them, which
// is the order the walk meets them in: the map is asked once per reference, and the tree is walked only when one changed.
export function mapReferences(
    tree: FormulaNode,
    references: readonly FormulaNode[],
    map: (leaf: FormulaNode) => FormulaNode,
): FormulaNode {
    let mapped: FormulaNode[] | null = null;
    for (let i = 0; i < references.length; i += 1) {
        const next = map(references[i]);
        if (mapped === null && next === references[i]) continue;
        mapped ??= references.slice(0, i);
        mapped.push(next);
    }
    if (mapped === null) return tree;
    const changed = mapped;
    let met = 0;
    return mapLeaves(tree, (leaf) => {
        if (leaf.kind !== NodeKind.Ref) return leaf;
        met += 1;
        return changed[met - 1];
    });
}

// What a reference becomes when the cells it named are gone: #REF! in its place, on the sheet it named.
export function broken(reference: FormulaNode): FormulaNode {
    return leaf(NodeKind.Error, REF_ERROR, '', reference.space, reference.sheetKind, reference.sheet);
}

// The id of the sheet a reference reads from a host on `hostSheet`, or null when it names no sheet of this workbook.
export function sheetOf(reference: FormulaNode, hostSheet: string): string | null {
    if (reference.sheetKind === SheetKind.Host) return hostSheet;
    return reference.sheetKind === SheetKind.Id ? reference.sheet : null;
}
