// What a screen reader hears of the selection: its range and the focus cell's value as it moves, and whether the sheet
// focus lock is on, naming the range it was turned on at. A leaf of the overlay, as it follows every selection.

import { useEffect, useState } from 'react';
import { useWorkbook } from '../../context';
import { selectionName } from '../../state';

export function SelectionAnnouncer() {
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const selections = useWorkbook((c) => c.selections);
    const sheetFocused = useWorkbook((c) => c.sheetFocused);
    const [lastRangeText, setLastRangeText] = useState('');
    const [lastCellValue, setLastCellValue] = useState('');

    // "A1:BB100" becomes "A. 1: BB. 100", which a screen reader reads better.
    const rangeText = selectionName({ book, currentSheetId, selections }).replace(/([A-Z]+)(\d+)/g, '$1. $2');
    const focus = selections?.at(-1);
    const sheet = book.sheet(currentSheetId);
    const cellValue = focus && sheet ? sheet.display(focus.row_focus ?? 0, focus.column_focus ?? 0) : '';

    // biome-ignore lint/correctness/useExhaustiveDependencies: intentional one-shot snapshot on focus toggle — adding rangeText/cellValue as deps would re-snapshot on every selection change and overwrite the cached "last" values
    useEffect(() => {
        if (sheetFocused) {
            setLastRangeText(rangeText);
            setLastCellValue(cellValue);
        }
    }, [sheetFocused]);

    return (
        <>
            <div id="sr-selection" className="sr-only" role="alert">
                {!rangeText.includes('NaN')
                    ? `${rangeText} ${cellValue}`
                    : 'A1. To release the sheet focus lock and let keys reach the rest of the app, use Shift, Control, F.'}
            </div>
            <div id="sr-sheetFocus" className="sr-only" role="alert">
                {sheetFocused
                    ? `${lastRangeText} ${lastCellValue ? `${lastCellValue}.` : ''} Sheet focus lock enabled.`
                    : 'Sheet focus lock disabled.'}
            </div>
        </>
    );
}
