// Where a block of a doc stands, by the Yjs element it is. An element keeps its id in every tab, whatever is typed
// above it, while a position in the text moves with each letter and y-tiptap builds the nodes anew on a peer's update.
// So an open story finds its node again by its element, and a place in the page, such as the block at the top of
// someone's screen, travels to other tabs as the element's id.

import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { ProsemirrorBinding } from '@tiptap/y-tiptap';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { isRecord } from '@workspace/lib/guards';
import * as Y from 'yjs';

export const bindingOf = (editor: Editor): ProsemirrorBinding | undefined =>
    ySyncPluginKey.getState(editor.state)?.binding;

// Where the node an element maps to stands on the screen, or null for one that is gone or in another root, such as a
// band's. Yjs's own position is off while it lacks what a plugin added after a peer's change, such as the cell that
// squares a table.
export function positionOf(
    { mapping }: ProsemirrorBinding,
    doc: PMNode,
    element: Y.AbstractType<unknown>,
): number | null {
    const mapped = mapping.get(element);
    if (!mapped) return null;
    let found: number | null = null;
    doc.descendants((node, pos) => {
        if (node === mapped) found = pos;
        return found === null;
    });
    return found;
}

export type BlockId = { client: number; clock: number };

// The id of the block that a path of child indexes leads to, such as the third row of the body's second block.
export function blockIdAt({ type }: ProsemirrorBinding, path: readonly number[]): BlockId | null {
    let block: Y.XmlFragment = type;
    for (const index of path) {
        const child = block.get(index);
        if (!(child instanceof Y.XmlElement)) return null;
        block = child;
    }
    return block._item && { client: block._item.id.client, clock: block._item.id.clock };
}

// An id another client sent, which can be anything.
export function readBlockId(value: unknown): BlockId | null {
    if (!isRecord(value)) return null;
    const { client, clock } = value;
    const isId = (part: unknown): part is number => typeof part === 'number' && Number.isSafeInteger(part) && part >= 0;
    return isId(client) && isId(clock) ? { client, clock } : null;
}

// Where the block with this id stands, or null when this doc doesn't hold it, or no longer.
export function blockPosition(binding: ProsemirrorBinding, doc: PMNode, { client, clock }: BlockId): number | null {
    const { store } = binding.doc;
    if (clock >= Y.getState(store, client)) return null;
    const item = Y.getItem(store, Y.createID(client, clock));
    const content = item instanceof Y.Item && item.content;
    return content instanceof Y.ContentType ? positionOf(binding, doc, content.type) : null;
}
