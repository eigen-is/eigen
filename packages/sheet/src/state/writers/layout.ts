// The writers of the sheet list: a tab duplicated as one small op that names the sheet it copies, which every reader
// builds from its own book, right after it in tab order and under its name with the first free suffix, as Excel
// names a copy "Sheet1 (2)".

import { generateKeyBetween } from '@workspace/lib/vector';
import type { Context } from '../context';
import type { Apply } from '../session';

export function duplicateSheet(ctx: Context, apply: Apply, id: string): void {
    const sheet = ctx.book.sheet(id);
    if (!sheet) return;
    const { order } = sheet.fields;
    // Two tabs may share an order, which their ids then sort: the copy goes after them all.
    const next = ctx.book
        .sheets()
        .map(({ fields }) => fields.order)
        .filter((other) => other > order)
        .sort()[0];
    apply([{ kind: 'sheet', copy: id, id: crypto.randomUUID(), order: generateKeyBetween(order, next) }]);
}
