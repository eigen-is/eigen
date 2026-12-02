// The formula editor's reference picker: while a formula is open, a press or a drag on the grid writes the range it
// covers into the formula. RangePicker holds which range the picker writes and how the press started, and
// formulaHints the hint and range indexes the formula editor's modules share.

import type { PickedRange } from '../types';

// The formula editor's hint and range state, which several modules of the formula editor share. It sits in an object,
// so a write in one module is seen by the others.
export const formulaHints: { functionHTMLIndex: number; rangeIndexes: number[] } = {
    functionHTMLIndex: 0,
    rangeIndexes: [],
};

export function setFunctionHTMLIndex(value: number) {
    formulaHints.functionHTMLIndex = value;
}

export function resetFunctionHTMLIndex() {
    formulaHints.functionHTMLIndex = 0;
}

export function setRangeIndexes(value: number[]) {
    formulaHints.rangeIndexes = value;
}

export function resetRangeIndexes() {
    formulaHints.rangeIndexes = [];
}

// One instance every version of the Context shares, since the formula editor writes the picker outside a recipe.
export class RangePicker {
    public picked?: PickedRange;

    public changeIndex?: number;

    public selectingRangeIndex = -1;

    public valueTo?: Node | null;

    public started?: boolean;

    public toSheet?: string;

    public dragColumn?: boolean;

    public dragRow?: boolean;
}
