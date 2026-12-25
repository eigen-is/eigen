import { describe, expect, it } from 'bun:test';
import { calcSelectionInfo } from '../../state/modules/selection';
import { workbookOf } from '../book';
import { bookContext } from './factories/book-context';
import { selectionFactory } from './factories/context';

// Currency and accounting cells hold the number, which their format shows as text parseFloat cannot read. A formatted
// cell with no value holds nothing to count.
function fixture() {
    return bookContext(
        workbookOf({
            cells: { A1: 1234.5, B1: -200, C1: 42, D1: 'label' },
            looks: [
                ['A1', { fa: '€ #,##0.00' }],
                ['B1', { fa: '_($* #,##0.00_);_($* (#,##0.00)' }],
                ['E1', { fa: '€ #,##0.00' }],
            ],
        }),
        { selections: selectionFactory([0, 0], [0, 4], 0, 0) },
    );
}

describe('calcSelectionInfo', () => {
    it('computes stats for currency/accounting cells from the value, never the display string', () => {
        expect(calcSelectionInfo(fixture())).toEqual({
            numberCount: 3,
            count: 4,
            sum: '1076.50',
            max: '1234.50',
            min: '-200.00',
            average: '358.83',
        });
    });
});
