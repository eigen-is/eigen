// What the readers of a document file share of a table of contents: how many a doc takes, and whether each still lists
// what the file saved in it. A node stores no entries, as every surface lists the doc's headings as they are.

import type { Node } from '@tiptap/pm/model';
import { readOutline } from '@workspace/lib/docs/eigendoc';
import type { Lost } from '../../document/transform/protocol';

// Each node draws the whole outline in the editor, so a crafted file of thousands of them would make thousands of
// lists of thousands of entries. The ones past it stay their paragraphs.
export const MAX_TABLES_OF_CONTENTS = 8;

// Counts each table of contents that lists other entries now than the file `saved` in it: the file lists other styles,
// or levels set by hand, or a heading was renamed since a program last updated it. Its saved entry sets a number off by
// a tab where the heading's text has a space.
export function countChangedEntries(doc: Node, tocs: readonly { levels: number; saved: string[] }[], lost: Lost): void {
    const words = (texts: string[]) => texts.map((text) => text.replace(/\s+/g, ' ').trim()).join('\n');
    const outline = readOutline(doc);
    for (const { levels, saved } of tocs) {
        const derived = outline.filter(({ level }) => level <= levels).map(({ text }) => text);
        if (words(derived) !== words(saved)) lost('toc-entries-changed');
    }
}
