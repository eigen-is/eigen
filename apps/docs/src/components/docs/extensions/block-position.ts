// Where a block of a doc stands, by the Yjs element it is. An element keeps its id in every tab, whatever is typed
// above it, while a position in the text moves with each letter and y-tiptap builds the nodes anew on a peer's update.
// So an open story finds its node again by its element.

import type { Editor } from '@tiptap/core';
import type { ProsemirrorBinding } from '@tiptap/y-tiptap';
import { relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';

export const bindingOf = (editor: Editor): ProsemirrorBinding | undefined =>
    ySyncPluginKey.getState(editor.state)?.binding;

// The position before an element's node. Null for one that is deleted or in another root, such as a band's.
export function positionOf(
    { doc, type, mapping }: ProsemirrorBinding,
    element: Y.AbstractType<unknown>,
): number | null {
    const item = element._item;
    if (!(element instanceof Y.XmlElement) || !item || item.deleted) return null;
    return relativePositionToAbsolutePosition(doc, type, new Y.RelativePosition(null, null, item.id), mapping);
}
