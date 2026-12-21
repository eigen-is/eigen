// A grid that may edit over a workbook the test factory built, with the door of a test in place of the Session's:
// each batch applied is kept, read as the wire reads it and landed on the workbook, computed, so a test sees what the
// cells then hold, show and wear, and what each batch said. As the Session's door, it takes an empty batch and logs
// nothing, and hands the context a new book once a batch landed. An intent is built over the workbook as the worker
// builds it, and lands the same way.

import type { Op } from '@workspace/lib/sheets/ops';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Intent } from '../../../engine/book/derive';
import { deriveOps } from '../../../engine/book/derive';
import type { Sheet } from '../../../engine/book/handle';
import type { Context } from '../../../state/context';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { bookContext } from './book-context';

export function writerGrid(...specs: SheetSpec[]) {
    const book = workbookOf(...specs);
    const ctx: Context = bookContext(book, { allowEdit: true });
    const batches: Op[][] = [];
    const apply = (ops: Op[]) => {
        if (ops.length === 0) return true;
        const batch = readEntry(JSON.stringify({ g: book.g, now: 45_000, seed: 1, ops }));
        if (!batch) throw new Error(`no batch on the wire: ${JSON.stringify(ops)}`);
        batches.push(ops);
        applyOps(book, batch.ops);
        book.engine.recalc();
        ctx.book = reader(book);
        return true;
    };
    const derive = (intent: Intent) => {
        apply(deriveOps(reader(book), intent));
    };
    const sheet = (id?: string): Sheet => {
        const found = id === undefined ? reader(book).sheets()[0] : reader(book).sheet(id);
        if (!found) throw new Error(`No sheet ${id}`);
        return found;
    };
    return { ctx, apply, derive, batches, book, sheet };
}
