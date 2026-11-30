// What kind of value a cell holds, for the editor's modules: the engine's checks re-exported, the difference between
// two dates and whether a range cuts a merge. Sort and the data-validation dialog are examples of who asks.

import type { Rect } from '@workspace/lib/sheets/ops';
import { within } from '@workspace/lib/sheets/rect';
import dayjs from 'dayjs';
import type { Context } from '../context';

export {
    error,
    ID_CARD_NUMBER,
    isdatetime,
    isPlainNumber,
    isRealNull,
    isRealNum,
    valueIsError,
} from '../../engine/validation';

export function diff(now: dayjs.ConfigType, then: dayjs.ConfigType) {
    return dayjs(now).diff(dayjs(then));
}

// Whether the range holds only part of a merged cell.
export function hasPartMC(ctx: Context, r1: number, r2: number, c1: number, c2: number) {
    const rect: Rect = [r1, c1, r2, c2];
    return (
        ctx.book
            .sheet(ctx.currentSheetId)
            ?.mergesIn(rect)
            .some((merge) => !within(merge, rect)) ?? false
    );
}
