// The book a test of a sheet reader reads, its sheets described as the sheet package's factory describes them. A
// conditional-format formula rule reads old sheets through the old engine, so a test of one builds its book with
// sheetsBook instead.

import { cellsOf } from '../../../../../packages/sheet/src/engine/book/handle';
import type { SheetSpec } from '../../../../../packages/sheet/src/test/book';
import { workbookOf } from '../../../../../packages/sheet/src/test/book';
import type { SheetsBook } from '../../lib/document/sheets';

export type { SheetSpec };

export function bookOf(...specs: SheetSpec[]): SheetsBook {
    return {
        book: cellsOf(workbookOf(...specs)),
        formulaRule: () => () => {
            throw new Error('A formula rule reads old sheets: build its book with sheetsBook');
        },
    };
}
