// The attributes a library reads as sound, such as a cell's span or a link's address, read as their node or mark is
// made. A collaborator or a paste can give any value, and a wrong one throws in the library's code or makes a table of a
// billion columns. Every editor of a doc reads them through the extension here, and the server through
// keepAttributesSound on each schema it builds. Making a node stores nothing: only an edit that writes it does.

import { Extension } from '@tiptap/core';
import type { Attrs, Schema } from '@tiptap/pm/model';
import { mapValues } from 'es-toolkit';
import { isWidth } from '../table';

// HTML's own limits. A value past one reads as 1, as prosemirror-tables would pad the other rows to a wide cell and
// store that.
const MAX_COLSPAN = 1000;
const MAX_ROWSPAN = 65_534;

const readSpan = (max: number) => (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : 1;

// A sound list comes back as it is: y-tiptap compares it by identity, so a copy would be stored again at every edit of
// the cell. A width of 0 is a column with none.
function readWidths(value: unknown): number[] | null {
    if (!Array.isArray(value)) return null;
    return value.every((width) => width === 0 || isWidth(width))
        ? value
        : value.map((width) => (isWidth(width) ? width : 0));
}

const CELL_READERS = { colspan: readSpan(MAX_COLSPAN), rowspan: readSpan(MAX_ROWSPAN), colwidth: readWidths };

const READERS: Record<string, Record<string, (value: unknown) => unknown>> = {
    tableCell: CELL_READERS,
    tableHeader: CELL_READERS,
    codeBlock: { language: (value) => (typeof value === 'string' ? value : null) },
    link: { href: (value) => (typeof value === 'string' ? value : '') },
};

// ProseMirror's own `validate` can only throw, and the Yjs binding deletes a node that throws, for everyone.
export function keepAttributesSound(schema: Schema): void {
    for (const [name, readers] of Object.entries(READERS)) {
        const read = (attrs?: Attrs | null) =>
            attrs && { ...attrs, ...mapValues(readers, (reader, attribute) => reader(attrs[attribute])) };
        const node = schema.nodes[name];
        if (node) {
            const { create, createChecked } = node;
            node.create = (attrs, content, marks) => create.call(node, read(attrs), content, marks);
            node.createChecked = (attrs, content, marks) => createChecked.call(node, read(attrs), content, marks);
        }
        const mark = schema.marks[name];
        if (mark) {
            const { create } = mark;
            mark.create = (attrs) => create.call(mark, read(attrs));
        }
    }
}

export const SoundAttributes = Extension.create({
    name: 'soundAttributes',

    // The schema is built by now, and the doc is not.
    onBeforeCreate() {
        keepAttributesSound(this.editor.schema);
    },
});
