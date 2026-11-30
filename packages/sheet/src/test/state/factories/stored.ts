// A document as the Workbook loads it, from the old sheets a test of a mounted grid still describes its cells with:
// each given its matrix as the old editor did at its mount, their snapshot's text through the bridge, an empty log.
// The bridge keeps the `id` an old image or chart carries, which a stored record does not hold.

import type { Sheet } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { initSheetData } from '../../../state/modules/sheet';
import { bookContentOf } from './old-book';

export function stored(sheets: Sheet[]): { snapshot: string; batches: [] } {
    const entered = sheets.map((sheet) => ({ ...sheet }));
    for (const sheet of entered) initSheetData(sheet);
    const content = bookContentOf(entered);
    for (const { records } of content.sheets) {
        for (const floating of [...Object.values(records.image ?? {}), ...Object.values(records.chart ?? {})]) {
            Reflect.deleteProperty(floating, 'id');
        }
    }
    return { snapshot: encodeBook(content), batches: [] };
}
