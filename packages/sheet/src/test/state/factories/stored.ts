// A document as the Workbook loads it, from the old sheets a test of a mounted grid still describes its cells with:
// each given its matrix as the old editor did at its mount, their snapshot's text through the bridge, an empty log.
// The bridge keeps the `id` an old image or chart carries, which a stored record does not hold.

import type { Sheet } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { initSheetData } from '../../../state/modules/sheet';
import type { BookDocument } from '../../../state/session';
import { documentOf } from '../../document';
import { bookContentOf } from './old-book';

// One document per list of sheets: a test that renders its grid again hands it the same document, as a host does, since
// a new one is the document to load again.
const documents = new WeakMap<Sheet[], { stored: BookDocument }>();

export function stored(sheets: Sheet[]): { stored: BookDocument } {
    const held = documents.get(sheets);
    if (held) return held;
    const entered = sheets.map((sheet) => ({ ...sheet }));
    for (const sheet of entered) initSheetData(sheet);
    const content = bookContentOf(entered);
    for (const { records } of content.sheets) {
        for (const floating of [...Object.values(records.image ?? {}), ...Object.values(records.chart ?? {})]) {
            Reflect.deleteProperty(floating, 'id');
        }
    }
    const document = { stored: documentOf(encodeBook(content)).stored };
    documents.set(sheets, document);
    return document;
}
