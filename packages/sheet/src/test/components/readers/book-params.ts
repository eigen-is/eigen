// The fields a component test hands the dialog harness for a book the test factory built: the book, the blank old
// sheets under it and its first sheet as the current one. A component that reads the book shows the book, and one that
// still reads the old state finds its sheet and nothing in it.

import type { Workbook } from '../../../engine/book/workbook';
import type { Context } from '../../../state';
import { bookContext } from '../../state/factories/book-context';

export function bookParams(workbook: Workbook): Pick<Context, 'sheets' | 'book' | 'currentSheetId'> {
    const { sheets, book, currentSheetId } = bookContext(workbook);
    return { sheets, book, currentSheetId };
}
