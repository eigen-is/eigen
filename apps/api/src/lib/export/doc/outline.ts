// The body's outline as a document writer needs it: what a table of contents lists, and the number of each heading in
// it, which names the bookmark its entries link to. The entries come from the body's stored JSON through the outline's
// one rule, so they are the ones the editor and the PDF list. The docx and the odt writer read it before their walk.

import type { JSONContent } from '@tiptap/core';
import type { OutlineEntry } from '@workspace/lib/docs/eigendoc';
import { outlineEntry, PROSE_TEXTBLOCKS } from '@workspace/lib/docs/eigendoc';

// The entries in document order, each heading's number in it, from 1, by its JSON node, and the body's first table of
// contents, whose look the styles of the entries take.
export type BodyOutline = { entries: OutlineEntry[]; numbers: Map<JSONContent, number>; first?: JSONContent };

// readOutline's walk over the stored JSON: into every block but a textblock, which holds no heading. Empty for a body
// with no table of contents, whose headings then take no bookmarks, as in Word.
export function bodyOutline(body: JSONContent): BodyOutline {
    const outline: BodyOutline = { entries: [], numbers: new Map() };
    const walk = (node: JSONContent) => {
        if (node.type === 'tableOfContents') outline.first ??= node;
        const entry = node.type === 'heading' && outlineEntry(node.attrs?.['level'], node.content ?? []);
        if (entry) outline.numbers.set(node, outline.entries.push(entry));
        if (PROSE_TEXTBLOCKS.includes(node.type ?? '') || node.type === 'codeBlock') return;
        for (const child of node.content ?? []) walk(child);
    };
    for (const child of body.content ?? []) walk(child);
    return outline.first ? outline : { entries: [], numbers: new Map() };
}
