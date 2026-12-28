// Where a link to a place in the workbook leads, the one way every format's reader reads it: a sheet by its name, else
// the cells a range names. A web address's scheme is checked where it is followed or exported, by resolveWebLink.

import type { RangeText, SheetFinder } from '@workspace/formula/text';
import type { CellLink } from '@workspace/lib/sheets';
import { unquoteSheetName } from '@workspace/sheet/engine/a1-notation';

type LinkContext = {
    // The sheet the link is on, which a range without one of its own is on too.
    id: string;
    findSheet: SheetFinder;
};

// `location` is the whole text, which may be a sheet's name, quoted or not. None for a place that isn't there.
export function placeLink(
    location: string,
    range: RangeText | null,
    { id, findSheet }: LinkContext,
): CellLink | undefined {
    const sheet = findSheet(unquoteSheetName(location));
    if (sheet) return { type: 'sheet', sheet: sheet.id };
    if (range === null || range.missing !== undefined) return undefined;
    return { type: 'range', ref: { sheet: range.sheet ?? id, rect: range.rect } };
}
