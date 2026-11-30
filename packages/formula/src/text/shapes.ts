// The shape table of one workbook: every distinct stored formula text once, under a small integer id that a cell
// holds in place of the text. A shape is the text, its tree, and the facts that need only the tree, computed once
// when it is interned. Equal text is one shape, so a formula filled down ten thousand rows is parsed once. A shape
// no cell holds any more is forgotten when the holder of the cells says which are held, and its id is given out
// again: so an id means one shape only for as long as a cell holds it.

import type { SheetNamed } from '../edit/sheets';
import { bindSheets } from '../edit/sheets';
import { parseStored } from './parser';
import { storedKey } from './printer';
import type { FormulaNode } from './tree';
import { NodeKind, SheetKind } from './tree';

export type Shape = {
    readonly text: string;
    // Null for text that does not parse, which is kept as it is.
    readonly tree: FormulaNode | null;
    readonly refs: readonly FormulaNode[];
    // Whether a reference names a sheet that did not exist, so it must be bound when one of that name appears.
    readonly namesSheet: boolean;
    // Whether it reads another workbook or a span of sheets, so a cell keeps the value it is given: no pass writes it.
    readonly kept: boolean;
};

// What the slot of a forgotten shape holds until a new shape takes it.
const FORGOTTEN: Shape = { text: '', tree: null, refs: [], namesSheet: false, kept: false };

// What `collect` finds beside the references: a sheet named that did not exist, and a reference this build keeps.
const NAMES_SHEET = 1;
const KEPT = 2;

export class ShapeTable {
    private readonly ids = new Map<string, number>();
    private readonly shapes: Shape[] = [];
    // The ids of the forgotten shapes, each for the next new shape.
    private readonly free: number[] = [];
    // Per id, what the recalc worked out of the shape's tree and its functions, or -1 until it has. The list is
    // kept here because it is here that an id goes to another shape, which starts with nothing.
    public readonly facts: number[] = [-1];
    // Whether an id was given out since the last `keep`: a shape no cell holds yet may wait in it.
    private gave = false;

    // The highest id given out so far.
    public get size(): number {
        return this.shapes.length;
    }

    public get added(): boolean {
        return this.gave;
    }

    // Ids start at 1: in a cell, 0 means no formula.
    public shape(id: number): Shape {
        return this.shapes[id - 1];
    }

    // The id of stored text as a host hands it, keyed by what its tree prints, so two spellings are one shape. Text
    // that does not parse or whose key would not read back stays as handed, its tree too if it names no sheet by name.
    public intern(text: string, named: SheetNamed): number {
        let typed = this.ids.get(text);
        if (typed === undefined) {
            const parsed = parseStored(text);
            if ('reason' in parsed) return this.add(text, null);
            const key = storedKey(parsed);
            if (typeof key !== 'string') return this.add(text, collect(parsed, []) & NAMES_SHEET ? null : parsed);
            typed = this.keyed(key, parsed);
        }
        const { tree, namesSheet } = this.shapes[typed - 1];
        if (tree === null || !namesSheet) return typed;
        const bound = bindSheets(tree, named);
        return bound === null ? typed : this.keyed(bound.key, bound.tree);
    }

    // The id of a tree already parsed, such as a formula an edit rewrote: its stored text is the key. 0, with
    // nothing kept, for a tree whose stored text would not read back.
    public internTree(tree: FormulaNode): number {
        const key = storedKey(tree);
        return typeof key === 'string' ? this.keyed(key, tree) : 0;
    }

    // Forgets every shape whose id is not set in `held`, which says for each id up to `size` whether a cell holds
    // it. The id of a shape that stays does not change.
    public keep(held: Uint8Array): void {
        this.gave = false;
        for (let id = 1; id <= this.shapes.length; id += 1) {
            const shape = this.shapes[id - 1];
            if (held[id] !== 0 || shape === FORGOTTEN) continue;
            this.ids.delete(shape.text);
            this.shapes[id - 1] = FORGOTTEN;
            this.free.push(id);
        }
    }

    private keyed(key: string, tree: FormulaNode): number {
        return this.ids.get(key) ?? this.add(key, tree);
    }

    private add(text: string, tree: FormulaNode | null): number {
        const refs: FormulaNode[] = [];
        const found = tree === null ? 0 : collect(tree, refs);
        const id = this.free.pop() ?? this.shapes.length + 1;
        this.shapes[id - 1] = { text, tree, refs, namesSheet: (found & NAMES_SHEET) !== 0, kept: (found & KEPT) !== 0 };
        this.facts[id] = -1;
        this.ids.set(text, id);
        this.gave = true;
        return id;
    }
}

// The reference leaves of a tree, in the order a walk of its leaves meets them, as a shape lists its own.
export function referencesOf(tree: FormulaNode): FormulaNode[] {
    const refs: FormulaNode[] = [];
    collect(tree, refs);
    return refs;
}

// Whether a reference or a name on a sheet of this kind is one this build cannot evaluate: another workbook, or a
// span of sheets. A formula that holds one keeps the value it is given.
export function keeps(sheetKind: number): boolean {
    return sheetKind === SheetKind.External || sheetKind === SheetKind.Span;
}

// A sum of thousands of terms is a chain that deep down its left operands, so that side is read in a loop.
function collect(node: FormulaNode, refs: FormulaNode[]): number {
    const rights: FormulaNode[] = [];
    let first = node;
    for (; first.kind === NodeKind.Binary; first = first.children[0]) rights.push(first.children[1]);
    if (first.kind === NodeKind.Ref) refs.push(first);
    let found = first.sheetKind === SheetKind.Name ? NAMES_SHEET : keeps(first.sheetKind) ? KEPT : 0;
    for (const child of first.children) found |= collect(child, refs);
    for (let i = rights.length - 1; i >= 0; i -= 1) found |= collect(rights[i], refs);
    return found;
}
