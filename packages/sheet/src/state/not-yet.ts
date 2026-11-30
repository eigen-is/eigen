// The one notice of an edit the workbook has no writer for yet: every gesture that wrote the old state shows it
// instead, so `grep -c notYet` counts the writers left to build. A read-only grid shows nothing, as before.

import type { Context } from './context';

export function notYet(ctx: Context, action: string) {
    if (ctx.allowEdit) ctx.warning = `${action} is not available yet.`;
}
