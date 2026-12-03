// The fields a component test hands the dialog harness for a book the test factory built: the book with no old sheets
// beside it, and its first sheet as the current one.

import type { Workbook } from '../../../engine/book/workbook';
import { bookContext } from '../../state/factories/book-context';
import type { SheetsContext } from '../../state/factories/context';

export function bookParams(workbook: Workbook): Pick<SheetsContext, 'sheets' | 'book' | 'currentSheetId'> {
    const { book, currentSheetId } = bookContext(workbook);
    return { sheets: [], book, currentSheetId };
}
