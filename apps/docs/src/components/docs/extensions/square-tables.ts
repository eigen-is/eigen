// Squares a table that two people's edits left uneven, such as a new row that crossed a new column and is a cell short.
// prosemirror-tables adds the missing cell on every screen, and each tab stores it with its next edit. As a cell of each
// tab's own, those would be too many and the table would grow at every edit that crosses. So each tab stores the same
// Yjs item, under an id made from its place, and Yjs keeps one. Every docs editor registers it.

import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import { TableMap } from '@tiptap/pm/tables';
import type { ProsemirrorBinding } from '@tiptap/y-tiptap';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { positionOf } from './block-position';

// Goes up with any change to where a cell goes or what it holds, so that no id ever names two different items.
const CELL_VERSION = 1;

// A client id made from the place a cell goes. It is past 32 bits, where no tab's own id is.
function clientIdFor(place: unknown[]): number {
    let hash = 0xcbf29ce484222325n;
    for (const char of JSON.stringify(place)) {
        hash = BigInt.asUintN(64, (hash ^ BigInt(char.charCodeAt(0))) * 0x100000001b3n);
    }
    return 2 ** 52 + Number(BigInt.asUintN(52, hash));
}

// One id must mean one item in every tab, so the id names all that the cell depends on, deleted neighbors included, and
// the cell is always empty and without attributes.
function addCell(doc: Y.Doc, row: Y.XmlElement, atStart: boolean) {
    const first = row.length > 0 ? row.get(0) : null;
    const name = first instanceof Y.XmlElement ? first.nodeName : 'tableCell';
    let last = row._start;
    while (last?.right) last = last.right;
    const left = atStart ? null : last;
    const right = atStart ? row._start : null;
    const cell = new Y.XmlElement(name);
    cell.insert(0, [new Y.XmlElement('paragraph')]);
    const own = doc.clientID;
    doc.clientID = clientIdFor([CELL_VERSION, name, row._item?.id, left?.lastId, right?.id]);
    try {
        row.insertAfter(left, [cell]);
    } finally {
        // Two tabs that go on typing under one id would lose each other's text.
        doc.clientID = own;
    }
}

function squareTables(binding: ProsemirrorBinding, screen: PMNode) {
    const { doc, mapping } = binding;
    for (const [element, node] of mapping) {
        const table = element instanceof Y.XmlElement && element.nodeName === 'table' ? element : null;
        if (!table || Array.isArray(node)) continue;
        const short = TableMap.get(node).problems?.filter((problem) => problem.type === 'missing') ?? [];
        // A table that is as uneven on the screen has no cells there to store.
        if (short.length === 0 || positionOf(binding, screen, element) !== null) continue;
        // Without an origin, so undo skips it.
        doc.transact(() => {
            for (const { row: index, n } of short) {
                const row = table.get(index);
                if (!(row instanceof Y.XmlElement)) continue;
                // The side prosemirror-tables' fixTables picks.
                const atStart = index === short.at(-1)?.row && (index === 0 || index - 1 === short[0]?.row);
                for (let i = 0; i < n; i++) addCell(doc, row, atStart);
            }
        });
    }
}

export const SquareTables = Extension.create({
    name: 'squareTables',
    // Ahead of Collaboration, at 1000, which stores the screen in the same update and then finds no cell left to add.
    priority: 1100,
    addProseMirrorPlugins() {
        return [
            new Plugin({
                view: () => ({
                    update({ state }, previous) {
                        // The binding stores nothing at such an update either.
                        if (state.doc === previous.doc && state.selection.eq(previous.selection)) return;
                        const binding: ProsemirrorBinding | undefined = ySyncPluginKey.getState(state)?.binding;
                        // Inside its mutex the binding draws no change, and the screen has the cells already.
                        binding?.mux(() => squareTables(binding, state.doc));
                    },
                }),
            }),
        ];
    },
});
