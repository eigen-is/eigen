// What a screen reader hears of the selection: its range and the focus cell's value as it moves, and whether the sheet
// focus lock is on, naming the range it was turned on at. A leaf of the overlay, as it follows every selection.

import { useEffect, useState } from 'react';
import { useWorkbook } from '../../context';
import { activeCell, selectionName } from '../../state';

// "A1:BB100" becomes "A. 1: BB. 100", "A:A" "Column A" and "3:4" "Rows 3 to 4", which a screen reader reads better: it
// can take 3:4 for a time.
function spokenRange(name: string): string {
    const [, first, last] = name.match(/^([A-Z]+|\d+):([A-Z]+|\d+)$/) ?? [];
    if (!first) return name.replace(/([A-Z]+)(\d+)/g, '$1. $2');
    const kind = /\d/.test(first) ? 'Row' : 'Column';
    return first === last ? `${kind} ${first}` : `${kind}s ${first} to ${last}`;
}

export function SelectionAnnouncer() {
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const selections = useWorkbook((c) => c.selections);
    const sheetFocused = useWorkbook((c) => c.sheetFocused);
    const [lastRangeText, setLastRangeText] = useState('');
    const [lastCellValue, setLastCellValue] = useState('');

    const rangeText = spokenRange(selectionName({ book, currentSheetId, selections }));
    const cell = activeCell({ book, currentSheetId, selections });
    const cellValue = (cell && book.sheet(currentSheetId)?.display(cell.row, cell.column)) ?? '';

    // biome-ignore lint/correctness/useExhaustiveDependencies: the lock names the range it was turned on at, not later ones
    useEffect(() => {
        if (sheetFocused) {
            setLastRangeText(rangeText);
            setLastCellValue(cellValue);
        }
    }, [sheetFocused]);

    return (
        <>
            <div id="sr-selection" className="sr-only" role="alert">
                {rangeText !== ''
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
