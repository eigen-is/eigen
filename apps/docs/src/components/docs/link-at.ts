// Finds the link a position in a doc is on. A link ends with its text, so a caret at its end is off the mark, and what
// edits or shows a link, such as the link dialog and the toolbar, reads it here.

import { getMarkRange } from '@tiptap/core';
import type { Editor } from '@tiptap/react';

export type DocLink = { from: number; to: number; href: string };

// The whole link around a position, its two ends included.
export function linkAt(editor: Editor, pos: number): DocLink | null {
    const { doc, schema } = editor.state;
    const type = schema.marks['link'];
    const range = type && getMarkRange(doc.resolve(pos), type);
    const href = range && doc.nodeAt(range.from)?.marks.find((mark) => mark.type === type)?.attrs['href'];
    return href ? { ...range, href } : null;
}
