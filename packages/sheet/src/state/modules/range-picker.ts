// The formula editor's reference picker: while a formula is open, a press or a drag on the grid writes the range it
// covers into the formula. RangePicker holds which range the picker writes and how the press started, and
// formulaUIState the hint and range indexes the formula editor's modules share.

import type { PickedRange } from '../types';

// The formula editor's hint and range state, which several modules of the formula editor share. It sits in an object,
// so a write in one module is seen by the others.
export const formulaUIState: { functionHTMLIndex: number; rangeIndexes: number[] } = {
    functionHTMLIndex: 0,
    rangeIndexes: [],
};

export function setFunctionHTMLIndex(value: number) {
    formulaUIState.functionHTMLIndex = value;
}

export function resetFunctionHTMLIndex() {
    formulaUIState.functionHTMLIndex = 0;
}

export function setRangeIndexes(value: number[]) {
    formulaUIState.rangeIndexes = value;
}

export function resetRangeIndexes() {
    formulaUIState.rangeIndexes = [];
}

// A class, because immer freezes the plain objects of a context but leaves a class instance alone, and the formula
// editor writes the picker outside a recipe.
export class RangePicker {
    public func_selectedrange?: PickedRange;

    public rangechangeindex?: number;

    public selectingRangeIndex = -1;

    public rangeSetValueTo?: Node | null;

    public rangestart?: boolean;

    public rangetosheet?: string;

    public rangedrag_column_start?: boolean;

    public rangedrag_row_start?: boolean;
}
