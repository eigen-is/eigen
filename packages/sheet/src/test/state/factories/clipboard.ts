// What a copy writes to the clipboard, for tests that drive a copy without a DOM.

import type { Context } from '../../../state/context';
import { consumePendingCopy, copy } from '../../../state/modules/clipboard';
import type { Selection } from '../../../state/types';

// What a copy of the ranges puts on the clipboard.
export function copied(ctx: Context, ranges: Selection[]) {
    ctx.selections = ranges;
    copy(ctx);
    return consumePendingCopy();
}
