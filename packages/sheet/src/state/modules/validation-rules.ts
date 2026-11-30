// A sheet's data-validation rules as it stores them: each rule once under an id, with the ranges it covers and its
// order key. This module finds the rule over a cell of the old state, as a commit checks it, takes cells out of the
// rules and puts a rule on cells, for writers such as the validation dialog, a paste and a fill. Where rules overlap,
// as after two peers' edits at once, the last in order has the cell. Every reader drops a rule past the caps, so a
// writer makes none: a rule forgets cells, and the edit stands.

import { compareRules } from '@workspace/lib/sheets';
import type { DataValidationRule, Sheet, SheetValidation, SingleRange } from '../types';

export function validationAt(
    validations: Readonly<Sheet['dataValidations']>,
    r: number,
    c: number,
): DataValidationRule | undefined {
    let last: [string, SheetValidation] | undefined;
    for (const [id, entry] of Object.entries(validations ?? {})) {
        if (last && compareRules(entry.order, id, last[1].order, last[0]) < 0) continue;
        if (entry.ranges.some((range) => covers(range, r, c))) last = [id, entry];
    }
    return last?.[1].rule;
}

function covers(range: SingleRange, r: number, c: number) {
    return r >= range.row[0] && r <= range.row[1] && c >= range.column[0] && c <= range.column[1];
}
