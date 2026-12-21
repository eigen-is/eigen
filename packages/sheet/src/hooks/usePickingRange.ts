// Picks a range on the grid for a text field, such as a rule's range or the range picker's. While `picking` holds, each
// new selection goes to `onPick` as text, and the grid knows of the pick: a press on it then only selects, and the
// field keeps the focus. A field of several ranges takes only those of `sheetId`, and a field of one takes the last and
// names any other sheet.

import { useContext, useEffect, useRef } from 'react';
import { useWorkbook, WorkbookContext } from '../context';
import { selectionText } from '../state';

type PickOptions = { picking: boolean; sheetId?: string; several: boolean; onPick: (text: string) => void };

export function usePickingRange({ picking, sheetId, several, onPick }: PickOptions): void {
    const { setContext } = useContext(WorkbookContext);
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const selections = useWorkbook((c) => c.selections);
    const pressed = useWorkbook((c) => c.selectionActive);
    useEffect(() => {
        if (!picking) return;
        const set = (pickingRange?: boolean) =>
            setContext((ctx) => {
                ctx.pickingRange = pickingRange;
            });
        set(true);
        return () => set(undefined);
    }, [picking, setContext]);

    // By its text, as a peer's edit can give the same selection a new object.
    const text = selectionText({ book, currentSheetId, selections }, sheetId, several);
    const seen = useRef({ text, pressed, sheet: currentSheetId });
    useEffect(() => {
        if (several && currentSheetId !== sheetId) return;
        const before = seen.current;
        seen.current = { text, pressed, sheet: currentSheetId };
        // A press on the cells already selected changes no text, but picks them all the same.
        const picked = text !== before.text || (pressed && !before.pressed);
        // A sheet that opens brings its old selection along, which is no pick.
        if (picking && text && picked && currentSheetId === before.sheet) onPick(text);
    }, [several, currentSheetId, sheetId, text, pressed, picking, onPick]);
}
