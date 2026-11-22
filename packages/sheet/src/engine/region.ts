// Excel's current region: a block grows to the cells around it that show something, until empty cells close it on
// every side, a corner touch included. Google Sheets grows a chart or a filter from the cursor to the table this way,
// so Insert → Chart and Create filter both start from it.

import type { Rect } from '@workspace/lib/sheets/ops';
import type { Sheet } from './book/handle';

// Each edge grows as far as it goes in turn, so a long side is read once a turn. A caller's room test stops the growth,
// such as past what a chart draws; it is asked before each step, so the region may end one step past it.
export function regionAround(sheet: Sheet, start: Rect, room: (region: Rect) => boolean = () => true): Rect {
    const filled = (r: number, c: number) => r >= 0 && c >= 0 && sheet.display(r, c) !== '';
    const anyIn = (r0: number, r1: number, c0: number, c1: number) => {
        for (let r = r0; r <= r1; r += 1) {
            for (let c = c0; c <= c1; c += 1) if (filled(r, c)) return true;
        }
        return false;
    };
    let [top, left, bottom, right] = start;
    const fits = () => room([top, left, bottom, right]);
    for (let grown = true; grown; ) {
        grown = false;
        while (fits() && top > 0 && anyIn(top - 1, top - 1, left - 1, right + 1)) [top, grown] = [top - 1, true];
        while (fits() && anyIn(bottom + 1, bottom + 1, left - 1, right + 1)) [bottom, grown] = [bottom + 1, true];
        while (fits() && left > 0 && anyIn(top - 1, bottom + 1, left - 1, left - 1)) [left, grown] = [left - 1, true];
        while (fits() && anyIn(top - 1, bottom + 1, right + 1, right + 1)) [right, grown] = [right + 1, true];
    }
    return [top, left, bottom, right];
}
